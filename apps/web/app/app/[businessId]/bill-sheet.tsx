'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  api,
  type Bill,
  type Booking,
  type Currency,
  type MenuItem,
  type PaymentCollector,
  type PaymentMethod,
} from '@/lib/api';
import {
  COLLECTOR_LABEL,
  METHOD_LABEL,
  amountInput,
  formatMoney,
  formatRate,
  parseAmount,
  toLkr,
} from '@/lib/billing';
import { errorsFrom, formatCheckedIn } from '@/lib/check-in';
import { priceText, runText } from '@/lib/prices';
import {
  formatStayDate,
  friendly,
  isTemporary,
  newRequestKey,
  sourceLabel,
  type ApiFailure,
} from '@/lib/messages';
import { Sheet, WhatsAppIcon } from '@/app/components/sheet';
import { LoadFailure, Notice, SmallButton, Spinner } from '@/app/components/ui';
import { useWorkspace } from '@/app/components/workspace';

/**
 * One stay's bill: the room charge, the extras, the payments, and the total.
 *
 * Built so that money is never entered twice and never lost:
 * - every add carries a request key that is kept across a retry, so a
 *   double press or a dropped connection adds once;
 * - what was typed stays in its field until the API says it was saved;
 * - each section reports its own failure beside it, and a conflict (the bill
 *   finalised at another desk, the booking cancelled) re-reads the bill so
 *   the screen shows what is true;
 * - finalising is refused, with the reason, while anything is missing.
 */

type Load =
  | { kind: 'loading' }
  | { kind: 'failed'; message: string; retryable: boolean }
  | { kind: 'ready'; bill: Bill };

