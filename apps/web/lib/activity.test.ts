import { describe, expect, it } from 'vitest';
import type { ActivityEntry, CancelledStay } from './api';
import {
  cancelledText,
  dayHeading,
  groupByDay,
  kindOf,
  paidText,
  sentenceOf,
  sentenceText,
  stayRange,
  timeOf,
} from './activity';

const ZONE = 'Asia/Colombo';

const entry = (overrides: Partial<ActivityEntry>): ActivityEntry => ({
  id: 'e',
  action: 'booking.created',
  at: '2026-12-06T05:12:00.000Z',
  actor: { id: 'u', name: 'Nimal Silva' },
  automatic: false,
  booking: { id: 'b', guestName: 'Asha Perera', status: 'CONFIRMED' },
  room: { id: 'r', name: 'Garden' },
  target: null,
  details: {},
  ...overrides,
});
const say = (overrides: Partial<ActivityEntry>) => sentenceText(sentenceOf(entry(overrides)));

describe('stayRange', () => {
  it('says a stay’s dates as short as they can be', () => {
    expect(stayRange('2026-12-10', '2026-12-12')).toBe('10–12 Dec');
    expect(stayRange('2026-12-30', '2027-01-02')).toBe('30 Dec 2026 – 2 Jan 2027');
    expect(stayRange('2026-11-29', '2026-12-02')).toBe('29 Nov – 2 Dec');
  });
});

describe('sentenceOf', () => {
  it('says what happened to a stay', () => {
    expect(say({ details: { arrival: '2026-12-10', departure: '2026-12-12', source: 'BOOKING_COM' } })).toBe(
      'Nimal Silva took a booking for Asha Perera · Garden · 10–12 Dec · Booking.com',
    );
    expect(say({ action: 'booking.cancelled', details: { arrival: '2026-12-10', departure: '2026-12-12' } })).toBe(
      'Nimal Silva cancelled the stay of Asha Perera · Garden · 10–12 Dec',
    );
    expect(
      say({ action: 'booking.cancelled', actor: null, automatic: true, details: { channel: 'AIRBNB', arrival: '2026-12-10', departure: '2026-12-12' } }),
    ).toBe('Airbnb calendar withdrew the stay of Asha Perera · Garden · 10–12 Dec');
    expect(
      say({
        action: 'booking.changed',
        details: {
          fromRoom: 'Garden',
          toRoom: 'Ocean',
          fromArrival: '2026-12-10',
          fromDeparture: '2026-12-12',
          toArrival: '2026-12-10',
          toDeparture: '2026-12-14',
          fromGuest: 'Asha',
          toGuest: 'Asha Perera',
        },
      }),
    ).toBe('Nimal Silva changed the stay of Asha Perera · Garden → Ocean · 10–12 Dec → 10–14 Dec · was Asha');
    expect(say({ action: 'booking.checked_in', details: { adults: 2, children: 1 } })).toBe(
      'Nimal Silva checked in Asha Perera · Garden · 2 adults, 1 child',
    );
    expect(say({ action: 'booking.checked_out', details: { balanceDue: 150_000, early: true } })).toBe(
      'Nimal Silva checked out Asha Perera · Garden · left early · LKR 1,500.00 still due',
    );
    expect(
      say({ action: 'booking.imported', actor: null, automatic: true, booking: null, details: { channel: 'BOOKING_COM', arrival: '2026-12-10', departure: '2026-12-12' } }),
    ).toBe('Booking.com calendar added a stay in Garden · 10–12 Dec');
  });

  it('says what happened to money', () => {
    expect(say({ action: 'bill.payment_recorded', details: { amount: 250_050, method: 'CASH' } })).toBe(
      'Nimal Silva took a payment from Asha Perera · LKR 2,500.50 · Cash',
    );
    expect(say({ action: 'bill.finalized', details: { invoiceNumber: 'INV-0007', total: 1_000_000 } })).toBe(
      'Nimal Silva finalised the bill of Asha Perera · INV-0007 · LKR 10,000.00',
    );
    expect(say({ action: 'exchange_rate.house_set', booking: null, room: null, details: { rate: 2_985_000 } })).toBe(
      'Nimal Silva set the dollar rate to LKR 298.50',
    );
    expect(say({ action: 'room_prices.changed', booking: null, room: null, details: { rooms: 3 } })).toBe(
      'Nimal Silva changed the room prices · 3 rooms',
    );
    expect(say({ action: 'menu_item.added', booking: null, room: null, details: { item: 'Rice & curry' } })).toBe(
      'Nimal Silva added Rice & curry to the menu',
    );
  });

  it('says what happened to rooms, the team and the settings', () => {
    expect(say({ action: 'room_block.created', booking: null, details: { start: '2026-12-10', end: '2026-12-12', reason: 'MAINTENANCE' } })).toBe(
      'Nimal Silva took Garden off sale · 10–12 Dec · Maintenance',
    );
    expect(say({ action: 'room.housekeeping_changed', booking: null, details: { from: 'DIRTY', to: 'CLEAN' } })).toBe(
      'Nimal Silva marked Garden ready',
    );
    expect(say({ action: 'room.housekeeping_note', booking: null, details: { note: 'AC remote missing' } })).toBe(
      'Nimal Silva left a note on Garden · “AC remote missing”',
    );
    expect(say({ action: 'room.housekeeping_note', booking: null, details: { note: null } })).toBe('Nimal Silva cleared the note on Garden');
    expect(
      say({ action: 'member.invited', booking: null, room: null, target: { name: null, email: 'kumari@example.com' }, details: { role: 'HOUSEKEEPING' } }),
    ).toBe('Nimal Silva invited kumari@example.com as Housekeeping');
    expect(say({ action: 'member.joined', booking: null, room: null, details: { role: 'RECEPTION' } })).toBe(
      'Nimal Silva joined the team as Reception',
    );
    expect(
      say({ action: 'member.removed', booking: null, room: null, target: { name: 'Kumari Dias', email: 'k@example.com' }, details: {} }),
    ).toBe('Nimal Silva removed Kumari Dias from the team');
    expect(say({ action: 'business.updated', booking: null, room: null, details: { fields: 'displayName,phone' } })).toBe(
      'Nimal Silva changed the villa’s details · name, phone',
    );
    expect(say({ action: 'message_template.reset', booking: null, room: null, details: { kind: 'WELCOME' } })).toBe(
      'Nimal Silva put back the standard welcome message',
    );
  });

  it('names a removed account, and an action it does not know by its code', () => {
    expect(say({ actor: null, automatic: false, details: {} })).toBe('A removed account took a booking for Asha Perera · Garden');
    expect(say({ action: 'something.new', booking: null, room: null })).toBe('Nimal Silva something.new');
  });
});

