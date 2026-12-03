import type { EventInfo } from './types';

function formatUtcTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    date.getUTCFullYear() +
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    'T' +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds()) +
    'Z'
  );
}

function escapeIcsText(text: string): string {
  return text
    .replaceAll('\\', '\\\\')
    .replaceAll(';', '\\;')
    .replaceAll(',', '\\,')
    .replaceAll('\n', '\\n');
}

export function buildIcs(
  event: EventInfo,
  celebrantName = 'Bettsy',
  now: Date = new Date(),
): string {
  const start = new Date(event.startISO);
  const end = new Date(event.endISO);
  const summary = `Cumpleaños de ${celebrantName} — ${event.venue}`;
  const location = `${event.venue}, ${event.city}`;
  const description = `Celebración de cumpleaños de ${celebrantName} en ${event.venue}. Ubicación: ${event.mapsUrl}`;
  const uid = `bettsy-cumple-2026@${event.city.toLowerCase().replace(/\s+/g, '-')}.local`;

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Bettsy//Invitacion Cumpleanos//ES',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${formatUtcTimestamp(now)}`,
    `DTSTART:${formatUtcTimestamp(start)}`,
    `DTEND:${formatUtcTimestamp(end)}`,
    `SUMMARY:${escapeIcsText(summary)}`,
    `LOCATION:${escapeIcsText(location)}`,
    `DESCRIPTION:${escapeIcsText(description)}`,
    `URL:${event.mapsUrl}`,
    `GEO:${event.lat};${event.lng}`,
    'BEGIN:VALARM',
    'TRIGGER:-P1D',
    'ACTION:DISPLAY',
    `DESCRIPTION:${escapeIcsText(`Mañana: ${summary} (${event.timeLabel})`)}`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ];

  return lines.join('\r\n');
}

export function googleCalendarUrl(event: EventInfo, celebrantName = 'Bettsy'): string {
  const start = formatUtcTimestamp(new Date(event.startISO));
  const end = formatUtcTimestamp(new Date(event.endISO));
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: `Cumpleaños de ${celebrantName} — ${event.venue}`,
    dates: `${start}/${end}`,
    ctz: 'America/Guayaquil',
    location: `${event.venue}, ${event.city}`,
    details: `Celebración de cumpleaños de ${celebrantName} en ${event.venue} (${event.dateLabel}, ${event.timeLabel}). Mapa: ${event.mapsUrl}`,
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

export function downloadIcs(event: EventInfo, celebrantName = 'Bettsy'): void {
  const icsContent = buildIcs(event, celebrantName);
  const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `cumple-${celebrantName.toLowerCase()}.ics`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
