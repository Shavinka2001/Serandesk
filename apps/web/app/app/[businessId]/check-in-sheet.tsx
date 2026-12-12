'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, type Booking, type CheckInRecord, type IdentityDocument } from '@/lib/api';
import {
  DOCUMENT_OPTIONS,
  LIMITS,
  clearDraft,
  countries,
  countryName,
  documentLabel,
  draftFrom,
  emptyDraft,
  errorsFrom,
  firstErrorKey,
  formatCheckedIn,
  sortedErrorKeys,
  inputIdFor,
  loadDraft,
  sameDraft,
  storeDraft,
  toForm,
  validate,
  type Draft,
  type Errors,
} from '@/lib/check-in';
import {
  formatStayDate,
  friendly,
  isTemporary,
  kindOf,
  sourceLabel,
  type ApiFailure,
} from '@/lib/messages';
import { Button, Field, LoadFailure, Notice, SmallButton, Spinner } from '@/app/components/ui';
import { useWorkspace } from '@/app/components/workspace';

/**
 * Checking a guest in, in a sheet that slides over the screen it was opened
 * from - the front desk or the bookings list - so the desk never loses its
 * place.
 *
 * The form is built for a guest standing at the counter:
 * - every fault is shown at once, beside its field, and the first one is
 *   focused, rather than one at a time;
 * - what was typed is never lost: not on a failed save, not on a closed
 *   sheet (it is kept in this tab's session until saved), not on a retry;
 * - a save can be pressed again safely: the API treats a second save as a
 *   correction, never as a second check-in.
 */

type Load =
  | { kind: 'loading' }
  | { kind: 'failed'; message: string; retryable: boolean }
  | {
      kind: 'ready';
      booking: Booking;
      record: CheckInRecord | null;
      today: string;
    };

type Mode = 'form' | 'view' | 'done';

