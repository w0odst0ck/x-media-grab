import { buildFilename, isSafeId } from '../../core/guard.ts';
import type { Downloader, MediaRef } from '../../core/types.ts';

const HOST = 'pbs.twimg.com';
const FALLBACK_DOMAIN = 'twimg.com';
const PATH = '/media/';

const EXT_BY_FORMAT: Record<string, string> = {
  jpg: 'jpg',
  jpeg: 'jpg',
  png: 'png',
  webp: 'webp',
  gif: 'gif',
};

function isFallbackHost(hostname: string): boolean {
  return hostname === FALLBACK_DOMAIN || hostname.endsWith(`.${FALLBACK_DOMAIN}`);
}

function matchUrl(url: URL): 'primary' | 'fallback' | null {
  if (url.protocol !== 'https:') return null;
  if (url.hostname === HOST && url.pathname.startsWith(PATH)) return 'primary';
  if (isFallbackHost(url.hostname) && url.pathname.includes(PATH)) return 'fallback';
  return null;
}

export function isMediaUrl(url: URL): boolean {
  return matchUrl(url) !== null;
}

export function matchMedia(raw: string): 'primary' | 'fallback' | null {
  try {
    return matchUrl(new URL(raw));
  } catch {
    return null;
  }
}

function parseMedia(raw: string): URL | null {
  try {
    const url = new URL(raw);
    return isMediaUrl(url) ? url : null;
  } catch {
    return null;
  }
}

function mediaIdOf(url: URL): string | null {
  const marker = url.pathname.indexOf(PATH);
  if (marker === -1) return null;
  const id = url.pathname.slice(marker + PATH.length).replace(/\.[a-z0-9]{2,5}$/i, '');
  return isSafeId(id) ? id : null;
}

export function mediaIdFromUrl(raw: string): string | null {
  const url = parseMedia(raw);
  if (!url) return null;
  return mediaIdOf(url);
}

export function toOrigUrl(raw: string): string | null {
  const url = parseMedia(raw);
  if (!url) return null;
  if (!mediaIdOf(url)) return null;
  url.searchParams.set('name', 'orig');
  return url.toString();
}

export const xDownloader: Downloader = {
  name: 'x',

  canHandle(raw: string): boolean {
    return parseMedia(raw) !== null;
  },

  toFinalUrl(raw: string): string | null {
    return toOrigUrl(raw);
  },

  filename(raw: string): string | null {
    const url = parseMedia(raw);
    if (!url) return null;
    const id = mediaIdOf(url);
    if (!id) return null;
    const format = (url.searchParams.get('format') ?? 'jpg').toLowerCase();
    const ext = EXT_BY_FORMAT[format];
    if (!ext) return null;
    return buildFilename(id, ext);
  },
};

export function collectMediaFromArticle(article: Element): MediaRef[] {
  const refs: MediaRef[] = [];
  const seen = new Set<string>();

  for (const img of article.querySelectorAll('img[src]')) {
    if (img.closest('article') !== article) continue;

    const candidates = [(img as HTMLImageElement).currentSrc, (img as HTMLImageElement).src];
    for (const raw of candidates) {
      if (!raw) continue;
      const id = mediaIdFromUrl(raw);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      refs.push({ id, rawUrl: raw });
      break;
    }
  }

  return refs;
}
