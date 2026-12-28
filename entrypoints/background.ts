import { defineBackground } from 'wxt/utils/define-background';
import { browser } from 'wxt/browser';

import { jitterDelay } from '../core/backoff.ts';
import {
  ALARM_DELAY,
  ALARM_TICK,
  JITTER_MAX_MS,
  JITTER_MIN_MS,
  MAX_FAILURE_STREAK,
  MAX_SEEN_SIZE,
  FAILED_TTL_MS,
  RECENT_LIMIT,
  SWEEP_RETRY_MS,
  TICK_MINUTES,
  type Msg,
} from '../core/constants.ts';
import { toDisplayList } from '../core/downloads.ts';
import { classifyFailure } from '../core/failure.ts';
import { normalizeDir } from '../core/settings.ts';
import { mergeToParts, parseSegments, pickAudioUri, pickBestVariant, resolveUrl } from '../sources/hls-merge.ts';
import {
  clearAttempt,
  dequeue,
  enqueue,
  fail,
  markAttempt,
  nextReady,
  pause,
  pruneFailed,
  recordError,
  succeed,
  trimSeen,
} from '../core/queue.ts';
import type { QueueState } from '../core/types.ts';
import { isEnabled, loadSettings, loadState, saveSettings, saveState, setEnabled } from '../lib/storage.ts';
import { downloaderFor } from '../sources/index.ts';

const objectUrls = new Map<number, string>();

async function fetchText(url: string): Promise<string> {
  const response = await fetch(url, { credentials: 'omit' });
  if (!response.ok) throw new Error(`HLS fetch failed: ${response.status}`);
  return await response.text();
}

async function fetchBytes(url: string): Promise<ArrayBuffer> {
  const response = await fetch(url, { credentials: 'omit' });
  if (!response.ok) throw new Error(`HLS fetch failed: ${response.status}`);
  return await response.arrayBuffer();
}

async function mergePlaylist(playlistUrl: string, playlistText: string): Promise<Uint8Array> {
  const variant = pickBestVariant(playlistText);
  const variantUrl = variant ? resolveUrl(playlistUrl, variant) : playlistUrl;
  const variantText = variant ? await fetchText(variantUrl) : playlistText;
  const { mapUri, segments } = parseSegments(variantText);
  const uris = mapUri ? [mapUri, ...segments] : segments;
  if (uris.length === 0) throw new Error('HLS playlist has no segments');

  // Parallel fetch in chunks keeps playlist order (mergeToParts concatenates
  // in array order) while avoiding an unbounded request storm.
  const CHUNK = 8;
  const buffers: ArrayBuffer[] = [];
  for (let i = 0; i < uris.length; i += CHUNK) {
    const slice = uris.slice(i, i + CHUNK);
    const fetched = await Promise.all(
      slice.map(async (uri) => fetchBytes(resolveUrl(variantUrl, uri))),
    );
    buffers.push(...fetched);
  }
  return mergeToParts(buffers);
}

interface HlsParts {
  video: Uint8Array;
  audio: Uint8Array | null;
}

async function fetchHlsParts(masterUrl: string): Promise<HlsParts> {
  const masterText = await fetchText(masterUrl);
  const video = await mergePlaylist(masterUrl, masterText);
  const audioUri = pickAudioUri(masterText);
  if (!audioUri) return { video, audio: null };

  const audioUrl = resolveUrl(masterUrl, audioUri);
  const audioText = await fetchText(audioUrl);
  const audio = await mergePlaylist(audioUrl, audioText);
  return { video, audio };
}

