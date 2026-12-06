import { describe, expect, it } from 'vitest';
import { decodeCursor, encodeCursor, readLimit } from '../common/cursor.js';
import { detailsOf, KIND_ACTIONS, referencesOf } from './activity.js';

const rooms: Record<string, string> = { r1: 'Garden', r2: 'Ocean' };
const say = (action: string, metadata: unknown) =>
  detailsOf(action, metadata, (id) => rooms[id] ?? null, (id) => (id === 'm1' ? 'Rice & curry' : null));

describe('KIND_ACTIONS', () => {
  it('puts every action in exactly one filter', () => {
    const all = Object.values(KIND_ACTIONS).flat();
    expect(new Set(all).size).toBe(all.length);
    expect(all).toContain('booking.cancelled');
    expect(all).toContain('member.removed');
    expect(all).toContain('room.housekeeping_note');
  });
});

describe('referencesOf', () => {
  it('finds the stay, the rooms either side of a move, and a dish', () => {
    expect(
      referencesOf({ bookingId: 'b', from: { roomId: 'r1' }, to: { roomId: 'r2' }, menuItemId: 'm1' }),
    ).toEqual({ bookingId: 'b', roomIds: ['r1', 'r2'], menuItemId: 'm1' });
    expect(referencesOf({ roomId: 'r1', from: { roomId: 'r1' } }).roomIds).toEqual(['r1']);
    expect(referencesOf(null)).toEqual({ bookingId: null, roomIds: [], menuItemId: null });
    expect(referencesOf('nonsense')).toEqual({ bookingId: null, roomIds: [], menuItemId: null });
  });
});

describe('detailsOf', () => {
  it('says only what changed when a stay is changed, with room names', () => {
    const base = { roomId: 'r1', arrival: '2026-12-10', departure: '2026-12-12', guestName: 'Asha' };
    expect(say('booking.changed', { from: base, to: { ...base, roomId: 'r2' } })).toEqual({
      fromRoom: 'Garden',
      toRoom: 'Ocean',
    });
    expect(say('booking.changed', { from: base, to: { ...base, departure: '2026-12-14', guestName: 'Asha P' } })).toEqual({
      fromArrival: '2026-12-10',
      fromDeparture: '2026-12-12',
      toArrival: '2026-12-10',
      toDeparture: '2026-12-14',
      fromGuest: 'Asha',
      toGuest: 'Asha P',
    });
  });

  it('keeps to the chosen fields, never the whole metadata', () => {
    expect(say('booking.created', { arrival: 'a', departure: 'd', source: 'DIRECT', propertyId: 'p', requestKey: 'k' })).toEqual({
      arrival: 'a',
      departure: 'd',
      source: 'DIRECT',
    });
    expect(say('bill.payment_recorded', { bookingId: 'b', amount: 500_000, method: 'CASH', secret: 'x' })).toEqual({
      amount: 500_000,
      method: 'CASH',
    });
    expect(say('member.invited', { invitationId: 'i', role: 'HOUSEKEEPING' })).toEqual({ role: 'HOUSEKEEPING' });
    expect(say('business.logo_set', { bytes: 1234 })).toEqual({});
    expect(say('something.new', { anything: 1 })).toEqual({});
  });

  it('turns lists into what a sentence needs', () => {
    expect(say('room_prices.changed', { currency: 'LKR', rooms: [{}, {}, {}] })).toEqual({ currency: 'LKR', rooms: 3 });
    expect(say('business.updated', { fields: ['displayName', 'phone', 3] })).toEqual({ fields: 'displayName,phone' });
    expect(say('menu_item.added', { menuItemId: 'm1', section: 'FOOD' })).toEqual({ section: 'FOOD', item: 'Rice & curry' });
    expect(say('room.housekeeping_note', { note: null })).toEqual({ note: null });
    expect(say('booking.checked_out', { balanceDue: 0, early: true })).toEqual({ balanceDue: 0, early: true });
  });
});

describe('cursor', () => {
  it('round-trips and refuses what it did not make', () => {
    const at = new Date('2026-12-06T01:02:03.456Z');
    const id = '7f6a7c1e-3b8e-4b1e-9a51-2a0e4f6a1b2c';
    expect(decodeCursor(encodeCursor({ at, id }))).toEqual({ at, id });
    expect(decodeCursor(undefined)).toBeNull();
    expect(decodeCursor('')).toBeNull();
    for (const bad of ['abc', Buffer.from('x|y').toString('base64url'), ['a'], 'a'.repeat(300)]) {
      expect(() => decodeCursor(bad)).toThrow(/not a place in this list/);
    }
  });

  it('reads a limit', () => {
    expect(readLimit(undefined, 25, 100)).toBe(25);
    expect(readLimit('100', 25, 100)).toBe(100);
    for (const bad of ['0', '101', '-1', '1.5', 'ten', ['5']]) {
      expect(() => readLimit(bad, 25, 100)).toThrow(/limit/);
    }
  });
});
