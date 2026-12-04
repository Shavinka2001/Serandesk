import { BadRequestException } from '@nestjs/common';
import { IdentityDocument } from '@prisma/client';
import { isCountryCode } from '../common/countries.js';

/**
 * The check-in form, read and checked in one pass.
 *
 * Unlike the other validators in this API, which stop at the first fault,
 * this one collects every fault and answers them together:
 *
 *   400 { message, errors: { fullName: "...", documentNumber: "..." } }
 *
 * The form is long and filled in with a guest standing at the desk. Being
 * told about one field, fixing it, and then being told about the next is the
 * slow way to do that - so every field that needs attention is named at once,
 * each with a sentence written for the person at the desk.
 */

export const DOCUMENT_TYPES = ['PASSPORT', 'NATIONAL_ID', 'DRIVING_LICENCE'] as const;

export const LIMITS = {
  fullName: 80,
  documentNumber: 30,
  phone: 25,
  email: 254,
  notes: 500,
  companion: 80,
  party: 20,
} as const;

export type CheckInInput = {
  fullName: string;
  nationality: string;
  documentType: IdentityDocument;
  documentNumber: string;
  phone: string | null;
  email: string | null;
  adults: number;
  children: number;
  companions: string[];
  notes: string | null;
};

export function parseCheckIn(body: unknown): CheckInInput {
  const source = (body ?? {}) as Record<string, unknown>;
  const errors: Record<string, string> = {};

  // One-line fields have their inner runs of spaces collapsed; notes keep
  // their line breaks, which are how a list of requests is written.
  const text = (field: string, { multiline = false } = {}): string | null => {
    const value = source[field];
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string') {
      errors[field] = 'Must be text.';
      return null;
    }
    const trimmed = multiline
      ? value.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
      : value.trim().replace(/\s+/g, ' ');
    return trimmed === '' ? null : trimmed;
  };

  // The lead guest ------------------------------------------------------------

  const fullName = text('fullName');
  if (!errors.fullName) {
    if (!fullName) errors.fullName = 'Enter the guest’s full name, as on their document.';
    else if (fullName.length > LIMITS.fullName) {
      errors.fullName = `Use at most ${LIMITS.fullName} characters.`;
    }
  }

  const nationalityRaw = text('nationality');
  const nationality = nationalityRaw?.toUpperCase() ?? null;
  if (!errors.nationality) {
    if (!nationality) errors.nationality = 'Choose the guest’s nationality.';
    else if (!/^[A-Z]{2}$/.test(nationality) || !isCountryCode(nationality)) {
      errors.nationality = 'Choose a nationality from the list.';
    }
  }

  const documentType = text('documentType');
  if (!errors.documentType) {
    if (!documentType) errors.documentType = 'Choose the document the guest showed.';
    else if (!(DOCUMENT_TYPES as readonly string[]).includes(documentType)) {
      errors.documentType = 'Choose passport, national ID or driving licence.';
    }
  }

  // Upper case: document numbers are printed that way, and a lower-case copy
  // of the same number must not read as a different one.
  const documentNumber = text('documentNumber')?.toUpperCase() ?? null;
  if (!errors.documentNumber) {
    if (!documentNumber) errors.documentNumber = 'Enter the document number.';
    else if (documentNumber.length > LIMITS.documentNumber) {
      errors.documentNumber = `Use at most ${LIMITS.documentNumber} characters.`;
    } else if (!/^[A-Z0-9][A-Z0-9 \-/]*$/.test(documentNumber)) {
      errors.documentNumber = 'Use letters, numbers, spaces and dashes only.';
    }
  }

  // Contact ------------------------------------------------------------------

  const phone = text('phone');
  if (phone && !errors.phone) {
    const digits = phone.replace(/\D/g, '');
    if (phone.length > LIMITS.phone || !/^\+?[0-9 ()\-.]+$/.test(phone) || digits.length < 6) {
      errors.phone = 'Enter a phone number with its country code, like +94 77 123 4567.';
    }
  }

  const email = text('email')?.toLowerCase() ?? null;
  if (email && !errors.email) {
    if (email.length > LIMITS.email || !/^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(email)) {
      errors.email = 'Enter a complete email address, like name@example.com.';
    }
  }

  // The party ----------------------------------------------------------------

  const count = (field: string, min: number, fallback: number | null): number => {
    const value = source[field];
    if (value === undefined || value === null || value === '') {
      if (fallback !== null) return fallback;
      errors[field] = `Enter how many ${field}.`;
      return min;
    }
    const number = typeof value === 'number' ? value : Number(value);
    if (!Number.isInteger(number) || number < min || number > LIMITS.party) {
      errors[field] = `Enter a whole number from ${min} to ${LIMITS.party}.`;
      return min;
    }
    return number;
  };

  const adults = count('adults', 1, null);
  const children = count('children', 0, 0);

  const companions: string[] = [];
  const rawCompanions = source.companions;
  if (rawCompanions !== undefined && rawCompanions !== null) {
    if (!Array.isArray(rawCompanions)) {
      errors.companions = 'Must be a list of names.';
    } else {
      rawCompanions.forEach((entry, index) => {
        if (typeof entry !== 'string') {
          errors[`companions.${index}`] = 'Must be text.';
          return;
        }
        const name = entry.trim().replace(/\s+/g, ' ');
        // An empty row is a name nobody typed, not a fault.
        if (name === '') return;
        if (name.length > LIMITS.companion) {
          errors[`companions.${index}`] = `Use at most ${LIMITS.companion} characters.`;
          return;
        }
        companions.push(name);
      });

      // The lead guest is one of the party, so the rest is one fewer.
      const room = adults + children - 1;
      if (companions.length > room && !errors.adults && !errors.children) {
        errors.companions =
          room === 0
            ? 'The party is one guest, so there are no other names to add.'
            : `The party is ${adults + children} guests, so add at most ${room} other names.`;
      }
    }
  }

  const notes = text('notes', { multiline: true });
  if (notes && notes.length > LIMITS.notes) {
    errors.notes = `Use at most ${LIMITS.notes} characters.`;
  }

  if (Object.keys(errors).length > 0) {
    const count = Object.keys(errors).length;
    throw new BadRequestException({
      statusCode: 400,
      error: 'Bad Request',
      message:
        count === 1
          ? 'One detail needs attention before the guest can be checked in.'
          : `${count} details need attention before the guest can be checked in.`,
      errors,
    });
  }

  return {
    fullName: fullName!,
    nationality: nationality!,
    documentType: documentType as IdentityDocument,
    documentNumber: documentNumber!,
    phone,
    email,
    adults,
    children,
    companions,
    notes,
  };
}
