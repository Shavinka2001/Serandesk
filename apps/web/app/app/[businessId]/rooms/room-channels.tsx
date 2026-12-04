'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Button,
  Field,
  LoadFailure,
  Notice,
  SelectField,
  SmallButton,
  Spinner,
  StatusDot,
} from '../../../components/ui';
import { api, type Channel, type ChannelFeed } from '@/lib/api';
import {
  CHANNEL_OPTIONS,
  feedUrlProblem,
  formatStayDate,
  friendly,
  kindOf,
  MAX_FEED_URL,
  sourceLabel,
  type ApiFailure,
} from '@/lib/messages';

/**
 * One room's channel calendars, for the owner.
 *
 * Two directions, in the order they are set up:
 *
 *   - out: the room's own calendar address, pasted into each channel's
 *     "import calendar" setting, so the channel closes the nights taken here;
 *   - in: each channel's "export calendar" address, pasted here, so the stays
 *     taken there become bookings of this room.
 *
 * The export address is a secret - anybody holding it can read which nights
 * the room is taken - which is why only an owner is shown this panel, and why
 * the API refuses it to anyone else.
 */

type LoadState =
  | { kind: 'loading' }
  | { kind: 'ready'; exportUrl: string; feeds: ChannelFeed[] }
  | { kind: 'failed'; message: string; retryable: boolean };

