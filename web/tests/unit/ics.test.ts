import { describe, expect, it } from 'vitest';
import { buildIcs, googleCalendarUrl } from '../../src/shared/ics';
import type { EventInfo } from '../../src/shared/types';

const EVENT: EventInfo = {
  venue: 'Santa Birra',
  city: 'Guayaquil',
  mapsUrl: 'https://maps.app.goo.gl/3cbA5DaXHYVg2Rp87',
  lat: -2.1717412,
  lng: -79.9068944,
  startISO: '2026-12-12T22:00:00-05:00',
  endISO: '2026-12-13T04:00:00-05:00',
  dateLabel: 'Sábado 12 de diciembre',
  timeLabel: '10:00 p. m.',
};

describe('ics calendar generator', () => {
  it('generates RFC 5545 VCALENDAR with UTC timestamps and CRLF', () => {
    const fixedNow = new Date('2026-12-01T21:50:00Z');
    const ics = buildIcs(EVENT, 'Bettsy', fixedNow);

    expect(ics).toContain('\r\n');
    expect(ics).toContain('BEGIN:VCALENDAR\r\n');
    expect(ics).toContain('BEGIN:VEVENT\r\n');
    expect(ics).toContain('UID:');
    expect(ics).toContain('DTSTAMP:20261201T215000Z\r\n');
    expect(ics).toContain('DTSTART:20261213T030000Z\r\n');
    expect(ics).toContain('DTEND:20261213T090000Z\r\n');
    expect(ics).toContain('LOCATION:Santa Birra\\, Guayaquil\r\n');
    expect(ics).toContain('BEGIN:VALARM\r\n');
    expect(ics).toContain('TRIGGER:-P1D\r\n');
    expect(ics).not.toContain('Dress code');
    expect(ics).toContain('END:VCALENDAR\r\n');
  });

  it('builds a valid Google Calendar template URL with Guayaquil timezone', () => {
    const url = googleCalendarUrl(EVENT, 'Bettsy');
    expect(url).toContain('https://calendar.google.com/calendar/render?');
    expect(url).toContain('dates=20261213T030000Z%2F20261213T090000Z');
    expect(url).toContain('ctz=America%2FGuayaquil');
    expect(url).toContain('Santa+Birra');
  });
});