export function CheckInSheet({
  businessId,
  booking,
  onClose,
  onSaved,
}: {
  businessId: string;
  /** The stay as the list knows it, shown at once while the record loads. */
  booking: Booking;
  onClose: () => void;
  onSaved: (booking: Booking) => void;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);

  // Focus, Escape, scroll lock and a focus trap: the same contract as the
  // channel sheet, with Tab kept inside so a keyboard user cannot wander
  // into the page behind.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeButton.current?.focus();

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        onClose();
        return;
      }
      if (event.key !== 'Tab' || !dialog.current) return;

      const focusable = Array.from(
        dialog.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.offsetParent !== null);
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
      opener?.focus();
    };
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      const result = await api.checkIn(businessId, booking.id);
      if (cancelled) return;

      if (result.ok) {
        setLoad({
          kind: 'ready',
          booking: result.data.booking,
          record: result.data.checkIn,
          today: result.data.today,
        });
        return;
      }

      const failure = result as ApiFailure;
      setLoad({
        kind: 'failed',
        message: friendly(failure, 'check-in'),
        retryable: kindOf(failure) !== 'denied' && failure.status !== 404,
      });
    })();

    return () => {
      cancelled = true;
    };
  }, [businessId, booking.id, attempt]);

  const stay = load.kind === 'ready' ? load.booking : booking;
  const checkedIn = load.kind === 'ready' && load.record !== null;

  return (
    <div className="fixed inset-0 z-40">
      <div
        aria-hidden="true"
        onClick={onClose}
        className="absolute inset-0 bg-ink/35 backdrop-blur-[2px]"
      />
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="checkin-title"
        className="absolute inset-y-0 right-0 flex w-full max-w-2xl flex-col bg-sand shadow-[-12px_0_40px_rgba(21,41,44,0.18)]"
      >
        <header className="border-b border-sand-deep bg-porcelain px-6 pt-5 pb-4">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="text-[0.6875rem] font-semibold tracking-[0.12em] text-ink-soft uppercase">
                {checkedIn ? 'Guest details' : 'Check in'}
              </p>
              <h2 id="checkin-title" className="font-display mt-1 text-2xl text-ink break-anywhere">
                {stay.guestName}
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
          <StaySummary stay={stay} />
        </header>

        {load.kind === 'loading' && (
          <div className="flex-1">
            <Spinner label="Opening the check-in…" />
          </div>
        )}

        {load.kind === 'failed' && (
          <div className="flex-1 px-6 py-8">
            <LoadFailure
              title="The check-in did not open"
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

        {load.kind === 'ready' && (
          <CheckInBody
            // A fresh body per stay, so nothing typed for one guest can
            // carry into another's form.
            key={load.booking.id}
            businessId={businessId}
            booking={load.booking}
            record={load.record}
            today={load.today}
            onClose={onClose}
            onSaved={(saved, record) => {
              setLoad({
                kind: 'ready',
                booking: saved,
                record,
                today: load.today,
              });
              onSaved(saved);
            }}
          />
        )}
      </div>
    </div>
  );
}

/** Room, dates and nights, in one quiet line under the guest's name. */
function StaySummary({ stay }: { stay: Booking }) {
  return (
    <dl className="mt-4 grid grid-cols-3 gap-2 text-sm">
      <SummaryCell label="Room" value={stay.roomName} />
      <SummaryCell
        label="Stay"
        value={`${formatStayDate(stay.arrival, { year: false })} → ${formatStayDate(stay.departure, { year: false })}`}
      />
      <SummaryCell
        label="Booked via"
        value={`${sourceLabel(stay.source)} · ${stay.nights} ${stay.nights === 1 ? 'night' : 'nights'}`}
      />
    </dl>
  );
}

function SummaryCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-lg bg-sand-soft px-3 py-2">
      <dt className="text-[0.6875rem] font-semibold tracking-[0.08em] text-ink-soft uppercase">
        {label}
      </dt>
      <dd className="mt-0.5 truncate font-medium text-ink" title={value}>
        {value}
      </dd>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * The body: the form, the record, or the confirmation
 * ------------------------------------------------------------------ */

function CheckInBody({
  businessId,
  booking,
  record,
  today,
  onClose,
  onSaved,
}: {
  businessId: string;
  booking: Booking;
  record: CheckInRecord | null;
  today: string;
  onClose: () => void;
  onSaved: (booking: Booking, record: CheckInRecord) => void;
}) {
  // What the form starts from: the saved record when correcting, otherwise a
  // blank form with the booking's name filled in.
  const baseline = useMemo(
    () => (record ? draftFrom(record) : emptyDraft(booking.guestName)),
    [record, booking.guestName],
  );

  const [restored] = useState(() => {
    const stored = loadDraft(booking.id);
    return stored && !sameDraft(stored, baseline) ? stored : null;
  });

  const [mode, setMode] = useState<Mode>(record ? 'view' : 'form');
  const [draft, setDraft] = useState<Draft>(restored ?? baseline);
  const [showRestored, setShowRestored] = useState(Boolean(restored));
  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState<{
    message: string;
    retry: boolean;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [wasFirst, setWasFirst] = useState(false);

  const summaryRef = useRef<HTMLDivElement>(null);

  // Whether the window for a first check-in is open, by the villa's calendar.
  const notYet = !record && booking.arrival > today;
  // A stay that is over is checked in only to record it after the fact, and
  // only the Owner does that; the API holds the same rule.
  const { role } = useWorkspace();
  const ended = !record && booking.departure <= today;
  const recordingPast = ended && role === 'OWNER';
  const over = ended && !recordingPast;
  const cancelled = booking.status === 'CANCELLED';

  // Kept for this tab as it is typed, and dropped once it matches what is
  // saved, so reopening the sheet picks up where the desk left off.
  useEffect(() => {
    if (mode !== 'form') return;
    if (sameDraft(draft, baseline)) clearDraft(booking.id);
    else storeDraft(booking.id, draft);
  }, [draft, baseline, booking.id, mode]);

  function update<K extends keyof Draft>(field: K, value: Draft[K]) {
    const next = { ...draft, [field]: value };
    setDraft(next);
    // Once the desk has pressed Save, faults are re-checked as they are
    // fixed, so a red message disappears the moment it is answered.
    if (submitted) setErrors(validate(next));
  }

  function focusField(key: string) {
    const element = document.getElementById(inputIdFor(key));
    element?.focus();
    element?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  async function save() {
    if (saving) return;
    setSubmitted(true);
    setFailure(null);

    const found = validate(draft);
    setErrors(found);
    const first = firstErrorKey(found);
    if (first) {
      // The summary is announced; focus goes to the field to fix.
      requestAnimationFrame(() => focusField(first));
      return;
    }

    setSaving(true);
    const result = await api.saveCheckIn(businessId, booking.id, toForm(draft));
    setSaving(false);

    if (result.ok) {
      clearDraft(booking.id);
      setErrors({});
      setWasFirst(result.data.firstCheckIn);
      setMode('done');
      onSaved(result.data.booking, result.data.checkIn);
      return;
    }

    const problem = result as ApiFailure;

    // The API's own field faults land beside the fields, like ours do.
    const fieldErrors = problem.status === 400 ? errorsFrom(problem.detail) : null;
    if (fieldErrors) {
      setErrors(fieldErrors);
      const firstKey = firstErrorKey(fieldErrors);
      if (firstKey) requestAnimationFrame(() => focusField(firstKey));
      return;
    }

    setFailure({
      message: friendly(problem, 'save-check-in'),
      retry: isTemporary(problem),
    });
    requestAnimationFrame(() => summaryRef.current?.focus());
  }

  if (mode === 'done' && record) {
    return (
      <Confirmation
        record={record}
        first={wasFirst}
        onClose={onClose}
        onEdit={() => setMode('view')}
      />
    );
  }

  if (mode === 'view' && record) {
    return (
      <RecordView
        record={record}
        cancelled={cancelled}
        onEdit={() => {
          setDraft(loadDraft(booking.id) ?? draftFrom(record));
          setErrors({});
          setSubmitted(false);
          setFailure(null);
          setMode('form');
        }}
        onClose={onClose}
      />
    );
  }

  if (cancelled || notYet || over) {
    return (
      <div className="flex-1 overflow-y-auto px-6 py-8">
        <Notice tone="calm" title="Not open for check-in">
          {cancelled
            ? 'This booking has been cancelled, so the guest cannot be checked in.'
            : notYet
              ? `This stay starts on ${formatStayDate(booking.arrival)}. Check-in opens that day.`
              : 'This stay has already ended. Only the Owner can record a past stay.'}
        </Notice>
      </div>
    );
  }

  const errorKeys = sortedErrorKeys(errors);
  const party = draft.adults + draft.children;
  const lastTyped = draft.companions.reduce(
    (last, name, index) => (name.trim() ? index : last),
    -1,
  );
  const companionRows = Math.max(party - 1, lastTyped + 1);
  const correcting = Boolean(record);

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
        <div className="flex flex-col gap-7">
          {recordingPast && (
            <Notice tone="attention" title="Recording a past stay">
              This stay ended on {formatStayDate(booking.departure)}. Enter the
              guest&rsquo;s details as they were, then settle the bill and check
              them out. The housekeeping board is left as it is.
            </Notice>
          )}
          {showRestored && (
            <Notice
              tone="calm"
              title="Your unsaved details are back"
              action={
                <SmallButton
                  onClick={() => {
                    clearDraft(booking.id);
                    setDraft(baseline);
                    setErrors({});
                    setShowRestored(false);
                  }}
                >
                  Start over
                </SmallButton>
              }
            >
              What was typed before the sheet was closed has been kept in this tab.
            </Notice>
          )}

          {(errorKeys.length > 0 || failure) && (
            <div ref={summaryRef} tabIndex={-1} className="outline-none">
              {failure ? (
                <Notice
                  tone="error"
                  title="The check-in was not saved"
                  action={
                    failure.retry ? (
                      <SmallButton onClick={() => void save()} pending={saving}>
                        Try again
                      </SmallButton>
                    ) : undefined
                  }
                >
                  {failure.message} Everything you typed is still here.
                </Notice>
              ) : (
                <Notice
                  tone="error"
                  title={
                    errorKeys.length === 1
                      ? 'One detail needs attention'
                      : `${errorKeys.length} details need attention`
                  }
                >
                  <ul className="flex flex-col gap-1">
                    {errorKeys.map((key) => (
                      <li key={key}>
                        <button
                          type="button"
                          onClick={() => focusField(key)}
                          className="text-left font-medium text-rust underline decoration-rust/40 underline-offset-2 hover:decoration-rust focus-ring rounded"
                        >
                          {LABELS[key.split('.')[0]] ?? 'A detail'}
                          {key.startsWith('companions.') ? ` ${Number(key.split('.')[1]) + 2}` : ''}
                        </button>
                        <span className="text-ink-soft"> — {errors[key]}</span>
                      </li>
                    ))}
                  </ul>
                </Notice>
              )}
            </div>
          )}

          <Section number={1} title="Lead guest" hint="As written on the document they show you.">
            <Field
              id="checkin-fullName"
              name="fullName"
              label="Full name"
              autoComplete="off"
              spellCheck={false}
              maxLength={LIMITS.fullName + 20}
              value={draft.fullName}
              onChange={(event) => update('fullName', event.target.value)}
              error={errors.fullName}
              placeholder="Anna Müller"
            />

            <NationalitySelect
              value={draft.nationality}
              onChange={(value) => update('nationality', value)}
              error={errors.nationality}
            />

            <DocumentChoice
              value={draft.documentType}
              onChange={(value) => update('documentType', value)}
              error={errors.documentType}
            />

            <Field
              id="checkin-documentNumber"
              name="documentNumber"
              label={`${draft.documentType ? documentLabel(draft.documentType) : 'Document'} number`}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={LIMITS.documentNumber + 10}
              value={draft.documentNumber}
              onChange={(event) => update('documentNumber', event.target.value.toUpperCase())}
              error={errors.documentNumber}
              placeholder={draft.documentType === 'NATIONAL_ID' ? '199012345678' : 'C01X00T47'}
              hint="Letters and numbers are saved in capitals."
            />
          </Section>

          <Section
            number={2}
            title="Contact"
            hint="Optional, but useful if something is left behind."
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                id="checkin-phone"
                name="phone"
                label="Phone (optional)"
                hint="Also used for WhatsApp messages."
                type="tel"
                inputMode="tel"
                autoComplete="off"
                maxLength={LIMITS.phone + 5}
                value={draft.phone}
                onChange={(event) => update('phone', event.target.value)}
                error={errors.phone}
                placeholder="+94 77 123 4567"
              />
              <Field
                id="checkin-email"
                name="email"
                label="Email (optional)"
                type="email"
                inputMode="email"
                autoComplete="off"
                spellCheck={false}
                maxLength={LIMITS.email}
                value={draft.email}
                onChange={(event) => update('email', event.target.value)}
                error={errors.email}
                placeholder="name@example.com"
              />
            </div>
          </Section>

          <Section
            number={3}
            title="Party"
            hint="Everyone staying in the room, the lead guest included."
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <Stepper
                id="checkin-adults"
                label="Adults"
                value={draft.adults}
                min={1}
                max={LIMITS.party}
                onChange={(value) => update('adults', value)}
                error={errors.adults}
              />
              <Stepper
                id="checkin-children"
                label="Children"
                value={draft.children}
                min={0}
                max={LIMITS.party}
                onChange={(value) => update('children', value)}
                error={errors.children}
              />
            </div>

            {companionRows > 0 && (
              <div className="flex flex-col gap-2.5">
                <div className="flex items-baseline justify-between gap-3">
                  <p className="text-sm font-medium text-ink">Other guests (optional)</p>
                  <p className="text-xs text-ink-soft">{party} in the party</p>
                </div>
                {Array.from({ length: companionRows }, (_, index) => {
                  const key = `companions.${index}`;
                  const beyond = index >= party - 1;
                  return (
                    <div key={index} className="flex items-center gap-2">
                      <span
                        aria-hidden="true"
                        className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-sand-soft text-xs font-semibold text-ink-soft"
                      >
                        {index + 2}
                      </span>
                      <input
                        id={inputIdFor(key)}
                        aria-label={`Guest ${index + 2} name`}
                        aria-invalid={
                          errors[key] || (beyond && errors.companions) ? true : undefined
                        }
                        autoComplete="off"
                        spellCheck={false}
                        maxLength={LIMITS.companion + 20}
                        value={draft.companions[index] ?? ''}
                        placeholder={`Guest ${index + 2} full name`}
                        onChange={(event) => {
                          const next = [...draft.companions];
                          while (next.length <= index) next.push('');
                          next[index] = event.target.value;
                          update('companions', next);
                        }}
                        className={`min-w-0 flex-1 rounded-xl border bg-porcelain px-3.5 py-2.5 text-base text-ink outline-none transition-colors placeholder:text-ink-soft/55 focus-visible:ring-2 ${
                          errors[key] || (beyond && errors.companions)
                            ? 'border-rust focus-visible:ring-rust/20'
                            : 'border-sand-deep focus-visible:border-lagoon focus-visible:ring-lagoon/40'
                        }`}
                      />
                      {beyond && (
                        <SmallButton
                          aria-label={`Remove guest ${index + 2}`}
                          onClick={() =>
                            update(
                              'companions',
                              draft.companions.filter((_, position) => position !== index),
                            )
                          }
                        >
                          Remove
                        </SmallButton>
                      )}
                    </div>
                  );
                })}
                {Object.keys(errors)
                  .filter((key) => key === 'companions' || key.startsWith('companions.'))
                  .map((key) => (
                    <InlineError key={key}>{errors[key]}</InlineError>
                  ))}
              </div>
            )}
          </Section>

          <Section number={4} title="Notes" hint="Anything the team should know. Optional.">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="checkin-notes" className="sr-only">
                Notes
              </label>
              <textarea
                id="checkin-notes"
                rows={3}
                value={draft.notes}
                onChange={(event) => update('notes', event.target.value)}
                aria-invalid={errors.notes ? true : undefined}
                aria-describedby="checkin-notes-count"
                placeholder="Late arrival, airport pickup, dietary needs…"
                className={`w-full resize-y rounded-xl border bg-porcelain px-3.5 py-3 text-base text-ink outline-none transition-colors placeholder:text-ink-soft/55 focus-visible:ring-2 ${
                  errors.notes
                    ? 'border-rust focus-visible:ring-rust/20'
                    : 'border-sand-deep focus-visible:border-lagoon focus-visible:ring-lagoon/40'
                }`}
              />
              <div className="flex items-start justify-between gap-3">
                {errors.notes ? <InlineError>{errors.notes}</InlineError> : <span />}
                <span
                  id="checkin-notes-count"
                  className={`shrink-0 text-xs tabular-nums ${
                    draft.notes.trim().length > LIMITS.notes
                      ? 'font-semibold text-rust'
                      : 'text-ink-soft'
                  }`}
                >
                  {draft.notes.trim().length} / {LIMITS.notes}
                </span>
              </div>
            </div>
          </Section>

          <p className="flex items-start gap-2 text-xs leading-relaxed text-ink-soft">
            <svg
              viewBox="0 0 16 16"
              aria-hidden="true"
              className="mt-0.5 size-3.5 shrink-0"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.5}
            >
              <rect x="3.5" y="7" width="9" height="6.5" rx="1.5" />
              <path d="M5.5 7V5a2.5 2.5 0 015 0v2" />
            </svg>
            Identity details are visible only to the owner and reception, never in booking lists or
            the activity log.
          </p>
        </div>
      </div>

      <footer className="flex flex-col-reverse gap-3 border-t border-sand-deep bg-porcelain px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
        <SmallButton
          onClick={() => {
            if (correcting) {
              setMode('view');
              clearDraft(booking.id);
            } else {
              onClose();
            }
          }}
        >
          {correcting ? 'Discard changes' : 'Close — details are kept'}
        </SmallButton>
        <Button
          type="submit"
          pending={saving}
          pendingLabel={correcting ? 'Saving…' : 'Checking in…'}
        >
          {correcting ? 'Save changes' : 'Check in guest'}
        </Button>
      </footer>
    </form>
  );
}

const LABELS: Record<string, string> = {
  fullName: 'Full name',
  nationality: 'Nationality',
  documentType: 'Document',
  documentNumber: 'Document number',
  phone: 'Phone',
  email: 'Email',
  adults: 'Adults',
  children: 'Children',
  companions: 'Guest',
  notes: 'Notes',
};

/* ------------------------------------------------------------------ *
 * Pieces of the form
 * ------------------------------------------------------------------ */

function Section({
  number,
  title,
  hint,
  children,
}: {
  number: number;
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={`checkin-section-${number}`} className="flex flex-col gap-4">
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-lagoon/10 text-xs font-semibold text-lagoon"
        >
          {number}
        </span>
        <div className="min-w-0">
          <h3 id={`checkin-section-${number}`} className="font-semibold text-ink">
            {title}
          </h3>
          {hint && <p className="text-sm text-ink-soft">{hint}</p>}
        </div>
      </div>
      <div className="flex flex-col gap-4 rounded-2xl border border-sand-deep bg-porcelain p-4 sm:p-5">
        {children}
      </div>
    </section>
  );
}

function InlineError({ children }: { children: ReactNode }) {
  return (
    <span role="alert" className="text-xs leading-relaxed font-medium text-rust break-anywhere">
      {children}
    </span>
  );
}

/**
 * Nationality as a native select, grouped: the usual countries first, then
 * all of them. Native because on a phone or tablet it opens the platform's
 * own picker, with type-to-jump, and that beats any custom list mid-shift.
 */
function NationalitySelect({
  value,
  onChange,
  error,
}: {
  value: string;
  onChange: (value: string) => void;
  error?: string;
}) {
  const { common, rest } = useMemo(() => countries(), []);

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor="checkin-nationality" className="text-sm font-medium text-ink">
        Nationality
      </label>
      <div className="relative">
        <select
          id="checkin-nationality"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'checkin-nationality-error' : undefined}
          className={`w-full min-w-0 appearance-none rounded-xl border bg-porcelain py-3 pr-11 pl-3.5 text-base outline-none transition-colors focus-visible:ring-2 ${
            value ? 'text-ink' : 'text-ink-soft/70'
          } ${
            error
              ? 'border-rust focus-visible:ring-rust/20'
              : 'border-sand-deep focus-visible:border-lagoon focus-visible:ring-lagoon/40'
          }`}
        >
          <option value="">Choose a country…</option>
          <optgroup label="Most guests">
            {common.map((country) => (
              <option key={country.code} value={country.code}>
                {country.name}
              </option>
            ))}
          </optgroup>
          <optgroup label="All countries">
            {rest.map((country) => (
              <option key={country.code} value={country.code}>
                {country.name}
              </option>
            ))}
          </optgroup>
        </select>
        <svg
          viewBox="0 0 16 16"
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 right-3.5 my-auto size-4 text-ink-soft"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.6}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M4 6l4 4 4-4" />
        </svg>
      </div>
      {error && (
        <span id="checkin-nationality-error">
          <InlineError>{error}</InlineError>
        </span>
      )}
    </div>
  );
}

