'use client';

import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, logoUrl, type PublicBill } from '@/lib/api';
import { METHOD_LABEL, formatMoney, formatRate } from '@/lib/billing';
import { formatStayDate, sourceLabel } from '@/lib/messages';
import { formatPhone } from '@/lib/whatsapp';

/**
 * The guest's bill, opened from the link in the WhatsApp message.
 *
 * No sign-in: the long random token in the address is the access, and the
 * page shows only what belongs on an invoice - no phone number, no notes, no
 * staff names. It prints cleanly on one A4 page, and "Save as PDF" is the
 * browser's own print dialog, which every phone and computer already has.
 *
 * A bill that is not yet final says so plainly, so a guest never mistakes a
 * running total for the final invoice.
 */

type State =
  | { kind: 'loading' }
  | { kind: 'missing' }
  | { kind: 'failed'; message: string }
  | { kind: 'ready'; bill: PublicBill };

const TOKEN = /^[0-9a-f]{64}$/;

export default function PublicBillPage() {
  const params = useParams<{ token: string }>();
  const token = typeof params?.token === 'string' ? params.token.toLowerCase() : '';
  const [state, setState] = useState<State>(() =>
    TOKEN.test(token) ? { kind: 'loading' } : { kind: 'missing' },
  );
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!TOKEN.test(token)) return;
    let cancelled = false;
    void (async () => {
      const result = await api.publicBill(token);
      if (cancelled) return;
      if (result.ok) setState({ kind: 'ready', bill: result.data.bill });
      else if (result.status === 404) setState({ kind: 'missing' });
      else
        setState({
          kind: 'failed',
          message:
            result.status === 0
              ? 'The connection dropped before the bill arrived. Check your internet and try again.'
              : 'The bill could not be loaded just now. Please try again in a moment.',
        });
    })();
    return () => {
      cancelled = true;
    };
  }, [token, attempt]);

  useEffect(() => {
    if (state.kind !== 'ready') return;
    const { bill } = state;
    document.title = `${bill.invoiceNumber ? `Invoice ${bill.invoiceNumber}` : 'Bill'} · ${bill.villa}`;
  }, [state]);

  return (
    <main className="min-h-dvh bg-sand-soft px-4 py-8 sm:py-12 print:bg-white print:p-0">
      <div className="mx-auto w-full max-w-2xl">
        {state.kind === 'loading' && (
          <p role="status" className="py-24 text-center text-ink-soft">
            Opening your bill…
          </p>
        )}
        {state.kind === 'missing' && (
          <Message title="This bill link is not valid">
            The link may have been copied incompletely. Please ask the villa to send it again.
          </Message>
        )}
        {state.kind === 'failed' && (
          <Message
            title="Your bill did not load"
            action={
              <button
                type="button"
                onClick={() => {
                  setState({ kind: 'loading' });
                  setAttempt((n) => n + 1);
                }}
                className="mt-5 inline-flex min-h-11 items-center rounded-lg bg-lagoon px-4 text-sm font-semibold text-porcelain hover:bg-lagoon-dark focus-ring"
              >
                Try again
              </button>
            }
          >
            {state.message}
          </Message>
        )}
        {state.kind === 'ready' && <Invoice bill={state.bill} />}
      </div>
    </main>
  );
}

function Message({
  title,
  children,
  action,
}: {
  title: string;
  children: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div
      role="alert"
      className="rounded-2xl border border-sand-deep bg-porcelain px-6 py-10 text-center"
    >
      <h1 className="font-display text-2xl text-ink">{title}</h1>
      <p className="mx-auto mt-2 max-w-md text-ink-soft">{children}</p>
      {action}
    </div>
  );
}

