/**
 * The activity log and the cancelled stays, said in words.
 *
 * Every line reads as a sentence about a person: "Nimal took a payment from
 * Asha Perera · LKR 2,500.50 · Cash". Pure functions over what the API
 * returned, so the wording is tested without a browser.
 */

import type { ActivityEntry, ActivityKind, CancelledStay, MessageKind, PaymentMethod } from './api';
import { formatMoney, formatRate, METHOD_LABEL } from './billing';
import { BLOCK_REASON_LABEL } from './calendar';
import { formatStayDate, sourceLabel } from './messages';

export const KIND_LABEL: Record<ActivityKind, string> = {
  bookings: 'Bookings',
  money: 'Money',
  rooms: 'Rooms',
  team: 'Team',
  settings: 'Settings',
};

export const ACTIVITY_KINDS = Object.keys(KIND_LABEL) as ActivityKind[];

/** Which filter an action belongs to, for its icon. */
export function kindOf(action: string): ActivityKind {
  if (action.startsWith('booking.') || action.startsWith('room_block.')) return 'bookings';
  if (
    action.startsWith('bill.') ||
    action.startsWith('rate_season.') ||
    action.startsWith('exchange_rate.') ||
    action.startsWith('menu_item.') ||
    action === 'room_prices.changed'
  ) {
    return 'money';
  }
  if (action.startsWith('member.')) return 'team';
  if (action.startsWith('room.') || action.startsWith('channel_feed.')) return 'rooms';
  return 'settings';
}

const ROLE_LABEL: Record<string, string> = {
  OWNER: 'Owner',
  RECEPTION: 'Reception',
  HOUSEKEEPING: 'Housekeeping',
};

const HOUSEKEEPING_LABEL: Record<string, string> = {
  DIRTY: 'to clean',
  CLEANING: 'being cleaned',
  CLEAN: 'ready',
};

const MESSAGE_LABEL: Record<MessageKind, string> = {
  BOOKING_CONFIRMATION: 'booking confirmation',
  PRE_ARRIVAL: 'before-arrival',
  WELCOME: 'welcome',
  THANK_YOU: 'thank-you',
  BILL: 'bill',
};

const FIELD_LABEL: Record<string, string> = {
  displayName: 'name',
  legalName: 'legal name',
  phone: 'phone',
  email: 'email',
  address: 'address',
  website: 'website',
  timezone: 'time zone',
};