/** Three document kinds as a segmented control: one tap, all visible. */
function DocumentChoice({
  value,
  onChange,
  error,
}: {
  value: IdentityDocument | '';
  onChange: (value: IdentityDocument) => void;
  error?: string;
}) {
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1.5 text-sm font-medium text-ink">Document shown</legend>
      <div
        className={`grid grid-cols-3 gap-1 rounded-xl border bg-sand-soft p-1 ${
          error ? 'border-rust' : 'border-sand-deep'
        }`}
      >
        {DOCUMENT_OPTIONS.map((option) => {
          const checked = value === option.value;
          return (
            <label
              key={option.value}
              className={`relative flex min-h-11 cursor-pointer items-center justify-center rounded-lg px-2 text-center text-sm font-medium transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-lagoon/50 ${
                checked ? 'bg-porcelain text-lagoon shadow-sm' : 'text-ink-soft hover:text-ink'
              }`}
            >
              <input
                id={`checkin-documentType-${option.value}`}
                type="radio"
                name="documentType"
                value={option.value}
                checked={checked}
                onChange={() => onChange(option.value)}
                className="sr-only"
              />
              <span className="sm:hidden">{option.short}</span>
              <span className="hidden sm:inline">{option.label}</span>
            </label>
          );
        })}
      </div>
      {error && <InlineError>{error}</InlineError>}
    </fieldset>
  );
}

