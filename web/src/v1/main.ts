import '@fontsource/cormorant-garamond/300.css';
import '@fontsource/cormorant-garamond/400.css';
import '@fontsource/cormorant-garamond/400-italic.css';
import '@fontsource/cormorant-garamond/500.css';
import '@fontsource/jost/400.css';
import '@fontsource/jost/500.css';
import '@fontsource/pinyon-script/400.css';

import '../shared/base.css';
import './v1.css';

import rawEvent from '../../../content/event.json';
import rawManifest from '../generated/images.json';
import { mountCalendarActions } from '../shared/calendar';
import { mountCountdown } from '../shared/countdown';
import { mountLightbox } from '../shared/lightbox';
import { mountMapWidgets } from '../shared/map';
import { mountReadingProgress } from '../shared/progress';
import { mountQuiz } from '../shared/quiz';
import { mountReveal } from '../shared/reveal';
import { mountRsvp } from '../shared/rsvp';
import type { EventContent, ImageManifest } from '../shared/types';

const eventContent = rawEvent as EventContent;
const imageManifest = rawManifest as ImageManifest;

mountReveal();
mountReadingProgress();
mountCountdown(document.querySelector<HTMLElement>('[data-countdown]'), eventContent.event.startISO);
mountCalendarActions(eventContent.event, eventContent.name);
mountLightbox(eventContent.photos, imageManifest);
mountMapWidgets();

const rsvpCtrl = mountRsvp(
  document.querySelector<HTMLElement>('[data-rsvp-root]'),
  eventContent.rsvp,
);

mountQuiz(document.querySelector<HTMLElement>('[data-quiz-root]'), eventContent.quiz, (result) => {
  rsvpCtrl.setQuizScore({ correct: result.correct, total: result.total });
});
