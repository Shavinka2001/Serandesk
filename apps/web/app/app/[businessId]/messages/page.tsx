'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  EmptyState,
  LoadFailure,
  Notice,
  PageHeader,
  SmallButton,
  Spinner,
} from '../../../components/ui';
import { hasRooms, useWorkspace } from '../../../components/workspace';
import { WhatsAppIcon } from '../../../components/sheet';
import { api, type Booking, type MessageKind, type MessageTemplate } from '@/lib/api';
import { errorsFrom } from '@/lib/check-in';
import { friendly, kindOf, nextDay, type ApiFailure } from '@/lib/messages';
import {
  KIND_META,
  MAX_TEMPLATE,
  placeholdersFor,
  renderMessage,
  templateProblem,
  valuesFor,
} from '@/lib/whatsapp';

/**
 * The villa's WhatsApp wording.
 *
 * Four messages, each written once and filled in with each guest's details
 * when the desk sends it. The Owner edits them here; Reception reads them, so
 * it knows what a guest will receive.
 */

type LoadState =
  | { kind: 'loading' }
  | { kind: 'failed'; message: string; retryable: boolean }
  | { kind: 'ready'; villa: string; templates: MessageTemplate[] };

export default function MessagesPage() {
  const { businessId, business, role } = useWorkspace();
  const isOwner = role === 'OWNER';
  const villa = hasRooms(business.type);

  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [retrying, setRetrying] = useState(false);

  const load = useCallback(async (): Promise<LoadState> => {
    const result = await api.messageTemplates(businessId);
    if (result.ok) {
      return { kind: 'ready', villa: result.data.villa, templates: result.data.templates };
    }
    const failure = result as ApiFailure;
    return {
      kind: 'failed',
      message: friendly(failure, 'templates'),
      retryable: kindOf(failure) !== 'denied',
    };
  }, [businessId]);

  useEffect(() => {
    if (!villa) return;
    let cancelled = false;
    void (async () => {
      const next = await load();
      if (!cancelled) setState(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [load, villa]);

  if (!villa) {
    return (
      <>
        <PageHeader title="Messages" />
        <EmptyState title="Messages are for villas">
          Guest messages go with stays, and this workspace has no rooms.
        </EmptyState>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Messages"
        hint="What your desk sends guests on WhatsApp. Write each message once - every guest’s name, room and dates are filled in."
      />

      <HowItWorks />

      {state.kind === 'loading' && <Spinner label="Loading your messages…" />}

      {state.kind === 'failed' && (
        <LoadFailure
          title="Your messages did not load"
          retrying={retrying}
          onRetry={
            state.retryable
              ? async () => {
                  setRetrying(true);
                  setState(await load());
                  setRetrying(false);
                }
              : undefined
          }
        >
          {state.message}
        </LoadFailure>
      )}

      {state.kind === 'ready' && (
        <>
          {!isOwner && (
            <Notice tone="calm">
              Only the owner can change the wording. This is what guests receive when you press
              WhatsApp on a stay.
            </Notice>
          )}
          <div className="grid grid-cols-1 gap-5 2xl:grid-cols-2">
            {state.templates.map((template) => (
              <TemplateCard
                key={template.kind}
                businessId={businessId}
                villa={state.villa}
                template={template}
                editable={isOwner}
                onSaved={(saved) =>
                  setState((current) =>
                    current.kind === 'ready'
                      ? {
                          ...current,
                          templates: current.templates.map((entry) =>
                            entry.kind === saved.kind ? saved : entry,
                          ),
                        }
                      : current,
                  )
                }
              />
            ))}
          </div>
        </>
      )}
    </>
  );
}

function HowItWorks() {
  const steps = [
    'Press the WhatsApp button on a guest at the front desk or in Bookings.',
    'Check the message - it is written out with their details.',
    'WhatsApp opens on this device with the guest’s chat. Press Send.',
  ];
  return (
    <ol className="grid grid-cols-1 gap-3 md:grid-cols-3">
      {steps.map((step, index) => (
        <li
          key={step}
          className="flex items-start gap-3 rounded-2xl border border-sand-deep/70 bg-porcelain px-4 py-3.5 text-sm text-ink"
        >
          <span
            aria-hidden="true"
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-[#1f8f4e]/12 text-xs font-semibold text-[#1f8f4e]"
          >
            {index === 2 ? <WhatsAppIcon className="size-3.5" /> : index + 1}
          </span>
          <span className="leading-relaxed">{step}</span>
        </li>
      ))}
    </ol>
  );
}

/** A sample stay, so the preview reads like a real message. */
function sampleBooking(): Booking {
  const today = new Date().toISOString().slice(0, 10);
  const arrival = nextDay(today);
  return {
    id: 'sample',
    roomId: 'sample',
    roomName: 'Room 01',
    guestName: 'Anna Müller',
    arrival,
    departure: nextDay(nextDay(nextDay(arrival))),
    nights: 3,
    source: 'DIRECT',
    channelReference: null,
    status: 'CONFIRMED',
    cancelledAt: null,
    imported: false,
    checkedInAt: null,
    checkedOutAt: null,
    guestPhone: null,
    messagesSent: [],
    createdAt: today,
  };
}

function TemplateCard({
  businessId,
  villa,
  template,
  editable,
  onSaved,
}: {
  businessId: string;
  villa: string;
  template: MessageTemplate;
  editable: boolean;
  onSaved: (template: MessageTemplate) => void;
}) {
  const [draft, setDraft] = useState(template.body);
  const [error, setError] = useState<string | undefined>();
  const [saving, setSaving] = useState<'save' | 'reset' | null>(null);
  const [saved, setSaved] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);

  const dirty = draft !== template.body;
  const id = `template-${template.kind.toLowerCase()}`;
  const values = useMemo(
    () => ({
      ...valuesFor(sampleBooking(), villa),
      // A sample bill, so the bill message previews like a real one.
      invoice: 'INV-2026-0042',
      billTotal: 'LKR 63,000.00',
      billDue: 'LKR 43,000.00',
      billLink: `${typeof window === 'undefined' ? '' : window.location.origin}/b/…`,
    }),
    [villa],
  );
  const preview = renderMessage(draft.trim(), values);

  // A page with unsaved wording asks before it is closed.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  function insert(key: string) {
    const element = area.current;
    const token = `{${key}}`;
    if (!element) {
      setDraft((current) => current + token);
      return;
    }
    const start = element.selectionStart ?? draft.length;
    const end = element.selectionEnd ?? draft.length;
    const next = draft.slice(0, start) + token + draft.slice(end);
    setDraft(next);
    setSaved(false);
    if (error) setError(templateProblem(template.kind, next));
    requestAnimationFrame(() => {
      element.focus();
      element.setSelectionRange(start + token.length, start + token.length);
    });
  }

  async function save() {
    if (saving) return;
    const problem = templateProblem(template.kind, draft);
    if (problem) {
      setError(problem);
      area.current?.focus();
      return;
    }
    setSaving('save');
    setError(undefined);
    const result = await api.saveMessageTemplate(businessId, template.kind, draft);
    setSaving(null);
    if (result.ok) {
      setDraft(result.data.template.body);
      onSaved(result.data.template);
      setSaved(true);
      return;
    }
    const failure = result as ApiFailure;
    setError(errorsFrom(failure.detail)?.body ?? friendly(failure, 'save-template'));
  }

  async function reset() {
    setSaving('reset');
    setError(undefined);
    const result = await api.resetMessageTemplate(businessId, template.kind);
    setSaving(null);
    setConfirmReset(false);
    if (result.ok) {
      setDraft(result.data.template.body);
      onSaved(result.data.template);
      setSaved(true);
      return;
    }
    setError(friendly(result as ApiFailure, 'save-template'));
  }

  const meta = KIND_META[template.kind as MessageKind];

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="flex min-w-0 flex-col gap-4 rounded-2xl border border-sand-deep/70 bg-porcelain p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 id={`${id}-title`} className="font-semibold text-ink">
            {meta.label}
          </h2>
          <p className="text-sm text-ink-soft">{meta.when}</p>
        </div>
        <span
          className={`inline-flex shrink-0 items-center rounded-full px-2.5 py-1 text-[0.6875rem] font-semibold tracking-[0.06em] uppercase ${
            template.custom ? 'bg-lagoon/10 text-lagoon' : 'bg-sand-soft text-ink-soft'
          }`}
        >
          {template.custom ? 'Your wording' : 'Standard'}
        </span>
      </div>

      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        {editable ? (
          <div className="flex min-w-0 flex-col gap-2">
            <label htmlFor={id} className="text-sm font-medium text-ink">
              Wording
            </label>
            <textarea
              ref={area}
              id={id}
              rows={7}
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                setSaved(false);
                if (error) setError(templateProblem(template.kind, event.target.value));
              }}
              aria-invalid={error ? true : undefined}
              aria-describedby={`${id}-help`}
              className={`w-full resize-y rounded-xl border bg-porcelain px-3.5 py-3 text-[0.9375rem] leading-relaxed text-ink outline-none transition-colors focus-visible:ring-2 ${
                error
                  ? 'border-rust focus-visible:ring-rust/20'
                  : 'border-sand-deep focus-visible:border-lagoon focus-visible:ring-lagoon/40'
              }`}
            />
            <div id={`${id}-help`} className="flex items-start justify-between gap-3 text-xs">
              {error ? (
                <span role="alert" className="font-medium text-rust break-anywhere">
                  {error}
                </span>
              ) : (
                <span className="text-ink-soft">Tap a detail to put it where the cursor is.</span>
              )}
              <span
                className={`shrink-0 tabular-nums ${draft.trim().length > MAX_TEMPLATE ? 'font-semibold text-rust' : 'text-ink-soft'}`}
              >
                {draft.trim().length} / {MAX_TEMPLATE}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5" aria-label="Details you can add">
              {placeholdersFor(template.kind).map((entry) => (
                <button
                  key={entry.key}
                  type="button"
                  onClick={() => insert(entry.key)}
                  title={entry.meaning}
                  className="rounded-lg border border-sand-deep bg-sand-soft px-2 py-1 font-mono text-xs text-ink transition-colors hover:border-lagoon/40 hover:bg-lagoon/8 focus-ring"
                >
                  {`{${entry.key}}`}
                  <span className="sr-only">: {entry.meaning}</span>
                </button>
              ))}
            </div>
          </div>
        ) : null}

        <div className={`flex min-w-0 flex-col gap-2 ${editable ? '' : 'lg:col-span-2'}`}>
          <p className="text-sm font-medium text-ink">Preview</p>
          <div className="rounded-2xl bg-[#efeae2] p-3">
            <p className="ml-auto w-fit max-w-[95%] rounded-xl rounded-tr-sm bg-[#d9fdd3] px-3.5 py-2.5 text-[0.9375rem] leading-relaxed whitespace-pre-line text-[#111b21] shadow-sm break-anywhere">
              {preview || <span className="text-[#667781]">Nothing to send yet.</span>}
            </p>
          </div>
          <p className="text-xs text-ink-soft">Shown for a sample guest, Anna Müller in Room 01.</p>
        </div>
      </div>

      {editable && (
        <div className="flex flex-col gap-3 border-t border-sand-deep pt-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {confirmReset ? (
              <>
                <span className="text-ink">Go back to the standard wording?</span>
                <SmallButton
                  tone="danger"
                  pending={saving === 'reset'}
                  onClick={() => void reset()}
                >
                  Reset
                </SmallButton>
                <SmallButton disabled={saving !== null} onClick={() => setConfirmReset(false)}>
                  Keep mine
                </SmallButton>
              </>
            ) : template.custom ? (
              <SmallButton disabled={saving !== null} onClick={() => setConfirmReset(true)}>
                Reset to standard
              </SmallButton>
            ) : dirty ? (
              <SmallButton
                disabled={saving !== null}
                onClick={() => {
                  setDraft(template.body);
                  setError(undefined);
                }}
              >
                Undo changes
              </SmallButton>
            ) : null}
            {saved && !dirty && (
              <span role="status" className="font-medium text-lagoon">
                Saved ✓
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => void save()}
            disabled={!dirty || saving !== null}
            aria-busy={saving === 'save' || undefined}
            className="inline-flex min-h-11 items-center justify-center rounded-xl bg-lagoon px-5 text-sm font-semibold text-porcelain transition-colors hover:bg-lagoon-dark focus-ring disabled:cursor-not-allowed disabled:opacity-45"
          >
            {saving === 'save' ? 'Saving…' : dirty ? 'Save wording' : 'Saved'}
          </button>
        </div>
      )}
    </section>
  );
}
