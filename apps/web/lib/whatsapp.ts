/**
 * WhatsApp click-to-chat, in the browser.
 *
 * SeranDesk does not send anything itself: it writes the message out, and a
 * `wa.me` link opens the villa's own WhatsApp - the app on a phone, WhatsApp
 * Desktop or Web on a computer - with the guest and the words already in
 * place. Staff press Send there. Nothing needs Meta's approval, nothing
 * costs anything, and the guest's reply arrives in the villa's WhatsApp.
 *
 * `normalizePhone` and `templateProblem` mirror the API's
 * (`apps/api/src/common/phone.ts`, `apps/api/src/bookings/message-templates.ts`)
 * so what the desk is shown before saving is exactly what is saved.
 */

import type { Bill, Booking, MessageKind, MessageTemplate } from './api';
import { formatMoney } from './billing';
import { formatStayDate, nextDay } from './messages';

/* ------------------------------------------------------------------ *
 * Phone numbers
 * ------------------------------------------------------------------ */

export const DEFAULT_CALLING_CODE = '94';
const E164 = /^\+[1-9][0-9]{6,14}$/;

export const PHONE_HINT = 'Enter the guest’s mobile number, like +94 77 123 4567 or 077 123 4567.';

/** The number in E.164 ("+94771234567"), or null when it cannot be one. */
export function normalizePhone(raw: string, callingCode = DEFAULT_CALLING_CODE): string | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  if (!/^\+?[0-9 ()\-./]+$/.test(trimmed)) return null;

  let digits = trimmed.replace(/[^0-9]/g, '');
  let e164: string;

  if (trimmed.startsWith('+')) {
    e164 = `+${digits}`;
  } else if (digits.startsWith('00')) {
    e164 = `+${digits.slice(2)}`;
  } else if (digits.startsWith('0')) {
    digits = digits.replace(/^0+/, '');
    if (digits.length < 6) return null;
    e164 = `+${callingCode}${digits}`;
  } else if (digits.startsWith(callingCode) && digits.length > 10) {
    e164 = `+${digits}`;
  } else if (digits.length <= 10) {
    if (digits.length < 6) return null;
    e164 = `+${callingCode}${digits}`;
  } else {
    e164 = `+${digits}`;
  }

  return E164.test(e164) ? e164 : null;
}

/** A stored number as people read it: "+94 77 123 4567". */
export function formatPhone(e164: string): string {
  const sriLanka = /^\+94(\d{2})(\d{3})(\d{4})$/.exec(e164);
  if (sriLanka) return `+94 ${sriLanka[1]} ${sriLanka[2]} ${sriLanka[3]}`;
  return e164;
}

/* ------------------------------------------------------------------ *
 * The messages
 * ------------------------------------------------------------------ */

export const MESSAGE_KINDS: MessageKind[] = [
  'BOOKING_CONFIRMATION',
  'PRE_ARRIVAL',
  'WELCOME',
  'THANK_YOU',
  'BILL',
];

export const KIND_META: Record<MessageKind, { label: string; short: string; when: string }> = {
  BOOKING_CONFIRMATION: {
    label: 'Booking confirmation',
    short: 'Confirmation',
    when: 'Right after the booking is made.',
  },
  PRE_ARRIVAL: {
    label: 'Before arrival',
    short: 'Before arrival',
    when: 'The day before the guest arrives.',
  },
  WELCOME: {
    label: 'Welcome',
    short: 'Welcome',
    when: 'When the guest checks in.',
  },
  THANK_YOU: {
    label: 'Thank you',
    short: 'Thank you',
    when: 'On the day the guest leaves.',
  },
  BILL: {
    label: 'Bill',
    short: 'Bill',
    when: 'With a link to the guest’s bill, to view or download.',
  },
};

/** The blanks a template may use, with what each becomes. */
export const PLACEHOLDERS: { key: string; meaning: string }[] = [
  { key: 'firstName', meaning: 'Guest’s first name' },
  { key: 'guest', meaning: 'Guest’s full name' },
  { key: 'villa', meaning: 'Your villa’s name' },
  { key: 'room', meaning: 'Room name' },
  { key: 'arrival', meaning: 'Arrival date' },
  { key: 'departure', meaning: 'Departure date' },
  { key: 'nights', meaning: 'Number of nights' },
];

/** The bill's own blanks, which only the bill message may use. */
export const BILL_PLACEHOLDERS: { key: string; meaning: string }[] = [
  { key: 'invoice', meaning: 'Invoice number' },
  { key: 'billTotal', meaning: 'Bill total' },
  { key: 'billDue', meaning: 'Amount still to pay' },
  { key: 'billLink', meaning: 'Link to the bill' },
];

/** The blanks one kind of message may use. */
export function placeholdersFor(kind: MessageKind): { key: string; meaning: string }[] {
  return kind === 'BILL' ? [...PLACEHOLDERS, ...BILL_PLACEHOLDERS] : PLACEHOLDERS;
}

export const MAX_TEMPLATE = 1000;

