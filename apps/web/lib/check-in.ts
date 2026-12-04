/**
 * The check-in form's rules, run in the browser before anything is sent.
 *
 * These mirror `apps/api/src/bookings/check-in.input.ts` word for word, so a
 * fault is shown beside its field the moment the desk presses Save, with no
 * round trip. The API is still the authority: whatever it rejects comes back
 * as the same `{ field: sentence }` map and lands in the same places.
 */

import type { CheckInForm, CheckInRecord, IdentityDocument } from './api';

export const LIMITS = {
  fullName: 80,
  documentNumber: 30,
  phone: 25,
  email: 254,
  notes: 500,
  companion: 80,
  party: 20,
} as const;

export const DOCUMENT_OPTIONS: {
  value: IdentityDocument;
  label: string;
  short: string;
}[] = [
  { value: 'PASSPORT', label: 'Passport', short: 'Passport' },
  { value: 'NATIONAL_ID', label: 'National ID card', short: 'National ID' },
  { value: 'DRIVING_LICENCE', label: 'Driving licence', short: 'Licence' },
];

export function documentLabel(value: IdentityDocument): string {
  return DOCUMENT_OPTIONS.find((option) => option.value === value)?.label ?? value;
}

/* ------------------------------------------------------------------ *
 * Nationalities
 * ------------------------------------------------------------------ */

/** Groupings and placeholders ICU names that nobody holds a passport of. */
const NOT_A_NATIONALITY = new Set(['EU', 'EZ', 'UN', 'QO', 'XA', 'XB', 'ZZ']);

/**
 * Where most of the villa's guests come from, offered first so the desk is
 * not scrolling past Andorra for a German couple. Sri Lanka leads because
 * local guests check in too.
 */
const COMMON = ['LK', 'GB', 'DE', 'IN', 'RU', 'AU', 'FR', 'US', 'NL', 'CN', 'IT', 'CH'];

export type Country = { code: string; name: string };

let cached: { common: Country[]; rest: Country[] } | null = null;

/**
 * Every nationality the API accepts, built from the same ICU data it uses.
 * Built once, on first use, because it walks all 676 two-letter codes.
 */
export function countries(): { common: Country[]; rest: Country[] } {
  if (cached) return cached;

  const names = new Intl.DisplayNames(['en'], {
    type: 'region',
    fallback: 'none',
  });
  const all: Country[] = [];

  for (let first = 65; first <= 90; first += 1) {
    for (let second = 65; second <= 90; second += 1) {
      const code = String.fromCharCode(first, second);
      if (NOT_A_NATIONALITY.has(code)) continue;
      try {
        const name = names.of(code);
        if (name) all.push({ code, name });
      } catch {
        // Not a region code.
      }
    }
  }

  all.sort((a, b) => a.name.localeCompare(b.name, 'en'));
  const byCode = new Map(all.map((country) => [country.code, country]));

  cached = {
    common: COMMON.map((code) => byCode.get(code)).filter((c): c is Country => Boolean(c)),
    rest: all.filter((country) => !COMMON.includes(country.code)),
  };
  return cached;
}

export function countryName(code: string): string {
  const { common, rest } = countries();
  return [...common, ...rest].find((country) => country.code === code)?.name ?? code;
}

/* ------------------------------------------------------------------ *
 * The form as typed
 * ------------------------------------------------------------------ */

/** What the inputs hold: text everywhere, so a half-typed value is kept. */
export type Draft = {
  fullName: string;
  nationality: string;
  documentType: IdentityDocument | '';
  documentNumber: string;
  phone: string;
  email: string;
  adults: number;
  children: number;
  companions: string[];
  notes: string;
};

export type Errors = Partial<Record<string, string>>;

export function emptyDraft(guestName: string): Draft {
  return {
    // A booking typed at the desk already has the guest's name; one read
    // from a channel says "Airbnb booking", which is not a name.
    fullName: /\bbooking\b/i.test(guestName) ? '' : guestName,
    nationality: '',
    documentType: 'PASSPORT',
    documentNumber: '',
    phone: '',
    email: '',
    adults: 1,
    children: 0,
    companions: [],
    notes: '',
  };
}

export function draftFrom(record: CheckInRecord): Draft {
  return {
    fullName: record.fullName,
    nationality: record.nationality,
    documentType: record.documentType,
    documentNumber: record.documentNumber,
    phone: record.phone ?? '',
    email: record.email ?? '',
    adults: record.adults,
    children: record.children,
    companions: record.companions,
    notes: record.notes ?? '',
  };
}

const oneLine = (value: string) => value.trim().replace(/\s+/g, ' ');

/** The body to send, tidied the way the API would tidy it. */
export function toForm(draft: Draft): CheckInForm {
  const notes = draft.notes
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return {
    fullName: oneLine(draft.fullName),
    nationality: draft.nationality,
    documentType: draft.documentType as IdentityDocument,
    documentNumber: oneLine(draft.documentNumber).toUpperCase(),
    phone: oneLine(draft.phone) || null,
    email: oneLine(draft.email).toLowerCase() || null,
    adults: draft.adults,
    children: draft.children,
    companions: draft.companions.map(oneLine).filter(Boolean),
    notes: notes || null,
  };
}

