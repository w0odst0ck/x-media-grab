import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';

import { ENABLED_KEY } from '../core/constants.ts';
import type { Msg } from '../core/constants.ts';
import type { MediaRef } from '../core/types.ts';
import { triggerFor } from '../sources/index.ts';

const CHUNK = 20;

const VIDEO_ID_RE = /\/(?:amplify_video|ext_tw_video|amplify_video_thumb|ext_tw_video_thumb)\/(\d+)\//;

// Keep masters keyed by the video media id in the URL. A single global "last
// master" would attach an unrelated video to every like (an image post would
// pull in whatever video last autoplayed on the timeline).
const masters = new Map<string, string>();
let observer: PerformanceObserver | null = null;

function videoIdFromUrl(raw: string): string | null {
  const match = VIDEO_ID_RE.exec(raw);
  const id = match?.[1];
  return id && id.length > 0 ? id : null;
}

function isMasterPlaylistUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    const parts = url.pathname.split('/').filter(Boolean);
    // Master: /amplify_video/<id>/pl/<file>.m3u8 (or ext_tw_video/<id>/pl/<file>).
    // Variant/audio playlists have an extra path segment (avc1/..., mp4a/...).
    return (
      parts.length === 4 &&
      (parts[0] === 'amplify_video' || parts[0] === 'ext_tw_video') &&
      parts[2] === 'pl' &&
      /\.m3u8$/i.test(parts[3] ?? '')
    );
  } catch {
    return false;
  }
}

function rememberMaster(name: string): void {
  if (!isMasterPlaylistUrl(name)) return;
  const id = videoIdFromUrl(name);
  if (id) masters.set(id, name);
}

function startMasterObserver(): void {
  if (observer !== null) return;
  if (typeof PerformanceObserver === 'undefined') return;
  try {
    observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const name = (entry as PerformanceResourceTiming).name;
        if (typeof name !== 'string' || !/\.m3u8/i.test(name)) continue;
        rememberMaster(name);
      }
    });
    observer.observe({ type: 'resource', buffered: true });
  } catch {
    observer = null;
  }
  if (typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function') {
    for (const entry of performance.getEntriesByType('resource')) {
      const name = (entry as PerformanceResourceTiming).name;
      if (typeof name === 'string' && /\.m3u8/i.test(name)) rememberMaster(name);
    }
  }
}

function videoIdsInArticle(article: Element | null): string[] {
  const ids: string[] = [];
  if (!article) return ids;
  const add = (raw: string): void => {
    const id = videoIdFromUrl(raw);
    if (id && !ids.includes(id)) ids.push(id);
  };

  // Video elements first (main tweet content precedes quoted tweets in DOM
  // order), then thumbnails. Ordered list keeps the choice deterministic.
  for (const video of article.querySelectorAll('video')) {
    add((video as HTMLVideoElement).src || video.getAttribute('src') || '');
    for (const source of video.querySelectorAll('source[src]')) {
      add(source.getAttribute('src') || '');
    }
    add((video as HTMLVideoElement).poster || video.getAttribute('poster') || '');
  }

  for (const img of article.querySelectorAll('img')) {
    add(
      (img as HTMLImageElement).currentSrc ||
        (img as HTMLImageElement).src ||
        img.getAttribute('src') ||
        '',
    );
  }

  return ids;
}

function masterForArticle(article: Element | null): MediaRef | null {
  for (const id of videoIdsInArticle(article)) {
    const masterUrl = masters.get(id);
    if (masterUrl) {
      return { id, rawUrl: masterUrl };
    }
  }
  return null;
}

async function sendAdd(refs: MediaRef[], article: Element | null): Promise<void> {
  const combined = [...refs];
  const video = masterForArticle(article);
  if (video && !combined.some((r) => r.id === video.id)) {
    combined.push(video);
  }
  if (combined.length === 0) return;
  await sendAll(combined);
}

async function sendAll(refs: MediaRef[]): Promise<void> {
  for (let i = 0; i < refs.length; i += CHUNK) {
    const slice = refs.slice(i, i + CHUNK);
    try {
      await browser.runtime.sendMessage({ type: 'enqueue', refs: slice } satisfies Msg);
    } catch {
      // Background asleep or restarting; the like is simply not captured.
    }
  }
}

export default defineContentScript({
  matches: ['https://x.com/*', 'https://twitter.com/*'],
  runAt: 'document_idle',

  async main() {
    const trigger = triggerFor('x');
    if (!trigger) return;

    // Track video masters regardless of the enabled toggle: likes can arrive
    // right after enabling, and the observer must already have the master URL.
    startMasterObserver();

    let stopObserver: (() => void) | null = null;

    function start() {
      if (stopObserver) return;
      stopObserver = trigger!.observe({
        onAdd(refs, article) {
          void sendAdd(refs, article);
        },
        onRemove(ids) {
          void browser.runtime
            .sendMessage({ type: 'remove', ids } satisfies Msg)
            .catch(() => undefined);
        },
      });
    }

    function stop() {
      stopObserver?.();
      stopObserver = null;
    }

    let enabled = false;
    let sawToggle = false;

    browser.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes[ENABLED_KEY]) return;
      sawToggle = true;
      apply(changes[ENABLED_KEY].newValue === true);
    });

    function apply(next: boolean) {
      if (next === enabled) return;
      enabled = next;
      if (enabled) start();
      else stop();
    }

    let initial = false;
    try {
      const got = await browser.storage.local.get(ENABLED_KEY);
      initial = got[ENABLED_KEY] === true;
    } catch {
      initial = false;
    }

    if (!sawToggle) apply(initial);
  },
});