/** The longest message a link is built for, after the blanks are filled. */
export const MAX_MESSAGE = 1500;

/**
 * The standard wording, the same as the API's. Used only when the villa's
 * own wording could not be loaded, so the desk can still message a guest.
 */
export const STANDARD_TEMPLATES: Record<MessageKind, string> = {
  BOOKING_CONFIRMATION:
    'Hello {firstName}, thank you for booking {villa}! Your stay in {room} is confirmed from {arrival} to {departure} ({nights}). We look forward to welcoming you.',
  PRE_ARRIVAL:
    'Hello {firstName}, we are looking forward to seeing you at {villa} on {arrival}. Check-in is from 2 PM. Reply here if you would like directions or an airport pickup.',
  WELCOME:
    'Welcome to {villa}, {firstName}! You are in {room} until {departure}. If you need anything during your stay, just message us here.',
  THANK_YOU:
    'Thank you for staying with us at {villa}, {firstName}. We hope you had a wonderful time, and we would love to welcome you back.',
  BILL: 'Hello {firstName}, thank you for staying at {villa}! Your bill {invoice} comes to {billTotal}, with {billDue} to pay. You can view and download it here: {billLink}',
};

export function standardTemplates(): MessageTemplate[] {
  return MESSAGE_KINDS.map((kind) => ({
    kind,
    body: STANDARD_TEMPLATES[kind],
    custom: false,
    standard: STANDARD_TEMPLATES[kind],
    updatedAt: null,
  }));
}

/** What is wrong with a wording, as one sentence, or undefined. Mirrors the API. */
export function templateProblem(kind: MessageKind, body: string): string | undefined {
  const trimmed = body.trim();
  if (trimmed === '') return 'Write the message the guest will receive.';
  if (trimmed.length > MAX_TEMPLATE) return `Use at most ${MAX_TEMPLATE} characters.`;

  const known = placeholdersFor(kind).map((entry) => entry.key);
  const unknown = new Set<string>();
  for (const match of trimmed.matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) {
    if (!known.includes(match[1])) unknown.add(match[1]);
  }
  if (unknown.size > 0) {
    const names = [...unknown].map((name) => `{${name}}`).join(', ');
    return `${names} ${unknown.size === 1 ? 'is' : 'are'} not a detail SeranDesk can fill in. Use ${known
      .map((name) => `{${name}}`)
      .join(', ')}.`;
  }
  return undefined;
}

/**
 * The name a booking from a channel arrives under ("Airbnb booking") is not
 * a person, and "Hello Airbnb" is worse than no name at all.
 */
function isPlaceholderName(name: string): boolean {
  return /\bbooking\b/i.test(name);
}

/** The details a template's blanks are filled from. */
export function valuesFor(booking: Booking, villa: string): Record<string, string> {
  const placeholder = isPlaceholderName(booking.guestName);
  const guest = placeholder ? 'there' : booking.guestName.trim();
  const firstName = placeholder ? 'there' : (guest.split(/\s+/)[0] ?? guest);

  return {
    guest,
    firstName,
    villa,
    room: booking.roomName,
    arrival: formatStayDate(booking.arrival, { year: false }),
    departure: formatStayDate(booking.departure, { year: false }),
    nights: `${booking.nights} ${booking.nights === 1 ? 'night' : 'nights'}`,
  };
}

/**
 * The bill's blanks: its number, total, balance and the guest's link. The
 * link is built on this web app's own address, where the bill page lives.
 */
export function billValues(bill: Bill, origin: string): Record<string, string> {
  const total = bill.totals.total ?? bill.totals.villaCharges ?? 0;
  const due = Math.max(bill.totals.due ?? 0, 0);
  return {
    invoice: bill.invoiceNumber ?? 'for your stay',
    billTotal: formatMoney(total),
    billDue: formatMoney(due),
    billLink: `${origin}/b/${bill.publicToken}`,
  };
}

/** A template with its blanks filled. A blank it does not know is left as written. */
export function renderMessage(body: string, values: Record<string, string>): string {
  return body.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (whole, key: string) =>
    Object.prototype.hasOwnProperty.call(values, key) ? values[key] : whole,
  );
}

/**
 * The message that fits the moment of the stay, so the desk usually only
 * has to press the button.
 */
export function suggestKind(booking: Booking, today: string): MessageKind {
  // A guest who has checked out - early, or on the day - is thanked.
  if (booking.checkedOutAt !== null || booking.departure <= today) return 'THANK_YOU';
  if (booking.arrival <= today) return 'WELCOME';
  if (booking.arrival === nextDay(today)) return 'PRE_ARRIVAL';
  return booking.messagesSent.includes('BOOKING_CONFIRMATION')
    ? 'PRE_ARRIVAL'
    : 'BOOKING_CONFIRMATION';
}

/** The click-to-chat link: the number without its plus, and the text. */
export function whatsappLink(e164: string, text: string): string {
  return `https://wa.me/${e164.replace(/^\+/, '')}?text=${encodeURIComponent(text)}`;
}
