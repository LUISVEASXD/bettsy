import '@fontsource/hanken-grotesk/400.css';
import '@fontsource/hanken-grotesk/500.css';
import '@fontsource/hanken-grotesk/600.css';
import '@fontsource/instrument-serif/400.css';
import '@fontsource/instrument-serif/400-italic.css';
import '@fontsource/mrs-saint-delafield/400.css';

import '../shared/base.css';
import './v2.css';

import rawEvent from '../../../content/event.json';
import rawManifest from '../generated/images.json';
import { mountCalendarActions } from '../shared/calendar';
import { mountCountdown } from '../shared/countdown';
import { mountLightbox } from '../shared/lightbox';
import { mountMapWidgets } from '../shared/map';
import { mountGuestPhotos } from '../shared/photos';
import { mountReadingProgress } from '../shared/progress';
import { mountQuiz } from '../shared/quiz';
import { mountReveal } from '../shared/reveal';
import { mountRsvp } from '../shared/rsvp';
import { mountAnonymousWords } from '../shared/words';
import type { EventContent, ImageManifest } from '../shared/types';

const eventContent = rawEvent as EventContent;
const imageManifest = rawManifest as ImageManifest;

mountReveal();
mountReadingProgress();
mountCountdown(document.querySelector<HTMLElement>('[data-countdown]'), eventContent.event.startISO);
mountCalendarActions(eventContent.event, eventContent.name);
const lightboxCtrl = mountLightbox(eventContent.photos, imageManifest);
mountMapWidgets();
mountGuestPhotos(document.querySelector<HTMLElement>('[data-photos-root]'), lightboxCtrl);

const rsvpCtrl = mountRsvp(
  document.querySelector<HTMLElement>('[data-rsvp-root]'),
  eventContent.rsvp,
);

const wordsCtrl = mountAnonymousWords(document.querySelector<HTMLElement>('[data-words-root]'));

mountQuiz(
  document.querySelector<HTMLElement>('[data-quiz-root]'),
  eventContent.quiz,
  (result) => {
    rsvpCtrl.setQuizScore({ correct: result.correct, total: result.total });
  },
  (word, score) => wordsCtrl.submitWord(word, score),
);
