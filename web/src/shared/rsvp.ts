import type { RsvpInfo } from './types';
import { buildRsvpEndpointUrl, buildWhatsAppMessage } from './whatsapp';

export interface RsvpController {
  setQuizScore: (score: { correct: number; total: number } | null) => void;
}

export function mountRsvp(root: HTMLElement | null, rsvp: RsvpInfo): RsvpController {
  let latestScore: { correct: number; total: number } | null = null;

  if (!root) {
    return { setQuizScore: () => {} };
  }

  const form = root.querySelector<HTMLFormElement>('[data-rsvp-form]');
  const nameInput = root.querySelector<HTMLInputElement>('[data-rsvp-name]');
  const companionInputs = root.querySelectorAll<HTMLInputElement>('[data-rsvp-companion]');
  const link = root.querySelector<HTMLAnchorElement>('[data-rsvp-link]');
  const preview = root.querySelector<HTMLElement>('[data-rsvp-preview]');
  const errorEl = root.querySelector<HTMLElement>('[data-rsvp-error]');

  if (!form || !nameInput || !link) {
    return { setQuizScore: () => {} };
  }

  const getCompanion = (): boolean => {
    for (const input of companionInputs) {
      if (input.checked) return input.value === 'si';
    }
    return false;
  };

  const sync = () => {
    const rawName = nameInput.value.trim();
    const displayName = rawName || 'tu invitado';
    const acompanante = getCompanion();

    const msg = buildWhatsAppMessage(rsvp.messageTemplate, {
      nombre: displayName,
      acompanante,
      score: latestScore,
    });

    const url = buildRsvpEndpointUrl(import.meta.env.BASE_URL, rsvp.messageTemplate, {
      nombre: rawName || 'Invitado',
      acompanante,
      score: latestScore,
    });

    link.href = url;
    if (preview) {
      preview.textContent = msg;
    }
    if (rawName && errorEl) {
      errorEl.hidden = true;
      errorEl.textContent = '';
    }
  };

  nameInput.addEventListener('input', sync);
  companionInputs.forEach((inp) => inp.addEventListener('change', sync));

  const validateBeforeOpen = (e: Event) => {
    if (!nameInput.value.trim()) {
      e.preventDefault();
      if (errorEl) {
        errorEl.textContent = 'Escribe tu nombre primero para armar el mensaje de WhatsApp.';
        errorEl.hidden = false;
      }
      nameInput.focus();
      return false;
    }
    sync();
    return true;
  };

  link.addEventListener('click', (e) => {
    validateBeforeOpen(e);
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (validateBeforeOpen(e)) {
      window.open(link.href, '_blank', 'noopener,noreferrer');
    }
  });

  sync();

  return {
    setQuizScore(score) {
      latestScore = score;
      sync();
    },
  };
}