async function startBlobDownload(bytes: Uint8Array, filename: string): Promise<number> {
  const copy = new Uint8Array(bytes);
  const url = URL.createObjectURL(new Blob([copy], { type: 'video/mp4' }));
  try {
    const downloadId = await browser.downloads.download({
      url,
      filename,
      conflictAction: 'uniquify',
      saveAs: false,
    });
    objectUrls.set(downloadId, url);
    return downloadId;
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

function isHlsItemSource(source: string, downloaderName: string, url: string): boolean {
  if (!url.toLowerCase().includes('.m3u8')) return false;
  return source === 'x' || downloaderName === 'x-video';
}

let chain: Promise<unknown> = Promise.resolve();

function serialize<T>(task: () => Promise<T>): Promise<T> {
  const run = chain.catch(() => undefined).then(task);
  chain = run.catch(() => undefined);
  return run;
}

const CHECK_BADGE_MS = 1500;
let checkTimer: ReturnType<typeof setTimeout> | null = null;

async function renderBadge(state: QueueState): Promise<void> {
  // While the check mark is showing, leave it in place so later renders do not
  // cut the feedback short.
  if (checkTimer !== null) return;

  const text = state.paused ? '!' : state.items.length > 0 ? String(state.items.length) : '';
  try {
    await browser.action.setBadgeText({ text });
    await browser.action.setBadgeBackgroundColor({ color: state.paused ? '#d93025' : '#1d9bf0' });
  } catch {
    // Badge is cosmetic.
  }
}

async function flashCheck(): Promise<void> {
  if (checkTimer !== null) clearTimeout(checkTimer);
  try {
    await browser.action.setBadgeText({ text: '✓' });
  } catch {
    return;
  }

  // The check mark is best effort. MV3 may stop this worker before the timer
  // fires, which leaves the badge showing the check mark. The every-minute
  // tick rewrites the badge from queue state, so a stale mark clears on its
  // own within a minute. A brief badge is preferable to a notification.
  checkTimer = setTimeout(() => {
    checkTimer = null;
    void (async () => {
      const state = await loadState();
      if (state) await renderBadge(state);
    })();
  }, CHECK_BADGE_MS);
}

async function notifyPaused(message: string): Promise<void> {
  try {
    await browser.notifications.create({
      type: 'basic',
      iconUrl: browser.runtime.getURL('/icon/128.png'),
      title: 'X Media Grab paused',
      message,
    });
  } catch {
    // Notifications may be blocked; the badge still signals the pause.
  }
}

async function scheduleDelay(when: number): Promise<void> {
  try {
    await browser.alarms.create(ALARM_DELAY, { when });
  } catch {
    // The tick alarm re-arms the next attempt.
  }
}

async function ensureTickAlarm(): Promise<void> {
  try {
    const existing = await browser.alarms.get(ALARM_TICK);
    if (!existing) {
      await browser.alarms.create(ALARM_TICK, { periodInMinutes: TICK_MINUTES });
    }
  } catch {
    // Alarms unavailable.
  }
}

async function scheduleNext(): Promise<void> {
  await scheduleDelay(Date.now() + jitterDelay(JITTER_MIN_MS, JITTER_MAX_MS));
}

async function scheduleRetry(): Promise<void> {
  await scheduleDelay(Date.now() + SWEEP_RETRY_MS);
}

interface Resolved {
  itemId: string;
  state: 'in_progress' | 'complete' | 'interrupted' | 'missing';
  downloadId: number;
}

async function resolveDownloads(state: QueueState): Promise<Resolved[]> {
  const resolved: Resolved[] = [];

  for (const item of state.items) {
    if (item.lastDownloadId === null) continue;

    try {
      const [record] = await browser.downloads.search({ id: item.lastDownloadId });
      if (!record) {
        resolved.push({ itemId: item.id, state: 'missing', downloadId: item.lastDownloadId });
        continue;
      }

      const downloadState: Resolved['state'] =
        record.state === 'complete'
          ? 'complete'
          : record.state === 'in_progress'
            ? 'in_progress'
            : 'interrupted';
      resolved.push({ itemId: item.id, state: downloadState, downloadId: item.lastDownloadId });
    } catch {
      // A later sweep retries the lookup for this item.
    }
  }

  return resolved;
}

async function applyFailure(itemId: string, reason: string): Promise<void> {
  const state = await loadState();
  if (!state) {
    await scheduleRetry();
    return;
  }

  const failure = classifyFailure(reason);
  const next = recordError(fail(state, itemId, MAX_FAILURE_STREAK), failure.message, failure.kind);
  if (!(await saveState(next))) {
    await scheduleRetry();
    return;
  }

  await renderBadge(next);

  if (next.paused) {
    await notifyPaused(`${MAX_FAILURE_STREAK} consecutive failures. Last: ${failure.message}`);
    return;
  }

  await scheduleNext();
}

async function reconcile(): Promise<{ running: boolean; settled: boolean }> {
  const loaded = await loadState();
  if (!loaded) return { running: false, settled: false };

  const state = pruneFailed(loaded, FAILED_TTL_MS);

  const resolved = await resolveDownloads(state);
  const byId = new Map(resolved.map((r) => [r.itemId, r]));
  let next = state;
  let changed = false;
  let completed = false;
  let running = false;
  let settled = false;

  for (const item of state.items) {
    const record = byId.get(item.id);
    if (!record) continue;

    if (record.state === 'in_progress') {
      running = true;
      continue;
    }

    if (record.state === 'complete') {
      const applied = succeed(next, item.id);
      if (applied === next) continue;
      next = trimSeen(applied, MAX_SEEN_SIZE);
      completed = true;
      settled = true;
    } else if (record.state === 'missing') {
      next = clearAttempt(next, item.id);
      settled = true;
    } else {
      const failure = classifyFailure('download interrupted');
      next = recordError(
        fail(next, item.id, MAX_FAILURE_STREAK),
        failure.message,
        failure.kind,
      );
      settled = true;
    }
    changed = true;
  }

  if (changed && (await saveState(next))) {
    await renderBadge(next);
    if (completed) await flashCheck();
    if (next.paused) {
      await notifyPaused(`${MAX_FAILURE_STREAK} consecutive failures. Downloads stopped.`);
    }
  }

  return { running, settled };
}

async function downloadOne(): Promise<void> {
  if (!(await isEnabled())) return;

  const { running } = await reconcile();
  if (running) return;

  const state = await loadState();
  if (!state) {
    await scheduleRetry();
    return;
  }
  if (state.paused || state.items.length === 0) {
    await renderBadge(state);
    return;
  }

  const item = nextReady(state);
  if (!item) {
    const nextAt = state.items.reduce((min, queued) => Math.min(min, queued.nextAttemptAt), Infinity);
    if (Number.isFinite(nextAt)) await scheduleDelay(Math.max(Date.now(), nextAt));
    return;
  }

  let dl = downloaderFor(item.source);
  if (!dl) {
    await applyFailure(item.id, `unknown source: ${item.source}`);
    return;
  }

  // Mixed x items: when the combined downloader canHandle rejects this url,
  // retry through the dedicated video downloader before failing.
  if (!dl.canHandle(item.url)) {
    const videoDl = downloaderFor('x-video');
    if (videoDl && videoDl.canHandle(item.url)) {
      dl = videoDl;
    }
  }

  let finalUrl: string | null = null;
  try {
    finalUrl = dl.toFinalUrl(item.url);
    if (!finalUrl || !dl.canHandle(finalUrl)) {
      await applyFailure(item.id, 'url rejected by guard');
      return;
    }
  } catch (error) {
    await applyFailure(item.id, error instanceof Error ? error.message : 'url normalization failed');
    return;
  }

  const settings = await loadSettings();

  let downloadId: number;
  if (
    item.filename.toLowerCase().endsWith('.mp4') &&
    isHlsItemSource(item.source, dl.name, finalUrl)
  ) {
    let parts: HlsParts;
    try {
      parts = await fetchHlsParts(finalUrl);
    } catch (error) {
      await applyFailure(
        item.id,
        error instanceof Error ? error.message : 'video fetch failed',
      );
      return;
    }

    let videoDownloadId: number | null = null;
    try {
      if (parts.audio) {
        const base = item.filename.replace(/\.mp4$/i, '');
        videoDownloadId = await startBlobDownload(
          parts.video,
          `${settings.downloadDir}${base}_video.mp4`,
        );
        downloadId = await startBlobDownload(
          parts.audio,
          `${settings.downloadDir}${base}_audio.mp4`,
        );
      } else {
        downloadId = await startBlobDownload(
          parts.video,
          `${settings.downloadDir}${item.filename}`,
        );
      }
    } catch (error) {
      if (videoDownloadId !== null) {
        // The video file already started; keep it recorded so reconcile can
        // clean it up instead of leaking an unmanaged download.
        await saveState(markAttempt(state, item.id, videoDownloadId));
      }
      await applyFailure(item.id, error instanceof Error ? error.message : 'download failed');
      return;
    }
    if (videoDownloadId !== null) {
      // Track both track files: record the video id first so the item maps to
      // the slower of the two downloads during reconcile.
      await saveState(markAttempt(state, item.id, videoDownloadId));
    }
  } else {
    try {
      downloadId = await browser.downloads.download({
        url: finalUrl,
        filename: `${settings.downloadDir}${item.filename}`,
        conflictAction: 'uniquify',
        saveAs: false,
      });
    } catch (error) {
      await applyFailure(item.id, error instanceof Error ? error.message : 'download failed');
      return;
    }
  }

  let saved = await saveState(markAttempt(state, item.id, downloadId));
  for (let retry = 0; !saved && retry < 3; retry++) {
    await new Promise((resolve) => setTimeout(resolve, 150 * (retry + 1)));
    const fresh = await loadState();
    if (!fresh) continue;
    saved = await saveState(markAttempt(fresh, item.id, downloadId));
  }

  if (!saved) {
    // Without the download id the finished download cannot be matched back to
    // this item, so abandon the attempt instead of downloading it twice later.
    await applyFailure(item.id, 'could not record the download');
    return;
  }

  await confirmStarted(item.id, downloadId);
}

async function confirmStarted(itemId: string, downloadId: number): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const [record] = await browser.downloads.search({ id: downloadId });
      if (record) {
        if (record.state === 'in_progress') return;
        await reconcile();
        return;
      }
    } catch {
      // Fall through to the backoff below.
    }
    await new Promise((resolve) => setTimeout(resolve, 200 * (attempt + 1)));
  }
  await applyFailure(itemId, 'download did not start');
}

