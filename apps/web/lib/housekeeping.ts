/**
 * The housekeeping board on screen: what each room needs, in the order it
 * needs it, said the way the person with the trolley says it.
 *
 * Pure functions over what the API returned, so the order and the wording
 * are tested without a browser.
 */

import type { HousekeepingRoom, HousekeepingStatus, RoomBlockReason } from './api';
import { formatStayDate } from './messages';

export const STATUS_LABEL: Record<HousekeepingStatus, string> = {
  DIRTY: 'To clean',
  CLEANING: 'Cleaning',
  CLEAN: 'Ready',
};

/**
 * How urgent a room is, in words and a tone.
 *
 * - `urgent`: not ready, and a guest is due today;
 * - `todo`: not ready, nobody in it;
 * - `wait`: a guest is still in a room they leave today;
 * - `lived`: a guest is staying;
 * - `ready`: clean, nothing to do;
 * - `off`: off sale, nothing due.
 */
export type Tone = 'urgent' | 'todo' | 'wait' | 'lived' | 'ready' | 'off';

export type Situation = {
  tone: Tone;
  /** One short line: what today means for the room. */
  headline: string;
  /** Lower comes first on the board. */
  rank: number;
};

/** "10:42" today, "Thu 3 Dec, 10:42" another day, on the villa's clock. */
export function clockText(instant: string, timeZone: string, today: string): string {
  const at = new Date(instant);
  if (Number.isNaN(at.getTime())) return '';
  const time = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone,
  }).format(at);
  const day = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone,
  }).format(at);
  return day === today ? time : `${formatStayDate(day, { year: false })}, ${time}`;
}

const WHY_OFF: Record<RoomBlockReason, string> = {
  MAINTENANCE: ' for maintenance',
  OWNER_USE: ' for the owner',
  OTHER: '',
};

/** "tomorrow", or "Thu 10 Dec". */
function dayText(date: string, today: string): string {
  const next = new Date(`${today}T00:00:00.000Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return date === next.toISOString().slice(0, 10) ? 'tomorrow' : formatStayDate(date, { year: false });
}

export function situationOf(room: HousekeepingRoom, today: string, timeZone: string): Situation {
  const ready = room.status === 'CLEAN';
  const dueIn = room.arriving !== null && !room.arriving.checkedIn;

  // Somebody is still in a room they leave today: it cannot be cleaned yet,
  // and it will need to be.
  if (room.occupied && room.leaving && !room.leaving.checkedOut) {
    return dueIn
      ? { tone: 'wait', headline: 'Guest leaving, next one arrives today', rank: 20 }
      : { tone: 'wait', headline: 'Guest leaves today, not out yet', rank: 30 };
  }
  if (room.occupied) {
    return {
      tone: 'lived',
      headline: room.arriving?.checkedIn ? 'Guest checked in today' : 'Guest staying',
      rank: 70,
    };
  }

  if (!ready) {
    if (dueIn) return { tone: 'urgent', headline: 'Guest arriving today: clean first', rank: 0 };
    if (room.blocked) {
      return {
        tone: 'todo',
        headline: `Off sale${WHY_OFF[room.blocked.reason]}`,
        rank: 50,
      };
    }
    const left = room.leaving?.checkedOut && room.leaving.at
      ? `Guest left at ${clockText(room.leaving.at, timeZone, today)}`
      : 'Needs cleaning';
    const soon = room.nextArrival !== null && dayText(room.nextArrival, today) === 'tomorrow';
    return { tone: 'todo', headline: left, rank: soon ? 5 : 10 };
  }

  if (dueIn) return { tone: 'ready', headline: 'Ready for today’s guest', rank: 60 };
  if (room.blocked) {
    return {
      tone: 'off',
      headline: `Off sale${WHY_OFF[room.blocked.reason]} until ${dayText(room.blocked.end, today)}`,
      rank: 90,
    };
  }
  return { tone: 'ready', headline: 'Ready', rank: 80 };
}

/** "Next guest tomorrow"; null when nobody is booked. */
export function nextGuestText(room: HousekeepingRoom, today: string): string | null {
  return room.nextArrival ? `Next guest ${dayText(room.nextArrival, today)}` : null;
}

/** "Cleaned by Kumari at 10:42", or null for a room nobody has touched. */
export function lastChangeText(room: HousekeepingRoom, today: string, timeZone: string): string | null {
  if (!room.changedAt) return null;
  const when = clockText(room.changedAt, timeZone, today);
  const at = /,/.test(when) ? when : `at ${when}`;
  const by = room.changedBy ? ` by ${room.changedBy.split(/\s+/)[0]}` : '';
  switch (room.status) {
    case 'CLEAN':
      return `Cleaned${by} ${at}`;
    case 'CLEANING':
      return `Started${by} ${at}`;
    case 'DIRTY':
      return `Marked to clean${by} ${at}`;
  }
}

/** The board's order: most urgent first, then the order the rooms were added. */
export function boardOrder(
  rooms: HousekeepingRoom[],
  today: string,
  timeZone: string,
): { room: HousekeepingRoom; situation: Situation }[] {
  return rooms
    .map((room, index) => ({ room, situation: situationOf(room, today, timeZone), index }))
    .sort((a, b) => a.situation.rank - b.situation.rank || a.index - b.index)
    .map(({ room, situation }) => ({ room, situation }));
}

/** Whether a room belongs on the "To do" list: work now, or soon. */
export function needsWork(situation: Situation, status: HousekeepingStatus): boolean {
  if (situation.tone === 'wait') return true;
  if (situation.tone === 'lived') return false;
  return status !== 'CLEAN';
}

export function countsOf(rooms: HousekeepingRoom[]): Record<HousekeepingStatus, number> {
  const counts: Record<HousekeepingStatus, number> = { DIRTY: 0, CLEANING: 0, CLEAN: 0 };
  for (const room of rooms) counts[room.status] += 1;
  return counts;
}

/**
 * The next step for a room, and the one beside it. Cleaning is optional:
 * a room can go straight from "To clean" to "Ready".
 */
export function stepsFor(status: HousekeepingStatus): {
  primary: { to: HousekeepingStatus; label: string };
  secondary: { to: HousekeepingStatus; label: string };
} {
  switch (status) {
    case 'DIRTY':
      return {
        primary: { to: 'CLEANING', label: 'Start cleaning' },
        secondary: { to: 'CLEAN', label: 'Mark ready' },
      };
    case 'CLEANING':
      return {
        primary: { to: 'CLEAN', label: 'Done, mark ready' },
        secondary: { to: 'DIRTY', label: 'Not started' },
      };
    case 'CLEAN':
      return {
        primary: { to: 'DIRTY', label: 'Needs cleaning' },
        secondary: { to: 'CLEANING', label: 'Start cleaning' },
      };
  }
}

/** What the toast says after a change. */
export function changedText(roomName: string, to: HousekeepingStatus): string {
  switch (to) {
    case 'CLEAN':
      return `${roomName} is ready.`;
    case 'CLEANING':
      return `Cleaning ${roomName}.`;
    case 'DIRTY':
      return `${roomName} needs cleaning.`;
  }
}

/** What the toast says after an Undo. */
export function undoneText(roomName: string, to: HousekeepingStatus): string {
  switch (to) {
    case 'CLEAN':
      return `${roomName} is ready again.`;
    case 'CLEANING':
      return `${roomName} is back to being cleaned.`;
    case 'DIRTY':
      return `${roomName} is back on the list to clean.`;
  }
}

export const NOTE_MAX = 200;
