'use client';

import Link from 'next/link';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { api, type Bill, type Booking, type CheckOutRecord, type MessageKind } from '@/lib/api';
import { formatMoney } from '@/lib/billing';
import { errorsFrom, formatCheckedIn } from '@/lib/check-in';
import { formatStayDate, friendly, isTemporary, type ApiFailure } from '@/lib/messages';
import { Sheet, WhatsAppIcon } from '@/app/components/sheet';
import { LoadFailure, Notice, SmallButton, Spinner } from '@/app/components/ui';
import { Payments, Totals } from './bill-sheet';

/**
 * Checking a guest out.
 *
 * The one screen the desk needs at the end of a stay, in the order the work
 * is done: what the guest owes, taking that payment, and then one press that
 * finalises the bill and records the departure together. Nothing has to be
 * done on another screen first, and the bill is one tap away if it does.
 *
 * Built so that money is never lost on the way out:
 * - the balance on screen is sent with the press, and the API refuses to
 *   settle a bill that changed since (an extra added at the bar, a payment
 *   taken at the other desk). The sheet re-reads and says the new figure;
 * - a guest leaving owing money needs a sentence saying how it will be paid,
 *   and the API holds the same rule;
 * - a dropped connection is answered by pressing again: the API recognises a
 *   check-out that already happened and returns it, so nothing is doubled;
 * - a check-out pressed by mistake can be undone from the same sheet.
 *
 * What was typed is never thrown away by a failure: the note stays in its
 * field while the bill is read again around it.
 */

/** At most this many characters say how a balance will be settled (as the API). */
const MAX_BALANCE_NOTE = 200;

type Ready = {
  kind: 'ready';
  booking: Booking;
  bill: Bill;
  checkOut: CheckOutRecord | null;
  today: string;
  /** Set when the check-out on screen was made at another desk, not here. */
  elsewhere?: boolean;
};

type Load = { kind: 'loading' } | { kind: 'failed'; message: string; retryable: boolean } | Ready;

