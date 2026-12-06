/**
 * What a person is told when something goes wrong.
 *
 * The API writes two kinds of message. Some are sentences meant for a person
 * — "This is the last owner of the business." — and those are worth showing.
 * The rest are rule violations in the shape `field: must be …`, which are
 * written for whoever is calling the API, and a server fault produces text
 * that may name internals. Neither belongs on a screen, so this module is the
 * one place that decides which is which.
 *
 * Nothing secret passes through here: tokens are never part of an API error,
 * and the raw text of anything unrecognised is dropped rather than shown.
 */

import type { ApiResult } from './api';

export type ApiFailure = Extract<ApiResult<unknown>, { ok: false }>;

/** A rule violation from the API's validators: "email: must be …". */
const FIELD_RULE = /^[a-zA-Z][a-zA-Z0-9_]*: /;

/** Where the person was, so the fallback can say something specific. */
export type Context =
  | 'sign-in'
  | 'register'
  | 'team'
  | 'rooms'
  | 'add-room'
  | 'bookings'
  | 'calendar'
  | 'availability'
  | 'new-booking'
  | 'cancel-booking'
  | 'block-room'
  | 'change-booking'
  | 'room-prices'
  | 'housekeeping'
  | 'reports'
  | 'cancelled'
  | 'activity'
  | 'tidy-room'
  | 'save-prices'
  | 'save-season'
  | 'remove-season'
  | 'price-quote'
  | 'unblock-room'
  | 'check-in'
  | 'bill'
  | 'settings'
  | 'logo'
  | 'save-bill'
  | 'menu'
  | 'save-menu'
  | 'rate'
  | 'templates'
  | 'save-template'
  | 'guest-phone'
  | 'message-log'
  | 'save-check-in'
  | 'check-out'
  | 'save-check-out'
  | 'undo-check-out'
  | 'channels'
  | 'add-channel'
  | 'sync-channel'
  | 'remove-channel'
  | 'invite'
  | 'resend'
  | 'cancel'
  | 'remove'
  | 'generic';

const FALLBACK: Record<Context, string> = {
  'sign-in': 'We could not sign you in just now. Please try again in a moment.',
  register: 'We could not create your account just now. Please try again in a moment.',
  team: 'We could not load your team just now.',
  rooms: 'We could not load your rooms just now.',
  'add-room': 'We could not add that room just now. Please try again in a moment.',
  bookings: 'We could not load your bookings just now.',
  calendar: 'We could not load the calendar just now.',
  availability: 'We could not check which rooms are free just now.',
  'new-booking': 'We could not save that booking just now. Please try again in a moment.',
  'cancel-booking': 'We could not cancel that booking just now. Please try again in a moment.',
  'block-room': 'We could not block those nights just now. Please try again in a moment.',
  'change-booking': 'We could not change that stay just now. Nothing was changed: try again in a moment.',
  'room-prices': 'We could not load the room prices just now.',
  housekeeping: 'We could not load the rooms just now.',
  reports: 'We could not load the report just now.',
  cancelled: 'We could not load the cancelled stays just now.',
  activity: 'We could not load the activity just now.',
  'tidy-room': 'We could not save that just now. Nothing was changed: try again in a moment.',
  'save-prices': 'We could not save the prices just now. Nothing was changed: try again in a moment.',
  'save-season': 'We could not save that season just now. Nothing was changed: try again in a moment.',
  'remove-season': 'We could not remove that season just now. Please try again in a moment.',
  'price-quote': 'We could not work out the price just now.',
  'unblock-room': 'We could not put the room back on sale just now. Please try again in a moment.',
  templates: 'We could not load the message wording just now.',
  'save-template':
    'We could not save that wording just now. Your text is still here: try again in a moment.',
  'guest-phone': 'We could not save the number just now. Please try again in a moment.',
  'message-log':
    'WhatsApp opened, but we could not note the message just now. It will not show as sent.',
  bill: 'We could not open this bill just now.',
  settings:
    'We could not save the villa’s details just now. What you typed is still here: try again in a moment.',
  logo: 'We could not save the logo just now. Please try again in a moment.',
  'save-bill': 'We could not save that just now. Nothing was lost: try again in a moment.',
  menu: 'We could not load the menu just now.',
  'save-menu':
    'We could not save that dish just now. Your text is still here: try again in a moment.',
  rate: 'We could not update the dollar rate just now. Please try again in a moment.',
  'check-in': 'We could not open this guest’s check-in just now.',
  'save-check-in':
    'We could not save the check-in just now. Nothing was lost: try again in a moment.',
  'check-out': 'We could not open this guest’s check-out just now.',
  'save-check-out':
    'We could not check the guest out just now. Nothing was changed: try again in a moment.',
  'undo-check-out': 'We could not undo the check-out just now. Please try again in a moment.',
  channels: 'We could not load this room’s channel calendars just now.',
  'add-channel': 'We could not add that calendar just now. Please try again in a moment.',
  'sync-channel': 'We could not sync that calendar just now. Please try again in a moment.',
  'remove-channel': 'We could not remove that calendar just now. Please try again in a moment.',
  invite: 'We could not send that invitation just now. Please try again in a moment.',
  resend: 'We could not send a new link just now. Please try again in a moment.',
  cancel: 'We could not cancel that invitation just now. Please try again in a moment.',
  remove: 'We could not remove that person just now. Please try again in a moment.',
  generic: 'Something went wrong. Please try again in a moment.',
};

