import { MessageKind } from '@prisma/client';

/**
 * The words a villa sends its guests, and the blanks filled in for each stay.
 *
 * Every kind has a standard wording here, so a villa that never opens the
 * settings still has something good to send. An owner may replace any of
 * them; resetting goes back to these.
 *
 * The web app fills the blanks, because it is the web app that opens
 * WhatsApp. The API's part is to refuse wording with a blank it would not
 * know how to fill, so a guest is never sent "{chekin_time}".
 */

export const MESSAGE_KINDS = [
  MessageKind.BOOKING_CONFIRMATION,
  MessageKind.PRE_ARRIVAL,
  MessageKind.WELCOME,
  MessageKind.THANK_YOU,
  MessageKind.BILL,
] as const;

export const MAX_TEMPLATE = 1000;

/** The blanks a template may use. The web app fills exactly these. */
export const PLACEHOLDERS = [
  'guest',
  'firstName',
  'villa',
  'room',
  'arrival',
  'departure',
  'nights',
] as const;

/** The bill's own blanks, which only the bill message may use. */
export const BILL_PLACEHOLDERS = ['invoice', 'billTotal', 'billDue', 'billLink'] as const;

/** The blanks one kind of message may use. */
export function placeholdersFor(kind: MessageKind): readonly string[] {
  return kind === MessageKind.BILL ? [...PLACEHOLDERS, ...BILL_PLACEHOLDERS] : PLACEHOLDERS;
}

export const DEFAULT_TEMPLATES: Record<MessageKind, string> = {
  BOOKING_CONFIRMATION:
    'Hello {firstName}, thank you for booking {villa}! Your stay in {room} is confirmed from {arrival} to {departure} ({nights}). We look forward to welcoming you.',
  PRE_ARRIVAL:
    'Hello {firstName}, we are looking forward to seeing you at {villa} on {arrival}. Check-in is from 2 PM. Reply here if you would like directions or an airport pickup.',
  WELCOME:
    'Welcome to {villa}, {firstName}! You are in {room} until {departure}. If you need anything during your stay, just message us here.',
  THANK_YOU:
    'Thank you for staying with us at {villa}, {firstName}. We hope you had a wonderful time, and we would love to welcome you back.',
  BILL:
    'Hello {firstName}, thank you for staying at {villa}! Your bill {invoice} comes to {billTotal}, with {billDue} to pay. You can view and download it here: {billLink}',
};

/**
 * What is wrong with a wording, as one sentence for the owner, or null.
 *
 * `{word}` is a blank. Braces around anything else are left alone - a
 * smiley "{:" is text - but a blank with a name it does not know is refused,
 * because that is a typo that would reach a guest.
 */
export function templateProblem(kind: MessageKind, body: string): string | null {
  const trimmed = body.trim();
  if (trimmed === '') return 'Write the message the guest will receive.';
  if (trimmed.length > MAX_TEMPLATE) return `Use at most ${MAX_TEMPLATE} characters.`;

  const allowed = placeholdersFor(kind);
  const unknown = new Set<string>();
  for (const match of trimmed.matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) {
    if (!allowed.includes(match[1])) unknown.add(match[1]);
  }

  if (unknown.size > 0) {
    const names = [...unknown].map((name) => `{${name}}`).join(', ');
    const verb = unknown.size === 1 ? 'is' : 'are';
    return `${names} ${verb} not a detail SeranDesk can fill in. Use ${allowed.map((name) => `{${name}}`).join(', ')}.`;
  }

  return null;
}