/** Every fault at once, keyed the way the API keys them. */
export function validate(draft: Draft): Errors {
  const errors: Errors = {};
  const form = toForm(draft);

  if (!form.fullName) errors.fullName = 'Enter the guest’s full name, as on their document.';
  else if (form.fullName.length > LIMITS.fullName) {
    errors.fullName = `Use at most ${LIMITS.fullName} characters.`;
  }

  if (!form.nationality) errors.nationality = 'Choose the guest’s nationality.';

  if (!draft.documentType) errors.documentType = 'Choose the document the guest showed.';

  if (!form.documentNumber) errors.documentNumber = 'Enter the document number.';
  else if (form.documentNumber.length > LIMITS.documentNumber) {
    errors.documentNumber = `Use at most ${LIMITS.documentNumber} characters.`;
  } else if (!/^[A-Z0-9][A-Z0-9 \-/]*$/.test(form.documentNumber)) {
    errors.documentNumber = 'Use letters, numbers, spaces and dashes only.';
  }

  if (form.phone) {
    const digits = form.phone.replace(/\D/g, '');
    if (
      form.phone.length > LIMITS.phone ||
      !/^\+?[0-9 ()\-.]+$/.test(form.phone) ||
      digits.length < 6
    ) {
      errors.phone = 'Enter a phone number with its country code, like +94 77 123 4567.';
    }
  }

  if (form.email) {
    if (form.email.length > LIMITS.email || !/^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(form.email)) {
      errors.email = 'Enter a complete email address, like name@example.com.';
    }
  }

  draft.companions.forEach((name, index) => {
    if (oneLine(name).length > LIMITS.companion) {
      errors[`companions.${index}`] = `Use at most ${LIMITS.companion} characters.`;
    }
  });

  const room = form.adults + form.children - 1;
  if (form.companions.length > room) {
    errors.companions =
      room === 0
        ? 'The party is one guest, so there are no other names to add.'
        : `The party is ${form.adults + form.children} guests, so add at most ${room} other names.`;
  }

  if (form.notes && form.notes.length > LIMITS.notes) {
    errors.notes = `Use at most ${LIMITS.notes} characters.`;
  }

  return errors;
}

/** The order fields appear on screen, so the first fault is the one focused. */
export const FIELD_ORDER = [
  'fullName',
  'nationality',
  'documentType',
  'documentNumber',
  'phone',
  'email',
  'adults',
  'children',
  'companions',
  'notes',
];

/** Where focus goes for a given error key. Companion rows have their own ids. */
export function inputIdFor(key: string): string {
  if (key.startsWith('companions.')) return `checkin-companion-${key.split('.')[1]}`;
  if (key === 'companions') return 'checkin-companion-0';
  if (key === 'documentType') return 'checkin-documentType-PASSPORT';
  return `checkin-${key}`;
}

/** The keys that carry a fault, in the order their fields appear. */
export function sortedErrorKeys(errors: Errors): string[] {
  return Object.keys(errors)
    .filter((key) => errors[key])
    .sort((a, b) => rank(a) - rank(b));
}

export function firstErrorKey(errors: Errors): string | undefined {
  return sortedErrorKeys(errors)[0];
}

function rank(key: string): number {
  const base = key.split('.')[0];
  const index = FIELD_ORDER.indexOf(base);
  return (index === -1 ? FIELD_ORDER.length : index) * 100 + Number(key.split('.')[1] ?? 0);
}

/** The `errors` map from a 400, when the API sent one. */
export function errorsFrom(detail: Record<string, unknown> | undefined): Errors | null {
  const errors = detail?.errors;
  if (!errors || typeof errors !== 'object' || Array.isArray(errors)) return null;
  const out: Errors = {};
  for (const [key, value] of Object.entries(errors)) {
    if (typeof value === 'string') out[key] = value;
  }
  return Object.keys(out).length ? out : null;
}

/* ------------------------------------------------------------------ *
 * A draft kept while the sheet is open
 *
 * sessionStorage, not localStorage: a passport number must not outlive the
 * browser tab on a shared desk computer. It is removed the moment the save
 * succeeds or the person discards it.
 * ------------------------------------------------------------------ */

const draftKey = (bookingId: string) => `serandesk.checkin.${bookingId}`;

export function loadDraft(bookingId: string): Draft | null {
  try {
    const raw = sessionStorage.getItem(draftKey(bookingId));
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<Draft>;
    if (typeof value !== 'object' || value === null || typeof value.fullName !== 'string') {
      return null;
    }
    return value as Draft;
  } catch {
    return null;
  }
}

export function storeDraft(bookingId: string, draft: Draft): void {
  try {
    sessionStorage.setItem(draftKey(bookingId), JSON.stringify(draft));
  } catch {
    // Storage full or blocked: the form still works, it just is not kept.
  }
}

export function clearDraft(bookingId: string): void {
  try {
    sessionStorage.removeItem(draftKey(bookingId));
  } catch {
    // Nothing to do.
  }
}

export function sameDraft(a: Draft, b: Draft): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** A check-in time as the desk reads it: "14:05" today, "Tue 1 Dec, 14:05" otherwise. */
export function formatCheckedIn(instant: string): string {
  const date = new Date(instant);
  if (Number.isNaN(date.getTime())) return '';
  const time = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
  const sameDay = new Date().toDateString() === date.toDateString();
  if (sameDay) return time;
  const day = new Intl.DateTimeFormat('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(date);
  return `${day}, ${time}`;
}