export function RoomChannels({
  businessId,
  roomId,
  roomName,
}: {
  businessId: string;
  roomId: string;
  roomName: string;
}) {
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [retrying, setRetrying] = useState(false);

  const [channel, setChannel] = useState<Channel>('AIRBNB');
  const [url, setUrl] = useState('');
  const [urlError, setUrlError] = useState<string | undefined>(undefined);
  const [adding, setAdding] = useState(false);

  /** The feed an action is running on, so only its buttons turn. */
  const [busy, setBusy] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);

  const urlInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async (): Promise<LoadState> => {
    const result = await api.roomChannels(businessId, roomId);

    if (result.ok) {
      return { kind: 'ready', exportUrl: result.data.exportUrl, feeds: result.data.feeds };
    }

    const failure = result as ApiFailure;
    return {
      kind: 'failed',
      message: friendly(failure, 'channels'),
      retryable: kindOf(failure) !== 'denied',
    };
  }, [businessId, roomId]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const next = await load();
      if (!cancelled) setState(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [load]);

  /** Swaps one feed in the list for the API's newer copy of it. */
  function replaceFeed(feed: ChannelFeed) {
    setState((current) =>
      current.kind === 'ready'
        ? { ...current, feeds: current.feeds.map((entry) => (entry.id === feed.id ? feed : entry)) }
        : current,
    );
  }

  async function add() {
    const problem = feedUrlProblem(url);
    setUrlError(problem);
    if (problem) {
      urlInput.current?.focus();
      return;
    }

    setAdding(true);
    setMessage(null);

    const result = await api.addRoomChannel(businessId, roomId, { channel, url: url.trim() });
    setAdding(false);

    if (result.ok) {
      const { feed } = result.data;
      setUrl('');
      setState((current) =>
        current.kind === 'ready' ? { ...current, feeds: [...current.feeds, feed] } : current,
      );
      setMessage(
        feed.lastError
          ? {
              tone: 'bad',
              text: `The ${sourceLabel(feed.channel)} calendar was added, but it could not be read yet: ${feed.lastError}`,
            }
          : {
              tone: 'ok',
              text: `The ${sourceLabel(feed.channel)} calendar was added and read. ${staysLabel(feed.upcomingStays)} from it.`,
            },
      );
      return;
    }

    const failure = result as ApiFailure;
    // The address itself was refused: that belongs beside the field.
    if (failure.status === 400 || failure.status === 409) {
      setUrlError(
        failure.status === 409
          ? 'That calendar address is already added to this room.'
          : 'That is not an address SeranDesk can read. Copy the iCal export link from the channel.',
      );
      urlInput.current?.focus();
      return;
    }

    setMessage({ tone: 'bad', text: friendly(failure, 'add-channel') });
  }

  async function sync(feed: ChannelFeed) {
    setBusy(feed.id);
    setMessage(null);

    const result = await api.syncRoomChannel(businessId, roomId, feed.id);
    setBusy(null);

    if (!result.ok) {
      setMessage({ tone: 'bad', text: friendly(result as ApiFailure, 'sync-channel') });
      return;
    }

    replaceFeed(result.data.feed);
    const { outcome } = result.data;

    if (!outcome.ok) {
      setMessage({
        tone: 'bad',
        text: `The ${sourceLabel(feed.channel)} calendar could not be read: ${result.data.feed.lastError ?? ''}`,
      });
      return;
    }

    const changes = [
      outcome.added && `${outcome.added} added`,
      outcome.moved && `${outcome.moved} moved`,
      outcome.withdrawn && `${outcome.withdrawn} cancelled by the channel`,
    ].filter(Boolean);

    setMessage({
      tone: 'ok',
      text:
        `${sourceLabel(feed.channel)} is up to date` +
        (changes.length ? `: ${changes.join(', ')}.` : '. Nothing had changed.'),
    });
  }

  async function remove(feed: ChannelFeed) {
    setBusy(feed.id);
    setMessage(null);

    const result = await api.removeRoomChannel(businessId, roomId, feed.id);
    setBusy(null);
    setRemoving(null);

    if (!result.ok) {
      setMessage({ tone: 'bad', text: friendly(result as ApiFailure, 'remove-channel') });
      return;
    }

    setState((current) =>
      current.kind === 'ready'
        ? { ...current, feeds: current.feeds.filter((entry) => entry.id !== feed.id) }
        : current,
    );

    const cancelled = result.data.cancelledStays;
    setMessage({
      tone: 'ok',
      text:
        `The ${sourceLabel(feed.channel)} calendar is no longer read.` +
        (cancelled > 0
          ? ` ${staysLabel(cancelled)} it brought in ${cancelled === 1 ? 'was' : 'were'} cancelled here.`
          : ''),
    });
  }

  if (state.kind === 'loading') {
    return <Spinner label={`Loading the calendars for ${roomName}…`} />;
  }

  if (state.kind === 'failed') {
    return (
      <LoadFailure
        title="Couldn’t load the channel calendars"
        onRetry={
          state.retryable
            ? () => {
                setRetrying(true);
                void load()
                  .then(setState)
                  .finally(() => setRetrying(false));
              }
            : undefined
        }
        retrying={retrying}
        retryLabel="Retry"
      >
        {state.message}
      </LoadFailure>
    );
  }

  const local = /^https?:\/\/(localhost|127\.0\.0\.1)[:/]/.test(state.exportUrl);

  return (
    <div className="flex flex-col gap-5">
      {/* Out: what to paste into each channel. */}
      <section className="flex flex-col gap-2">
        <h3 className="flex items-center gap-2.5 text-sm font-semibold text-ink">
          <span aria-hidden="true" className="grid size-6 shrink-0 place-items-center rounded-full bg-lagoon text-xs text-porcelain">1</span>
          <span><span className="sr-only">Step 1: </span>Give the channels this room’s calendar</span>
        </h3>
        <p className="text-sm leading-relaxed text-ink-soft">
          Paste this into each channel’s calendar import or sync setting for this room. The
          channel then closes the nights booked here. It shows only “Not available” — never a
          guest’s name.
        </p>
        <CopyLine value={state.exportUrl} label={`Calendar address for ${roomName}`} />
        {local && (
          <Notice tone="attention">
            This address only works on this computer. The channels can reach it once SeranDesk
            runs at a public address and <code>API_PUBLIC_URL</code> is set to it.
          </Notice>
        )}
      </section>

      {/* In: the channels' own calendars. */}
      <section className="flex flex-col gap-3">
        <h3 className="flex items-center gap-2.5 text-sm font-semibold text-ink">
          <span aria-hidden="true" className="grid size-6 shrink-0 place-items-center rounded-full bg-lagoon text-xs text-porcelain">2</span>
          <span><span className="sr-only">Step 2: </span>Read each channel’s calendar</span>
        </h3>

        {state.feeds.length === 0 ? (
          <p className="text-sm leading-relaxed text-ink-soft">
            No channel calendars yet. Add one below and its bookings appear in Bookings,
            marked “synced”.
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {state.feeds.map((feed) => (
              <li
                key={feed.id}
                className="flex min-w-0 flex-col gap-3 rounded-xl border border-sand-deep bg-sand-soft/40 px-4 py-3.5"
              >
                <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <p className="font-medium text-ink">{sourceLabel(feed.channel)}</p>
                    <p className="mt-0.5 truncate text-xs text-ink-soft" title={feed.url}>
                      {feed.url}
                    </p>
                    <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
                      {feed.lastError ? (
                        <StatusDot tone="stale">Last read failed</StatusDot>
                      ) : feed.lastSyncedAt ? (
                        <StatusDot tone="ok">Synced {formatInstant(feed.lastSyncedAt)}</StatusDot>
                      ) : (
                        <StatusDot tone="waiting">Not read yet</StatusDot>
                      )}
                      <span className="text-sm text-ink-soft">{staysLabel(feed.upcomingStays)}</span>
                    </div>
                  </div>

                  {removing !== feed.id && (
                    <div className="flex shrink-0 gap-2">
                      <SmallButton
                        pending={busy === feed.id}
                        disabled={busy !== null}
                        onClick={() => void sync(feed)}
                      >
                        Sync now
                      </SmallButton>
                      <SmallButton
                        tone="danger"
                        disabled={busy !== null}
                        onClick={() => setRemoving(feed.id)}
                      >
                        Remove
                      </SmallButton>
                    </div>
                  )}
                </div>

                {feed.lastError && (
                  <p className="text-sm leading-relaxed text-rust">{feed.lastError}</p>
                )}

                {feed.conflicts.length > 0 && (
                  <Notice tone="attention" title="Not imported: the room is already booked">
                    <p>
                      {sourceLabel(feed.channel)} has{' '}
                      {feed.conflicts.length === 1 ? 'a stay' : `${feed.conflicts.length} stays`} on
                      nights this room is already taken here. Move or cancel one side, and it
                      imports at the next sync.
                    </p>
                    <ul className="mt-1.5 list-disc pl-5">
                      {feed.conflicts.map((conflict) => (
                        <li key={conflict.uid}>
                          {formatStayDate(conflict.arrival, { year: false })} –{' '}
                          {formatStayDate(conflict.departure)}
                          {conflict.summary && ` (${conflict.summary})`}
                        </li>
                      ))}
                    </ul>
                  </Notice>
                )}

                <div className="flex flex-col gap-1.5">
                  <p className="text-xs text-ink-soft">
                    Give {sourceLabel(feed.channel)} this address instead of the one above — it
                    leaves out the stays that came from {sourceLabel(feed.channel)} itself:
                  </p>
                  <CopyLine
                    value={feed.exportUrl}
                    label={`Calendar address for ${sourceLabel(feed.channel)}`}
                  />
                </div>

                {removing === feed.id && (
                  <div className="flex flex-col gap-3 rounded-xl border border-rust/25 bg-rust/5 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
                    <p className="text-sm leading-relaxed text-ink">
                      Stop reading the {sourceLabel(feed.channel)} calendar for {roomName}?{' '}
                      {feed.upcomingStays > 0 &&
                        `${staysLabel(feed.upcomingStays)} it brought in will be cancelled here.`}
                    </p>
                    <div className="flex shrink-0 gap-2">
                      <SmallButton
                        tone="danger"
                        pending={busy === feed.id}
                        onClick={() => void remove(feed)}
                      >
                        Remove calendar
                      </SmallButton>
                      <SmallButton disabled={busy === feed.id} onClick={() => setRemoving(null)}>
                        Keep
                      </SmallButton>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}

        {/* The two fields share one row with one-line labels, so their
            boxes line up; the action sits on its own line under them, where
            a narrow sheet has room for it. */}
        <form
          className="flex flex-col gap-4 rounded-2xl border border-sand-deep/70 bg-porcelain p-4 sm:p-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (adding) return;
            void add();
          }}
          noValidate
        >
          <p className="text-sm font-medium text-ink">Add a channel calendar</p>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-[10rem_minmax(0,1fr)] sm:items-start">
            <SelectField
              label="Channel"
              name={`channel-${roomId}`}
              options={CHANNEL_OPTIONS.map((entry) => ({ ...entry }))}
              value={channel}
              onChange={(event) => setChannel(event.target.value as Channel)}
            />
            <Field
              ref={urlInput}
              label="Calendar address"
              name={`url-${roomId}`}
              type="url"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              maxLength={MAX_FEED_URL}
              placeholder="https://…/calendar.ics"
              value={url}
              error={urlError}
              onChange={(event) => {
                setUrl(event.target.value);
                if (urlError) setUrlError(undefined);
              }}
            />
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs leading-relaxed text-ink-soft">
              The channel’s “export calendar” link for this room.
            </p>
            <Button type="submit" pending={adding} pendingLabel="Reading…">
              Add calendar
            </Button>
          </div>
        </form>
      </section>

      <div aria-live="polite" className="empty:hidden">
        {message && (
          <Notice tone={message.tone === 'ok' ? 'calm' : 'error'}>{message.text}</Notice>
        )}
      </div>

      <p className="text-xs leading-relaxed text-ink-soft">
        Calendars are read every 15 minutes. The channels read this room’s calendar on their own
        schedule, often hourly, so a stay taken on two channels inside that gap can still clash.
      </p>
    </div>
  );
}

/**
 * A room's channel calendars, in a sheet that slides over the right edge.
 *
 * A sheet rather than a row that grows: the calendars are a set-up task done
 * once per room, and pushing the other rooms down the page while it is done
 * would lose the grid the owner was looking at. Escape and the backdrop both
 * close it, and focus returns to the button that opened it.
 */
export function ChannelsSheet({
  businessId,
  roomId,
  roomName,
  onClose,
}: {
  businessId: string;
  roomId: string;
  roomName: string;
  onClose: () => void;
}) {
  const closeButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeButton.current?.focus();

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose();
    }
    document.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
      opener?.focus();
    };
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-40">
      <div aria-hidden="true" onClick={onClose} className="absolute inset-0 bg-ink/35 backdrop-blur-[2px]" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={`sheet-${roomId}`}
        className="absolute inset-y-0 right-0 flex w-full max-w-xl flex-col bg-sand shadow-[-12px_0_40px_rgba(21,41,44,0.18)]"
      >
        <div className="flex items-start justify-between gap-4 border-b border-sand-deep bg-porcelain px-6 py-5">
          <div className="min-w-0">
            <p className="text-[0.6875rem] font-semibold tracking-[0.12em] text-ink-soft uppercase">
              Channel calendars
            </p>
            <h2
              id={`sheet-${roomId}`}
              className="font-display mt-1 text-2xl text-ink break-anywhere"
            >
              {roomName}
            </h2>
          </div>
          <button
            ref={closeButton}
            type="button"
            onClick={onClose}
            className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg border border-sand-deep bg-porcelain text-ink-soft transition-colors hover:bg-sand-soft hover:text-ink focus-ring"
          >
            <span className="sr-only">Close</span>
            <svg
              viewBox="0 0 20 20"
              aria-hidden="true"
              className="size-[1.125rem]"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.7}
              strokeLinecap="round"
            >
              <path d="M5 5l10 10M15 5L5 15" />
            </svg>
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
          <RoomChannels businessId={businessId} roomId={roomId} roomName={roomName} />
        </div>
      </div>
    </div>
  );
}

/**
 * A long address with a copy button.
 *
 * Read-only input rather than text, so the whole address can be selected by
 * hand where the clipboard is not available.
 */
function CopyLine({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);

  return (
    <div className="flex min-w-0 gap-2">
      <input
        readOnly
        aria-label={label}
        value={value}
        onFocus={(event) => event.currentTarget.select()}
        className="min-w-0 flex-1 rounded-lg border border-sand-deep bg-porcelain px-3 py-2.5 font-mono text-xs text-ink outline-none focus-visible:border-lagoon focus-visible:ring-2 focus-visible:ring-lagoon/40"
      />
      <SmallButton
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          } catch {
            setCopied(false);
          }
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </SmallButton>
    </div>
  );
}

function staysLabel(count: number): string {
  return `${count} upcoming ${count === 1 ? 'stay' : 'stays'}`;
}

/** An instant, in the browser's own zone: when something happened, not a stay date. */
function formatInstant(value: string): string {
  return new Intl.DateTimeFormat(undefined, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value));
}