async function enqueueRefs(
  refs: { id: string; rawUrl: string }[],
): Promise<{ queued: number; rejected: number } | null> {
  const dl = downloaderFor('x');
  if (!dl) return null;

  const state = await loadState();
  if (!state) return null;

  const next = enqueue(state, refs, 'x', dl);
  if (!(await saveState(next))) return null;

  await renderBadge(next);
  return { queued: next.items.length, rejected: next.rejected };
}

async function respond(sendResponse: (value: unknown) => void, value: unknown): Promise<void> {
  try {
    sendResponse(value);
  } catch {
    // The popup closed before the reply was delivered.
  }
}

export default defineBackground(() => {
  browser.runtime.onInstalled.addListener(() => {
    void ensureTickAlarm();
  });

  browser.runtime.onStartup.addListener(() => {
    void ensureTickAlarm();
  });

  browser.alarms.onAlarm.addListener((alarm) => {
    void serialize(async () => {
      await ensureTickAlarm();

      if (alarm.name === ALARM_DELAY) {
        await downloadOne();
        return;
      }

      if (alarm.name === ALARM_TICK) {
        await downloadOne();

        const state = await loadState();
        if (!state) return;
        await renderBadge(state);

        if (state.paused || state.items.length === 0) return;
        const { running } = await reconcile();
        if (running) return;
        await scheduleNext();
      }
    });
  });

  browser.downloads.onChanged.addListener((delta) => {
    const current = delta.state?.current;
    if (current !== 'complete' && current !== 'interrupted') return;

    const objectUrl = objectUrls.get(delta.id);
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
      objectUrls.delete(delta.id);
    }

    void serialize(async () => {
      const state = await loadState();
      if (!state) return;
      if (!state.items.some((item) => item.lastDownloadId === delta.id)) return;
      await reconcile();
    });
  });

  browser.runtime.onMessage.addListener((message: Msg, _sender, sendResponse) => {
    void serialize(async () => {
      try {
        if ((message as { type?: unknown }).type === 'claimVideoPlans') {
          const masterUrl = (message as { masterUrl?: unknown }).masterUrl;
          const valid = typeof masterUrl === 'string' && masterUrl.length > 0 ? masterUrl : null;
          await respond(sendResponse, { plan: valid ? { masterUrl: valid } : null });
          return;
        }

        if (message.type === 'enqueue') {
          if (!(await isEnabled())) {
            await respond(sendResponse, { ok: false, reason: 'disabled' });
            return;
          }
          const refs = message.refs.filter(
            (r) => typeof r?.id === 'string' && typeof r?.rawUrl === 'string',
          );
          const result = await enqueueRefs(refs);
          await respond(
            sendResponse,
            result === null
              ? { ok: false, reason: 'storage write failed' }
              : { ok: true, queued: result.queued, rejected: result.rejected },
          );
          return;
        }

        if (message.type === 'remove') {
          const state = await loadState();
          if (!state) {
            await respond(sendResponse, { ok: false, reason: 'storage read failed' });
            return;
          }
          const next = dequeue(state, message.ids);
          const saved = await saveState(next);
          if (saved) await renderBadge(next);
          await respond(
            sendResponse,
            saved
              ? { ok: true, queued: next.items.length }
              : { ok: false, reason: 'storage write failed' },
          );
          return;
        }

        if (message.type === 'state') {
          const state = await loadState();
          if (!state) {
            await respond(sendResponse, { ok: false, reason: 'storage read failed' });
            return;
          }
          await respond(sendResponse, {
            ok: true,
            state,
            enabled: await isEnabled(),
            settings: await loadSettings(),
          });
          return;
        }

        if (message.type === 'setDir') {
          const dir = normalizeDir(message.dir);
          if (dir === null) {
            await respond(sendResponse, { ok: false, reason: 'invalid directory' });
            return;
          }
          const saved = await saveSettings({ downloadDir: dir });
          await respond(
            sendResponse,
            saved ? { ok: true } : { ok: false, reason: 'storage write failed' },
          );
          return;
        }

        if (message.type === 'clearQueue') {
          const state = await loadState();
          if (!state) {
            await respond(sendResponse, { ok: false, reason: 'storage read failed' });
            return;
          }
          const next = { ...state, items: [] };
          if (!(await saveState(next))) {
            await respond(sendResponse, { ok: false, reason: 'storage write failed' });
            return;
          }
          await renderBadge(next);
          await respond(sendResponse, { ok: true });
          return;
        }

        if (message.type === 'setEnabled') {
          const saved = await setEnabled(message.enabled);
          const state = await loadState();
          if (state) await renderBadge(state);
          await respond(
            sendResponse,
            saved ? { ok: true } : { ok: false, reason: 'storage write failed' },
          );
          return;
        }

        if (message.type === 'resume') {
          const state = await loadState();
          if (!state) {
            await respond(sendResponse, { ok: false, reason: 'storage read failed' });
            return;
          }
          const next = pause(state, false);
          const saved = await saveState(next);
          await respond(
            sendResponse,
            saved ? { ok: true } : { ok: false, reason: 'storage write failed' },
          );
          if (!saved) return;
          await renderBadge(next);
          if (next.items.length > 0) await scheduleDelay(Date.now());
          return;
        }

        if (message.type === 'drainNow') {
          const state = await loadState();
          if (!state) {
            await respond(sendResponse, { ok: false, reason: 'storage read failed' });
            return;
          }
          if (!state.paused && state.items.length > 0) await scheduleDelay(Date.now());
          await respond(sendResponse, { ok: true });
          return;
        }

        if (message.type === 'recent') {
          try {
            const settings = await loadSettings();
            const records = await browser.downloads.search({
              limit: 100,
              orderBy: ['-endTime'],
            });
            await respond(sendResponse, {
              ok: true,
              items: toDisplayList(records, settings.downloadDir, RECENT_LIMIT),
            });
          } catch (error) {
            await respond(sendResponse, {
              ok: false,
              reason: error instanceof Error ? error.message : 'downloads search failed',
            });
          }
          return;
        }

        await respond(sendResponse, { ok: false, reason: 'unknown' });
      } catch (error) {
        await respond(sendResponse, {
          ok: false,
          reason: error instanceof Error ? error.message : 'handler error',
        });
      }
    });
    return true;
  });
});
