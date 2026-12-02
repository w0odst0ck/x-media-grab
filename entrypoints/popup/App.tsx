import { useCallback, useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import type { QueueState } from '../../core/types.ts';
import type { Msg } from '../../core/constants.ts';
import { MAX_QUEUE_SIZE } from '../../core/constants.ts';
import { formatAgo, formatBytes, type DownloadRecord } from '../../core/downloads.ts';
import './style.css';

interface Reply {
  ok: boolean;
  reason?: string;
  state?: QueueState;
  enabled?: boolean;
  items?: DownloadRecord[];
}

async function call(message: Msg): Promise<Reply> {
  try {
    const reply = (await browser.runtime.sendMessage(message)) as Reply | undefined;
    return reply ?? { ok: false, reason: 'no response' };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : 'send failed' };
  }
}

export default function Popup() {
  const [state, setState] = useState<QueueState | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [recentOpen, setRecentOpen] = useState(false);
  const [recentItems, setRecentItems] = useState<DownloadRecord[]>([]);
  const [recentLoading, setRecentLoading] = useState(false);
  const [recentError, setRecentError] = useState<string | null>(null);

  const load = useCallback(async (): Promise<string | null> => {
    const reply = await call({ type: 'state' });
    if (reply.ok && reply.state) {
      setState(reply.state);
      setEnabled(reply.enabled === true);
      return null;
    }
    return reply.reason ?? 'background unreachable';
  }, []);

  useEffect(() => {
    void (async () => {
      setError(await load());
    })();
    const timer = setInterval(() => {
      void (async () => {
        setError(await load());
      })();
    }, 3000);
    return () => clearInterval(timer);
  }, [load]);

  useEffect(() => {
    if (state && state.items.length === 0) setConfirmingClear(false);
  }, [state]);

  const run = async (message: Msg) => {
    const reply = await call(message);
    if (!reply.ok) {
      await load();
      setError(reply.reason ?? 'action failed');
      return;
    }
    setError(await load());
  };

  const toggleRecent = async () => {
    if (recentOpen) {
      setRecentOpen(false);
      return;
    }

    setRecentOpen(true);
    setRecentLoading(true);
    setRecentError(null);
    const reply = await call({ type: 'recent' });
    if (reply.ok && Array.isArray(reply.items)) {
      setRecentItems(reply.items);
    } else {
      setRecentItems([]);
      setRecentError(reply.reason ?? 'Could not load recent downloads.');
    }
    setRecentLoading(false);
  };

  if (!state) {
    return (
      <div className="popup">
        <header>
          <strong>X Media Grab</strong>
        </header>
        <p className="error">{error ?? 'Loading…'}</p>
      </div>
    );
  }

  const newUser = state.items.length === 0 && state.seen.length === 0;
  const queued = state.items.length;

  return (
    <div className="popup">
      <header>
        <strong>X Media Grab</strong>
        <button
          className={enabled ? 'on' : 'off'}
          onClick={() => void run({ type: 'setEnabled', enabled: !enabled })}
        >
          {enabled ? 'On' : 'Off'}
        </button>
      </header>

      <dl>
        <div>
          <dt>Queued</dt>
          <dd>
            {queued}
            {queued > 0 && (
              <button className="link clear" onClick={() => setConfirmingClear(true)}>
                Clear
              </button>
            )}
          </dd>
        </div>
        <div>
          <dt>Saved</dt>
          <dd>{state.seen.length}</dd>
        </div>
        {state.failed.length > 0 && (
          <div>
            <dt>Failed</dt>
            <dd>{state.failed.length}</dd>
          </div>
        )}
      </dl>

      <div className="recent">
        <button
          className="link recent-toggle"
          aria-expanded={recentOpen}
          onClick={() => void toggleRecent()}
        >
          Recent downloads <span aria-hidden="true">{recentOpen ? '⌄' : '›'}</span>
        </button>

        {recentOpen && (
          <div className="recent-list">
            {recentLoading && <p className="hint">Loading…</p>}
            {!recentLoading && recentError && <p className="error">{recentError}</p>}
            {!recentLoading && !recentError && recentItems.length === 0 && (
              <p className="hint">No downloads yet.</p>
            )}
            {!recentLoading &&
              !recentError &&
              recentItems.map((item, index) => {
                const ago = item.endedAt > 0 ? formatAgo(item.endedAt, Date.now()) : '';
                const meta = [formatBytes(item.bytes), ago].filter(Boolean).join(' · ');
                return (
                  <div className="recent-row" key={`${item.filename}:${index}`}>
                    <span className="recent-thumb" aria-hidden="true" />
                    <span className="recent-text">
                      <span className="recent-name" title={item.filename}>
                        {item.basename}
                      </span>
                      <span className="recent-meta">{meta}</span>
                    </span>
                  </div>
                );
              })}
          </div>
        )}
      </div>

      {state.rejected > 0 && (
        <p className="hint">
          Queue is full (max {MAX_QUEUE_SIZE}). {state.rejected}{' '}
          {state.rejected === 1 ? 'image was' : 'images were'} not added.
        </p>
      )}

      {newUser && (
        <p className="hint">
          {enabled
            ? "It's on. Like a post with images on X.com to try it."
            : 'Turn it on, then like posts with images on X.com. Images download automatically.'}
        </p>
      )}

      {confirmingClear && queued > 0 && (
        <div className="confirm">
          <p>
            {queued} {queued === 1 ? 'image is' : 'images are'} still waiting to download. Clearing
            stops them from being downloaded. Images already saved are not affected and will not be
            downloaded again.
          </p>
          <div className="confirm-actions">
            <button onClick={() => setConfirmingClear(false)}>Cancel</button>
            <button
              className="danger"
              onClick={() => {
                setConfirmingClear(false);
                void run({ type: 'clearQueue' });
              }}
            >
              Clear {queued}
            </button>
          </div>
        </div>
      )}

      {state.paused && (
        <div className="alert">
          <p>Paused after {state.failureStreak} failed downloads.</p>
          <button onClick={() => void run({ type: 'resume' })}>Resume</button>
        </div>
      )}

      {state.lastError && (
        <p className="error">
          {state.lastError}
          {state.lastFailure === 'invalid' && ' Liking that post again will not help.'}
          {(state.lastFailure === 'network' || state.lastFailure === 'unknown') &&
            ' It will retry automatically.'}
        </p>
      )}
      {error && <p className="error">{error}</p>}

      <footer>
        <button
          disabled={!enabled || state.items.length === 0 || state.paused}
          onClick={() => void run({ type: 'drainNow' })}
        >
          Download next now
        </button>
      </footer>

      <div className="settings-row">
        <button className="link" onClick={() => void browser.runtime.openOptionsPage()}>
          Settings
        </button>
      </div>
    </div>
  );
}