function Invoice({ bill }: { bill: PublicBill }) {
  const final = bill.status === 'FINAL';
  const byChannel = bill.room.collectedBy === 'CHANNEL';
  const channel = sourceLabel(bill.source);
  const { totals } = bill;
  const due = totals.due === null ? null : Math.max(totals.due, 0);

  return (
    <>
      <div className="mb-4 flex justify-end gap-2 print:hidden">
        <button
          type="button"
          onClick={() => window.print()}
          className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-lagoon px-4 text-sm font-semibold text-porcelain transition-colors hover:bg-lagoon-dark focus-ring"
        >
          Print or save as PDF
        </button>
      </div>

      <article className="rounded-2xl border border-sand-deep bg-porcelain px-6 py-8 shadow-sm sm:px-10 sm:py-10 print:rounded-none print:border-0 print:px-0 print:py-0 print:shadow-none">
        {!final && (
          <p className="mb-6 rounded-lg bg-apricot/40 px-4 py-2.5 text-sm font-medium text-ink">
            Draft: this bill is still open and may change before you leave.
          </p>
        )}

        <header className="flex flex-col gap-4 border-b border-sand-deep pb-6 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 items-start gap-4">
            {bill.villaLogo && <VillaLogo logo={bill.villaLogo} />}
            <div className="min-w-0">
              <h1 className="font-display text-3xl text-ink break-anywhere">{bill.villa}</h1>
              <p className="mt-1 text-sm text-ink-soft">{final ? 'Invoice' : 'Bill (draft)'}</p>
              <VillaContact contact={bill.villaContact} />
            </div>
          </div>
          <dl className="text-sm sm:text-right">
            {bill.invoiceNumber && (
              <div>
                <dt className="sr-only">Invoice number</dt>
                <dd className="font-semibold text-ink">{bill.invoiceNumber}</dd>
              </div>
            )}
            {bill.finalizedAt && (
              <div>
                <dt className="sr-only">Date</dt>
                <dd className="text-ink-soft">
                  {new Intl.DateTimeFormat('en-GB', { dateStyle: 'long' }).format(
                    new Date(bill.finalizedAt),
                  )}
                </dd>
              </div>
            )}
          </dl>
        </header>

        <section className="grid gap-4 border-b border-sand-deep py-6 text-sm sm:grid-cols-2">
          <div>
            <p className="text-ink-soft">Guest</p>
            <p className="font-medium text-ink break-anywhere">{bill.guestName}</p>
          </div>
          <div>
            <p className="text-ink-soft">Stay</p>
            <p className="font-medium text-ink">
              {bill.roomName} · {formatStayDate(bill.arrival)} → {formatStayDate(bill.departure)}
            </p>
            <p className="text-ink-soft">
              {bill.nights} {bill.nights === 1 ? 'night' : 'nights'}
            </p>
          </div>
        </section>

        <table className="w-full border-b border-sand-deep text-sm">
          <caption className="sr-only">Charges</caption>
          <thead>
            <tr className="text-left text-ink-soft">
              <th scope="col" className="py-3 font-medium">
                Item
              </th>
              <th scope="col" className="py-3 text-right font-medium">
                Amount
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-sand-deep">
            <tr>
              <td className="py-3 pr-4 text-ink">
                Room, {bill.nights} {bill.nights === 1 ? 'night' : 'nights'}
                {bill.room.amount !== null && bill.room.currency === 'USD' && (
                  <span className="block text-xs text-ink-soft">
                    {formatMoney(bill.room.amount, 'USD')}
                    {bill.room.rate !== null && ` at LKR ${formatRate(bill.room.rate)} per USD`}
                  </span>
                )}
                {byChannel && (
                  <span className="block text-xs text-ink-soft">Paid to {channel}</span>
                )}
              </td>
              <td className="py-3 text-right text-ink tabular-nums">
                {totals.room === null ? '—' : formatMoney(totals.room)}
              </td>
            </tr>
            {bill.lines.map((line, index) => (
              <tr key={index}>
                <td className="py-3 pr-4 text-ink break-anywhere">
                  {line.description}
                  {line.quantity > 1 && (
                    <span className="block text-xs text-ink-soft">
                      {line.quantity} × {formatMoney(line.unitPrice)}
                    </span>
                  )}
                </td>
                <td className="py-3 text-right text-ink tabular-nums">{formatMoney(line.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <dl className="ml-auto flex max-w-xs flex-col gap-2 py-6 text-sm">
          <Line label="Total" value={totals.total} strong />
          {byChannel && totals.paidToChannel !== null && (
            <Line label={`Paid to ${channel}`} value={-totals.paidToChannel} />
          )}
          {bill.payments.map((payment, index) => (
            <Line
              key={index}
              label={`Paid, ${METHOD_LABEL[payment.method].toLowerCase()} · ${new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(new Date(payment.receivedAt))}`}
              value={-payment.amount}
            />
          ))}
          <div className="mt-2 flex items-baseline justify-between gap-4 border-t border-ink pt-3">
            <dt className="font-semibold text-ink">{due === 0 ? 'Paid in full' : 'Balance due'}</dt>
            <dd className="font-display text-2xl text-ink tabular-nums">
              {due === null ? '—' : formatMoney(due)}
            </dd>
          </div>
        </dl>

        <footer className="border-t border-sand-deep pt-6 text-center text-sm text-ink-soft">
          Thank you for staying with us at {bill.villa}.
        </footer>
      </article>
    </>
  );
}

function Line({
  label,
  value,
  strong = false,
}: {
  label: string;
  value: number | null;
  strong?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className={strong ? 'font-semibold text-ink' : 'text-ink-soft'}>{label}</dt>
      <dd className={`tabular-nums ${strong ? 'font-semibold text-ink' : 'text-ink-soft'}`}>
        {value === null ? '—' : formatMoney(value)}
      </dd>
    </div>
  );
}

/** The villa's logo; hidden, not broken, if it cannot be loaded. */
function VillaLogo({ logo }: { logo: NonNullable<PublicBill['villaLogo']> }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- served by the API, already sized
    <img
      src={logoUrl(logo)}
      alt=""
      width={logo.width}
      height={logo.height}
      onError={() => setFailed(true)}
      className="size-16 shrink-0 rounded-2xl object-contain sm:size-20"
    />
  );
}

/** How the guest reaches the villa, as the Owner set it on Settings. */
function VillaContact({ contact }: { contact: PublicBill['villaContact'] }) {
  if (!contact.address && !contact.phone && !contact.email) return null;
  return (
    <address className="mt-3 text-sm leading-relaxed text-ink-soft not-italic">
      {contact.address && <span className="block whitespace-pre-line">{contact.address}</span>}
      {contact.phone && (
        <a
          href={`tel:${contact.phone}`}
          className="block text-ink-soft no-underline hover:text-ink"
        >
          {formatPhone(contact.phone)}
        </a>
      )}
      {contact.email && (
        <a
          href={`mailto:${contact.email}`}
          className="block text-ink-soft no-underline break-anywhere hover:text-ink"
        >
          {contact.email}
        </a>
      )}
    </address>
  );
}
