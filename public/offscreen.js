// Offscreen document: MV3 service workers lack URL.createObjectURL and are
// killed after ~30s idle, so HLS fetching/merging and blob downloads live here.
const channel = new BroadcastChannel('xmg-blob-download');

async function fetchWithRetry(url) {
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const response = await fetch(url, { credentials: 'omit', signal: controller.signal });
      if (!response.ok) throw new Error(`HLS fetch failed: ${response.status}`);
      return response;
    } catch (error) {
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

async function mergePlaylist(playlistUrl, playlistText) {
  const variant = pickBestVariant(playlistText);
  const variantUrl = variant ? resolveUrl(playlistUrl, variant) : playlistUrl;
  const variantText = variant ? await fetchText(variantUrl) : playlistText;
  const { mapUri, segments } = parseSegments(variantText);
  const uris = mapUri ? [mapUri, ...segments] : segments;
  if (uris.length === 0) throw new Error('HLS playlist has no segments');

  const CHUNK = 8;
  const buffers = [];
  for (let i = 0; i < uris.length; i += CHUNK) {
    const slice = uris.slice(i, i + CHUNK);
    const fetched = await Promise.all(
      slice.map(async (uri) => fetchBytes(resolveUrl(variantUrl, uri))),
    );
    buffers.push(...fetched);
  }
  let total = 0;
  for (const buffer of buffers) total += buffer.byteLength;
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const buffer of buffers) {
    merged.set(new Uint8Array(buffer), offset);
    offset += buffer.byteLength;
  }
  return merged;
}

async function fetchHlsParts(masterUrl) {
  const masterText = await fetchText(masterUrl);
  const video = await mergePlaylist(masterUrl, masterText);
  const audioUri = pickAudioUri(masterText);
  if (!audioUri) return { video, audio: null };
  const audioUrl = resolveUrl(masterUrl, audioUri);
  const audioText = await fetchText(audioUrl);
  const audio = await mergePlaylist(audioUrl, audioText);
  return { video, audio };
}

function blobUrl(bytes) {
  const blob = new Blob([bytes], { type: 'video/mp4' });
  const url = URL.createObjectURL(blob);
  // The service worker downloads via this URL; keep it alive long enough.
  setTimeout(() => URL.revokeObjectURL(url), 300_000);
  return url;
}

channel.onmessage = async (event) => {
  const data = event.data;
  if (!data || data.type !== 'hlsDownload') return;
  const { requestId, masterUrl, filename } = data;
  try {
    const parts = await fetchHlsParts(masterUrl);
    const files = [];
    if (parts.audio) {
      const base = filename.replace(/\.mp4$/i, '');
      files.push({ url: blobUrl(parts.video), filename: `${base}_video.mp4` });
      files.push({ url: blobUrl(parts.audio), filename: `${base}_audio.mp4` });
    } else {
      files.push({ url: blobUrl(parts.video), filename });
    }
    channel.postMessage({ type: 'hlsResult', requestId, files });
  } catch (error) {
    channel.postMessage({
      type: 'hlsResult',
      requestId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
