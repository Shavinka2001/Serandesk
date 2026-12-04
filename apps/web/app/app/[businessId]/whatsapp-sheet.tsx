'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  type Bill,
  type Booking,
  type GuestMessage,
  type MessageKind,
  type MessageTemplate,
} from '@/lib/api';
import { errorsFrom, formatCheckedIn } from '@/lib/check-in';
import { formatStayDate, friendly, isTemporary, type ApiFailure } from '@/lib/messages';
import {
  KIND_META,
  MAX_MESSAGE,
  billValues,
  MESSAGE_KINDS,
  PHONE_HINT,
  formatPhone,
  normalizePhone,
  renderMessage,
  standardTemplates,
  suggestKind,
  valuesFor,
  whatsappLink,
} from '@/lib/whatsapp';
import { Sheet, WhatsAppIcon } from '@/app/components/sheet';
import { Notice, SmallButton, Spinner } from '@/app/components/ui';
import { useWorkspace } from '@/app/components/workspace';

/**
 * Messaging one guest on WhatsApp.
 *
 * The sheet writes the message out from the villa's wording and the stay's
 * details, and "Open WhatsApp" opens the villa's own WhatsApp with the guest
 * and the words in place. Staff read it once more and press Send there.
 *
 * Built so that nothing in the way of the message can stop it going:
 * - the villa's wording failing to load falls back to the standard wording;
 * - the history failing to load is said quietly and never blocks sending;
 * - the note that a message was opened is sent with `keepalive`, and if it
 *   still fails WhatsApp has opened anyway, and the desk is offered to note
 *   it again;
 * - a missing or mistyped number is put right here, with the international
 *   form shown before it is saved;
 * - "Copy message" is there for a computer with no WhatsApp at all.
 */

type Templates =
  | { kind: 'loading' }
  | { kind: 'ready'; villa: string; templates: MessageTemplate[]; fallback: boolean };

type History =
  { kind: 'loading' } | { kind: 'ready'; messages: GuestMessage[] } | { kind: 'failed' };

