import { addDays, dateInZone, requireIsoDate, type IsoDate } from '../common/dates.js';

/**
 * Just enough iCalendar (RFC 5545) to exchange room availability.
 *
 * Hand-rolled rather than a library on purpose: what the channels publish is a
 * small, flat subset - VEVENTs with a UID, a start, an end and a summary - and
 * what matters is the handful of decisions below about turning their dates into
 * a stay. Those are easier to see and to test here than inside a general
 * parser.
 *
 * A stay is two calendar dates, never instants (see `common/dates.ts`). Airbnb,
 * Booking.com, Agoda and Expedia all publish all-day events (`VALUE=DATE`),
 * which map straight onto that. A feed that sends times instead is read as the
 * date the time falls on in the property's own zone.
 */

/** One event of a channel's calendar, as a stay. */
export type CalendarEvent = {
  /** The channel's own id for the event, which stays the same between reads. */
  uid: string;
  /** First night. */
  arrival: IsoDate;
  /** Check-out day, which is not a night. Always after `arrival`. */
  departure: IsoDate;
  /** The channel's label for it, e.g. "Reserved" or "CLOSED - Not available". */
  summary: string;
};

/** Events in one feed beyond this are ignored: no villa has that many stays. */
const MAX_EVENTS = 5_000;

/** A UID longer than this is not one any channel sends; the event is skipped. */
const MAX_UID = 1_000;

/**
 * The stays in a calendar.
 *
 * Skipped, rather than failing the whole feed, because one odd event must not
 * stop every other stay of the room from syncing:
 *
 *   - an event marked `STATUS:CANCELLED` - the channel's way of withdrawing it;
 *   - an event with no usable start, or that does not cover a single night
 *     (an end on or before its start).
 *
 * An event with no end is one night, which is what RFC 5545 says an all-day
 * event without DTEND or DURATION lasts. An event with no UID is given one from
 * its dates, so the same event is still recognised on the next read.
 *
 * When one UID appears twice, the later copy wins - the order a calendar
 * client would apply them in.
 */
export function parseCalendar(text: string, timeZone: string): CalendarEvent[] {
  const lines = unfold(text);
  const events = new Map<string, CalendarEvent>();

  let current: Map<string, Property> | null = null;

  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      current = new Map();
      continue;
    }

    if (line === 'END:VEVENT') {
      const event = current ? toEvent(current, timeZone) : null;
      current = null;

      if (event) {
        events.delete(event.uid);
        events.set(event.uid, event);
        if (events.size >= MAX_EVENTS) break;
      }
      continue;
    }

    if (!current) continue;

    const property = parseLine(line);
    // The first occurrence of a property wins: none of the ones read here may
    // appear twice in a valid event.
    if (property && !current.has(property.name)) current.set(property.name, property);
  }

  return [...events.values()];
}

/** True when a body looks like a calendar at all. */
export function looksLikeCalendar(text: string): boolean {
  return /^\s*BEGIN:VCALENDAR/i.test(text) || text.includes('\nBEGIN:VCALENDAR');
}

type Property = {
  name: string;
  params: Record<string, string>;
  value: string;
};

/**
 * Logical lines: a physical line that starts with a space or a tab continues
 * the one before it (RFC 5545 section 3.1). Blank lines are dropped.
 */
function unfold(text: string): string[] {
  const physical = text.replace(/\r\n?/g, '\n').split('\n');
  const logical: string[] = [];

  for (const line of physical) {
    if ((line.startsWith(' ') || line.startsWith('\t')) && logical.length > 0) {
      logical[logical.length - 1] += line.slice(1);
    } else if (line.trim() !== '') {
      logical.push(line.trimEnd());
    }
  }

  return logical;
}

/**
 * `NAME;PARAM=value;PARAM="quoted:value":VALUE`.
 *
 * The value starts at the first colon outside double quotes, because a quoted
 * parameter may itself hold a colon (a TZID such as "GMT+05:30").
 */
function parseLine(line: string): Property | null {
  let quoted = false;
  let colon = -1;

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === '"') quoted = !quoted;
    else if (char === ':' && !quoted) {
      colon = index;
      break;
    }
  }

  if (colon <= 0) return null;

  const [rawName, ...rawParams] = line.slice(0, colon).split(';');
  const params: Record<string, string> = {};

  for (const raw of rawParams) {
    const equals = raw.indexOf('=');
    if (equals <= 0) continue;
    params[raw.slice(0, equals).toUpperCase()] = raw.slice(equals + 1).replace(/^"|"$/g, '');
  }

  return { name: rawName.toUpperCase(), params, value: line.slice(colon + 1) };
}

