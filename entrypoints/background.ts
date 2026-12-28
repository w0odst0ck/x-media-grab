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
import { mediaSubdir } from '../core/media-kind.ts';
import { normalizeDir } from '../core/settings.ts';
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


let offscreenCreating: Promise<void> | null = null;
let blobChannel: BroadcastChannel | null = null;

async function ensureOffscreenDocument(): Promise<void> {
  if (await chrome.offscreen.hasDocument()) return;
  if (offscreenCreating) {
    await offscreenCreating;
    return;
  }
  offscreenCreating = chrome.offscreen
    .createDocument({
      url: 'offscreen.html',
      reasons: ['BLOBS'] as chrome.offscreen.Reason[],
      justification: 'Fetch and merge HLS video downloads',
    })
    .then(() => undefined)
    .catch((error) => {
      if (!String(error).includes('single offscreen document')) throw error;
    })
    .finally(() => {
      offscreenCreating = null;
    });
  await offscreenCreating;
}

interface OffscreenFile {
  url: string;
  filename: string;
}

async function requestOffscreenHls(masterUrl: string, filename: string): Promise<OffscreenFile[]> {
  await ensureOffscreenDocument();
  if (blobChannel === null) blobChannel = new BroadcastChannel('xmg-blob-download');
  const channel = blobChannel;
  const requestId = crypto.randomUUID();
  return await new Promise<OffscreenFile[]>((resolve, reject) => {
    const keepalive = setInterval(() => {
      void chrome.runtime.getPlatformInfo();
    }, 20_000);
    const cleanup = (): void => {
      clearInterval(keepalive);
      clearTimeout(timer);
      channel.removeEventListener('message', listener);
    };
    const listener = (event: MessageEvent): void => {
      const data = event.data as { type?: unknown; requestId?: unknown; files?: unknown; error?: unknown };
      if (!data || data.type !== 'hlsResult' || data.requestId !== requestId) return;
      cleanup();
      const files = Array.isArray(data.files) ? (data.files as OffscreenFile[]) : [];
      if (files.length > 0 && files.every((f) => typeof f?.url === 'string' && typeof f?.filename === 'string')) {
        resolve(files);
      } else {
        reject(new Error(typeof data.error === 'string' ? data.error : 'video download failed'));
      }
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('video download timed out'));
    }, 300_000);
    channel.addEventListener('message', listener);
    channel.postMessage({ type: 'hlsDownload', requestId, masterUrl, filename });
  });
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

function trackedDownloadIds(item: QueueState['items'][number]): number[] {
  const ids: number[] = [];
  if (typeof item.lastDownloadId === 'number') ids.push(item.lastDownloadId);
  for (const id of item.extraDownloadIds ?? []) {
    if (typeof id === 'number' && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

async function resolveDownloads(state: QueueState): Promise<Resolved[]> {
  const resolved: Resolved[] = [];

  for (const item of state.items) {
    const ids = trackedDownloadIds(item);
    if (ids.length === 0) continue;

    let anyMissing = false;
    let anyInterrupted = false;
    let anyInProgress = false;
    let settled = true;
    try {
      for (const id of ids) {
        const [record] = await browser.downloads.search({ id });
        if (!record) {
          anyMissing = true;
          break;
        }
        if (record.state === 'complete') continue;
        settled = false;
        if (record.state === 'in_progress') anyInProgress = true;
        else anyInterrupted = true;
      }
    } catch {
      // A later sweep retries the lookup for this item.
      continue;
    }

    if (anyMissing) {
      resolved.push({ itemId: item.id, state: 'missing', downloadId: ids[0]! });
    } else if (settled) {
      resolved.push({ itemId: item.id, state: 'complete', downloadId: ids[0]! });
    } else if (anyInterrupted) {
      resolved.push({ itemId: item.id, state: 'interrupted', downloadId: ids[0]! });
    } else if (anyInProgress) {
      resolved.push({ itemId: item.id, state: 'in_progress', downloadId: ids[0]! });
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
  let extraDownloadIds: number[] = [];
  if (
    item.filename.toLowerCase().endsWith('.mp4') &&
    isHlsItemSource(item.source, dl.name, finalUrl)
  ) {
    const startedIds: number[] = [];
    try {
      const filename = `${mediaSubdir(settings.downloadDir, item.filename)}${item.filename}`;
      const files = await requestOffscreenHls(finalUrl, filename);
      for (const file of files) {
        startedIds.push(
          await browser.downloads.download({
            url: file.url,
            filename: file.filename,
            conflictAction: 'uniquify',
            saveAs: false,
          }),
        );
      }
      downloadId = startedIds[startedIds.length - 1] ?? 0;
      if (!downloadId) throw new Error('video download failed');
      extraDownloadIds = startedIds.slice(0, -1);
    } catch (error) {
      if (startedIds.length > 0) {
        await saveState(
          markAttempt(
            state,
            item.id,
            startedIds[startedIds.length - 1]!,
            startedIds.slice(0, -1),
          ),
        );
      }
      await applyFailure(item.id, error instanceof Error ? error.message : 'video fetch failed');
      return;
    }
  } else {
    try {
      downloadId = await browser.downloads.download({
        url: finalUrl,
        filename: `${mediaSubdir(settings.downloadDir, item.filename)}${item.filename}`,
        conflictAction: 'uniquify',
        saveAs: false,
      });
    } catch (error) {
      await applyFailure(item.id, error instanceof Error ? error.message : 'download failed');
      return;
    }
  }

  let saved = await saveState(
    markAttempt(state, item.id, downloadId, extraDownloadIds.length > 0 ? extraDownloadIds : undefined),
  );
  for (let retry = 0; !saved && retry < 3; retry++) {
    await new Promise((resolve) => setTimeout(resolve, 150 * (retry + 1)));
    const fresh = await loadState();
    if (!fresh) continue;
    saved = await saveState(
      markAttempt(
        fresh,
        item.id,
        downloadId,
        extraDownloadIds.length > 0 ? extraDownloadIds : undefined,
      ),
    );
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

    void serialize(async () => {
      const state = await loadState();
      if (!state) return;
      if (
        !state.items.some(
          (item) =>
            item.lastDownloadId === delta.id ||
            (item.extraDownloadIds ?? []).includes(delta.id),
        )
      ) {
        return;
      }
      await reconcile();
    });
  });

  browser.runtime.onMessage.addListener((message: Msg, _sender, sendResponse) => {
    void serialize(async () => {
      try {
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
