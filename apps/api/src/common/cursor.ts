import { BadRequestException } from '@nestjs/common';

/**
 * A place in a list ordered newest first by a time and then by id: what
 * "Show older" sends back to carry on from the last row it was given.
 *
 * Opaque to the client (base64url of "ISO time|uuid"), so nobody builds one
 * by hand, and keyed on the row rather than an offset, so rows added at the
 * top while someone is reading do not shift the next page by one.
 */
export type Cursor = { at: Date; id: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(`${cursor.at.toISOString()}|${cursor.id}`, 'utf8').toString('base64url');
}

/** Null when absent or blank; a 400 when present and not one of ours. */
export function decodeCursor(value: unknown): Cursor | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'string' && value.length <= 200) {
    const [at, id, extra] = Buffer.from(value, 'base64url').toString('utf8').split('|');
    const time = new Date(at ?? '');
    if (extra === undefined && id && UUID.test(id) && !Number.isNaN(time.getTime())) {
      return { at: time, id };
    }
  }
  throw new BadRequestException('cursor: that is not a place in this list. Start again from the top.');
}

/** `?limit=`: 1 to `max`, `fallback` when absent. */
export function readLimit(value: unknown, fallback: number, max: number): number {
  if (value === undefined || value === '') return fallback;
  const limit = typeof value === 'string' && /^\d{1,4}$/.test(value) ? Number(value) : NaN;
  if (!Number.isInteger(limit) || limit < 1 || limit > max) {
    throw new BadRequestException(`limit: must be a whole number from 1 to ${max}.`);
  }
  return limit;
}
