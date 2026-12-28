import { buildFilename, isSafeId } from '../core/guard.ts';

export interface PooledVideo {
  url: string;
  seenAt: number;
}

export interface VideoPool {
  add(url: string, now: number): void;
  takeRecent(withinMs: number, now: number): string[];
  size(): number;
}

const TWIMG_HOST = 'video.twimg.com';
const TWIMG_SUFFIX = '.twimg.com';

const EXT_TW_VIDEO_PATH =
  /^\/ext_tw_video\/[^/]+\/(?:pu\/)?vid\/[^/]+\/(?:\d+x\d+\/)?[^/]+\.(?:mp4|webm)$/i;
const AMPLIFY_VIDEO_PATH =
  /^\/amplify_video\/[^/]+\/vid\/[^/]+(?:\/[^/]+)*\/\d+x\d+\/[^/]+\.(?:mp4|webm)$/i;

function isVideoHost(hostname: string): boolean {
  return hostname === TWIMG_HOST || hostname.endsWith(TWIMG_SUFFIX);
}

interface ParsedPoolVideo {
  id: string;
  ext: string;
}

function parsePoolVideo(raw: string): ParsedPoolVideo | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (!isVideoHost(url.hostname)) return null;
  if (!EXT_TW_VIDEO_PATH.test(url.pathname) && !AMPLIFY_VIDEO_PATH.test(url.pathname)) return null;

  const segment = url.pathname.slice(url.pathname.lastIndexOf('/') + 1);
  const dot = segment.lastIndexOf('.');
  if (dot <= 0) return null;
  const id = segment.slice(0, dot);
  const ext = segment.slice(dot + 1).toLowerCase();
  if (ext !== 'mp4' && ext !== 'webm') return null;
  if (!isSafeId(id)) return null;
  return { id, ext };
}

export function isPoolVideoUrl(raw: string): boolean {
  return parsePoolVideo(raw) !== null;
}

export function poolVideoFilename(raw: string): string | null {
  const parsed = parsePoolVideo(raw);
  if (!parsed) return null;
  return buildFilename(parsed.id, parsed.ext);
}

export function createVideoPool(maxAge: number, maxEntries: number): VideoPool {
  const entries = new Map<string, PooledVideo>();
  const ageLimit = Number.isFinite(maxAge) ? maxAge : Infinity;
  const entryLimit = Number.isFinite(maxEntries) ? Math.max(0, Math.floor(maxEntries)) : Infinity;

  return {
    add(url: string, now: number): void {
      if (entryLimit === 0) return;
      if (!isPoolVideoUrl(url)) return;

      // Re-adding refreshes the timestamp and moves the entry to the newest end.
      if (entries.has(url)) entries.delete(url);
      entries.set(url, { url, seenAt: now });

      if (entries.size > entryLimit) {
        let excess = entries.size - entryLimit;
        for (const key of entries.keys()) {
          if (excess <= 0) break;
          entries.delete(key);
          excess--;
        }
      }
    },

    takeRecent(withinMs: number, now: number): string[] {
      const window = Number.isFinite(withinMs) ? Math.max(0, withinMs) : Infinity;
      const cutoff = now - window;
      const urls: string[] = [];

      for (const [url, entry] of entries) {
        const age = now - entry.seenAt;
        if (age > ageLimit) {
          entries.delete(url);
          continue;
        }
        if (entry.seenAt >= cutoff) {
          entries.delete(url);
          urls.push(url);
        }
      }

      return urls;
    },

    size(): number {
      return entries.size;
    },
  };
}