const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "10–12 Dec", "30 Dec – 2 Jan", "30 Dec 2026 – 2 Jan 2027" across a year. */
export function stayRange(arrival: string, departure: string): string {
  const [ay, am, ad] = arrival.split('-').map(Number);
  const [dy, dm, dd] = departure.split('-').map(Number);
  if (!ay || !dy) return `${arrival} – ${departure}`;
  if (ay !== dy) return `${ad} ${MONTH[am - 1]} ${ay} – ${dd} ${MONTH[dm - 1]} ${dy}`;
  if (am !== dm) return `${ad} ${MONTH[am - 1]} – ${dd} ${MONTH[dm - 1]}`;
  return `${ad}–${dd} ${MONTH[dm - 1]}`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * One line, in parts: `who` and `subject` are set in bold, `extra` is the
 * quiet detail after a dot.
 */
export type Sentence = {
  who: string;
  what: string;
  subject: string | null;
  after: string | null;
  extra: string | null;
};

export function sentenceOf(entry: ActivityEntry): Sentence {
  const d = entry.details;
  const str = (key: string) => (typeof d[key] === 'string' ? (d[key] as string) : null);
  const num = (key: string) => (typeof d[key] === 'number' ? (d[key] as number) : null);
  const channel = str('channel');
  const who = entry.actor?.name ?? (entry.automatic ? (channel ? `${sourceLabel(channel)} calendar` : 'Calendar sync') : 'A removed account');
  const guest = entry.booking?.guestName ?? 'a stay';
  const room = entry.room?.name ?? str('name') ?? 'a room';
  const dates = str('arrival') && str('departure') ? stayRange(str('arrival')!, str('departure')!) : null;
  const where = [entry.room?.name ?? null, dates].filter(Boolean).join(' · ') || null;
  const line = (what: string, subject: string | null, extra: string | null = null, after: string | null = null): Sentence => ({
    who,
    what,
    subject,
    after,
    extra,
  });

  switch (entry.action) {
    case 'booking.created':
      return line('took a booking for', guest, [where, str('source') ? sourceLabel(str('source')!) : null].filter(Boolean).join(' · ') || null);
    case 'booking.cancelled':
      return entry.automatic
        ? line('withdrew the stay of', guest, where)
        : line('cancelled the stay of', guest, [where, d.pastStay === true ? 'after the stay' : null].filter(Boolean).join(' · ') || null);
    case 'booking.changed': {
      const parts: string[] = [];
      if (str('fromRoom') || str('toRoom')) parts.push(`${str('fromRoom') ?? 'a room'} → ${str('toRoom') ?? 'a room'}`);
      if (str('fromArrival') && str('toArrival')) {
        parts.push(
          `${stayRange(str('fromArrival')!, str('fromDeparture') ?? '')} → ${stayRange(str('toArrival')!, str('toDeparture') ?? '')}`,
        );
      }
      if (str('fromGuest')) parts.push(`was ${str('fromGuest')}`);
      return line('changed the stay of', guest, parts.join(' · ') || null);
    }
    case 'booking.imported':
      return line('added a stay in', room, dates);
    case 'booking.rescheduled':
      return line('moved a stay in', room, dates);
    case 'booking.checked_in':
    case 'booking.check_in_corrected': {
      const adults = num('adults');
      const children = num('children');
      const party = adults === null ? null : [plural(adults, 'adult'), children ? plural(children, 'child', 'children') : null].filter(Boolean).join(', ');
      return line(entry.action === 'booking.checked_in' ? 'checked in' : 'corrected the check-in of', guest, [entry.room?.name ?? null, party, d.pastStay === true ? 'recorded after the stay' : null].filter(Boolean).join(' · ') || null);
    }
    case 'booking.checked_out': {
      const due = num('balanceDue');
      const notes = [entry.room?.name ?? null, d.early === true ? 'left early' : null, d.pastStay === true ? 'recorded after the stay' : null, due && due > 0 ? `${formatMoney(due)} still due` : null];
      return line('checked out', guest, notes.filter(Boolean).join(' · ') || null);
    }
    case 'booking.check_out_undone':
      return line('undid the check-out of', guest, entry.room?.name ?? null);
    case 'room_block.created': {
      const reason = str('reason') as keyof typeof BLOCK_REASON_LABEL | null;
      const range = str('start') && str('end') ? stayRange(str('start')!, str('end')!) : null;
      return line('took', room, [range, reason ? BLOCK_REASON_LABEL[reason] : null].filter(Boolean).join(' · ') || null, 'off sale');
    }
    case 'room_block.removed':
      return line('put', room, str('start') && str('end') ? stayRange(str('start')!, str('end')!) : null, 'back on sale');
    case 'room_block.ended':
      return line('ended the block on', room, str('endedOn') ? `back on sale from ${formatStayDate(str('endedOn')!, { year: false })}` : null);
    case 'room.created':
      return line('added the room', room);
    case 'room.housekeeping_changed':
      return line('marked', room, null, HOUSEKEEPING_LABEL[str('to') ?? ''] ?? null);
    case 'room.housekeeping_note':
      return str('note') ? line('left a note on', room, `“${str('note')}”`) : line('cleared the note on', room);
    case 'channel_feed.added':
      return line(`connected ${channel ? `a ${sourceLabel(channel)}` : 'a channel'} calendar to`, room);
    case 'channel_feed.removed': {
      const stays = num('cancelledStays');
      return line(`disconnected the ${channel ? sourceLabel(channel) : 'channel'} calendar from`, room, stays ? `${plural(stays, 'stay')} withdrawn` : null);
    }
    case 'bill.payment_recorded': {
      const amount = num('amount');
      const method = str('method') as PaymentMethod | null;
      return line('took a payment from', guest, [amount === null ? null : formatMoney(amount), method ? METHOD_LABEL[method] : null].filter(Boolean).join(' · ') || null);
    }
    case 'bill.payment_removed':
      return line('removed a payment from the bill of', guest);
    case 'bill.finalized': {
      const total = num('total');
      return line('finalised the bill of', guest, [str('invoiceNumber'), total === null ? null : formatMoney(total)].filter(Boolean).join(' · ') || null);
    }
    case 'bill.reopened':
      return line('reopened the bill of', guest, str('invoiceNumber'));
    case 'room_prices.changed': {
      const rooms = num('rooms');
      return line('changed the room prices', null, rooms === null ? null : plural(rooms, 'room'));
    }
    case 'rate_season.created':
    case 'rate_season.changed': {
      const range = str('start') && str('end') ? stayRange(str('start')!, str('end')!) : null;
      return line(entry.action === 'rate_season.created' ? 'added the season' : 'changed the season', str('name'), range);
    }
    case 'rate_season.removed':
      return line('removed the season', str('name'));
    case 'exchange_rate.house_set': {
      const rate = num('rate');
      return line('set the dollar rate to', rate === null ? null : `LKR ${formatRate(rate)}`);
    }
    case 'exchange_rate.house_cleared':
      return line('cleared the house dollar rate', null, 'the market rate is used');
    case 'menu_item.added':
      return line('added', str('item') ?? 'a dish', null, 'to the menu');
    case 'menu_item.updated':
      return line('changed', str('item') ?? 'a dish', null, 'on the menu');
    case 'member.invited':
      return line('invited', entry.target?.email ?? entry.target?.name ?? 'someone', null, str('role') ? `as ${ROLE_LABEL[str('role')!] ?? str('role')}` : null);
    case 'member.invite_resent':
      return line('sent a new invitation to', entry.target?.email ?? 'someone');
    case 'member.invite_cancelled':
      return line('cancelled the invitation for', entry.target?.email ?? 'someone');
    case 'member.joined':
      return line('joined the team', null, null, str('role') ? `as ${ROLE_LABEL[str('role')!] ?? str('role')}` : null);
    case 'member.removed':
      return line('removed', entry.target?.name ?? entry.target?.email ?? 'someone', null, 'from the team');
    case 'business.created':
      return line('created the workspace', null);
    case 'business.updated': {
      const fields = (str('fields') ?? '').split(',').filter(Boolean).map((field) => FIELD_LABEL[field] ?? field);
      return line('changed the villa’s details', null, fields.length ? fields.join(', ') : null);
    }
    case 'business.logo_set':
      return line('added a new logo', null);
    case 'business.logo_removed':
      return line('removed the logo', null);
    case 'business.suspended':
      return line('suspended the workspace', null);
    case 'business.activated':
      return line('reactivated the workspace', null);
    case 'message_template.updated':
    case 'message_template.reset': {
      const kind = MESSAGE_LABEL[str('kind') as MessageKind] ?? 'guest';
      return entry.action === 'message_template.updated'
        ? line(`changed the wording of the ${kind} message`, null)
        : line(`put back the standard ${kind} message`, null);
    }
    default:
      return line(entry.action, null);
  }
}

/** The whole sentence as plain text, for a screen reader or a test. */
export function sentenceText(sentence: Sentence): string {
  const main = [sentence.who, sentence.what, sentence.subject, sentence.after].filter(Boolean).join(' ');
  return sentence.extra ? `${main} · ${sentence.extra}` : main;
}

/** The villa's calendar day of an instant, "2026-12-06". */
export function dayOf(instant: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    new Date(instant),
  );
}

