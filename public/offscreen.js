// Offscreen document: MV3 service workers lack URL.createObjectURL and are
// killed after ~30s idle, so HLS fetching/merging and blob URL creation live here.
const channel = new BroadcastChannel('xmg-blob-download');
const MAX_VIDEO_BYTES = 300 * 1024 * 1024;

function isAllowedMasterUrl(raw) {
  try {
    const url = new URL(raw);
    return (
      url.protocol === 'https:' &&
      (url.hostname === 'video.twimg.com' || url.hostname.endsWith('.twimg.com')) &&
      /\.m3u8$/i.test(url.pathname)
    );
  } catch {
    return false;
  }
}

function isSafeFilename(raw) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 300) return false;
  if (raw.startsWith('/') || raw.startsWith('\\') || raw.includes('..')) return false;
  if (raw.includes('\\') || /[:*?"<>|]/.test(raw)) return false;
  if (/[\u0000-\u001f]/.test(raw)) return false;
  if (!/\.mp4$/i.test(raw)) return false;
  return raw.split('/').every((seg) => seg.length > 0);
}

async function fetchWithRetry(url) {
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const response = await fetch(url, { credentials: 'omit', signal: controller.signal });
      if (!response.ok) {
        const error = new Error(`HLS fetch failed: ${response.status}`);
        if (response.status >= 400 && response.status < 500) throw Object.assign(error, { fatal: true });
        throw error;
      }
      return response;
    } catch (error) {
      if (error && error.fatal) throw error;
      lastError = error;
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError instanceof Error ? lastError : new Error('HLS fetch failed');
}

async function fetchText(url) {
  const response = await fetchWithRetry(url);
  return await response.text();
}

async function fetchBytes(url) {
  const response = await fetchWithRetry(url);
  return await response.arrayBuffer();
}

function resolveUrl(base, uri) {
  if (uri.startsWith('http')) return uri;
  return new URL(uri, base).toString();
}

function pickBestVariant(masterText) {
  const lines = masterText.split(/\r?\n/);
  let bestUri = null;
  let bestArea = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? '').trim();
    if (!line.startsWith('#EXT-X-STREAM-INF')) continue;
    const match = /RESOLUTION=(\d+)x(\d+)/i.exec(line);
    if (!match) continue;
    const area = Number(match[1]) * Number(match[2]);
    let uri = null;
    for (let j = i + 1; j < lines.length; j++) {
      const candidate = (lines[j] ?? '').trim();
      if (candidate === '') continue;
      if (candidate.startsWith('#EXT-X-STREAM-INF')) break;
      if (candidate.startsWith('#')) continue;
      uri = candidate;
      break;
    }
    if (uri && area > bestArea) {
      bestArea = area;
      bestUri = uri;
    }
  }
  return bestUri;
}

function pickAudioUri(masterText) {
  let audioUri = null;
  for (const raw of masterText.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith('#EXT-X-MEDIA:') || !/TYPE=AUDIO\b/i.test(line)) continue;
    const uri = /URI="([^"]+)"/.exec(line)?.[1];
    if (uri) audioUri = uri;
  }
  return audioUri;
}

function parseSegments(variantText) {
  let mapUri = null;
  const segments = [];
  for (const raw of variantText.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '') continue;
    if (line.startsWith('#')) {
      if (line.startsWith('#EXT-X-MAP:') && mapUri === null) {
        const uri = /URI="([^"]+)"/.exec(line)?.[1];
        if (uri) mapUri = uri;
      }
      continue;
    }
    segments.push(line);
  }
  return { mapUri, segments };
}

// Returns segment buffers separately; Blob([...buffers]) avoids allocating a
// second contiguous copy of the whole video in memory.
async function fetchPlaylistParts(playlistUrl, playlistText) {
  const variant = pickBestVariant(playlistText);
  const variantUrl = variant ? resolveUrl(playlistUrl, variant) : playlistUrl;
  const variantText = variant ? await fetchText(variantUrl) : playlistText;
  const { mapUri, segments } = parseSegments(variantText);
  const uris = mapUri ? [mapUri, ...segments] : segments;
  if (uris.length === 0) throw new Error('HLS playlist has no segments');

  const CHUNK = 8;
  const buffers = [];
  let total = 0;
  for (let i = 0; i < uris.length; i += CHUNK) {
    const slice = uris.slice(i, i + CHUNK);
    const fetched = await Promise.all(
      slice.map(async (uri) => fetchBytes(resolveUrl(variantUrl, uri))),
    );
    for (const buffer of fetched) {
      total += buffer.byteLength;
      if (total > MAX_VIDEO_BYTES) throw new Error('video is too large (over 300 MB)');
      buffers.push(buffer);
    }
  }
  return buffers;
}

async function fetchHlsParts(masterUrl) {
  const masterText = await fetchText(masterUrl);
  const video = await fetchPlaylistParts(masterUrl, masterText);
  const audioUri = pickAudioUri(masterText);
  if (!audioUri) return { video, audio: null };
  const audioUrl = resolveUrl(masterUrl, audioUri);
  const audioText = await fetchText(audioUrl);
  const audio = await fetchPlaylistParts(audioUrl, audioText);
  return { video, audio };
}

function blobUrl(parts) {
  const blob = new Blob(parts, { type: 'video/mp4' });
  return URL.createObjectURL(blob);
}

channel.onmessage = async (event) => {
  const data = event.data;
  if (!data || data.type !== 'hlsDownload') return;
  const requestId = typeof data.requestId === 'string' ? data.requestId : '';
  if (!requestId) return;

  if (!isAllowedMasterUrl(data.masterUrl) || !isSafeFilename(data.filename)) {
    channel.postMessage({ type: 'hlsResult', requestId, error: 'invalid download request' });
    return;
  }

  const createdUrls = [];
  try {
    const parts = await fetchHlsParts(data.masterUrl);
    const files = [];
    if (parts.audio) {
      const base = data.filename.replace(/\.mp4$/i, '');
      const videoUrl = blobUrl(parts.video);
      createdUrls.push(videoUrl);
      const audioUrl = blobUrl(parts.audio);
      createdUrls.push(audioUrl);
      files.push({ url: videoUrl, filename: `${base}_video.mp4` });
      files.push({ url: audioUrl, filename: `${base}_audio.mp4` });
    } else {
      const videoUrl = blobUrl(parts.video);
      createdUrls.push(videoUrl);
      files.push({ url: videoUrl, filename: data.filename });
    }
    channel.postMessage({ type: 'hlsResult', requestId, files });
    for (const url of createdUrls) {
      setTimeout(() => URL.revokeObjectURL(url), 300_000);
    }
  } catch (error) {
    for (const url of createdUrls) URL.revokeObjectURL(url);
    channel.postMessage({
      type: 'hlsResult',
      requestId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
