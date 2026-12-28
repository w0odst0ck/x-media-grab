export interface ParsedSegments {
  mapUri: string | null;
  segments: string[];
}

const RESOLUTION_RE = /RESOLUTION=(\d+)x(\d+)/i;
const URI_ATTRIBUTE_RE = /URI="([^"]+)"/;
const TYPE_AUDIO_RE = /TYPE=AUDIO\b/i;

function splitLines(text: string): string[] {
  return text.split(/\r?\n/);
}

function nextUriLine(lines: string[], start: number): string | null {
  for (let i = start; i < lines.length; i++) {
    const candidate = lines[i]?.trim() ?? '';
    if (candidate === '') continue;
    if (candidate.startsWith('#EXT-X-STREAM-INF')) return null;
    if (candidate.startsWith('#')) continue;
    return candidate;
  }
  return null;
}

export function pickBestVariant(masterText: string): string | null {
  const lines = splitLines(masterText);
  let bestUri: string | null = null;
  let bestArea = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]?.trim() ?? '';
    if (!line.startsWith('#EXT-X-STREAM-INF')) continue;
    const match = RESOLUTION_RE.exec(line);
    if (!match) continue;
    const width = Number(match[1]);
    const height = Number(match[2]);
    if (!Number.isFinite(width) || !Number.isFinite(height)) continue;
    const uri = nextUriLine(lines, i + 1);
    if (uri === null) continue;
    const area = width * height;
    if (area > bestArea) {
      bestArea = area;
      bestUri = uri;
    }
  }

  return bestUri;
}

export function pickAudioUri(masterText: string): string | null {
  let audioUri: string | null = null;
  for (const raw of splitLines(masterText)) {
    const line = raw.trim();
    if (!line.startsWith('#EXT-X-MEDIA:')) continue;
    if (!TYPE_AUDIO_RE.test(line)) continue;
    const uri = URI_ATTRIBUTE_RE.exec(line)?.[1];
    if (uri) audioUri = uri;
  }
  return audioUri;
}

export function parseSegments(variantText: string): ParsedSegments {
  let mapUri: string | null = null;
  const segments: string[] = [];

  for (const raw of splitLines(variantText)) {
    const line = raw.trim();
    if (line === '') continue;
    if (line.startsWith('#')) {
      if (line.startsWith('#EXT-X-MAP:') && mapUri === null) {
        const uri = URI_ATTRIBUTE_RE.exec(line)?.[1];
        if (uri) mapUri = uri;
      }
      continue;
    }
    segments.push(line);
  }

  return { mapUri, segments };
}

export function mergeToParts(buffers: ArrayBuffer[]): Uint8Array {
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

export function resolveUrl(base: string, uri: string): string {
  if (uri.startsWith('http')) return uri;
  return new URL(uri, base).toString();
}