export function CheckOutSheet({
  businessId,
  booking,
  onClose,
  onChanged,
  onOpenBill,
  onSendWhatsApp,
}: {
  businessId: string;
  booking: Booking;
  onClose: () => void;
  /** The stay as it now stands: checked out, or back in house after an undo. */
  onChanged: (booking: Booking) => void;
  /** Swaps this sheet for the full bill. */
  onOpenBill: (booking: Booking) => void;
  /** Opens WhatsApp on a message for this guest. */
  onSendWhatsApp: (booking: Booking, kind: MessageKind) => void;
}) {
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const result = await api.checkOutStatus(businessId, booking.id);
      if (cancelled) return;
      if (result.ok) {
        setLoad({ kind: 'ready', ...result.data });
        return;
      }
      const failure = result as ApiFailure;
      setLoad({
        kind: 'failed',
        message: friendly(failure, 'check-out'),
        retryable: isTemporary(failure),
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [businessId, booking.id, attempt]);

  /**
   * Reads the stay again without leaving the screen, so a refusal can show
   * what is true now while the note the person typed stays where it is.
   * True when the read worked.
   */
  const refresh = useCallback(async (): Promise<boolean> => {
    const result = await api.checkOutStatus(businessId, booking.id);
    if (!result.ok) return false;
    setLoad((current) => ({
      kind: 'ready',
      ...result.data,
      // Somebody else checked the guest out while this sheet was open.
      elsewhere: current.kind === 'ready' && current.checkOut === null && result.data.checkOut !== null,
    }));
    if (result.data.checkOut !== null) onChanged(result.data.booking);
    return true;
  }, [businessId, booking.id, onChanged]);

  const shown = load.kind === 'ready' ? load.booking : booking;

  return (
    <Sheet
      eyebrow="Check out"
      title={shown.guestName}
      titleId="check-out-title"
      onClose={onClose}
      width="max-w-2xl"
      header={
        <p className="mt-2 text-sm text-ink-soft break-anywhere">
          Room {shown.roomName} · {formatStayDate(shown.arrival, { year: false })} →{' '}
          {formatStayDate(shown.departure, { year: false })} · {shown.nights}{' '}
          {shown.nights === 1 ? 'night' : 'nights'}
        </p>
      }
    >
      {load.kind === 'loading' && (
        <div className="flex-1">
          <Spinner label="Reading the bill…" />
        </div>
      )}

      {load.kind === 'failed' && (
        <div className="flex-1 px-6 py-8">
          <LoadFailure
            title="The check-out did not open"
            onRetry={
              load.retryable
                ? () => {
                    setLoad({ kind: 'loading' });
                    setAttempt((n) => n + 1);
                  }
                : undefined
            }
          >
            {load.message}
          </LoadFailure>
        </div>
      )}

      {load.kind === 'ready' && load.checkOut === null && (
        <CheckOutForm
          businessId={businessId}
          state={load}
          onBill={(bill) => setLoad((c) => (c.kind === 'ready' ? { ...c, bill } : c))}
          onRefresh={refresh}
          onCheckedOut={(next) => {
            setLoad((c) => (c.kind === 'ready' ? { ...c, ...next, elsewhere: false } : c));
            onChanged(next.booking);
          }}
          onOpenBill={() => onOpenBill(load.booking)}
        />
      )}

      {load.kind === 'ready' && load.checkOut !== null && (
        <CheckedOut
          businessId={businessId}
          state={load as Ready & { checkOut: CheckOutRecord }}
          onBill={(bill) => setLoad((c) => (c.kind === 'ready' ? { ...c, bill } : c))}
          onRefresh={refresh}
          onUndone={(next) => {
            setLoad((c) =>
              c.kind === 'ready' ? { ...c, booking: next, checkOut: null, elsewhere: false } : c,
            );
            onChanged(next);
          }}
          onOpenBill={() => onOpenBill(load.booking)}
          onSendWhatsApp={(kind) => onSendWhatsApp(load.booking, kind)}
          onClose={onClose}
        />
      )}
    </Sheet>
  );
}

/* ------------------------------------------------------------------ *
 * Before: settle and check out
 * ------------------------------------------------------------------ */

function CheckOutForm({
  businessId,
  state,
  onBill,
  onRefresh,
  onCheckedOut,
  onOpenBill,
}: {
  businessId: string;
  state: Ready;
  onBill: (bill: Bill) => void;
  onRefresh: () => Promise<boolean>;
  onCheckedOut: (next: { booking: Booking; bill: Bill; checkOut: CheckOutRecord }) => void;
  onOpenBill: () => void;
}) {
  const { booking, bill, today } = state;
  const noteId = useId();
  const noteRef = useRef<HTMLTextAreaElement>(null);

  const [settleLater, setSettleLater] = useState(false);
  const [note, setNote] = useState('');
  const [noteError, setNoteError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const due = bill.totals.due;
  const open = bill.status === 'OPEN';
  const problem = open ? (bill.problems[0] ?? null) : null;
  const overpaid = due !== null && due < 0;
  const owing = due !== null && due > 0;
  const early = booking.departure > today;
  const late = booking.departure < today;

  // What still stands between the desk and the button, in one sentence.
  const blocker = problem
    ? problem
    : due === null
      ? 'The bill needs its room charge first.'
      : overpaid
        ? 'The bill has been overpaid. The Owner needs to correct it first.'
        : owing && !settleLater
          ? `Take the ${formatMoney(due)} balance, or mark it to be settled later.`
          : owing && !note.trim()
            ? 'Say how the balance will be settled.'
            : null;

  /** A refusal from the bill's own sections: a conflict re-reads the stay. */
  function sectionFailed(failure: ApiFailure, set: (message: string) => void) {
    set(friendly(failure, 'save-bill'));
    if (failure.status === 409) void onRefresh();
  }

  async function submit() {
    if (pending) return;
    setError(null);
    setNoteError(null);

    if (owing && settleLater && !note.trim()) {
      setNoteError('Say how the balance will be settled, like “Bank transfer by Monday”.');
      noteRef.current?.focus();
      return;
    }
    if (blocker) {
      setError(blocker);
      return;
    }

    setPending(true);
    const result = await api.checkOut(businessId, booking.id, {
      balanceNote: owing ? note.trim() : null,
      expectedDue: due,
    });
    setPending(false);

    if (result.ok) {
      onCheckedOut(result.data);
      return;
    }

    const failure = result as ApiFailure;
    const fields = errorsFrom(failure.detail);

    if (fields?.balanceNote) {
      // The balance was there and the note was not; open the note for it.
      setSettleLater(true);
      setNoteError(fields.balanceNote);
      // The field appears on this render; focus it on the next.
      requestAnimationFrame(() => noteRef.current?.focus());
      return;
    }

    if (failure.status === 0) {
      setError(
        'The connection dropped before SeranDesk answered. Press Check out again: if it went through, the guest will not be checked out twice.',
      );
      return;
    }

    setError(friendly(failure, 'save-check-out'));
    // A conflict means the stay or the bill moved under us: show what is true.
    if (failure.status === 409) void onRefresh();
  }

  const label = open ? 'Finalise bill & check out' : 'Check out';

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
        <div className="flex flex-col gap-6">
          {early && (
            <Notice tone="attention" title="Leaving early">
              This stay is booked until {formatStayDate(booking.departure)}. Checking out now
              records that the guest has left; the booking keeps its dates.
            </Notice>
          )}
          {late && (
            <Notice tone="calm" title="Recorded after the departure day">
              This stay ended on {formatStayDate(booking.departure)}. The check-out is recorded with
              today’s time.
            </Notice>
          )}

          {problem && (
            <Notice
              tone="attention"
              title="The bill is not ready"
              action={<SmallButton onClick={onOpenBill}>Open the bill</SmallButton>}
            >
              {problem}
            </Notice>
          )}

          {overpaid && (
            <Notice
              tone="error"
              title="The guest has paid more than the bill"
              action={<SmallButton onClick={onOpenBill}>Open the bill</SmallButton>}
            >
              The villa received {formatMoney(-due!)} more than the bill. The Owner needs to reopen
              the bill and correct it before the guest checks out.
            </Notice>
          )}

          <section aria-labelledby="check-out-bill" className="flex flex-col gap-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 id="check-out-bill" className="font-semibold text-ink">
                The bill
              </h3>
              <button
                type="button"
                onClick={onOpenBill}
                className="rounded text-sm font-medium text-lagoon underline decoration-lagoon/40 underline-offset-2 hover:decoration-lagoon focus-ring"
              >
                {open ? 'Add or change charges' : `Open ${bill.invoiceNumber ?? 'the bill'}`}
              </button>
            </div>
            <Totals bill={bill} source={booking.source} />
            <p className="text-sm text-ink-soft">
              {open
                ? 'Checking out finalises the bill and gives it its invoice number.'
                : `${bill.invoiceNumber} is already final.`}
            </p>
          </section>

          {due !== null && !overpaid && (
            <Payments
              businessId={businessId}
              booking={booking}
              bill={bill}
              cancelled={false}
              onBill={(next) => {
                onBill(next);
                // Paid in full: the later-settlement note no longer applies.
                if (next.totals.due !== null && next.totals.due <= 0) {
                  setSettleLater(false);
                  setNoteError(null);
                }
                setError(null);
              }}
              onFailed={sectionFailed}
            />
          )}

          {owing && (
            <section className="flex flex-col gap-3 rounded-2xl border border-sand-deep bg-porcelain p-4 sm:p-5">
              <label className="flex cursor-pointer items-start gap-3">
                <input
                  type="checkbox"
                  checked={settleLater}
                  onChange={(event) => {
                    setSettleLater(event.target.checked);
                    setNoteError(null);
                    setError(null);
                    if (event.target.checked) requestAnimationFrame(() => noteRef.current?.focus());
                  }}
                  className="mt-0.5 size-5 shrink-0 accent-lagoon"
                />
                <span className="text-sm leading-relaxed text-ink">
                  <span className="font-medium">The guest will settle {formatMoney(due!)} later</span>
                  <span className="block text-ink-soft">
                    The bill stays on record with the balance, and a payment can still be recorded
                    against it after check-out.
                  </span>
                </span>
              </label>

              {settleLater && (
                <div className="flex flex-col gap-1.5">
                  <label htmlFor={noteId} className="text-sm font-medium text-ink">
                    How will it be settled?
                  </label>
                  <textarea
                    ref={noteRef}
                    id={noteId}
                    rows={2}
                    maxLength={MAX_BALANCE_NOTE}
                    value={note}
                    onChange={(event) => {
                      setNote(event.target.value);
                      if (noteError) setNoteError(null);
                    }}
                    placeholder="Bank transfer by Monday, agreed with the guest"
                    aria-invalid={noteError ? true : undefined}
                    aria-describedby={`${noteId}-hint${noteError ? ` ${noteId}-error` : ''}`}
                    className={`w-full min-w-0 resize-y rounded-xl border bg-porcelain px-3.5 py-2.5 text-base text-ink outline-none transition-colors placeholder:text-ink-soft/55 focus-visible:ring-2 ${
                      noteError
                        ? 'border-rust focus-visible:ring-rust/20'
                        : 'border-sand-deep focus-visible:border-lagoon focus-visible:ring-lagoon/40'
                    }`}
                  />
                  <div className="flex items-start justify-between gap-3">
                    <p id={`${noteId}-hint`} className="text-xs text-ink-soft">
                      Kept with the check-out, so whoever is on shift next knows.
                    </p>
                    <p className="shrink-0 text-xs text-ink-soft tabular-nums" aria-hidden="true">
                      {note.length}/{MAX_BALANCE_NOTE}
                    </p>
                  </div>
                  {noteError && (
                    <p id={`${noteId}-error`} role="alert" className="text-sm font-medium text-rust">
                      {noteError}
                    </p>
                  )}
                </div>
              )}
            </section>
          )}
        </div>
      </div>

      <footer className="flex flex-col gap-3 border-t border-sand-deep bg-porcelain px-6 py-4">
        {error ? (
          <p role="alert" className="text-sm font-medium text-rust break-anywhere">
            {error}
          </p>
        ) : (
          blocker && (
            <p aria-live="polite" className="text-sm text-ink-soft break-anywhere">
              {blocker}
            </p>
          )
        )}
        <button
          type="button"
          onClick={() => void submit()}
          // Left pressable while a note is missing, so the press explains
          // itself beside the field; disabled only for what this screen
          // cannot fix.
          disabled={pending || Boolean(problem) || due === null || overpaid}
          aria-busy={pending || undefined}
          className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-lagoon px-5 text-base font-semibold text-porcelain transition-colors hover:bg-lagoon-dark focus-ring disabled:cursor-not-allowed disabled:opacity-45 sm:ml-auto sm:w-auto"
        >
          <svg
            viewBox="0 0 20 20"
            aria-hidden="true"
            className="size-4"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.8}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M12 4h2.5A1.5 1.5 0 0116 5.5v9a1.5 1.5 0 01-1.5 1.5H12M8 6.5L4.5 10 8 13.5M4.5 10H12" />
          </svg>
          {pending ? 'Checking out…' : label}
        </button>
      </footer>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * After: what happened, and what is left to do
 * ------------------------------------------------------------------ */

function CheckedOut({
  businessId,
  state,
  onBill,
  onRefresh,
  onUndone,
  onOpenBill,
  onSendWhatsApp,
  onClose,
}: {
  businessId: string;
  state: Ready & { checkOut: CheckOutRecord };
  onBill: (bill: Bill) => void;
  onRefresh: () => Promise<boolean>;
  onUndone: (booking: Booking) => void;
  onOpenBill: () => void;
  onSendWhatsApp: (kind: MessageKind) => void;
  onClose: () => void;
}) {
  const { booking, bill, checkOut, elsewhere } = state;
  const heading = useRef<HTMLHeadingElement>(null);

  const [confirmUndo, setConfirmUndo] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [undoError, setUndoError] = useState<string | null>(null);

  // The result is announced and focused, so a screen reader and a keyboard
  // both land on what just happened rather than on a button that is gone.
  useEffect(() => {
    heading.current?.focus();
  }, []);

  const stillOwed = bill.totals.due !== null && bill.totals.due > 0 ? bill.totals.due : 0;
  const leftOwing = checkOut.balanceDue > 0;

  async function undo() {
    setUndoing(true);
    setUndoError(null);
    const result = await api.undoCheckOut(businessId, booking.id);
    setUndoing(false);
    if (result.ok) {
      setConfirmUndo(false);
      onUndone(result.data.booking);
      return;
    }
    const failure = result as ApiFailure;
    setUndoError(friendly(failure, 'undo-check-out'));
    if (failure.status === 409 || failure.status === 404) void onRefresh();
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
        <div className="flex flex-col gap-6">
          <div className="flex items-start gap-4 rounded-2xl border border-lagoon/25 bg-lagoon/8 px-5 py-4">
            <span
              aria-hidden="true"
              className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-lagoon text-porcelain"
            >
              <svg
                viewBox="0 0 16 16"
                className="size-5"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M3.5 8.5l3 3 6-6.5" />
              </svg>
            </span>
            <div className="min-w-0" aria-live="polite">
              <h3
                ref={heading}
                tabIndex={-1}
                className="font-display text-xl text-ink outline-none break-anywhere"
              >
                {booking.guestName} has checked out
              </h3>
              <p className="mt-1 text-sm text-ink-soft">
                {formatCheckedIn(checkOut.checkedOutAt)}
                {checkOut.checkedOutBy ? ` by ${checkOut.checkedOutBy.name}` : ''}
                {bill.invoiceNumber ? ` · ${bill.invoiceNumber} is final` : ''}
                {elsewhere ? ' · done at another desk' : ''}
              </p>
            </div>
          </div>

          {leftOwing && stillOwed > 0 && (
            <Notice tone="attention" title={`${formatMoney(stillOwed)} still to be paid`}>
              {checkOut.balanceNote}
            </Notice>
          )}
          {leftOwing && stillOwed === 0 && (
            <Notice tone="calm" title="Settled since check-out">
              The guest left owing {formatMoney(checkOut.balanceDue)} ({checkOut.balanceNote}) and
              has since paid in full.
            </Notice>
          )}

          {stillOwed > 0 && (
            <Payments
              businessId={businessId}
              booking={booking}
              bill={bill}
              cancelled={false}
              onBill={onBill}
              onFailed={(failure, set) => {
                set(friendly(failure, 'save-bill'));
                if (failure.status === 409) void onRefresh();
              }}
            />
          )}

          <section aria-labelledby="check-out-next" className="flex flex-col gap-3">
            <h3 id="check-out-next" className="font-semibold text-ink">
              Send the guest on their way
            </h3>
            <div className="flex flex-wrap gap-2">
              <SmallButton onClick={() => onSendWhatsApp('THANK_YOU')}>
                <WhatsAppIcon className="size-4 text-[#1f8f4e]" />
                Thank-you message
              </SmallButton>
              <SmallButton onClick={() => onSendWhatsApp('BILL')}>
                <WhatsAppIcon className="size-4 text-[#1f8f4e]" />
                Send the bill
              </SmallButton>
              <Link
                href={`/b/${bill.publicToken}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-sand-deep bg-porcelain px-3.5 text-sm font-medium text-ink no-underline transition-colors hover:bg-sand-soft focus-ring"
              >
                View guest’s bill ↗
              </Link>
              <SmallButton onClick={onOpenBill}>Open the bill</SmallButton>
            </div>
          </section>

          <section className="flex flex-col gap-2 border-t border-sand-deep pt-5">
            {confirmUndo ? (
              <div className="flex flex-col gap-3 rounded-xl border border-rust/25 bg-rust/5 px-4 py-3.5">
                <p className="text-sm leading-relaxed text-ink break-anywhere">
                  Put <strong className="font-semibold">{booking.guestName}</strong> back in house?
                  The bill stays final{bill.invoiceNumber ? ` as ${bill.invoiceNumber}` : ''}.
                </p>
                {undoError && (
                  <p role="alert" className="text-sm font-medium text-rust">
                    {undoError}
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  <SmallButton tone="danger" pending={undoing} onClick={() => void undo()}>
                    Undo check-out
                  </SmallButton>
                  <SmallButton
                    disabled={undoing}
                    onClick={() => {
                      setConfirmUndo(false);
                      setUndoError(null);
                    }}
                  >
                    Keep checked out
                  </SmallButton>
                </div>
              </div>
            ) : (
              <p className="text-sm text-ink-soft">
                Pressed by mistake?{' '}
                <button
                  type="button"
                  onClick={() => setConfirmUndo(true)}
                  className="rounded font-medium text-lagoon underline decoration-lagoon/40 underline-offset-2 hover:decoration-lagoon focus-ring"
                >
                  Undo check-out
                </button>
              </p>
            )}
          </section>
        </div>
      </div>

      <footer className="flex justify-end border-t border-sand-deep bg-porcelain px-6 py-4">
        <button
          type="button"
          onClick={onClose}
          className="inline-flex min-h-12 w-full items-center justify-center rounded-xl bg-lagoon px-6 text-base font-semibold text-porcelain transition-colors hover:bg-lagoon-dark focus-ring sm:w-auto"
        >
          Done
        </button>
      </footer>
    </div>
  );
}
