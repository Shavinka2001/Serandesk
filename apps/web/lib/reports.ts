/**
 * The Reports screen's words and numbers: a month's figures said the way an
 * owner reads them, and the comparison with the month before.
 *
 * Pure functions over what the API returned, so the wording, the rounding
 * and the CSV are tested without a browser.
 */

import type { MonthReport } from './api';
import { METHOD_LABEL } from './billing';
import { sourceLabel } from './messages';

/** "LKR 450,000": whole rupees, for a figure read at a glance. */
export function formatRupees(cents: number): string {
  return `LKR ${Math.round(cents / 100).toLocaleString('en-US')}`;
}

/** "450K", "1.2M": rupees on an axis or in a tight spot. */
export function compactRupees(cents: number): string {
  const rupees = cents / 100;
  if (Math.abs(rupees) >= 1_000_000) return `${trim(rupees / 1_000_000)}M`;
  if (Math.abs(rupees) >= 10_000) return `${trim(rupees / 1_000)}K`;
  return Math.round(rupees).toLocaleString('en-US');
}

function trim(value: number): string {
  return (Math.round(value * 10) / 10).toLocaleString('en-US', { maximumFractionDigits: 1 });
}

/** "61%", "—" when there is nothing to divide by. */
export function percent(rate: number | null): string {
  return rate === null ? '—' : `${Math.round(rate * 100)}%`;
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** "December 2026". */
export function monthLabel(month: string): string {
  const [year, index] = month.split('-').map(Number);
  return `${MONTHS[index - 1]} ${year}`;
}

/** "December". */
export function monthName(month: string): string {
  return MONTHS[Number(month.slice(5, 7)) - 1];
}

/** "Nov". */
export function shortMonth(month: string): string {
  return monthName(month).slice(0, 3);
}

/** The month `delta` months from "YYYY-MM". */
export function shiftMonth(month: string, delta: number): string {
  const [year, index] = month.split('-').map(Number);
  const at = new Date(Date.UTC(year, index - 1 + delta, 1));
  return at.toISOString().slice(0, 7);
}

/** A "YYYY-MM" the API will take, or null. */
export function readMonth(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const index = Number(match[2]);
  return year >= 2000 && year <= 2100 && index >= 1 && index <= 12 ? value : null;
}

export type Delta = {
  /** "+12 pts", "−8%", "Same". */
  text: string;
  direction: 'up' | 'down' | 'flat';
  /** For a screen reader: "up 12 points on November". */
  spoken: string;
};

/**
 * How a figure moved since the month before. Occupancy moves in percentage
 * points; money in percent. Null when there is nothing to compare with - a
 * month before with no money is not "up infinity percent".
 */
export function deltaOf(
  current: number | null,
  previous: number | null,
  kind: 'points' | 'percent',
  previousMonth: string,
): Delta | null {
  if (current === null || previous === null) return null;
  const name = monthName(previousMonth);
  let change: number;
  let unit: string;
  let spokenUnit: string;
  if (kind === 'points') {
    change = Math.round((current - previous) * 100);
    unit = ' pts';
    spokenUnit = change === 1 || change === -1 ? ' point' : ' points';
  } else {
    if (previous === 0) return null;
    change = Math.round(((current - previous) / previous) * 100);
    unit = '%';
    spokenUnit = ' percent';
  }
  if (change === 0) return { text: 'Same', direction: 'flat', spoken: `the same as ${name}` };
  const direction = change > 0 ? 'up' : 'down';
  return {
    text: `${change > 0 ? '+' : '−'}${Math.abs(change)}${unit}`,
    direction,
    spoken: `${direction} ${Math.abs(change)}${spokenUnit} on ${name}`,
  };
}

/** One line under the title on what the month's figures are. */
export function phaseText(report: Pick<MonthReport, 'phase' | 'month'>): string {
  switch (report.phase) {
    case 'past':
      return `${monthName(report.month)} is over: these are the final figures.`;
    case 'current':
      return `${monthName(report.month)} is under way: nights already booked for the rest of the month are counted.`;
    case 'future':
      return `${monthName(report.month)} is still to come: these are the nights booked so far.`;
  }
}

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;

/**
 * Why the room revenue is short, or null when every stay is counted:
 * "2 stays (5 nights) have no room charge yet".
 */
export function unpricedText(report: Pick<MonthReport, 'revenue'>): string | null {
  const { stays, nights, needRate } = report.revenue.unpriced;
  if (stays === 0) return null;
  const noCharge = stays - needRate;
  const parts: string[] = [];
  if (noCharge > 0) {
    parts.push(`${plural(noCharge, 'stay')} ${noCharge === 1 ? 'has' : 'have'} no room charge yet`);
  }
  if (needRate > 0) {
    parts.push(
      `${plural(needRate, 'dollar charge')} ${needRate === 1 ? 'has' : 'have'} no rate to convert at`,
    );
  }
  return `${parts.join(', and ')}, so room revenue leaves out ${plural(nights, 'night')}.`;
}

/** "12 stays · 9 arrivals · 3.2 nights on average · 1 cancelled". */
export function staysText(report: Pick<MonthReport, 'stays'>): string {
  const { count, arrivals, averageNights, cancellations } = report.stays;
  const parts = [plural(count, 'stay'), plural(arrivals, 'arrival')];
  if (averageNights !== null) {
    parts.push(`${averageNights.toLocaleString('en-US')} ${averageNights === 1 ? 'night' : 'nights'} on average`);
  }
  if (cancellations > 0) parts.push(`${cancellations.toLocaleString('en-US')} cancelled`);
  return parts.join(' · ');
}

/** Whole-number ticks from 0 to at least `max`, at most five of them. */
export function countTicks(max: number): number[] {
  if (max <= 0) return [0, 1];
  const step = max <= 5 ? 1 : Math.ceil(max / 4);
  const ticks: number[] = [];
  for (let value = 0; value < max + step; value += step) ticks.push(value);
  return ticks;
}

/** "Tue 8 Dec". */
export function dayLabel(date: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  })
    .format(new Date(`${date}T00:00:00.000Z`))
    .replace(',', '');
}

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Rupees with two decimals, as a spreadsheet reads them: "4500.00". */
const rupees = (cents: number) => (cents / 100).toFixed(2);
const share = (rate: number | null) => (rate === null ? '' : (Math.round(rate * 1000) / 10).toFixed(1));