function toEvent(properties: Map<string, Property>, timeZone: string): CalendarEvent | null {
  const status = properties.get('STATUS')?.value.trim().toUpperCase();
  if (status === 'CANCELLED') return null;

  const start = properties.get('DTSTART');
  const arrival = start ? toDate(start, timeZone) : null;
  if (!arrival) return null;

  const end = properties.get('DTEND');
  const departure = end ? toDate(end, timeZone) : addDays(arrival, 1);
  if (!departure || departure <= arrival) return null;

  const summary = unescapeText(properties.get('SUMMARY')?.value ?? '').trim();

  const rawUid = properties.get('UID')?.value.trim() ?? '';
  if (rawUid.length > MAX_UID) return null;
  const uid = rawUid || `no-uid:${arrival}/${departure}`;

  return { uid, arrival, departure, summary: summary.slice(0, 200) };
}

/**
 * A DATE or DATE-TIME value as a calendar date.
 *
 *   - `20270301` (all day): that date, exactly.
 *   - `20270301T140000Z` (UTC): the date that instant falls on in the
 *     property's zone - 14:00 UTC is still the 1st in Colombo, but 20:00 UTC
 *     is already the 2nd.
 *   - `20270301T140000`, with or without a TZID: the date as written. It is
 *     the channel's local wall-clock time, and a check-in time is never far
 *     enough from midnight for the zone to move it to another day.
 */
function toDate(property: Property, timeZone: string): IsoDate | null {
  const value = property.value.trim();
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(value);
  if (!match) return null;

  const [, year, month, day, hour, minute, second, utc] = match;
  const written = `${year}-${month}-${day}`;

  try {
    // Holds the written date to the calendar: 20270230 is not a day.
    requireIsoDate(written, 'date');
  } catch {
    return null;
  }

  if (!hour || !utc) return written;

  const instant = new Date(
    Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second)),
  );
  return dateInZone(instant, timeZone);
}

/** RFC 5545 TEXT escapes: `\\`, `\;`, `\,` and `\n`. */
function unescapeText(value: string): string {
  return value.replace(/\\([\\;,nN])/g, (_, char: string) =>
    char === 'n' || char === 'N' ? '\n' : char,
  );
}

function escapeText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

/** One stay in an exported calendar. */
export type ExportedStay = {
  id: string;
  arrival: IsoDate;
  departure: IsoDate;
};

/**
 * A room's calendar, for a channel to import.
 *
 * Every event says "Not available" and nothing else. The feed is fetched by
 * other companies with no session, so it carries the nights that are taken and
 * never a guest's name, a source or a reference.
 *
 * `now` is a parameter so the output can be asserted exactly.
 */
export function renderCalendar(name: string, stays: ExportedStay[], now: Date): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//SeranDesk//Room calendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeText(name)}`,
  ];

  for (const stay of stays) {
    lines.push(
      'BEGIN:VEVENT',
      `UID:${stay.id}@serandesk`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${stay.arrival.replace(/-/g, '')}`,
      `DTEND;VALUE=DATE:${stay.departure.replace(/-/g, '')}`,
      'SUMMARY:Not available',
      'TRANSP:OPAQUE',
      'END:VEVENT',
    );
  }

  lines.push('END:VCALENDAR');

  return lines.map(fold).join('\r\n') + '\r\n';
}

/**
 * Lines longer than 75 octets are split, each continuation starting with a
 * space (RFC 5545 section 3.1). Split on characters, counting UTF-8 bytes, so
 * a room name in Sinhala is never cut through the middle of a character.
 */
function fold(line: string): string {
  if (Buffer.byteLength(line) <= 75) return line;

  const parts: string[] = [];
  let current = '';
  let limit = 75;

  for (const char of line) {
    if (Buffer.byteLength(current + char) > limit) {
      parts.push(current);
      current = '';
      // A continuation line spends one octet on its leading space.
      limit = 74;
    }
    current += char;
  }

  parts.push(current);
  return parts.join('\r\n ');
}