/**
 * The kind of failure, which is what decides the recovery action offered.
 *
 * `offline` and `server` are both temporary and both worth retrying;
 * `signed-out` needs a sign-in; `denied` and `invalid` are answers, not
 * faults, and retrying the same request will not change them.
 */
export type FailureKind = 'offline' | 'signed-out' | 'denied' | 'invalid' | 'server' | 'unknown';

export function kindOf(failure: ApiFailure): FailureKind {
  if (failure.status === 0) return 'offline';
  if (failure.status === 401) return 'signed-out';
  if (failure.status === 403) return 'denied';
  if (failure.status === 404 || failure.status === 409 || failure.status === 400) return 'invalid';
  if (failure.status >= 500) return 'server';
  return 'unknown';
}

/** True when trying the same thing again could plausibly work. */
export function isTemporary(failure: ApiFailure): boolean {
  const kind = kindOf(failure);
  return kind === 'offline' || kind === 'server' || kind === 'unknown';
}

/**
 * One sentence a person can act on.
 *
 * A human sentence from the API is passed through; a field rule, a server
 * fault and an unreachable API each get wording of our own.
 */
export function friendly(failure: ApiFailure, context: Context = 'generic'): string {
  if (failure.status === 0) {
    return 'We could not reach SeranDesk. Check your connection and try again.';
  }
  if (failure.status === 401) {
    return 'Your session has ended. Please sign in again to continue.';
  }
  if (failure.status >= 500) return FALLBACK[context];

  const raw = failure.error?.trim() ?? '';

  // A rule violation, or nothing we recognise, is replaced rather than shown.
  if (!raw || FIELD_RULE.test(raw)) return FALLBACK[context];

  return raw;
}

/**
 * Sign-in is deliberately vague about which half was wrong: saying "no account
 * with that address" tells anyone who asks which addresses are registered.
 */
export function signInMessage(failure: ApiFailure): string {
  if (failure.status === 401 || failure.status === 400) {
    return 'That email address and password do not match an account. Check both and try again.';
  }
  if (failure.status === 403) {
    return friendly(failure, 'sign-in');
  }
  return friendly(failure, 'sign-in');
}

/* ------------------------------------------------------------------ *
 * Field validation, run in the browser before anything is sent.
 *
 * These mirror the API's rules rather than replacing them: the API is still
 * the authority, and a rule it rejects that we let through is reported
 * beside the field it belongs to.
 * ------------------------------------------------------------------ */

/** The same permissive shape check the API applies. */
const EMAIL_SHAPE = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;

export const MIN_PASSWORD = 12;