/**
 * The month as a CSV for the accountant: the figures, then the sources, the
 * rooms, the money received and each night, one block after another.
 */
export function reportCsv(report: MonthReport): string {
  const rows: (string | number)[][] = [
    ['Report', monthLabel(report.month)],
    ['Currency', 'LKR'],
    [],
    ['Figure', 'Value'],
    ['Occupancy %', share(report.occupancy.rate)],
    ['Nights sold', report.occupancy.soldNights],
    ['Nights that could be sold', report.occupancy.sellableNights],
    ['Nights off sale', report.occupancy.blockedNights],
    ['Room revenue', rupees(report.revenue.room)],
    ['Collected by the villa', rupees(report.revenue.collectedByVilla)],
    ['Collected by channels', rupees(report.revenue.collectedByChannel)],
    ['Extras', rupees(report.revenue.extras)],
    ['Total revenue', rupees(report.revenue.total)],
    ['Average daily rate', report.revenue.adr === null ? '' : rupees(report.revenue.adr)],
    ['Revenue per available room', report.revenue.revpar === null ? '' : rupees(report.revenue.revpar)],
    ['Stays', report.stays.count],
    ['Arrivals', report.stays.arrivals],
    ['Cancellations', report.stays.cancellations],
    ['Stays with no room charge', report.revenue.unpriced.stays],
    [],
    ['Source', 'Stays', 'Nights', 'Share of nights %', 'Room revenue'],
    ...report.sources.map((s) => [sourceLabel(s.source), s.stays, s.nights, share(s.share), rupees(s.revenue)]),
    [],
    ['Room', 'Nights sold', 'Nights off sale', 'Occupancy %', 'Room revenue'],
    ...report.byRoom.map((r) => [r.name, r.soldNights, r.blockedNights, share(r.occupancy), rupees(r.revenue)]),
    [],
    ['Payment method', 'Received'],
    ...(Object.keys(report.payments.byMethod) as (keyof typeof METHOD_LABEL)[]).map((method) => [
      METHOD_LABEL[method],
      rupees(report.payments.byMethod[method]),
    ]),
    ['Total received', rupees(report.payments.total)],
    [],
    ['Night', 'Rooms sold', 'Rooms off sale'],
    ...report.daily.map((d) => [d.date, d.sold, d.blocked]),
  ];
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