/** "10:42", on the villa's clock. */
export function timeOf(instant: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false }).format(
    new Date(instant),
  );
}

/** "Today", "Yesterday", "Thursday 3 December", with the year when it is not this one. */
export function dayHeading(day: string, today: string): string {
  const yesterday = new Date(`${today}T00:00:00Z`);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  if (day === today) return 'Today';
  if (day === yesterday.toISOString().slice(0, 10)) return 'Yesterday';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }),
  })
    .format(new Date(`${day}T00:00:00Z`))
    .replace(',', '');
}

/** Entries in days, newest day first, keeping their order inside a day. */
export function groupByDay<T extends { at: string }>(entries: T[], timeZone: string): { day: string; entries: T[] }[] {
  const groups: { day: string; entries: T[] }[] = [];
  for (const entry of entries) {
    const day = dayOf(entry.at, timeZone);
    const last = groups[groups.length - 1];
    if (last && last.day === day) last.entries.push(entry);
    else groups.push({ day, entries: [entry] });
  }
  return groups;
}

/** "Cancelled by Nimal on 3 Dec at 10:42", or "Withdrawn by Booking.com …". */
export function cancelledText(stay: CancelledStay, timeZone: string, today: string): string {
  const day = dayOf(stay.cancelledAt, timeZone);
  const when = day === today ? `today at ${timeOf(stay.cancelledAt, timeZone)}` : `on ${shortDay(day, today)} at ${timeOf(stay.cancelledAt, timeZone)}`;
  if (stay.withdrawnByChannel) return `Withdrawn by ${sourceLabel(stay.source)} ${when}`;
  return stay.cancelledBy ? `Cancelled by ${stay.cancelledBy.name} ${when}` : `Cancelled ${when}`;
}

/** "3 Dec", or "3 Dec 2025" in another year. */
export function shortDay(day: string, today: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return `${d} ${MONTH[m - 1]}${String(y) === today.slice(0, 4) ? '' : ` ${y}`}`;
}

/** What to do about money taken before a cancellation, or null when there was none. */
export function paidText(stay: CancelledStay): string | null {
  if (stay.paid <= 0) return null;
  return `${formatMoney(stay.paid)} was paid: refund it, or keep it as a cancellation fee.`;
}