export function emailProblem(value: string, label = 'email address'): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return `Enter your ${label}.`;
  if (trimmed.length > 254) return 'That email address is too long.';
  if (!EMAIL_SHAPE.test(trimmed)) return 'Enter a complete email address, like name@property.lk.';
  return undefined;
}

/** The longest a room name may be, matching the API's own rule. */
export const MAX_ROOM_NAME = 60;

/**
 * The one field on the add-room form.
 *
 * Mirrors the API rather than replacing it: a name of spaces is caught here
 * so nothing is sent, and the duplicate rule - which only the database can
 * answer - stays with the API.
 */
export function roomNameProblem(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return 'Enter a room name or number.';
  if (trimmed.length > MAX_ROOM_NAME) {
    return `Use at most ${MAX_ROOM_NAME} characters.`;
  }
  return undefined;
}

/* ------------------------------------------------------------------ *
 * Bookings
 * ------------------------------------------------------------------ */

/** The longest a guest name may be, matching the API's own rule. */
export const MAX_GUEST_NAME = 80;

/** The longest a channel confirmation number may be, as the API allows. */
export const MAX_CHANNEL_REFERENCE = 60;

/**
 * Where a booking came from, in the order the form offers them.
 *
 * Direct is first and is the default, because it is what a booking taken at
 * the desk or over the telephone is - and most of them are. The rest are the
 * channels this villa actually lets through, named as their guests name them.
 *
 * Choosing one on the booking form records it by hand. A room's channel
 * calendars, set up on the Rooms screen, are what read from the channels.
 */
export const BOOKING_SOURCES = [
  { value: 'DIRECT', label: 'Direct' },
  { value: 'AIRBNB', label: 'Airbnb' },
  { value: 'BOOKING_COM', label: 'Booking.com' },
  { value: 'AGODA', label: 'Agoda' },
  { value: 'EXPEDIA', label: 'Expedia' },
  { value: 'OTHER', label: 'Other' },
] as const;

/** The channels a room's calendar can be imported from: all but Direct. */
export const CHANNEL_OPTIONS = BOOKING_SOURCES.filter((entry) => entry.value !== 'DIRECT');

/** The longest calendar address the API accepts. */
export const MAX_FEED_URL = 2000;

/**
 * A channel's calendar address, checked before it is sent.
 *
 * Only the shape: the API decides which addresses it will read, and is the
 * one that finds out whether there is a calendar there.
 */
export function feedUrlProblem(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return 'Paste the calendar address from the channel.';
  if (trimmed.length > MAX_FEED_URL) return 'That address is too long.';
  if (!/^(https?|webcals?):\/\//i.test(trimmed)) {
    return 'Paste the full address, starting with https://';
  }
  return undefined;
}

/** What a stored source is called on screen. */
export function sourceLabel(source: string): string {
  return BOOKING_SOURCES.find((entry) => entry.value === source)?.label ?? source;
}

/**
 * Whether this source has a channel behind it.
 *
 * The confirmation-number field is offered for these and not for a direct
 * booking, which has no channel to confirm it - the same rule the API and the
 * database both hold.
 */
export function isChannelSource(source: string): boolean {
  return source !== 'DIRECT';
}

/**
 * The channel's confirmation number, which is optional.
 *
 * Only the length is checked. Every channel numbers its reservations its own
 * way, and a pattern invented here would sooner or later refuse a real
 * confirmation number that somebody is looking straight at.
 */
export function channelReferenceProblem(value: string): string | undefined {
  if (value.trim().length > MAX_CHANNEL_REFERENCE) {
    return `Use at most ${MAX_CHANNEL_REFERENCE} characters.`;
  }
  return undefined;
}

/** A calendar date as the API and a native date input both write it. */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The arrival date.
 *
 * A date input hands back `YYYY-MM-DD` or an empty string, and nothing else -
 * so there is no parsing to do here and no browser time zone involved. A
 * date typed by hand into a browser without a picker is the one case that can
 * arrive malformed.
 */
export function arrivalProblem(value: string): string | undefined {
  if (!value) return 'Choose the arrival date.';
  if (!ISO_DATE.test(value)) return 'Enter the arrival date as a date.';
  return undefined;
}

