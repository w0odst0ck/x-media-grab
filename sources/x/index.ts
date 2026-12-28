import { buildFilename, isSafeId } from '../../core/guard.ts';
import type { Downloader, MediaRef } from '../../core/types.ts';
import { isVideoUrl, videoIdFromUrl, xVideoDownloader as baseVideoDownloader } from './video.ts';

export { isVideoUrl } from './video.ts';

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

const HLS_PATH_RE = /\.m3u8/i;
const HLS_VIDEO_ID_RE = /\/(?:amplify_video|ext_tw_video)\/(\d+)\//;

function parseHlsUrl(raw: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (!isFallbackHost(url.hostname)) return null;
  if (!HLS_PATH_RE.test(url.pathname)) return null;
  return url;
}

export function isHlsVideoUrl(raw: string): boolean {
  return parseHlsUrl(raw) !== null;
}

export function hlsVideoIdFromUrl(raw: string): string | null {
  const url = parseHlsUrl(raw);
  if (!url) return null;
  const match = HLS_VIDEO_ID_RE.exec(url.pathname);
  const id = match?.[1];
  if (!id || !isSafeId(id)) return null;
  return id;
}

const baseCanHandle = baseVideoDownloader.canHandle.bind(baseVideoDownloader);
const baseToFinalUrl = baseVideoDownloader.toFinalUrl.bind(baseVideoDownloader);
const baseFilename = baseVideoDownloader.filename.bind(baseVideoDownloader);

baseVideoDownloader.canHandle = (raw: string): boolean => {
  return baseCanHandle(raw) || parseHlsUrl(raw) !== null;
};

baseVideoDownloader.toFinalUrl = (raw: string): string | null => {
  const direct = baseToFinalUrl(raw);
  if (direct) return direct;
  return parseHlsUrl(raw) ? raw : null;
};

baseVideoDownloader.filename = (raw: string): string | null => {
  const direct = baseFilename(raw);
  if (direct) return direct;
  const id = hlsVideoIdFromUrl(raw);
  if (!id) return null;
  return buildFilename(id, 'mp4');
};

export const xVideoDownloader: Downloader = baseVideoDownloader;

export function collectMediaFromArticle(article: Element): MediaRef[] {
  const refs: MediaRef[] = [];
  const seenImages = new Set<string>();
  const seenVideos = new Set<string>();

  const attr = (el: Element, name: string): string | null => {
    if (typeof el.getAttribute === 'function') {
      const value = el.getAttribute(name);
      if (value !== null) return value;
    }
    const value = (el as unknown as Record<string, unknown>)[name];
    return typeof value === 'string' ? value : null;
  };

  for (const img of article.querySelectorAll('img[src]')) {
    if (img.closest('article') !== article) continue;

    const candidates = [
      (img as HTMLImageElement).currentSrc,
      (img as HTMLImageElement).src,
      attr(img, 'src'),
    ];
    for (const raw of candidates) {
      if (!raw) continue;
      const id = mediaIdFromUrl(raw);
      if (!id || seenImages.has(id)) continue;
      seenImages.add(id);
      refs.push({ id, rawUrl: raw });
      break;
    }
  }

  // Video ids must come from the strict /ext_tw_video/ path shape so the
  // accepted urls and the extracted ids always agree.
  const videoIdOf = (raw: string): string | null => videoIdFromUrl(raw);

  for (const video of article.querySelectorAll('video')) {
    if (video.closest('article') !== article) continue;
    if (looksLikeGifVideo(video)) continue;

    const candidates: string[] = [];
    const src = attr(video, 'src');
    if (src) candidates.push(src);
    if (typeof video.querySelectorAll === 'function') {
      for (const source of video.querySelectorAll('source[src]')) {
        const sourceSrc = attr(source, 'src');
        if (sourceSrc) candidates.push(sourceSrc);
      }
    }

    for (const raw of candidates) {
      let parsed: URL;
      try {
        parsed = new URL(raw);
      } catch {
        continue;
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      if (!isVideoUrl(raw)) continue;
      const id = videoIdOf(raw);
      if (!id || seenVideos.has(id)) continue;
      seenVideos.add(id);
      refs.push({ id, rawUrl: raw });
      break;
    }
  }

  return refs;
}

export function looksLikeGifVideo(video: Element): boolean {
  const hasAttr = (name: string): boolean => {
    if (typeof video.hasAttribute === 'function' && video.hasAttribute(name)) return true;
    if (typeof video.getAttribute === 'function' && video.getAttribute(name) !== null) return true;
    return false;
  };
  if (!hasAttr('loop')) return false;
  if (hasAttr('muted')) return true;
  return (video as HTMLVideoElement).muted === true;
}
