import { describe, expect, it } from 'vitest';
import type { HousekeepingRoom } from './api';
import {
  boardOrder,
  changedText,
  clockText,
  countsOf,
  lastChangeText,
  needsWork,
  nextGuestText,
  situationOf,
  stepsFor,
  undoneText,
} from './housekeeping';

const TODAY = '2026-12-05';
const ZONE = 'Asia/Colombo';

const room = (overrides: Partial<HousekeepingRoom>): HousekeepingRoom => ({
  id: overrides.name ?? 'r',
  name: 'Room 1',
  status: 'CLEAN',
  changedAt: null,
  changedBy: null,
  note: null,
  leaving: null,
  arriving: null,
  occupied: false,
  staying: false,
  blocked: null,
  nextArrival: null,
  ...overrides,
});

describe('clockText', () => {
  it('says the time today and the day and time otherwise, on the villa’s clock', () => {
    // 05:12 UTC is 10:42 in Colombo.
    expect(clockText('2026-12-05T05:12:00.000Z', ZONE, TODAY)).toBe('10:42');
    expect(clockText('2026-12-03T05:12:00.000Z', ZONE, TODAY)).toBe('Thu 3 Dec, 10:42');
    // 20:00 UTC on the 4th is already the 5th in Colombo.
    expect(clockText('2026-12-04T20:00:00.000Z', ZONE, TODAY)).toBe('01:30');
  });
});

describe('situationOf', () => {
  const say = (overrides: Partial<HousekeepingRoom>) => situationOf(room(overrides), TODAY, ZONE);

  it('puts a dirty room with a guest due today first', () => {
    expect(say({ status: 'DIRTY', arriving: { checkedIn: false } })).toEqual({
      tone: 'urgent',
      headline: 'Guest arriving today: clean first',
      rank: 0,
    });
    expect(say({ status: 'CLEANING', arriving: { checkedIn: false } }).tone).toBe('urgent');
  });

  it('says when the last guest left, and hurries a room needed tomorrow', () => {
    const left = say({
      status: 'DIRTY',
      leaving: { checkedOut: true, at: '2026-12-05T05:50:00.000Z' },
    });
    expect(left).toEqual({ tone: 'todo', headline: 'Guest left at 11:20', rank: 10 });
    expect(say({ status: 'DIRTY', nextArrival: '2026-12-06' }).rank).toBe(5);
    expect(say({ status: 'DIRTY', nextArrival: '2026-12-09' })).toMatchObject({ headline: 'Needs cleaning', rank: 10 });
  });

  it('waits for a guest still in a room they leave today', () => {
    expect(say({ status: 'CLEAN', occupied: true, leaving: { checkedOut: false, at: null } })).toEqual({
      tone: 'wait',
      headline: 'Guest leaves today, not out yet',
      rank: 30,
    });
    expect(
      say({ occupied: true, leaving: { checkedOut: false, at: null }, arriving: { checkedIn: false } }),
    ).toMatchObject({ tone: 'wait', headline: 'Guest leaving, next one arrives today', rank: 20 });
  });

  it('leaves a lived-in room alone', () => {
    expect(say({ status: 'DIRTY', occupied: true, staying: true })).toMatchObject({
      tone: 'lived',
      headline: 'Guest staying',
    });
    expect(say({ occupied: true, staying: true, arriving: { checkedIn: true } }).headline).toBe(
      'Guest checked in today',
    );
  });

  it('says a ready room is ready, and why one is off sale', () => {
    expect(say({ arriving: { checkedIn: false } })).toMatchObject({ tone: 'ready', headline: 'Ready for today’s guest' });
    expect(say({})).toMatchObject({ tone: 'ready', headline: 'Ready', rank: 80 });
    expect(say({ blocked: { reason: 'MAINTENANCE', end: '2026-12-06' } })).toMatchObject({
      tone: 'off',
      headline: 'Off sale for maintenance until tomorrow',
    });
    expect(say({ blocked: { reason: 'OTHER', end: '2026-12-10' } }).headline).toBe('Off sale until Thu 10 Dec');
    expect(say({ status: 'DIRTY', blocked: { reason: 'OWNER_USE', end: '2026-12-10' } })).toMatchObject({
      tone: 'todo',
      headline: 'Off sale for the owner',
      rank: 50,
    });
  });
});