export function WhatsAppSheet({
  businessId,
  booking: initial,
  today,
  initialKind,
  onClose,
  onUpdated,
}: {
  businessId: string;
  booking: Booking;
  /** Today on the villa's calendar, as the API last said, for the suggestion. */
  today: string;
  /** The message to start on, when the opener knows: the bill sheet opens on BILL. */
  initialKind?: MessageKind;
  onClose: () => void;
  /** The stay with its new number, or with a message noted against it. */
  onUpdated: (booking: Booking) => void;
}) {
  const { business } = useWorkspace();
  const [booking, setBooking] = useState(initial);
  const [templates, setTemplates] = useState<Templates>({ kind: 'loading' });
  const [history, setHistory] = useState<History>({ kind: 'loading' });
  const [historyAttempt, setHistoryAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const result = await api.messageTemplates(businessId);
      if (cancelled) return;
      // Whatever went wrong, the desk can still send the standard wording.
      setTemplates(
        result.ok
          ? {
              kind: 'ready',
              villa: result.data.villa,
              templates: result.data.templates,
              fallback: false,
            }
          : {
              kind: 'ready',
              villa: business.displayName,
              templates: standardTemplates(),
              fallback: true,
            },
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [businessId, business.displayName]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const result = await api.guestMessages(businessId, booking.id);
      if (cancelled) return;
      setHistory(
        result.ok ? { kind: 'ready', messages: result.data.messages } : { kind: 'failed' },
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [businessId, booking.id, historyAttempt]);

  function updated(next: Booking) {
    setBooking(next);
    onUpdated(next);
  }

  return (
    <Sheet
      eyebrow="WhatsApp"
      title={booking.guestName}
      titleId="whatsapp-title"
      onClose={onClose}
      header={
        <p className="mt-2 text-sm text-ink-soft">
          {booking.roomName} · {formatStayDate(booking.arrival, { year: false })} →{' '}
          {formatStayDate(booking.departure, { year: false })}
        </p>
      }
    >
      {booking.status === 'CANCELLED' ? (
        <div className="flex-1 px-6 py-8">
          <Notice tone="calm" title="This booking has been cancelled">
            Guests of a cancelled booking are not messaged from here.
          </Notice>
        </div>
      ) : templates.kind === 'loading' ? (
        <div className="flex-1">
          <Spinner label="Writing the message…" />
        </div>
      ) : (
        <Composer
          businessId={businessId}
          booking={booking}
          today={today}
          initialKind={initialKind}
          villa={templates.villa}
          templates={templates.templates}
          fallback={templates.fallback}
          history={history}
          onRetryHistory={() => {
            setHistory({ kind: 'loading' });
            setHistoryAttempt((n) => n + 1);
          }}
          onHistory={(messages) => setHistory({ kind: 'ready', messages })}
          onUpdated={updated}
        />
      )}
    </Sheet>
  );
}

function Composer({
  businessId,
  booking,
  today,
  initialKind,
  villa,
  templates,
  fallback,
  history,
  onRetryHistory,
  onHistory,
  onUpdated,
}: {
  businessId: string;
  booking: Booking;
  today: string;
  initialKind?: MessageKind;
  villa: string;
  templates: MessageTemplate[];
  fallback: boolean;
  history: History;
  onRetryHistory: () => void;
  onHistory: (messages: GuestMessage[]) => void;
  onUpdated: (booking: Booking) => void;
}) {
  const suggested = useMemo(() => suggestKind(booking, today), [booking, today]);
  const [kind, setKind] = useState<MessageKind>(initialKind ?? suggested);

  // The bill, read when the bill message is chosen: its total, balance and
  // the guest's link go into the message.
  const [billState, setBillState] = useState<
    | { kind: 'idle' }
    | { kind: 'loading' }
    | { kind: 'ready'; bill: Bill }
    | { kind: 'failed'; message: string }
  >(initialKind === 'BILL' ? { kind: 'loading' } : { kind: 'idle' });

  async function fetchBill() {
    const result = await api.bill(businessId, booking.id);
    setBillState(
      result.ok
        ? { kind: 'ready', bill: result.data.bill }
        : { kind: 'failed', message: friendly(result as ApiFailure, 'bill') },
    );
  }

  function loadBill() {
    setBillState({ kind: 'loading' });
    void fetchBill();
  }

  useEffect(() => {
    if (initialKind !== 'BILL') return;
    let cancelled = false;
    void (async () => {
      const result = await api.bill(businessId, booking.id);
      if (cancelled) return;
      setBillState(
        result.ok
          ? { kind: 'ready', bill: result.data.bill }
          : { kind: 'failed', message: friendly(result as ApiFailure, 'bill') },
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [initialKind, businessId, booking.id]);

  // What the desk changed in each message, so switching away and back does
  // not throw their edits away.
  const [edits, setEdits] = useState<Partial<Record<MessageKind, string>>>({});

  const values = useMemo(
    () => ({
      ...valuesFor(booking, villa),
      ...(billState.kind === 'ready' ? billValues(billState.bill, window.location.origin) : {}),
    }),
    [booking, villa, billState],
  );
  const written = useMemo(() => {
    const body = templates.find((template) => template.kind === kind)?.body ?? '';
    return renderMessage(body, values);
  }, [templates, kind, values]);
  const text = edits[kind] ?? written;

  const [opened, setOpened] = useState<{ kind: MessageKind; at: number } | null>(null);
  const [logFailure, setLogFailure] = useState<{ kind: MessageKind; message: string } | null>(null);
  const [logging, setLogging] = useState(false);
  const [copied, setCopied] = useState<'idle' | 'copied' | 'failed'>('idle');
  const textArea = useRef<HTMLTextAreaElement>(null);

  const trimmed = text.trim();
  const leftover = [
    ...new Set([...trimmed.matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g)].map((m) => m[0])),
  ];
  const textProblem = !trimmed
    ? 'Write something to send.'
    : trimmed.length > MAX_MESSAGE
      ? `Keep the message under ${MAX_MESSAGE} characters.`
      : undefined;

  // The bill message waits for a bill that can be sent: read, and with a total.
  const billProblem =
    kind !== 'BILL'
      ? undefined
      : billState.kind === 'loading' || billState.kind === 'idle'
        ? 'Getting the bill…'
        : billState.kind === 'failed'
          ? billState.message
          : billState.bill.totals.villaCharges === null
            ? (billState.bill.problems[0] ?? 'Enter the room charge on the bill first.')
            : undefined;

  const phone = booking.guestPhone;
  const ready = Boolean(phone) && !textProblem && !billProblem;
  const link = ready && phone ? whatsappLink(phone, trimmed) : null;

  /**
   * Notes the message against the stay. WhatsApp has already opened by now,
   * whatever this answers: a failure is only that the note is missing.
   */
  async function record(which: MessageKind) {
    setLogging(true);
    setLogFailure(null);
    const result = await api.recordGuestMessage(businessId, booking.id, which);
    setLogging(false);

    if (result.ok) {
      onHistory(result.data.messages);
      if (!booking.messagesSent.includes(which)) {
        onUpdated({ ...booking, messagesSent: [...booking.messagesSent, which] });
      }
      return;
    }

    const failure = result as ApiFailure;
    // A refusal (a cancelled stay, a signed-out session) is said as the API
    // says it; anything else is the same plain sentence.
    setLogFailure({
      kind: which,
      message:
        failure.status === 409 || failure.status === 401
          ? friendly(failure, 'message-log')
          : 'WhatsApp opened, but we could not note the message just now, so it will not show as sent.',
    });
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(trimmed);
      setCopied('copied');
    } catch {
      // Clipboard blocked (an insecure origin, or a denied permission): the
      // text is selected instead, so Ctrl+C still works.
      textArea.current?.focus();
      textArea.current?.select();
      setCopied('failed');
    }
    setTimeout(() => setCopied('idle'), 2500);
  }

  const lastOpenedSameKind = opened?.kind === kind;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
        <div className="flex flex-col gap-6">
          {fallback && (
            <Notice tone="calm" title="Using the standard wording">
              Your villa’s own wording could not be loaded just now, so the standard message is
              written out instead. You can still change it below before sending.
            </Notice>
          )}

          <PhoneLine businessId={businessId} booking={booking} onUpdated={onUpdated} />

          <section aria-labelledby="whatsapp-kind" className="flex flex-col gap-2.5">
            <h3 id="whatsapp-kind" className="text-sm font-medium text-ink">
              Message
            </h3>
            <div
              role="radiogroup"
              aria-labelledby="whatsapp-kind"
              className="grid grid-cols-2 gap-2 sm:grid-cols-3"
            >
              {MESSAGE_KINDS.map((option) => {
                const active = option === kind;
                const sent = booking.messagesSent.includes(option);
                return (
                  <button
                    key={option}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => {
                      setKind(option);
                      setCopied('idle');
                      if (
                        option === 'BILL' &&
                        (billState.kind === 'idle' || billState.kind === 'failed')
                      ) {
                        loadBill();
                      }
                    }}
                    className={`relative flex min-h-14 flex-col items-start justify-center rounded-xl border px-3 py-2 text-left transition-colors focus-ring ${
                      active
                        ? 'border-lagoon bg-lagoon/8 text-ink'
                        : 'border-sand-deep bg-porcelain text-ink-soft hover:border-lagoon/40 hover:text-ink'
                    }`}
                  >
                    <span className="text-sm font-semibold">{KIND_META[option].short}</span>
                    <span className="mt-0.5 text-[0.6875rem] leading-tight">
                      {sent ? (
                        <span className="font-semibold text-lagoon">✓ Sent before</span>
                      ) : option === suggested ? (
                        <span className="rounded bg-apricot/45 px-1.5 py-px font-semibold text-ink">
                          Suggested
                        </span>
                      ) : (
                        <span className="opacity-0">·</span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
            <p className="text-xs text-ink-soft">{KIND_META[kind].when}</p>
            {kind === 'BILL' && billState.kind === 'failed' && (
              <Notice
                tone="error"
                title="The bill did not load"
                action={<SmallButton onClick={loadBill}>Try again</SmallButton>}
              >
                {billState.message}
              </Notice>
            )}
            {kind === 'BILL' && billState.kind === 'ready' && billProblem && (
              <Notice tone="attention" title="The bill is not ready to send">
                {billProblem} Open the bill from the booking to finish it.
              </Notice>
            )}
            {kind === 'BILL' &&
              billState.kind === 'ready' &&
              !billProblem &&
              billState.bill.status === 'OPEN' && (
                <p className="text-xs text-ink-soft">
                  This bill is not final yet: the guest will see it marked as a draft.
                </p>
              )}
          </section>

          <section className="flex flex-col gap-1.5">
            <div className="flex items-baseline justify-between gap-3">
              <label htmlFor="whatsapp-text" className="text-sm font-medium text-ink">
                What the guest will read
              </label>
              {edits[kind] !== undefined && (
                <button
                  type="button"
                  onClick={() => setEdits((current) => ({ ...current, [kind]: undefined }))}
                  className="rounded text-xs font-medium text-lagoon underline underline-offset-2 focus-ring"
                >
                  Undo my changes
                </button>
              )}
            </div>
            <textarea
              ref={textArea}
              id="whatsapp-text"
              rows={7}
              value={text}
              onChange={(event) => {
                const value = event.target.value;
                setEdits((current) => ({ ...current, [kind]: value }));
              }}
              aria-invalid={textProblem ? true : undefined}
              aria-describedby="whatsapp-text-help"
              className={`w-full resize-y rounded-2xl border bg-[#e7f5e9] px-4 py-3 text-[0.9375rem] leading-relaxed text-ink outline-none transition-colors focus-visible:ring-2 ${
                textProblem
                  ? 'border-rust focus-visible:ring-rust/20'
                  : 'border-[#cfe6d3] focus-visible:border-lagoon focus-visible:ring-lagoon/40'
              }`}
            />
            <div id="whatsapp-text-help" className="flex items-start justify-between gap-3 text-xs">
              <span
                className={
                  textProblem || leftover.length ? 'font-medium text-rust' : 'text-ink-soft'
                }
                role={textProblem ? 'alert' : undefined}
              >
                {textProblem ??
                  (leftover.length
                    ? `Still has ${leftover.join(', ')} in it. Replace ${leftover.length === 1 ? 'it' : 'them'} before sending.`
                    : 'Changes here are for this message only. Edit the wording for every guest on the Messages page.')}
              </span>
              <span
                className={`shrink-0 tabular-nums ${trimmed.length > MAX_MESSAGE ? 'font-semibold text-rust' : 'text-ink-soft'}`}
              >
                {trimmed.length}
              </span>
            </div>
          </section>

          {lastOpenedSameKind && !logFailure && (
            <Notice tone="calm" title="WhatsApp is open">
              Check the message there and press <strong>Send</strong>. If WhatsApp did not open, use
              “Copy message” and paste it into a chat with{' '}
              {phone ? formatPhone(phone) : 'the guest'}.
            </Notice>
          )}

          {logFailure && (
            <Notice
              tone="attention"
              title="Not noted as sent"
              action={
                <SmallButton pending={logging} onClick={() => void record(logFailure.kind)}>
                  Note it again
                </SmallButton>
              }
            >
              {logFailure.message}
            </Notice>
          )}

          <HistoryList history={history} onRetry={onRetryHistory} />
        </div>
      </div>

      <footer className="flex flex-col-reverse gap-3 border-t border-sand-deep bg-porcelain px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
        <SmallButton onClick={() => void copy()} disabled={!trimmed}>
          {copied === 'copied'
            ? 'Copied ✓'
            : copied === 'failed'
              ? 'Selected - press Ctrl+C'
              : 'Copy message'}
        </SmallButton>

        {ready && link ? (
          <a
            href={link}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => {
              // A second press within a few seconds is the same message, not
              // another one: WhatsApp opens again, the note is not doubled.
              const now = Date.now();
              if (opened && opened.kind === kind && now - opened.at < 5000) return;
              setOpened({ kind, at: now });
              void record(kind);
            }}
            className="inline-flex min-h-12 w-full items-center justify-center gap-2.5 rounded-xl bg-[#1f8f4e] px-5 py-3 text-base font-semibold text-white no-underline transition-colors hover:bg-[#187a41] focus-ring sm:w-auto"
          >
            <WhatsAppIcon className="size-5" />
            Open WhatsApp
          </a>
        ) : (
          <button
            type="button"
            disabled
            className="inline-flex min-h-12 w-full cursor-not-allowed items-center justify-center gap-2.5 rounded-xl bg-[#1f8f4e] px-5 py-3 text-base font-semibold text-white opacity-45 sm:w-auto"
          >
            <WhatsAppIcon className="size-5" />
            {phone ? 'Open WhatsApp' : 'Add a number first'}
          </button>
        )}
      </footer>
    </div>
  );
}

/**
 * The guest's number: shown when there is one, typed in when there is not.
 * The international form is shown as it is typed, so a number read as the
 * wrong country is caught before it is saved.
 */
function PhoneLine({
  businessId,
  booking,
  onUpdated,
}: {
  businessId: string;
  booking: Booking;
  onUpdated: (booking: Booking) => void;
}) {
  const [editing, setEditing] = useState(!booking.guestPhone);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const preview = value.trim() ? normalizePhone(value) : null;

  async function save() {
    if (saving) return;
    const normalized = normalizePhone(value);
    if (!normalized) {
      setError(value.trim() ? PHONE_HINT : 'Enter the guest’s WhatsApp number.');
      input.current?.focus();
      return;
    }

    setSaving(true);
    setError(undefined);
    const result = await api.setGuestPhone(businessId, booking.id, normalized);
    setSaving(false);

    if (result.ok) {
      onUpdated(result.data.booking);
      setEditing(false);
      setValue('');
      return;
    }

    const failure = result as ApiFailure;
    setError(errorsFrom(failure.detail)?.guestPhone ?? friendly(failure, 'guest-phone'));
    if (!isTemporary(failure)) input.current?.focus();
  }

  if (!editing && booking.guestPhone) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-xl border border-sand-deep bg-porcelain px-4 py-3">
        <div className="min-w-0">
          <p className="text-[0.6875rem] font-semibold tracking-[0.08em] text-ink-soft uppercase">
            To
          </p>
          <p className="mt-0.5 font-medium tabular-nums text-ink">
            {formatPhone(booking.guestPhone)}
          </p>
        </div>
        <SmallButton
          onClick={() => {
            setValue(booking.guestPhone ?? '');
            setEditing(true);
            requestAnimationFrame(() => input.current?.focus());
          }}
        >
          Change
        </SmallButton>
      </div>
    );
  }

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      className="flex flex-col gap-2 rounded-xl border border-sand-deep bg-porcelain p-4"
    >
      <label htmlFor="whatsapp-phone" className="text-sm font-medium text-ink">
        Guest’s WhatsApp number
      </label>
      <div className="flex gap-2">
        <input
          ref={input}
          id="whatsapp-phone"
          type="tel"
          inputMode="tel"
          autoComplete="off"
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            if (error) setError(undefined);
          }}
          placeholder="077 123 4567 or +44 7700 900123"
          aria-invalid={error ? true : undefined}
          aria-describedby="whatsapp-phone-help"
          className={`min-w-0 flex-1 rounded-xl border bg-porcelain px-3.5 py-2.5 text-base text-ink outline-none transition-colors placeholder:text-ink-soft/55 focus-visible:ring-2 ${
            error
              ? 'border-rust focus-visible:ring-rust/20'
              : 'border-sand-deep focus-visible:border-lagoon focus-visible:ring-lagoon/40'
          }`}
        />
        <SmallButton type="submit" pending={saving}>
          Save
        </SmallButton>
        {booking.guestPhone && (
          <SmallButton onClick={() => setEditing(false)} disabled={saving}>
            Cancel
          </SmallButton>
        )}
      </div>
      <p
        id="whatsapp-phone-help"
        className="text-xs leading-relaxed"
        role={error ? 'alert' : undefined}
      >
        {error ? (
          <span className="font-medium text-rust">{error}</span>
        ) : preview ? (
          <span className="text-lagoon">Will message {formatPhone(preview)}</span>
        ) : value.trim() ? (
          <span className="text-ink-soft">Keep typing - that is not a full number yet.</span>
        ) : (
          <span className="text-ink-soft">
            A number starting with 0 is read as Sri Lankan. For other countries, start with + and
            the country code.
          </span>
        )}
      </p>
    </form>
  );
}

function HistoryList({ history, onRetry }: { history: History; onRetry: () => void }) {
  if (history.kind === 'loading') return null;

  if (history.kind === 'failed') {
    return (
      <p className="flex flex-wrap items-center gap-2 text-xs text-ink-soft">
        Earlier messages could not be loaded. Sending still works.
        <button
          type="button"
          onClick={onRetry}
          className="rounded font-medium text-lagoon underline underline-offset-2 focus-ring"
        >
          Try again
        </button>
      </p>
    );
  }

  if (history.messages.length === 0) {
    return (
      <p className="text-xs text-ink-soft">No messages sent to this guest from SeranDesk yet.</p>
    );
  }

  return (
    <section aria-labelledby="whatsapp-history" className="flex flex-col gap-2">
      <h3
        id="whatsapp-history"
        className="text-[0.6875rem] font-semibold tracking-[0.12em] text-ink-soft uppercase"
      >
        Sent before
      </h3>
      <ul className="flex flex-col divide-y divide-sand-deep rounded-xl border border-sand-deep bg-porcelain">
        {history.messages.slice(0, 8).map((message) => (
          <li
            key={message.id}
            className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm"
          >
            <span className="font-medium text-ink">{KIND_META[message.kind].label}</span>
            <span className="text-right text-xs text-ink-soft">
              {formatCheckedIn(message.sentAt)}
              {message.sentBy ? ` · ${message.sentBy.name}` : ''}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