export function BillSheet({
  businessId,
  booking,
  onClose,
  onSendWhatsApp,
}: {
  businessId: string;
  booking: Booking;
  onClose: () => void;
  /** Opens the WhatsApp sheet on the bill message. */
  onSendWhatsApp: (booking: Booking) => void;
}) {
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [menu, setMenu] = useState<MenuItem[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [bill, items] = await Promise.all([
        api.bill(businessId, booking.id),
        api.menu(businessId),
      ]);
      if (cancelled) return;
      // The menu failing only takes away the quick picks; typed extras work.
      setMenu(
        items.ok ? items.data.items.filter((item) => item.section === 'PAID' && item.active) : [],
      );
      if (bill.ok) {
        setLoad({ kind: 'ready', bill: bill.data.bill });
        return;
      }
      const failure = bill as ApiFailure;
      setLoad({
        kind: 'failed',
        message: friendly(failure, 'bill'),
        retryable: isTemporary(failure),
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [businessId, booking.id, attempt]);

  const bill = load.kind === 'ready' ? load.bill : null;

  return (
    <Sheet
      eyebrow="Bill"
      title={booking.guestName}
      titleId="bill-title"
      onClose={onClose}
      width="max-w-2xl"
      header={
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-ink-soft">
          <span>
            {booking.roomName} · {formatStayDate(booking.arrival, { year: false })} →{' '}
            {formatStayDate(booking.departure, { year: false })} · {booking.nights}{' '}
            {booking.nights === 1 ? 'night' : 'nights'}
          </span>
          {bill && <StatusPill bill={bill} />}
        </div>
      }
    >
      {load.kind === 'loading' && (
        <div className="flex-1">
          <Spinner label="Opening the bill…" />
        </div>
      )}
      {load.kind === 'failed' && (
        <div className="flex-1 px-6 py-8">
          <LoadFailure
            title="The bill did not open"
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
        <BillBody
          businessId={businessId}
          booking={booking}
          bill={load.bill}
          menu={menu ?? []}
          onBill={(next) => setLoad({ kind: 'ready', bill: next })}
          onReload={() => setAttempt((n) => n + 1)}
          onSendWhatsApp={() => onSendWhatsApp(booking)}
        />
      )}
    </Sheet>
  );
}

function StatusPill({ bill }: { bill: Bill }) {
  return bill.status === 'FINAL' ? (
    <span className="inline-flex items-center rounded-full bg-lagoon/10 px-2.5 py-0.5 text-xs font-semibold text-lagoon">
      Final · {bill.invoiceNumber}
    </span>
  ) : (
    <span className="inline-flex items-center rounded-full bg-apricot/40 px-2.5 py-0.5 text-xs font-semibold text-ink">
      Open{bill.invoiceNumber ? ` · ${bill.invoiceNumber}` : ''}
    </span>
  );
}

/* ------------------------------------------------------------------ *
 * The body
 * ------------------------------------------------------------------ */

function BillBody({
  businessId,
  booking,
  bill,
  menu,
  onBill,
  onReload,
  onSendWhatsApp,
}: {
  businessId: string;
  booking: Booking;
  bill: Bill;
  menu: MenuItem[];
  onBill: (bill: Bill) => void;
  onReload: () => void;
  onSendWhatsApp: () => void;
}) {
  const { role } = useWorkspace();
  const final = bill.status === 'FINAL';
  const cancelled = booking.status === 'CANCELLED';
  const locked = final || cancelled;

  const [finalizing, setFinalizing] = useState(false);
  const [reopening, setReopening] = useState(false);
  const [confirmReopen, setConfirmReopen] = useState(false);
  const [footerError, setFooterError] = useState<string | null>(null);

  /**
   * The shared answer to a failed write: a conflict means the bill changed
   * under us (finalised elsewhere, booking cancelled), so it is read again.
   */
  function failed(failure: ApiFailure, set: (message: string) => void) {
    set(friendly(failure, 'save-bill'));
    if (failure.status === 409) onReload();
  }

  async function finalize() {
    setFinalizing(true);
    setFooterError(null);
    const result = await api.finalizeBill(businessId, booking.id);
    setFinalizing(false);
    if (result.ok) onBill(result.data.bill);
    else failed(result as ApiFailure, setFooterError);
  }

  async function reopen() {
    setReopening(true);
    setFooterError(null);
    const result = await api.reopenBill(businessId, booking.id);
    setReopening(false);
    setConfirmReopen(false);
    if (result.ok) onBill(result.data.bill);
    else failed(result as ApiFailure, setFooterError);
  }

  const billUrl = `/b/${bill.publicToken}`;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
        <div className="flex flex-col gap-6">
          {cancelled && (
            <Notice tone="calm" title="This booking has been cancelled">
              Its bill is kept as it was and is not changed from here.
            </Notice>
          )}

          {final && (
            <div className="flex flex-col gap-3 rounded-xl border border-lagoon/25 bg-lagoon/8 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm text-ink">
                <strong>{bill.invoiceNumber}</strong> is final
                {bill.finalizedAt ? ` since ${formatCheckedIn(bill.finalizedAt)}` : ''}
                {bill.finalizedBy ? ` (${bill.finalizedBy.name})` : ''}. Charges are fixed; payments
                can still be recorded.
              </p>
              {role === 'OWNER' &&
                (confirmReopen ? (
                  <div className="flex shrink-0 gap-2">
                    <SmallButton tone="danger" pending={reopening} onClick={() => void reopen()}>
                      Reopen
                    </SmallButton>
                    <SmallButton disabled={reopening} onClick={() => setConfirmReopen(false)}>
                      Keep final
                    </SmallButton>
                  </div>
                ) : (
                  <SmallButton onClick={() => setConfirmReopen(true)}>
                    Reopen to correct
                  </SmallButton>
                ))}
            </div>
          )}

          <RoomCharge
            businessId={businessId}
            booking={booking}
            bill={bill}
            locked={locked}
            onBill={onBill}
            onFailed={failed}
          />

          <Extras
            businessId={businessId}
            booking={booking}
            bill={bill}
            menu={menu}
            locked={locked}
            onBill={onBill}
            onFailed={failed}
          />

          <Payments
            businessId={businessId}
            booking={booking}
            bill={bill}
            cancelled={cancelled}
            onBill={onBill}
            onFailed={failed}
          />

          <Totals bill={bill} source={booking.source} />
        </div>
      </div>

      <footer className="flex flex-col gap-3 border-t border-sand-deep bg-porcelain px-6 py-4">
        {footerError && (
          <p role="alert" className="text-sm font-medium text-rust">
            {footerError}
          </p>
        )}
        {!final && !cancelled && bill.problems.length > 0 && (
          <p className="text-sm text-ink-soft">{bill.problems[0]}</p>
        )}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap gap-2">
            <Link
              href={billUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-sand-deep bg-porcelain px-3.5 text-sm font-medium text-ink no-underline transition-colors hover:bg-sand-soft focus-ring"
            >
              View guest’s bill ↗
            </Link>
            {!cancelled && (
              <SmallButton onClick={onSendWhatsApp}>
                <WhatsAppIcon className="size-4 text-[#1f8f4e]" />
                Send on WhatsApp
              </SmallButton>
            )}
          </div>
          {!final && !cancelled && (
            <button
              type="button"
              onClick={() => void finalize()}
              disabled={finalizing || bill.problems.length > 0}
              aria-busy={finalizing || undefined}
              className="inline-flex min-h-12 items-center justify-center rounded-xl bg-lagoon px-5 text-base font-semibold text-porcelain transition-colors hover:bg-lagoon-dark focus-ring disabled:cursor-not-allowed disabled:opacity-45"
            >
              {finalizing ? 'Finalising…' : 'Finalise bill'}
            </button>
          )}
        </div>
      </footer>
    </div>
  );
}

type Failed = (failure: ApiFailure, set: (message: string) => void) => void;

function Section({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3">
      <div>
        <h3 className="font-semibold text-ink">{title}</h3>
        {hint && <p className="text-sm text-ink-soft">{hint}</p>}
      </div>
      <div className="flex flex-col gap-4 rounded-2xl border border-sand-deep bg-porcelain p-4 sm:p-5">
        {children}
      </div>
    </section>
  );
}

function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="flex w-full gap-1 rounded-xl border border-sand-deep bg-sand-soft p-1 sm:w-fit"
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          disabled={disabled}
          onClick={() => onChange(option.value)}
          className={`min-h-10 flex-1 rounded-lg px-3 text-sm font-medium transition-colors focus-ring disabled:cursor-not-allowed sm:flex-initial ${
            value === option.value
              ? 'bg-porcelain text-lagoon shadow-sm'
              : 'text-ink-soft hover:text-ink'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function InlineError({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-sm font-medium text-rust break-anywhere">
      {children}
    </p>
  );
}

const inputClass = (error: boolean) =>
  `w-full min-w-0 rounded-xl border bg-porcelain px-3.5 py-2.5 text-base text-ink outline-none transition-colors placeholder:text-ink-soft/55 focus-visible:ring-2 disabled:bg-sand-soft disabled:text-ink-soft ${
    error
      ? 'border-rust focus-visible:ring-rust/20'
      : 'border-sand-deep focus-visible:border-lagoon focus-visible:ring-lagoon/40'
  }`;

/* ------------------------------------------------------------------ *
 * Room charge
 * ------------------------------------------------------------------ */

function RoomCharge({
  businessId,
  booking,
  bill,
  locked,
  onBill,
  onFailed,
}: {
  businessId: string;
  booking: Booking;
  bill: Bill;
  locked: boolean;
  onBill: (bill: Bill) => void;
  onFailed: Failed;
}) {
  const [currency, setCurrency] = useState<Currency>(bill.room.currency);
  const [collectedBy, setCollectedBy] = useState<PaymentCollector>(bill.room.collectedBy);
  const [basis, setBasis] = useState<'TOTAL' | 'NIGHT'>('TOTAL');
  const [amount, setAmount] = useState(amountInput(bill.room.amount));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const typed = amount.trim() ? parseAmount(amount) : null;
  const total = typed === null ? null : basis === 'NIGHT' ? typed * booking.nights : typed;
  const dirty =
    currency !== bill.room.currency ||
    collectedBy !== bill.room.collectedBy ||
    total !== bill.room.amount;
  const rate = bill.room.rate;
  const inRupees = total !== null && currency === 'USD' ? toLkr(total, 'USD', rate) : null;
  const channel = sourceLabel(booking.source);
  const quote = bill.room.quote;
  const [pricing, setPricing] = useState(false);

  /** Puts the charge back on the room prices: worked out, and following the stay. */
  async function applyPrices() {
    setPricing(true);
    setError(null);
    const result = await api.setBillRoom(businessId, booking.id, { usePrices: true });
    setPricing(false);
    if (result.ok) {
      onBill(result.data.bill);
      setBasis('TOTAL');
      setCurrency(result.data.bill.room.currency);
      setAmount(amountInput(result.data.bill.room.amount));
      return;
    }
    onFailed(result as ApiFailure, setError);
  }

  async function save() {
    if (amount.trim() && typed === null) {
      setError('Enter an amount like 54000 or 180.50.');
      return;
    }
    setSaving(true);
    setError(null);
    const result = await api.setBillRoom(businessId, booking.id, {
      amount: total === null ? null : amountInput(total),
      currency,
      collectedBy,
    });
    setSaving(false);
    if (result.ok) {
      onBill(result.data.bill);
      setBasis('TOTAL');
      setAmount(amountInput(result.data.bill.room.amount));
      return;
    }
    const failure = result as ApiFailure;
    const fields = errorsFrom(failure.detail);
    if (fields) setError(Object.values(fields)[0] ?? friendly(failure, 'save-bill'));
    else onFailed(failure, setError);
  }

  return (
    <Section
      title="Room"
      hint={
        collectedBy === 'CHANNEL'
          ? `${channel} took the room charge from the guest. It is shown for the record and not owed to the villa.`
          : 'The charge for the whole stay. Booking.com prices in US dollars convert at your dollar rate.'
      }
    >
      <div className="flex flex-col gap-1.5">
        <p className="text-sm font-medium text-ink">Who takes the room charge?</p>
        <Segmented
          label="Who takes the room charge"
          value={collectedBy}
          disabled={locked}
          onChange={setCollectedBy}
          options={[
            { value: 'VILLA', label: 'Guest pays the villa' },
            {
              value: 'CHANNEL',
              label: booking.source === 'DIRECT' ? 'Paid to a channel' : `Paid to ${channel}`,
            },
          ]}
        />
      </div>

      {quote && (
        <div
          data-room-prices=""
          className={`rounded-xl px-3.5 py-3 text-sm ${
            bill.room.fromPrices ? 'bg-lagoon/8' : 'border border-sand-deep bg-sand-soft/60'
          }`}
        >
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <p className="font-medium text-ink">
              {bill.room.fromPrices ? 'From room prices' : 'At room prices'}
              {quote.total !== null && (
                <span className="ml-2 tabular-nums">{priceText(quote.total, quote.currency)}</span>
              )}
            </p>
            {!locked &&
              quote.total !== null &&
              (!bill.room.fromPrices ||
                quote.total !== bill.room.amount ||
                quote.currency !== bill.room.currency) && (
                <SmallButton pending={pricing} onClick={() => void applyPrices()}>
                  {bill.room.fromPrices ? 'Use today’s prices' : 'Use room prices'}
                </SmallButton>
              )}
          </div>
          <ul className="mt-1 flex flex-col gap-0.5 text-xs text-ink-soft">
            {quote.runs.map((run) => (
              <li key={run.from} className={run.amount === null ? 'text-rust' : ''}>
                {runText(run, quote.currency)}
              </li>
            ))}
          </ul>
          <p className="mt-1.5 text-xs text-ink-soft">
            {quote.total === null ? (
              <>
                Some nights have no price.{' '}
                <Link href={`/app/${businessId}/prices`} className="underline underline-offset-2">
                  Set them under Room prices
                </Link>
                , or type the charge.
              </>
            ) : bill.room.fromPrices ? (
              quote.total !== bill.room.amount ? (
                'The prices changed after this stay was booked; the charge keeps what the guest was quoted.'
              ) : (
                'Follows the stay if its dates or room change. Typing a charge makes it yours.'
              )
            ) : (
              'This charge was typed, so it stays as it is when the stay changes.'
            )}
          </p>
        </div>
      )}

      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (dirty && !locked) void save();
        }}
        className="flex flex-col gap-3"
      >
        <div className="flex flex-wrap items-end gap-3">
          <Segmented
            label="Currency"
            value={currency}
            disabled={locked}
            onChange={setCurrency}
            options={[
              { value: 'LKR', label: 'LKR' },
              { value: 'USD', label: 'USD $' },
            ]}
          />
          {booking.nights > 1 && (
            <Segmented
              label="Amount is"
              value={basis}
              disabled={locked}
              onChange={setBasis}
              options={[
                { value: 'TOTAL', label: 'Whole stay' },
                { value: 'NIGHT', label: 'Per night' },
              ]}
            />
          )}
        </div>
        <div className="flex gap-2">
          <label htmlFor="bill-room-amount" className="sr-only">
            Room charge
          </label>
          <input
            id="bill-room-amount"
            inputMode="decimal"
            autoComplete="off"
            disabled={locked}
            value={amount}
            onChange={(event) => {
              setAmount(event.target.value);
              if (error) setError(null);
            }}
            placeholder={currency === 'USD' ? '180.00' : '54000'}
            aria-invalid={error ? true : undefined}
            className={inputClass(Boolean(error))}
          />
          {!locked && (
            <SmallButton type="submit" pending={saving} disabled={!dirty}>
              {dirty ? 'Save' : 'Saved'}
            </SmallButton>
          )}
        </div>
        {error && <InlineError>{error}</InlineError>}
        <p className="text-sm text-ink-soft">
          {total !== null && basis === 'NIGHT' && (
            <>
              {formatMoney(typed!, currency)} × {booking.nights} nights ={' '}
              <strong className="text-ink">{formatMoney(total, currency)}</strong>
              {currency === 'USD' ? ' · ' : ''}
            </>
          )}
          {currency === 'USD' &&
            (rate === null ? (
              <span className="font-medium text-rust">
                No dollar rate yet.{' '}
                <Link
                  href={`/app/${businessId}/menu#rate`}
                  className="underline underline-offset-2"
                >
                  Set it on Menu &amp; rates
                </Link>
                .
              </span>
            ) : (
              <>
                at {formatRate(rate)} {bill.room.rateLocked ? '(kept from finalising)' : '(today)'}
                {inRupees !== null && (
                  <>
                    {' '}
                    = <strong className="text-ink">{formatMoney(inRupees)}</strong>
                  </>
                )}
              </>
            ))}
        </p>
      </form>
    </Section>
  );
}