/** A count with − and + buttons: no keyboard needed for "2 adults, 1 child". */
function Stepper({
  id,
  label,
  value,
  min,
  max,
  onChange,
  error,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  error?: string;
}) {
  const button =
    'inline-flex size-11 shrink-0 items-center justify-center rounded-lg border border-sand-deep bg-porcelain text-lg text-ink transition-colors hover:bg-sand-soft focus-ring disabled:cursor-not-allowed disabled:opacity-40';

  return (
    <div className="flex flex-col gap-1.5">
      <div
        id={id}
        tabIndex={-1}
        role="group"
        aria-labelledby={`${id}-label`}
        className={`flex items-center justify-between gap-3 rounded-xl border bg-sand-soft/60 py-1.5 pr-1.5 pl-4 outline-none ${
          error ? 'border-rust' : 'border-sand-deep'
        }`}
      >
        <span id={`${id}-label`} className="text-sm font-medium text-ink">
          {label}
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            className={button}
            onClick={() => onChange(Math.max(min, value - 1))}
            disabled={value <= min}
            aria-label={`Fewer ${label.toLowerCase()}`}
          >
            −
          </button>
          <output
            aria-live="polite"
            className="w-8 text-center text-lg font-semibold tabular-nums text-ink"
          >
            {value}
          </output>
          <button
            type="button"
            className={button}
            onClick={() => onChange(Math.min(max, value + 1))}
            disabled={value >= max}
            aria-label={`More ${label.toLowerCase()}`}
          >
            +
          </button>
        </div>
      </div>
      {error && <InlineError>{error}</InlineError>}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * After saving, and when reopening a guest who is already in
 * ------------------------------------------------------------------ */

function Confirmation({
  record,
  first,
  onClose,
  onEdit,
}: {
  record: CheckInRecord;
  first: boolean;
  onClose: () => void;
  onEdit: () => void;
}) {
  // Focus lands on Done, so Enter closes the sheet and the desk moves on.
  useEffect(() => document.getElementById('checkin-done')?.focus(), []);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-10 text-center">
        <div
          aria-hidden="true"
          className="mx-auto flex size-16 items-center justify-center rounded-full bg-lagoon/12 text-lagoon"
        >
          <svg
            viewBox="0 0 24 24"
            className="size-8"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M5 12.5l4.5 4.5L19 7.5" />
          </svg>
        </div>
        <p role="status" className="font-display mt-5 text-2xl text-ink">
          {first ? `${record.fullName} is checked in` : 'Details saved'}
        </p>
        <p className="mt-2 text-sm text-ink-soft">
          {first
            ? `Checked in at ${formatCheckedIn(record.checkedInAt)}${record.checkedInBy ? ` by ${record.checkedInBy.name}` : ''}.`
            : 'The check-in time is unchanged.'}{' '}
          {record.adults + record.children === 1
            ? 'One guest.'
            : `${record.adults + record.children} guests in the party.`}
        </p>
      </div>
      <footer className="flex flex-col-reverse gap-3 border-t border-sand-deep bg-porcelain px-6 py-4 sm:flex-row sm:justify-between">
        <SmallButton onClick={onEdit}>View details</SmallButton>
        <Button id="checkin-done" type="button" onClick={onClose}>
          Done
        </Button>
      </footer>
    </div>
  );
}

function RecordView({
  record,
  cancelled,
  onEdit,
  onClose,
}: {
  record: CheckInRecord;
  cancelled: boolean;
  onEdit: () => void;
  onClose: () => void;
}) {
  const [revealed, setRevealed] = useState(false);
  const number = record.documentNumber;
  const masked = number.length > 4 ? `•••• ${number.slice(-4)}` : '••••';

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
        <div className="flex items-center gap-3 rounded-xl border border-lagoon/25 bg-lagoon/8 px-4 py-3">
          <span
            aria-hidden="true"
            className="inline-flex size-8 items-center justify-center rounded-full bg-lagoon text-porcelain"
          >
            <svg
              viewBox="0 0 24 24"
              className="size-4"
              fill="none"
              stroke="currentColor"
              strokeWidth={2.4}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M5 12.5l4.5 4.5L19 7.5" />
            </svg>
          </span>
          <p className="text-sm text-ink">
            Checked in <strong>{formatCheckedIn(record.checkedInAt)}</strong>
            {record.checkedInBy ? <> by {record.checkedInBy.name}</> : null}
          </p>
        </div>

        <dl className="mt-6 grid gap-x-6 gap-y-5 rounded-2xl border border-sand-deep bg-porcelain p-5 sm:grid-cols-2">
          <Detail label="Full name">{record.fullName}</Detail>
          <Detail label="Nationality">{countryName(record.nationality)}</Detail>
          <Detail label={documentLabel(record.documentType)}>
            <span className="inline-flex flex-wrap items-center gap-2">
              <span className="font-mono tracking-wide">{revealed ? number : masked}</span>
              <button
                type="button"
                onClick={() => setRevealed((shown) => !shown)}
                aria-pressed={revealed}
                className="rounded text-xs font-medium text-lagoon underline underline-offset-2 focus-ring"
              >
                {revealed ? 'Hide' : 'Show'}
              </button>
            </span>
          </Detail>
          <Detail label="Party">
            {record.adults} {record.adults === 1 ? 'adult' : 'adults'}
            {record.children > 0 &&
              `, ${record.children} ${record.children === 1 ? 'child' : 'children'}`}
          </Detail>
          <Detail label="Phone">{record.phone ?? <Muted />}</Detail>
          <Detail label="Email">{record.email ?? <Muted />}</Detail>
          {record.companions.length > 0 && (
            <Detail label="Other guests" wide>
              {record.companions.join(', ')}
            </Detail>
          )}
          {record.notes && (
            <Detail label="Notes" wide>
              <span className="whitespace-pre-line">{record.notes}</span>
            </Detail>
          )}
        </dl>
      </div>
      <footer className="flex flex-col-reverse gap-3 border-t border-sand-deep bg-porcelain px-6 py-4 sm:flex-row sm:justify-between">
        <SmallButton onClick={onClose}>Close</SmallButton>
        {!cancelled && (
          <Button type="button" variant="secondary" onClick={onEdit}>
            Correct details
          </Button>
        )}
      </footer>
    </div>
  );
}

function Detail({
  label,
  wide = false,
  children,
}: {
  label: string;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={`min-w-0 ${wide ? 'sm:col-span-2' : ''}`}>
      <dt className="text-[0.6875rem] font-semibold tracking-[0.08em] text-ink-soft uppercase">
        {label}
      </dt>
      <dd className="mt-1 text-ink break-anywhere">{children}</dd>
    </div>
  );
}

function Muted() {
  return <span className="text-ink-soft">Not given</span>;
}
