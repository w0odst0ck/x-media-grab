import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';

import { ENABLED_KEY } from '../core/constants.ts';
import type { Msg } from '../core/constants.ts';
import type { MediaRef } from '../core/types.ts';
import { triggerFor } from '../sources/index.ts';

const CHUNK = 20;

interface ClaimVideoPlansResponse {
  plan?: { masterUrl?: unknown; tweetId?: unknown } | null;
}

const HLS_MASTER_ID_RE = /\/(?:amplify_video|ext_tw_video)\/(\d+)\//;

// A resident observer is required: the resource-timing buffer evicts early
// entries once full (a scrolled timeline fills it fast), and cached videos
// stop reissuing requests. The observer stream keeps the newest masters.
let lastMasterUrl: string | null = null;
let observer: PerformanceObserver | null = null;

function startMasterObserver(): void {
  if (observer !== null) return;
  if (typeof PerformanceObserver === 'undefined') return;
  try {
    observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const name = (entry as PerformanceResourceTiming).name;
        if (typeof name !== 'string' || !/\.m3u8/i.test(name)) continue;
        lastMasterUrl = name;
      }
    });
    observer.observe({ type: 'resource', buffered: true });
  } catch {
    observer = null;
  }
}

function findMasterUrl(): string | null {
  if (lastMasterUrl !== null) return lastMasterUrl;
  if (typeof performance === 'undefined' || typeof performance.getEntriesByType !== 'function') {
    return null;
  }
  let withVariantVersion: string | null = null;
  let anyM3u8: string | null = null;

  for (const entry of performance.getEntriesByType('resource')) {
    const name = (entry as PerformanceResourceTiming).name;
    if (typeof name !== 'string') continue;
    if (!/\.m3u8/i.test(name)) continue;
    anyM3u8 = name;
    if (name.includes('variant_version')) withVariantVersion = name;
  }

  return withVariantVersion ?? anyM3u8;
}

function videoIdFromMasterUrl(masterUrl: string): string | null {
  const match = HLS_MASTER_ID_RE.exec(masterUrl);
  const id = match?.[1];
  return id && id.length > 0 ? id : null;
}

async function claimVideoPlans(): Promise<MediaRef[]> {
  const masterUrl = findMasterUrl();
  let response: ClaimVideoPlansResponse | undefined;
  try {
    response = (await browser.runtime.sendMessage({
      type: 'claimVideoPlans',
      masterUrl,
    } as unknown as Msg)) as ClaimVideoPlansResponse | undefined;
  } catch {
    return [];
  }

  const planned = response?.plan;
  if (!planned || typeof planned.masterUrl !== 'string' || planned.masterUrl.length === 0) {
    return [];
  }
  const id = videoIdFromMasterUrl(planned.masterUrl);
  if (!id) return [];
  return [{ id, rawUrl: planned.masterUrl }];
}

async function sendAdd(refs: MediaRef[]): Promise<void> {
  const claimed = await claimVideoPlans();
  if (claimed.length === 0) {
    await sendAll(refs);
    return;
  }
  const seen = new Set(refs.map((r) => r.id));
  const combined = [...refs];
  for (const ref of claimed) {
    if (seen.has(ref.id)) continue;
    seen.add(ref.id);
    combined.push(ref);
  }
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
        onAdd(refs) {
          void sendAdd(refs);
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