/**
 * The departure date, which must be at least one night later.
 *
 * The same rule the API enforces, said in the language of the stay rather
 * than of the comparison: `YYYY-MM-DD` sorts in calendar order, so the test
 * is the plain one.
 */
export function departureProblem(arrival: string, value: string): string | undefined {
  if (!value) return 'Choose the departure date.';
  if (!ISO_DATE.test(value)) return 'Enter the departure date as a date.';
  if (arrival && ISO_DATE.test(arrival) && value <= arrival) {
    return 'The departure must be at least one night after the arrival.';
  }
  return undefined;
}

export function guestNameProblem(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return 'Enter the name the booking is under.';
  if (trimmed.length > MAX_GUEST_NAME) {
    return `Use at most ${MAX_GUEST_NAME} characters.`;
  }
  return undefined;
}

/**
 * A fresh id for one booking submission.
 *
 * `crypto.randomUUID` is only defined in a secure context, which the staff
 * app has over HTTPS and on localhost but not when somebody opens it by LAN
 * address over plain HTTP to try it on a phone. The fallback builds the same
 * version-4 shape from `getRandomValues`, which is available either way, so a
 * submission always has a key and a retry always has the same one.
 */
export function newRequestKey(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();

  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}

/**
 * The day after a calendar date, as the earliest departure a form will offer.
 *
 * Built with the UTC constructors on purpose: parsing `YYYY-MM-DD` with the
 * local ones would land on the previous evening in any zone behind UTC, and
 * the day after would come out wrong on half the planet.
 */
export function nextDay(date: string): string {
  if (!ISO_DATE.test(date)) return date;

  const next = new Date(`${date}T00:00:00.000Z`);
  next.setUTCDate(next.getUTCDate() + 1);

  return next.toISOString().slice(0, 10);
}

/** The number of nights between two calendar dates, for a label. */
export function nightsBetween(arrival: string, departure: string): number {
  const from = new Date(`${arrival}T00:00:00.000Z`).getTime();
  const to = new Date(`${departure}T00:00:00.000Z`).getTime();

  return Math.round((to - from) / 86_400_000);
}

/**
 * A calendar date as staff read it: "Tue 1 Dec 2027".
 *
 * Formatted in UTC, because the string is a calendar date and not an instant:
 * asking the browser to render it in its own zone would print the day before
 * in Honolulu and the day after nowhere useful.
 */
export function formatStayDate(date: string, options: { year?: boolean } = {}): string {
  if (!ISO_DATE.test(date)) return date;

  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(options.year === false ? {} : { year: 'numeric' }),
  }).format(new Date(`${date}T00:00:00.000Z`));
}

export function requiredProblem(value: string, what: string): string | undefined {
  return value.trim() ? undefined : `Enter ${what}.`;
}

export function passwordProblem(value: string): string | undefined {
  if (!value) return 'Enter your password.';
  return undefined;
}

export function newPasswordProblem(value: string): string | undefined {
  if (!value) return 'Choose a password.';
  if (value.length < MIN_PASSWORD) {
    return `Use at least ${MIN_PASSWORD} characters. A short phrase works well.`;
  }
  return undefined;
}

/**
 * Maps a rule the API rejected back onto the field it came from, so a rule we
 * do not mirror still lands beside the right input instead of floating above
 * the form.
 */
export function fieldOf(failure: ApiFailure): { field: string; message: string } | null {
  const raw = failure.error?.trim() ?? '';
  const match = /^([a-zA-Z][a-zA-Z0-9_]*): (.+)$/.exec(raw);
  if (!match) return null;

  const [, field, rule] = match;

  const message =
    field === 'email'
      ? 'Enter a complete email address, like name@property.lk.'
      : field === 'password'
        ? `Use at least ${MIN_PASSWORD} characters. A short phrase works well.`
        : field === 'name'
          ? 'Enter your name.'
          : // Something we do not have wording for: say what is wrong without
            // repeating the API's phrasing verbatim.
            `That ${field} is not valid.`;

  // `rule` is read only to confirm there was one; it is never shown.
  void rule;

  return { field, message };
}
