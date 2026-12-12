import type { AuditAction } from '../audit/audit.service.js';

/**
 * What the activity log shows of an audit row.
 *
 * The audit table keeps whatever each writer put in `metadata`, for support.
 * The owner's screen gets only the fields below, picked by action: never the
 * raw JSON, so a field somebody adds to an audit entry later is not on an
 * owner's screen until it is chosen here.
 */

export const ACTIVITY_KINDS = ['bookings', 'money', 'rooms', 'team', 'settings'] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

/** Which actions each filter shows. Every action is in exactly one. */
export const KIND_ACTIONS: Record<ActivityKind, readonly AuditAction[]> = {
  bookings: [
    'booking.created',
    'booking.cancelled',
    'booking.changed',
    'booking.imported',
    'booking.rescheduled',
    'booking.checked_in',
    'booking.check_in_corrected',
    'booking.checked_out',
    'booking.check_out_undone',
    'room_block.created',
    'room_block.removed',
    'room_block.ended',
  ],
  money: [
    'bill.payment_recorded',
    'bill.payment_removed',
    'bill.finalized',
    'bill.reopened',
    'room_prices.changed',
    'rate_season.created',
    'rate_season.changed',
    'rate_season.removed',
    'exchange_rate.house_set',
    'exchange_rate.house_cleared',
    'menu_item.added',
    'menu_item.updated',
  ],
  rooms: [
    'room.created',
    'room.housekeeping_changed',
    'room.housekeeping_note',
    'channel_feed.added',
    'channel_feed.removed',
  ],
  team: [
    'member.invited',
    'member.invite_resent',
    'member.invite_cancelled',
    'member.joined',
    'member.removed',
  ],
  settings: [
    'business.created',
    'business.updated',
    'business.logo_set',
    'business.logo_removed',
    'business.activated',
    'business.suspended',
    'message_template.updated',
    'message_template.reset',
  ],
};

export type Detail = string | number | boolean | null;
export type Details = Record<string, Detail>;

type Meta = Record<string, unknown>;

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** The ids a row points at, for the names to be read in one go. */
export function referencesOf(metadata: unknown): {
  bookingId: string | null;
  roomIds: string[];
  menuItemId: string | null;
} {
  const meta = (metadata && typeof metadata === 'object' ? metadata : {}) as Meta;
  const from = (meta.from && typeof meta.from === 'object' ? meta.from : {}) as Meta;
  const to = (meta.to && typeof meta.to === 'object' ? meta.to : {}) as Meta;
  const roomIds = [meta.roomId, from.roomId, to.roomId].filter(
    (id): id is string => typeof id === 'string',
  );
  return {
    bookingId: text(meta.bookingId),
    roomIds: [...new Set(roomIds)],
    menuItemId: text(meta.menuItemId),
  };
}

/**
 * The fields an owner sees for one row. `roomName` turns a room id into its
 * name, for a stay moved from one room to another.
 */
export function detailsOf(
  action: string,
  metadata: unknown,
  roomName: (id: string) => string | null,
  menuItemName: (id: string) => string | null,
): Details {
  const meta = (metadata && typeof metadata === 'object' ? metadata : {}) as Meta;
  const pick = (...keys: string[]): Details => {
    const out: Details = {};
    for (const key of keys) {
      const value = meta[key];
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        out[key] = value;
      }
    }
    return out;
  };

  switch (action) {
    case 'booking.created':
      return pick('arrival', 'departure', 'source');
    case 'booking.cancelled':
      return pick('arrival', 'departure', 'channel', 'pastStay');
    case 'booking.imported':
    case 'booking.rescheduled':
      return pick('arrival', 'departure', 'channel');
    case 'booking.changed': {
      const from = (meta.from && typeof meta.from === 'object' ? meta.from : {}) as Meta;
      const to = (meta.to && typeof meta.to === 'object' ? meta.to : {}) as Meta;
      const out: Details = {};
      if (from.arrival !== to.arrival || from.departure !== to.departure) {
        out.fromArrival = text(from.arrival);
        out.fromDeparture = text(from.departure);
        out.toArrival = text(to.arrival);
        out.toDeparture = text(to.departure);
      }
      if (from.roomId !== to.roomId) {
        out.fromRoom = typeof from.roomId === 'string' ? roomName(from.roomId) : null;
        out.toRoom = typeof to.roomId === 'string' ? roomName(to.roomId) : null;
      }
      if (from.guestName !== to.guestName) {
        out.fromGuest = text(from.guestName);
        out.toGuest = text(to.guestName);
      }
      return out;
    }
    case 'booking.checked_in':
    case 'booking.check_in_corrected':
      return pick('adults', 'children', 'pastStay');
    case 'booking.checked_out':
      return pick('balanceDue', 'early', 'pastStay');
    case 'room_block.created':
      return pick('start', 'end', 'reason');
    case 'room_block.removed':
    case 'room_block.ended':
      return pick('start', 'end', 'endedOn');
    case 'room.created':
      return pick('name');
    case 'room.housekeeping_changed':
      return pick('from', 'to');
    case 'room.housekeeping_note':
      return { note: text(meta.note) };
    case 'room_prices.changed':
      return {
        ...pick('currency'),
        rooms: Array.isArray(meta.rooms) ? meta.rooms.length : null,
      };
    case 'rate_season.created':
    case 'rate_season.changed':
      return pick('name', 'start', 'end');
    case 'rate_season.removed':
      return pick('name');
    case 'channel_feed.added':
      return pick('channel');
    case 'channel_feed.removed':
      return pick('channel', 'cancelledStays');
    case 'message_template.updated':
    case 'message_template.reset':
      return pick('kind');
    case 'menu_item.added':
    case 'menu_item.updated': {
      const id = text(meta.menuItemId);
      return { ...pick('section'), item: id ? menuItemName(id) : null };
    }
    case 'exchange_rate.house_set':
      return pick('currency', 'rate');
    case 'exchange_rate.house_cleared':
      return pick('currency');
    case 'bill.payment_recorded':
      return pick('amount', 'method');
    case 'bill.finalized':
      return pick('invoiceNumber', 'total', 'due');
    case 'bill.reopened':
      return pick('invoiceNumber');
    case 'member.invited':
    case 'member.joined':
    case 'member.removed':
      return pick('role');
    case 'business.created':
      return pick('type');
    case 'business.updated':
      return {
        fields: Array.isArray(meta.fields)
          ? meta.fields.filter((field): field is string => typeof field === 'string').join(',')
          : null,
      };
    case 'business.activated':
    case 'business.suspended':
      return pick('from', 'to');
    default:
      return {};
  }
}