describe('kindOf', () => {
  it('files every action under its filter', () => {
    expect(kindOf('booking.created')).toBe('bookings');
    expect(kindOf('room_block.ended')).toBe('bookings');
    expect(kindOf('bill.finalized')).toBe('money');
    expect(kindOf('room_prices.changed')).toBe('money');
    expect(kindOf('room.housekeeping_note')).toBe('rooms');
    expect(kindOf('channel_feed.added')).toBe('rooms');
    expect(kindOf('member.joined')).toBe('team');
    expect(kindOf('message_template.updated')).toBe('settings');
  });
});

describe('days and times', () => {
  it('groups on the villa’s calendar and heads each day plainly', () => {
    // 20:00 UTC on the 5th is already the 6th in Colombo.
    const groups = groupByDay(
      [
        { at: '2026-12-06T05:00:00.000Z' },
        { at: '2026-12-05T20:00:00.000Z' },
        { at: '2026-12-05T10:00:00.000Z' },
        { at: '2025-12-01T10:00:00.000Z' },
      ],
      ZONE,
    );
    expect(groups.map((g) => [g.day, g.entries.length])).toEqual([
      ['2026-12-06', 2],
      ['2026-12-05', 1],
      ['2025-12-01', 1],
    ]);
    expect(dayHeading('2026-12-06', '2026-12-06')).toBe('Today');
    expect(dayHeading('2026-12-05', '2026-12-06')).toBe('Yesterday');
    expect(dayHeading('2026-12-03', '2026-12-06')).toBe('Thursday 3 December');
    expect(dayHeading('2025-12-01', '2026-12-06')).toBe('Monday 1 December 2025');
    expect(timeOf('2026-12-06T05:12:00.000Z', ZONE)).toBe('10:42');
  });
});

describe('cancelled stays', () => {
  const stay = (overrides: Partial<CancelledStay>): CancelledStay => ({
    id: 's',
    guestName: 'Asha Perera',
    room: { id: 'r', name: 'Garden' },
    arrival: '2026-12-10',
    departure: '2026-12-12',
    nights: 2,
    source: 'DIRECT',
    channelReference: null,
    cancelledAt: '2026-12-03T05:12:00.000Z',
    cancelledBy: { id: 'u', name: 'Nimal Silva' },
    withdrawnByChannel: false,
    bookedAt: '2026-11-20T05:12:00.000Z',
    bookedBy: null,
    paid: 0,
    invoiceNumber: null,
    ...overrides,
  });

  it('says who cancelled and when', () => {
    expect(cancelledText(stay({}), ZONE, '2026-12-06')).toBe('Cancelled by Nimal Silva on 3 Dec at 10:42');
    expect(cancelledText(stay({ cancelledAt: '2026-12-06T05:12:00.000Z' }), ZONE, '2026-12-06')).toBe(
      'Cancelled by Nimal Silva today at 10:42',
    );
    expect(cancelledText(stay({ withdrawnByChannel: true, cancelledBy: null, source: 'BOOKING_COM' }), ZONE, '2026-12-06')).toBe(
      'Withdrawn by Booking.com on 3 Dec at 10:42',
    );
    expect(cancelledText(stay({ cancelledBy: null, cancelledAt: '2025-12-03T05:12:00.000Z' }), ZONE, '2026-12-06')).toBe(
      'Cancelled on 3 Dec 2025 at 10:42',
    );
  });

  it('flags money taken before the cancellation', () => {
    expect(paidText(stay({}))).toBeNull();
    expect(paidText(stay({ paid: 500_000 }))).toBe('LKR 5,000.00 was paid: refund it, or keep it as a cancellation fee.');
  });
});
