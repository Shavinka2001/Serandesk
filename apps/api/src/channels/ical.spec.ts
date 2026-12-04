import { describe, expect, it } from 'vitest';
import { parseCalendar, renderCalendar } from './ical.js';

const COLOMBO = 'Asia/Colombo';

/** A calendar around the given events, with CRLF line endings as channels send. */
function calendar(...events: string[]): string {
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events, 'END:VCALENDAR', ''].join('\r\n');
}

function event(...lines: string[]): string {
  return ['BEGIN:VEVENT', ...lines, 'END:VEVENT'].join('\r\n');
}

describe('parseCalendar', () => {
  it('reads an all-day Airbnb-style reservation as a stay', () => {
    const text = calendar(
      event(
        'DTSTAMP:20261201T000000Z',
        'DTSTART;VALUE=DATE:20270301',
        'DTEND;VALUE=DATE:20270303',
        'SUMMARY:Reserved',
        'UID:1418fb94e984-abc@airbnb.com',
      ),
    );

    expect(parseCalendar(text, COLOMBO)).toEqual([
      {
        uid: '1418fb94e984-abc@airbnb.com',
        arrival: '2027-03-01',
        departure: '2027-03-03',
        summary: 'Reserved',
      },
    ]);
  });

  it('reads Booking.com-style closed dates, with a stay crossing a month end', () => {
    const text = calendar(
      event(
        'UID:abc123@booking.com',
        'DTSTART;VALUE=DATE:20270228',
        'DTEND;VALUE=DATE:20270302',
        'SUMMARY:CLOSED - Not available',
      ),
    );

    const [stay] = parseCalendar(text, COLOMBO);
    expect(stay.arrival).toBe('2027-02-28');
    expect(stay.departure).toBe('2027-03-02');
    expect(stay.summary).toBe('CLOSED - Not available');
  });

  it('accepts bare LF line endings and folded lines', () => {
    const text = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:long-',
      ' uid-folded',
      'DTSTART;VALUE=DATE:20270301',
      'DTEND;VALUE=DATE:20270302',
      'SUMMARY:Not',
      '\tavailable',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\n');

    const [stay] = parseCalendar(text, COLOMBO);
    expect(stay.uid).toBe('long-uid-folded');
    expect(stay.summary).toBe('Notavailable');
  });

  it('treats an event with no end as one night', () => {
    const [stay] = parseCalendar(
      calendar(event('UID:one', 'DTSTART;VALUE=DATE:20270301')),
      COLOMBO,
    );

    expect(stay.departure).toBe('2027-03-02');
  });

  it('reads a UTC time as the date it falls on in Colombo', () => {
    // 20:00 UTC on 28 February is 01:30 on 1 March in Colombo (UTC+5:30).
    const [stay] = parseCalendar(
      calendar(event('UID:utc', 'DTSTART:20270228T200000Z', 'DTEND:20270302T050000Z')),
      COLOMBO,
    );

    expect(stay.arrival).toBe('2027-03-01');
    expect(stay.departure).toBe('2027-03-02');
  });

  it('reads a local time with a quoted TZID as the date written', () => {
    const [stay] = parseCalendar(
      calendar(
        event(
          'UID:local',
          'DTSTART;TZID="GMT+05:30":20270301T140000',
          'DTEND;TZID="GMT+05:30":20270303T110000',
        ),
      ),
      COLOMBO,
    );

    expect(stay).toMatchObject({ arrival: '2027-03-01', departure: '2027-03-03' });
  });

  it('skips events that are cancelled, nightless, reversed or undated', () => {
    const text = calendar(
      event('UID:cancelled', 'STATUS:CANCELLED', 'DTSTART;VALUE=DATE:20270301', 'DTEND;VALUE=DATE:20270303'),
      event('UID:same-day', 'DTSTART:20270301T100000', 'DTEND:20270301T180000'),
      event('UID:reversed', 'DTSTART;VALUE=DATE:20270305', 'DTEND;VALUE=DATE:20270303'),
      event('UID:no-start', 'DTEND;VALUE=DATE:20270303'),
      event('UID:not-a-day', 'DTSTART;VALUE=DATE:20270230', 'DTEND;VALUE=DATE:20270302'),
      event('UID:kept', 'DTSTART;VALUE=DATE:20270310', 'DTEND;VALUE=DATE:20270312'),
    );

    expect(parseCalendar(text, COLOMBO).map((stay) => stay.uid)).toEqual(['kept']);
  });

  it('gives an event with no UID a stable one from its dates', () => {
    const text = calendar(event('DTSTART;VALUE=DATE:20270301', 'DTEND;VALUE=DATE:20270303'));

    expect(parseCalendar(text, COLOMBO)[0].uid).toBe('no-uid:2027-03-01/2027-03-03');
    expect(parseCalendar(text, COLOMBO)[0].uid).toBe(parseCalendar(text, COLOMBO)[0].uid);
  });

  it('keeps the later copy when one UID appears twice', () => {
    const text = calendar(
      event('UID:dup', 'DTSTART;VALUE=DATE:20270301', 'DTEND;VALUE=DATE:20270303'),
      event('UID:dup', 'DTSTART;VALUE=DATE:20270305', 'DTEND;VALUE=DATE:20270307'),
    );

    expect(parseCalendar(text, COLOMBO)).toEqual([
      { uid: 'dup', arrival: '2027-03-05', departure: '2027-03-07', summary: '' },
    ]);
  });

  it('unescapes the summary', () => {
    const [stay] = parseCalendar(
      calendar(event('UID:x', 'DTSTART;VALUE=DATE:20270301', 'SUMMARY:Smith\\, J\\; party')),
      COLOMBO,
    );

    expect(stay.summary).toBe('Smith, J; party');
  });

  it('ignores properties outside an event and an empty calendar', () => {
    expect(parseCalendar(calendar('X-WR-CALNAME:Room'), COLOMBO)).toEqual([]);
    expect(parseCalendar('', COLOMBO)).toEqual([]);
  });
});

