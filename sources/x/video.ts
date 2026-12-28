import { buildFilename, isSafeId } from '../../core/guard.ts';
import type { Downloader } from '../../core/types.ts';

export const VIDEO_EXT_BY_FORMAT: Record<string, string> = {
  mp4: 'mp4',
  webm: 'webm',
};

export const VIDEO_MEDIA_KIND_GIF = 'animated_gif';

const TWIMG_DOMAIN = 'twimg.com';

const VIDEO_PATH_PATTERN =
  /^\/ext_tw_video\/[^/]+\/pu\/vid\/[^/]+\/\d+x\d+\/([^/]+)\.(mp4|webm)$/i;

function isTwimgHost(hostname: string): boolean {
  return hostname === TWIMG_DOMAIN || hostname.endsWith(`.${TWIMG_DOMAIN}`);
}

export function isVideoUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  if (!isTwimgHost(url.hostname)) return false;
  return VIDEO_PATH_PATTERN.test(url.pathname);
}

export function videoIdFromUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (!isTwimgHost(url.hostname)) return null;
  const match = VIDEO_PATH_PATTERN.exec(url.pathname);
  if (!match) return null;
  const id = match[1];
  if (!id || !isSafeId(id)) return null;
  return id;
}

export function matchVideoUrl(raw: string): boolean {
  return videoIdFromUrl(raw) !== null;
}

export const xVideoDownloader: Downloader = {
  name: 'x-video',

  canHandle(raw: string): boolean {
    return isVideoUrl(raw);
  },

  toFinalUrl(raw: string): string | null {
    return raw;
  },

  filename(raw: string): string | null {
    if (!isVideoUrl(raw)) return null;
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return null;
    }
    const segment = url.pathname.slice(url.pathname.lastIndexOf('/') + 1);
    const dot = segment.lastIndexOf('.');
    if (dot <= 0) return null;
    const id = segment.slice(0, dot);
    const ext = segment.slice(dot + 1).toLowerCase();
    if (!VIDEO_EXT_BY_FORMAT[ext]) return null;
    if (!isSafeId(id)) return null;
    return buildFilename(id, ext);
  },
};
