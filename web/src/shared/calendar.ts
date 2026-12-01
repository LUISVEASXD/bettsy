import { downloadIcs, googleCalendarUrl } from './ics';
import type { EventInfo } from './types';

export function mountCalendarActions(event: EventInfo, celebrantName: string): void {
  document.querySelectorAll<HTMLButtonElement>('[data-download-ics]').forEach((btn) => {
    btn.addEventListener('click', () => {
      downloadIcs(event, celebrantName);
    });
  });

  const gcalHref = googleCalendarUrl(event, celebrantName);
  document.querySelectorAll<HTMLAnchorElement>('[data-gcal-link]').forEach((link) => {
    link.href = gcalHref;
  });
}