describe('renderCalendar', () => {
  const now = new Date('2026-12-03T08:15:30.123Z');

  it('writes each stay as an all-day event with no guest details', () => {
    const text = renderCalendar(
      'Room 01',
      [{ id: 'b1', arrival: '2027-03-01', departure: '2027-03-03' }],
      now,
    );

    expect(text).toBe(
      [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//SeranDesk//Room calendar//EN',
        'CALSCALE:GREGORIAN',
        'METHOD:PUBLISH',
        'X-WR-CALNAME:Room 01',
        'BEGIN:VEVENT',
        'UID:b1@serandesk',
        'DTSTAMP:20261203T081530Z',
        'DTSTART;VALUE=DATE:20270301',
        'DTEND;VALUE=DATE:20270303',
        'SUMMARY:Not available',
        'TRANSP:OPAQUE',
        'END:VEVENT',
        'END:VCALENDAR',
        '',
      ].join('\r\n'),
    );
  });

  it('round-trips through the parser', () => {
    const stays = [
      { id: 'a', arrival: '2027-03-01', departure: '2027-03-03' },
      { id: 'b', arrival: '2027-03-03', departure: '2027-03-04' },
    ];

    const parsed = parseCalendar(renderCalendar('Ocean Suite', stays, now), COLOMBO);

    expect(parsed.map(({ arrival, departure }) => ({ arrival, departure }))).toEqual(
      stays.map(({ arrival, departure }) => ({ arrival, departure })),
    );
  });

  it('escapes and folds a long room name without splitting a character', () => {
    const name = 'Ocean, Suite; ' + 'සාගර කාමරය '.repeat(8);
    const text = renderCalendar(name, [], now);

    for (const line of text.split('\r\n')) {
      expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
    }

    const unfolded = text.replace(/\r\n /g, '');
    expect(unfolded).toContain('X-WR-CALNAME:Ocean\\, Suite\\; ');
    expect(unfolded).toContain('සාගර කාමරය');
  });
});