describe('boardOrder and needsWork', () => {
  it('orders by urgency, then by the order the rooms were added', () => {
    const rooms = [
      room({ id: 'a', name: 'A' }),
      room({ id: 'b', name: 'B', status: 'DIRTY' }),
      room({ id: 'c', name: 'C', status: 'DIRTY', arriving: { checkedIn: false } }),
      room({ id: 'd', name: 'D', occupied: true, staying: true }),
      room({ id: 'e', name: 'E', status: 'DIRTY' }),
      room({ id: 'f', name: 'F', occupied: true, leaving: { checkedOut: false, at: null } }),
    ];
    expect(boardOrder(rooms, TODAY, ZONE).map(({ room }) => room.name)).toEqual(['C', 'B', 'E', 'F', 'D', 'A']);
  });

  it('lists what needs doing now or soon', () => {
    const todo = (overrides: Partial<HousekeepingRoom>) => {
      const r = room(overrides);
      return needsWork(situationOf(r, TODAY, ZONE), r.status);
    };
    expect(todo({ status: 'DIRTY' })).toBe(true);
    expect(todo({ status: 'CLEANING' })).toBe(true);
    expect(todo({ occupied: true, leaving: { checkedOut: false, at: null } })).toBe(true);
    expect(todo({})).toBe(false);
    expect(todo({ status: 'DIRTY', occupied: true, staying: true })).toBe(false);
  });

  it('counts the rooms in each state', () => {
    expect(countsOf([room({}), room({ status: 'DIRTY' }), room({ status: 'DIRTY' }), room({ status: 'CLEANING' })])).toEqual({
      DIRTY: 2,
      CLEANING: 1,
      CLEAN: 1,
    });
  });
});

describe('words', () => {
  it('says who did what last, by first name', () => {
    expect(
      lastChangeText(room({ changedAt: '2026-12-05T05:12:00.000Z', changedBy: 'Kumari Dias' }), TODAY, ZONE),
    ).toBe('Cleaned by Kumari at 10:42');
    expect(
      lastChangeText(room({ status: 'DIRTY', changedAt: '2026-12-03T05:12:00.000Z', changedBy: null }), TODAY, ZONE),
    ).toBe('Marked to clean Thu 3 Dec, 10:42');
    expect(lastChangeText(room({ status: 'CLEANING', changedAt: '2026-12-05T05:12:00.000Z', changedBy: 'Nimal' }), TODAY, ZONE)).toBe(
      'Started by Nimal at 10:42',
    );
    expect(lastChangeText(room({}), TODAY, ZONE)).toBeNull();
  });

  it('names the next guest’s day', () => {
    expect(nextGuestText(room({ nextArrival: '2026-12-06' }), TODAY)).toBe('Next guest tomorrow');
    expect(nextGuestText(room({ nextArrival: '2026-12-10' }), TODAY)).toBe('Next guest Thu 10 Dec');
    expect(nextGuestText(room({}), TODAY)).toBeNull();
  });

  it('offers the next step, and lets cleaning be skipped', () => {
    expect(stepsFor('DIRTY')).toEqual({
      primary: { to: 'CLEANING', label: 'Start cleaning' },
      secondary: { to: 'CLEAN', label: 'Mark ready' },
    });
    expect(stepsFor('CLEANING').primary).toEqual({ to: 'CLEAN', label: 'Done, mark ready' });
    expect(stepsFor('CLEAN').primary.to).toBe('DIRTY');
    expect(changedText('Room 2', 'CLEAN')).toBe('Room 2 is ready.');
    expect(undoneText('Room 2', 'DIRTY')).toBe('Room 2 is back on the list to clean.');
    expect(undoneText('Room 2', 'CLEAN')).toBe('Room 2 is ready again.');
  });
});