/* ------------------------------------------------------------------ *
 * Extras
 * ------------------------------------------------------------------ */

function Extras({
  businessId,
  booking,
  bill,
  menu,
  locked,
  onBill,
  onFailed,
}: {
  businessId: string;
  booking: Booking;
  bill: Bill;
  menu: MenuItem[];
  locked: boolean;
  onBill: (bill: Bill) => void;
  onFailed: Failed;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [custom, setCustom] = useState({ description: '', price: '', quantity: 1 });
  const [customErrors, setCustomErrors] = useState<Record<string, string | undefined>>({});
  // One key per pending add, kept across a retry until it is answered.
  const keys = useRef(new Map<string, string>());

  function keyFor(slot: string) {
    const existing = keys.current.get(slot);
    if (existing) return existing;
    const next = newRequestKey();
    keys.current.set(slot, next);
    return next;
  }

  async function addDish(item: MenuItem) {
    if (busy) return;
    setBusy(item.id);
    setError(null);
    const slot = `dish:${item.id}`;
    const result = await api.addBillLine(businessId, booking.id, {
      menuItemId: item.id,
      quantity: 1,
      requestKey: keyFor(slot),
    });
    setBusy(null);
    if (result.ok) {
      keys.current.delete(slot);
      onBill(result.data.bill);
      return;
    }
    const failure = result as ApiFailure;
    if (!isTemporary(failure)) keys.current.delete(slot);
    const fields = errorsFrom(failure.detail);
    if (fields) setError(Object.values(fields)[0] ?? friendly(failure, 'save-bill'));
    else onFailed(failure, setError);
  }

  async function addCustom() {
    if (busy) return;
    const errors: Record<string, string> = {};
    if (!custom.description.trim()) errors.description = 'Say what the charge is for.';
    const price = parseAmount(custom.price);
    if (price === null || price === 0) errors.unitPrice = 'Enter the price in rupees.';
    setCustomErrors(errors);
    if (Object.keys(errors).length) return;

    setBusy('custom');
    setError(null);
    const result = await api.addBillLine(businessId, booking.id, {
      description: custom.description,
      unitPrice: custom.price,
      quantity: custom.quantity,
      requestKey: keyFor('custom'),
    });
    setBusy(null);
    if (result.ok) {
      keys.current.delete('custom');
      onBill(result.data.bill);
      setCustom({ description: '', price: '', quantity: 1 });
      return;
    }
    const failure = result as ApiFailure;
    if (!isTemporary(failure)) keys.current.delete('custom');
    const fields = errorsFrom(failure.detail);
    if (fields) setCustomErrors(fields);
    else onFailed(failure, setError);
  }

  async function remove(lineId: string) {
    if (busy) return;
    setBusy(lineId);
    setError(null);
    const result = await api.removeBillLine(businessId, booking.id, lineId);
    setBusy(null);
    if (result.ok) onBill(result.data.bill);
    else onFailed(result as ApiFailure, setError);
  }

  return (
    <Section
      title="Extras"
      hint="From the paid menu, or anything else. Free breakfast is included and never charged."
    >
      {bill.lines.length === 0 ? (
        <p className="text-sm text-ink-soft">No extras yet.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-sand-deep">
          {bill.lines.map((line) => (
            <li
              key={line.id}
              className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
            >
              <div className="min-w-0">
                <p className="font-medium text-ink break-anywhere">{line.description}</p>
                <p className="text-xs text-ink-soft">
                  {line.quantity} × {formatMoney(line.unitPrice)}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className="text-sm font-semibold tabular-nums text-ink">
                  {formatMoney(line.total)}
                </span>
                {!locked && (
                  <button
                    type="button"
                    onClick={() => void remove(line.id)}
                    disabled={busy !== null}
                    aria-label={`Remove ${line.description}`}
                    className="inline-flex size-9 items-center justify-center rounded-lg text-ink-soft transition-colors hover:bg-rust/10 hover:text-rust focus-ring disabled:opacity-40"
                  >
                    ×
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {error && <InlineError>{error}</InlineError>}

      {!locked && (
        <>
          {menu.length > 0 && (
            <div className="flex flex-col gap-2 border-t border-sand-deep pt-4">
              <p className="text-sm font-medium text-ink">Add from the paid menu</p>
              <div className="flex flex-wrap gap-2">
                {menu.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => void addDish(item)}
                    disabled={busy !== null}
                    aria-busy={busy === item.id || undefined}
                    className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-sand-deep bg-sand-soft px-3 text-sm text-ink transition-colors hover:border-lagoon/40 hover:bg-lagoon/8 focus-ring disabled:opacity-50"
                  >
                    <span className="font-medium">{item.name}</span>
                    <span className="text-xs text-ink-soft tabular-nums">
                      {formatMoney(item.price)}
                    </span>
                    <span aria-hidden="true" className="text-lagoon">
                      {busy === item.id ? '…' : '+'}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <form
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void addCustom();
            }}
            className="flex flex-col gap-2 border-t border-sand-deep pt-4"
          >
            <p className="text-sm font-medium text-ink">Something else</p>
            <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_8rem_5rem_auto]">
              <input
                aria-label="What the charge is for"
                placeholder="Airport pickup"
                maxLength={80}
                value={custom.description}
                onChange={(event) => setCustom({ ...custom, description: event.target.value })}
                aria-invalid={customErrors.description ? true : undefined}
                className={inputClass(Boolean(customErrors.description))}
              />
              <input
                aria-label="Price in rupees"
                inputMode="decimal"
                placeholder="LKR"
                value={custom.price}
                onChange={(event) => setCustom({ ...custom, price: event.target.value })}
                aria-invalid={customErrors.unitPrice ? true : undefined}
                className={inputClass(Boolean(customErrors.unitPrice))}
              />
              <input
                aria-label="How many"
                type="number"
                min={1}
                max={99}
                value={custom.quantity}
                onChange={(event) =>
                  setCustom({
                    ...custom,
                    quantity: Math.min(
                      99,
                      Math.max(1, Math.floor(Number(event.target.value) || 1)),
                    ),
                  })
                }
                className={inputClass(Boolean(customErrors.quantity))}
              />
              <SmallButton
                type="submit"
                pending={busy === 'custom'}
                disabled={busy !== null && busy !== 'custom'}
              >
                Add
              </SmallButton>
            </div>
            {Object.values(customErrors)
              .filter(Boolean)
              .map((message) => (
                <InlineError key={message}>{message}</InlineError>
              ))}
          </form>
        </>
      )}
    </Section>
  );
}

/* ------------------------------------------------------------------ *
 * Payments
 * ------------------------------------------------------------------ */

const METHODS: PaymentMethod[] = ['CASH', 'CARD', 'BANK_TRANSFER', 'OTHER'];

export function Payments({
  businessId,
  booking,
  bill,
  cancelled,
  onBill,
  onFailed,
}: {
  businessId: string;
  booking: Booking;
  bill: Bill;
  cancelled: boolean;
  onBill: (bill: Bill) => void;
  onFailed: Failed;
}) {
  const due = bill.totals.due;
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('CASH');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const requestKey = useRef<string | null>(null);

  const canTake = !cancelled && due !== null && due > 0;

  async function record() {
    if (saving) return;
    const cents = parseAmount(amount);
    if (cents === null || cents === 0) {
      setError('Enter the amount received in rupees, like 25000.');
      return;
    }
    if (due !== null && cents > due) {
      setError(`That is more than the balance of ${formatMoney(due)}.`);
      return;
    }
    requestKey.current ??= newRequestKey();
    setSaving(true);
    setError(null);
    const result = await api.addPayment(businessId, booking.id, {
      amount,
      method,
      note: note.trim() || null,
      requestKey: requestKey.current,
    });
    setSaving(false);
    if (result.ok) {
      requestKey.current = null;
      onBill(result.data.bill);
      setAmount('');
      setNote('');
      return;
    }
    const failure = result as ApiFailure;
    // Kept only when trying again could still be the same payment.
    if (!isTemporary(failure)) requestKey.current = null;
    const fields = errorsFrom(failure.detail);
    if (fields) setError(Object.values(fields)[0] ?? friendly(failure, 'save-bill'));
    else if (failure.status === 0) {
      setError(
        'The connection dropped and we could not confirm the payment. Press Record again - if it was saved, it will not be recorded twice.',
      );
    } else onFailed(failure, setError);
  }

  async function remove(paymentId: string) {
    setRemoving(paymentId);
    setError(null);
    const result = await api.removePayment(businessId, booking.id, paymentId);
    setRemoving(null);
    if (result.ok) onBill(result.data.bill);
    else onFailed(result as ApiFailure, setError);
  }

  return (
    <Section title="Payments" hint="Money the villa received, in rupees.">
      {bill.payments.length === 0 ? (
        <p className="text-sm text-ink-soft">Nothing received yet.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-sand-deep">
          {bill.payments.map((payment) => (
            <li
              key={payment.id}
              className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
            >
              <div className="min-w-0">
                <p className="font-medium text-ink">{METHOD_LABEL[payment.method]}</p>
                <p className="text-xs text-ink-soft break-anywhere">
                  {formatCheckedIn(payment.receivedAt)}
                  {payment.receivedBy ? ` · ${payment.receivedBy.name}` : ''}
                  {payment.note ? ` · ${payment.note}` : ''}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className="text-sm font-semibold tabular-nums text-ink">
                  {formatMoney(payment.amount)}
                </span>
                {bill.status === 'OPEN' && !cancelled && (
                  <button
                    type="button"
                    onClick={() => void remove(payment.id)}
                    disabled={removing !== null}
                    aria-label={`Remove the ${METHOD_LABEL[payment.method].toLowerCase()} payment of ${formatMoney(payment.amount)}`}
                    className="inline-flex size-9 items-center justify-center rounded-lg text-ink-soft transition-colors hover:bg-rust/10 hover:text-rust focus-ring disabled:opacity-40"
                  >
                    ×
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {canTake && (
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void record();
          }}
          className="flex flex-col gap-2.5 border-t border-sand-deep pt-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-medium text-ink">Record a payment</p>
            <button
              type="button"
              onClick={() => setAmount(amountInput(due))}
              className="rounded text-xs font-medium text-lagoon underline underline-offset-2 focus-ring"
            >
              Fill the balance ({formatMoney(due!)})
            </button>
          </div>
          <Segmented
            label="Payment method"
            value={method}
            onChange={setMethod}
            options={METHODS.map((value) => ({ value, label: METHOD_LABEL[value] }))}
          />
          <div className="grid gap-2 sm:grid-cols-[10rem_minmax(0,1fr)_auto]">
            <input
              aria-label="Amount received in rupees"
              inputMode="decimal"
              placeholder="LKR"
              value={amount}
              onChange={(event) => {
                setAmount(event.target.value);
                if (error) setError(null);
              }}
              aria-invalid={error ? true : undefined}
              className={inputClass(Boolean(error))}
            />
            <input
              aria-label="Note (optional)"
              placeholder="Note (optional), e.g. card ending 4242"
              maxLength={120}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              className={inputClass(false)}
            />
            <SmallButton type="submit" pending={saving}>
              Record
            </SmallButton>
          </div>
        </form>
      )}
      {error && <InlineError>{error}</InlineError>}
    </Section>
  );
}

/* ------------------------------------------------------------------ *
 * Totals
 * ------------------------------------------------------------------ */

export function Totals({ bill, source }: { bill: Bill; source: Booking['source'] }) {
  const { totals } = bill;
  const byChannel = bill.room.collectedBy === 'CHANNEL';
  const row = (label: string, value: number | null, strong = false) => (
    <div
      className={`flex items-baseline justify-between gap-3 ${strong ? 'text-ink' : 'text-ink-soft'}`}
    >
      <dt className={strong ? 'font-semibold' : ''}>{label}</dt>
      <dd className={`tabular-nums ${strong ? 'font-semibold' : ''}`}>
        {value === null ? '—' : formatMoney(value)}
      </dd>
    </div>
  );

  return (
    <dl className="flex flex-col gap-2 rounded-2xl bg-ink px-5 py-4 text-sm text-porcelain [&_dd]:text-porcelain [&_dt]:text-porcelain/75">
      {row(byChannel ? `Room (paid to ${sourceLabel(source)})` : 'Room', totals.room)}
      {row('Extras', totals.extras)}
      {row('Total', totals.total, true)}
      {byChannel &&
        totals.paidToChannel !== null &&
        row(`Less paid to ${sourceLabel(source)}`, -totals.paidToChannel)}
      {row('Received by the villa', -totals.paid)}
      <div className="mt-1 flex items-baseline justify-between gap-3 border-t border-porcelain/20 pt-3">
        <dt className="text-base font-semibold !text-porcelain">Balance due</dt>
        <dd className="font-display text-2xl tabular-nums">
          {totals.due === null ? '—' : formatMoney(Math.max(totals.due, 0))}
        </dd>
      </div>
      <p className="text-xs text-porcelain/60">
        {COLLECTOR_LABEL[bill.room.collectedBy]} takes the room charge.
      </p>
    </dl>
  );
}
