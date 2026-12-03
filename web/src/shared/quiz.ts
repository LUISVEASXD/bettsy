import { launchFullScreenConfetti } from './confetti';
import { enableClosedByFallback } from './lightbox';
import type { QuizData, QuizMoment, QuizResultTier } from './types';

export interface QuizScoreResult {
  correct: number;
  total: number;
  tier: QuizResultTier;
  details: Array<{ id: string; selected: number | null; expected: number; isCorrect: boolean }>;
}

export function scoreQuiz(answers: Record<string, number>, quiz: QuizData): QuizScoreResult {
  const details = quiz.questions.map((q) => {
    const selected = typeof answers[q.id] === 'number' ? answers[q.id] : null;
    const isCorrect = selected === q.answer;
    return { id: q.id, selected, expected: q.answer, isCorrect };
  });

  const correct = details.filter((d) => d.isCorrect).length;
  const total = quiz.questions.length;

  const tier =
    quiz.results.find((r) => correct >= r.min && correct <= r.max) ??
    quiz.results[quiz.results.length - 1];

  return { correct, total, tier, details };
}

function escapeHtml(str: string): string {
  return str
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];
const MOMENT_AUTO_ADVANCE_MS = 4200;
const FINALE_VIDEO_VOLUME = 0.62;

export interface ShuffledQuizOption {
  label: string;
  origIdx: number;
}

export interface ShuffledQuizQuestion {
  id: string;
  prompt: string;
  answer: number;
  options: ShuffledQuizOption[];
}

function shuffleArray<T>(items: readonly T[], rng: () => number = Math.random): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function buildShuffledQuizQuestions(
  quiz: QuizData,
  rng: () => number = Math.random,
): ShuffledQuizQuestion[] {
  return shuffleArray(quiz.questions, rng).map((q) => ({
    id: q.id,
    prompt: q.prompt,
    answer: q.answer,
    options: shuffleArray(
      q.options.map((label, origIdx) => ({ label, origIdx })),
      rng,
    ),
  }));
}

export function mountQuiz(
  root: HTMLElement | null,
  quiz: QuizData,
  onScored?: (result: QuizScoreResult) => void,
  onWordSubmit?: (
    word: string,
    score: { correct: number; total: number },
  ) => Promise<{ ok: boolean; error?: string }>,
): void {
  if (!root) return;

  const base = import.meta.env.BASE_URL.endsWith('/')
    ? import.meta.env.BASE_URL
    : `${import.meta.env.BASE_URL}/`;
  const resolveAsset = (relPath: string) =>
    relPath.startsWith('http') || relPath.startsWith('/') ? relPath : `${base}${relPath}`;

  let deck = buildShuffledQuizQuestions(quiz);
  let momentDeck: QuizMoment[] = quiz.moments?.length ? shuffleArray(quiz.moments) : [];
  const total = deck.length;
  const answers: Record<string, number> = {};
  let currentIdx = 0;
  let activeMoment: { moment: QuizMoment; isHit: boolean; correctLabel: string; stepIdx: number } | null =
    null;
  let showWordStep = false;
  let showSummary = false;
  let submittedWord = false;
  let confettiFiredForRun = false;
  let finaleShownForRun = false;
  let pendingPerfectConfetti = false;
  let autoTimer: number | null = null;
  const progressId = `quiz-progress-${Math.random().toString(36).slice(2, 8)}`;

  // Floating popup card for the finale video (auto-closes on video end, then triggers confetti if 6/6)
  let videoDialog: HTMLDialogElement | null = null;
  let popupVideoEl: HTMLVideoElement | null = null;
  let popupUnmuteBtn: HTMLButtonElement | null = null;

  if (quiz.finaleVideo) {
    const finale = quiz.finaleVideo;
    videoDialog = document.createElement('dialog');
    videoDialog.className = 'quiz-video-dialog';
    videoDialog.setAttribute('closedby', 'any');
    videoDialog.setAttribute('aria-labelledby', 'quiz-video-dialog-title');
    videoDialog.innerHTML = `
      <div class="quiz-video-card">
        <div class="quiz-video-card-head">
          <span id="quiz-video-dialog-title" class="quiz-video-card-title">${escapeHtml(finale.title)}</span>
          <button type="button" class="lightbox-close" data-quiz-video-close aria-label="Cerrar video">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
              <path d="M18 6L6 18M6 6l12 12" />
            </svg>
          </button>
        </div>
        <div class="quiz-video-stage">
          <video
            class="quiz-video-popup-el"
            playsinline
            preload="metadata"
            poster="${escapeHtml(resolveAsset(finale.poster))}"
            width="${finale.width}"
            height="${finale.height}"
            data-quiz-popup-video
          >
            <source src="${escapeHtml(resolveAsset(finale.src))}" type="video/mp4" />
          </video>
          <button type="button" class="quiz-video-unmute" data-quiz-video-unmute hidden>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <path d="M11 5L6 9H2v6h4l5 4V5z" />
              <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
              <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
            </svg>
            <span>Activar sonido</span>
          </button>
        </div>
      </div>
    `;
    document.body.appendChild(videoDialog);
    enableClosedByFallback(videoDialog);

    popupVideoEl = videoDialog.querySelector<HTMLVideoElement>('[data-quiz-popup-video]');
    popupUnmuteBtn = videoDialog.querySelector<HTMLButtonElement>('[data-quiz-video-unmute]');
    const closeBtn = videoDialog.querySelector<HTMLButtonElement>('[data-quiz-video-close]');

    closeBtn?.addEventListener('click', () => {
      videoDialog?.close();
    });

    popupUnmuteBtn?.addEventListener('click', () => {
      if (!popupVideoEl) return;
      popupVideoEl.muted = false;
      popupVideoEl.volume = FINALE_VIDEO_VOLUME;
      if (popupUnmuteBtn) popupUnmuteBtn.hidden = true;
      void popupVideoEl.play().catch(() => {});
    });

    popupVideoEl?.addEventListener('ended', () => {
      if (videoDialog?.open) {
        videoDialog.close();
      }
    });

    popupVideoEl?.addEventListener('error', () => {
      if (videoDialog?.open) {
        videoDialog.close();
      }
    });

    videoDialog.addEventListener('close', () => {
      if (popupVideoEl) {
        popupVideoEl.pause();
        try {
          popupVideoEl.currentTime = 0;
        } catch {
          // ignore if video metadata was not loaded
        }
      }
      if (popupUnmuteBtn) {
        popupUnmuteBtn.hidden = true;
      }
      if (pendingPerfectConfetti && !confettiFiredForRun) {
        pendingPerfectConfetti = false;
        confettiFiredForRun = true;
        launchFullScreenConfetti();
      }
    });
  }

  const openFinaleVideoPopup = () => {
    if (!videoDialog || !popupVideoEl) return;
    if (!videoDialog.open) {
      videoDialog.showModal();
    }
    popupVideoEl.muted = false;
    popupVideoEl.volume = FINALE_VIDEO_VOLUME;
    if (popupUnmuteBtn) popupUnmuteBtn.hidden = true;
    try {
      popupVideoEl.currentTime = 0;
    } catch {
      // ignore
    }
    const playPromise = popupVideoEl.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        if (!popupVideoEl || !videoDialog?.open) return;
        // Browser blocked unmuted autoplay (e.g. after async word submit): start muted + show unmute pill
        popupVideoEl.muted = true;
        if (popupUnmuteBtn) popupUnmuteBtn.hidden = false;
        void popupVideoEl.play().catch(() => {
          // If playback itself is unsupported in headless/restricted environment, leave modal closable
        });
      });
    }
  };

  const clearTimer = () => {
    if (autoTimer !== null) {
      window.clearTimeout(autoTimer);
      autoTimer = null;
    }
  };

  const advanceAfterMoment = () => {
    clearTimer();
    const finishedAll = Object.keys(answers).length === total;
    activeMoment = null;
    if (finishedAll) {
      if (onWordSubmit) {
        showWordStep = true;
      } else {
        showSummary = true;
      }
    } else if (currentIdx < total - 1) {
      currentIdx += 1;
    }
    render();
  };

  const render = () => {
    clearTimer();
    const answeredCount = Object.keys(answers).length;

    if (activeMoment) {
      const { moment, isHit, correctLabel, stepIdx } = activeMoment;
      const isLastQuestion = stepIdx >= total - 1;
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const waitMs = reduced ? 2400 : MOMENT_AUTO_ADVANCE_MS;

      const stepPills = deck
        .map((item, idx) => {
          const done = typeof answers[item.id] === 'number';
          const hit = done && answers[item.id] === item.answer;
          const stateCls = done ? (hit ? 'is-done-hit' : 'is-done-miss') : '';
          return `<span class="quiz-step-dot ${stateCls}">${idx + 1}</span>`;
        })
        .join('');

      root.innerHTML = `
        <div class="quiz-deck quiz-moment-card" data-quiz-moment="${escapeHtml(moment.id)}">
          <div class="quiz-deck-top">
            <div class="quiz-progress-meta">
              <span class="quiz-moment-result ${isHit ? 'is-hit' : 'is-miss'}">
                ${
                  isHit
                    ? '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="M5 13l4 4L19 7"/></svg><span>¡Correcto!</span>'
                    : `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg><span>Era: ${escapeHtml(correctLabel)}</span>`
                }
              </span>
              <div class="quiz-step-dots" aria-label="Progreso del quiz">${stepPills}</div>
            </div>
            <progress class="quiz-progress" value="${answeredCount}" max="${total}"></progress>
          </div>

          <figure class="quiz-moment-stage">
            <div class="quiz-moment-frame">
              <picture>
                <source type="image/webp" srcset="${escapeHtml(resolveAsset(moment.image))}" />
                <img
                  class="quiz-moment-img"
                  src="${escapeHtml(resolveAsset(moment.fallback))}"
                  alt="${escapeHtml(moment.alt)}"
                  width="${moment.width}"
                  height="${moment.height}"
                  decoding="async"
                />
              </picture>
            </div>
            <figcaption class="quiz-moment-caption">
              <span class="quiz-moment-kicker">Momento Bettsy</span>
              <strong class="quiz-moment-title" data-quiz-moment-title>${escapeHtml(moment.title)}</strong>
            </figcaption>
          </figure>

          <div class="quiz-moment-footer">
            <div class="quiz-moment-timer-track" aria-hidden="true">
              <span class="quiz-moment-timer-bar" style="--moment-duration:${waitMs}ms"></span>
            </div>
            <button type="button" class="quiz-cta-primary quiz-moment-next" data-quiz-moment-next>
              <span>${isLastQuestion ? 'Continuar' : 'Siguiente pregunta'}</span>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" aria-hidden="true">
                <path d="M5 12h14M13 5l7 7-7 7" />
              </svg>
            </button>
          </div>
        </div>
      `;

      const nextBtn = root.querySelector<HTMLButtonElement>('[data-quiz-moment-next]');
      const stageEl = root.querySelector<HTMLElement>('.quiz-moment-stage');
      const timerBar = root.querySelector<HTMLElement>('.quiz-moment-timer-bar');

      nextBtn?.addEventListener('click', advanceAfterMoment);

      const scheduleNext = (ms: number) => {
        clearTimer();
        autoTimer = window.setTimeout(advanceAfterMoment, ms);
      };

      // Pause auto-advance while someone holds/inspects the moment photo
      stageEl?.addEventListener('pointerdown', () => {
        clearTimer();
        timerBar?.classList.add('is-paused');
      });
      stageEl?.addEventListener('pointerup', () => {
        timerBar?.classList.remove('is-paused');
        scheduleNext(2600);
      });

      scheduleNext(waitMs);
      return;
    }

    if (showWordStep && onWordSubmit) {
      const doneDots = deck
        .map((item, idx) => {
          const hit = answers[item.id] === item.answer;
          return `<span class="quiz-step-dot ${hit ? 'is-done-hit' : 'is-done-miss'}">${idx + 1}</span>`;
        })
        .join('');

      root.innerHTML = `
        <div class="quiz-deck quiz-word-step" data-quiz-word-step>
          <div class="quiz-deck-top">
            <div class="quiz-progress-meta">
              <span class="quiz-step-counter">Bonus anónimo · Opcional</span>
              <div class="quiz-step-dots" aria-label="Preguntas completadas">${doneDots}</div>
            </div>
            <progress class="quiz-progress" value="${total}" max="${total}"></progress>
          </div>

          <form class="quiz-stage quiz-word-form" data-quiz-word-form novalidate>
            <div class="quiz-word-head">
              <label for="quiz-one-word-input" class="quiz-prompt">Describe en una palabra a Bettsy:</label>
              <p class="quiz-word-sub">Opcional y 100% anónimo · aparecerá en el carrusel al final de la invitación.</p>
            </div>
            <input
              id="quiz-one-word-input"
              type="text"
              class="upload-input quiz-word-input"
              maxlength="20"
              autocomplete="off"
              placeholder="Ej. Auténtica, radiante, única..."
              data-quiz-word-input
              autofocus
            />
            <p class="upload-form-error" role="alert" data-quiz-word-error hidden></p>
            <div class="quiz-word-actions">
              <button type="button" class="quiz-cta-ghost" data-quiz-word-skip>Omitir y ver puntaje</button>
              <button type="submit" class="quiz-cta-primary" data-quiz-word-submit>Enviar y ver puntaje</button>
            </div>
          </form>
        </div>
      `;

      const form = root.querySelector<HTMLFormElement>('[data-quiz-word-form]')!;
      const input = root.querySelector<HTMLInputElement>('[data-quiz-word-input]')!;
      const errEl = root.querySelector<HTMLElement>('[data-quiz-word-error]')!;
      const skipBtn = root.querySelector<HTMLButtonElement>('[data-quiz-word-skip]')!;
      const submitBtn = root.querySelector<HTMLButtonElement>('[data-quiz-word-submit]')!;
      let busy = false;

      input.addEventListener('input', () => {
        errEl.hidden = true;
      });

      skipBtn.addEventListener('click', () => {
        if (busy) return;
        showWordStep = false;
        showSummary = true;
        render();
      });

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (busy) return;
        errEl.hidden = true;
        const val = input.value.trim();
        if (!val) {
          showWordStep = false;
          showSummary = true;
          render();
          return;
        }
        busy = true;
        submitBtn.disabled = true;
        skipBtn.disabled = true;
        submitBtn.textContent = 'Guardando...';
        const scoreSnapshot = scoreQuiz(answers, quiz);
        const res = await onWordSubmit(val, {
          correct: scoreSnapshot.correct,
          total: scoreSnapshot.total,
        });
        busy = false;
        if (!res.ok) {
          errEl.textContent = res.error || 'Escribe una sola palabra válida (sin espacios).';
          errEl.hidden = false;
          submitBtn.disabled = false;
          skipBtn.disabled = false;
          submitBtn.textContent = 'Enviar y ver puntaje';
          input.focus();
          return;
        }
        submittedWord = true;
        showWordStep = false;
        showSummary = true;
        render();
      });
      return;
    }

    if (showSummary) {
      const result = scoreQuiz(answers, quiz);
      const isPerfect = result.total > 0 && result.correct === result.total;
      onScored?.(result);

      const willOpenFinale = Boolean(quiz.finaleVideo && !finaleShownForRun && videoDialog);
      if (willOpenFinale) {
        finaleShownForRun = true;
        pendingPerfectConfetti = isPerfect && !confettiFiredForRun;
      } else if (isPerfect && !confettiFiredForRun) {
        confettiFiredForRun = true;
        launchFullScreenConfetti();
      }

      const recapDots = deck
        .map((item, i) => {
          const isCorrect = answers[item.id] === item.answer;
          return `
          <span class="quiz-recap-pill ${isCorrect ? 'is-hit' : 'is-miss'}">
            <span>${i + 1}</span>
            ${
              isCorrect
                ? '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" aria-hidden="true"><path d="M5 13l4 4L19 7"/></svg>'
                : '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg>'
            }
          </span>
        `;
        })
        .join('');

      const prizeBannerHtml = isPerfect
        ? `
          <div class="quiz-prize-banner" data-quiz-prize>
            <span><strong>¡Te ganaste un recuerdo!</strong> Reclámalo con Bettsy.</span>
          </div>
        `
        : '';

      const inlineVideoHtml = quiz.finaleVideo
        ? `
          <div class="quiz-inline-video" data-quiz-inline-video>
            <button type="button" class="quiz-inline-video-cover" data-quiz-inline-play aria-label="Reproducir video de Bettsy de nuevo">
              <span class="quiz-inline-video-thumb-wrap">
                <img
                  class="quiz-inline-video-thumb"
                  src="${escapeHtml(resolveAsset(quiz.finaleVideo.poster))}"
                  alt="${escapeHtml(quiz.finaleVideo.title)}"
                  width="${quiz.finaleVideo.width}"
                  height="${quiz.finaleVideo.height}"
                />
                <span class="quiz-inline-play-icon" aria-hidden="true">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M8 5v14l11-7z" />
                  </svg>
                </span>
              </span>
              <span class="quiz-inline-video-meta">
                <strong>${escapeHtml(quiz.finaleVideo.title)}</strong>
                <span>Dale play para volver a verlo</span>
              </span>
            </button>
            <div class="quiz-inline-player-shell" data-quiz-inline-shell hidden>
              <video
                class="quiz-inline-player"
                controls
                playsinline
                preload="none"
                poster="${escapeHtml(resolveAsset(quiz.finaleVideo.poster))}"
                width="${quiz.finaleVideo.width}"
                height="${quiz.finaleVideo.height}"
                data-quiz-inline-player
              >
                <source src="${escapeHtml(resolveAsset(quiz.finaleVideo.src))}" type="video/mp4" />
              </video>
            </div>
          </div>
        `
        : '';

      root.innerHTML = `
        <div class="quiz-deck quiz-summary-card ${isPerfect ? 'is-perfect' : ''}" aria-live="polite">
          <div class="quiz-summary-badge">
            <span class="quiz-summary-kicker">Resultado final</span>
            <div class="quiz-summary-score" data-quiz-score>${result.correct}/${result.total}</div>
            <strong class="quiz-summary-tier">${escapeHtml(result.tier.label)}</strong>
          </div>
          <div class="quiz-summary-body">
            <div class="quiz-recap-row" aria-label="Resumen de respuestas">${recapDots}</div>
            ${prizeBannerHtml}
            <p class="quiz-summary-msg">${escapeHtml(result.tier.message)}</p>
            <p class="quiz-summary-sync">
              Tu puntaje ya quedó agregado al mensaje de WhatsApp.${
                submittedWord
                  ? ' Tu palabra anónima ya está en <a href="#palabras" class="quiz-words-link">¿Bettsy en una palabra?</a>.'
                  : ''
              }
            </p>
            ${inlineVideoHtml}
            <div class="quiz-summary-actions">
              <a class="quiz-cta-primary" href="#confirmar">Confirmar en WhatsApp</a>
              <button type="button" class="quiz-cta-ghost" data-quiz-reset>Jugar otra vez</button>
            </div>
          </div>
        </div>
      `;

      const inlinePlayBtn = root.querySelector<HTMLButtonElement>('[data-quiz-inline-play]');
      const inlineShell = root.querySelector<HTMLElement>('[data-quiz-inline-shell]');
      const inlineVideo = root.querySelector<HTMLVideoElement>('[data-quiz-inline-player]');

      inlinePlayBtn?.addEventListener('click', () => {
        if (!inlineShell || !inlineVideo) return;
        inlinePlayBtn.hidden = true;
        inlineShell.hidden = false;
        inlineVideo.volume = FINALE_VIDEO_VOLUME;
        inlineVideo.muted = false;
        try {
          inlineVideo.currentTime = 0;
        } catch {
          // ignore
        }
        void inlineVideo.play().catch(() => {});
      });

      root.querySelector<HTMLButtonElement>('[data-quiz-reset]')?.addEventListener('click', () => {
        if (inlineVideo) {
          inlineVideo.pause();
        }
        if (videoDialog?.open) {
          videoDialog.close();
        }
        for (const key of Object.keys(answers)) {
          delete answers[key];
        }
        deck = buildShuffledQuizQuestions(quiz);
        momentDeck = quiz.moments?.length ? shuffleArray(quiz.moments) : [];
        currentIdx = 0;
        activeMoment = null;
        showWordStep = false;
        showSummary = false;
        submittedWord = false;
        confettiFiredForRun = false;
        finaleShownForRun = false;
        pendingPerfectConfetti = false;
        render();
      });

      if (willOpenFinale) {
        openFinaleVideoPopup();
      }
      return;
    }

    const q = deck[currentIdx];
    const selectedForCurrent = answers[q.id];
    const hasAnsweredCurrent = typeof selectedForCurrent === 'number';

    const stepPills = deck
      .map((item, idx) => {
        const done = typeof answers[item.id] === 'number';
        const isCurrent = idx === currentIdx;
        const hit = done && answers[item.id] === item.answer;
        const stateCls = isCurrent
          ? 'is-active'
          : done
            ? hit
              ? 'is-done-hit'
              : 'is-done-miss'
            : '';
        return `<span class="quiz-step-dot ${stateCls}" ${isCurrent ? 'aria-current="step"' : ''}>${idx + 1}</span>`;
      })
      .join('');

    const choicesHtml = q.options
      .map((opt, displayIdx) => {
        let stateClass = '';
        let iconHtml = '';
        if (hasAnsweredCurrent) {
          if (opt.origIdx === q.answer) {
            stateClass = 'is-correct';
            iconHtml =
              '<svg class="quiz-choice-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M5 13l4 4L19 7"/></svg>';
          } else if (opt.origIdx === selectedForCurrent) {
            stateClass = 'is-wrong';
            iconHtml =
              '<svg class="quiz-choice-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg>';
          } else {
            stateClass = 'is-dimmed';
          }
        }

        return `
          <button
            type="button"
            class="quiz-choice ${stateClass}"
            data-quiz-choice="${opt.origIdx}"
            data-question-id="${escapeHtml(q.id)}"
            aria-pressed="${selectedForCurrent === opt.origIdx ? 'true' : 'false'}"
            ${hasAnsweredCurrent ? 'disabled' : ''}
          >
            <span class="quiz-choice-key">${LETTERS[displayIdx] ?? displayIdx + 1}</span>
            <span class="quiz-choice-label">${escapeHtml(opt.label)}</span>
            ${iconHtml}
          </button>
        `;
      })
      .join('');

    const progressVal = Math.max(1, answeredCount + (hasAnsweredCurrent ? 0 : 1));

    root.innerHTML = `
      <div class="quiz-deck" data-quiz-deck data-active-question="${escapeHtml(q.id)}">
        <div class="quiz-deck-top">
          <div class="quiz-progress-meta">
            <label for="${progressId}" class="quiz-step-counter">Pregunta ${currentIdx + 1} de ${total}</label>
            <div class="quiz-step-dots" aria-label="Progreso del quiz">${stepPills}</div>
          </div>
          <progress id="${progressId}" class="quiz-progress" value="${Math.min(total, progressVal)}" max="${total}"></progress>
        </div>

        <div class="quiz-stage" aria-live="polite">
          <h3 class="quiz-prompt">${escapeHtml(q.prompt)}</h3>
          <div class="quiz-choices-grid">
            ${choicesHtml}
          </div>
        </div>

        <div class="quiz-deck-footer">
          <span class="quiz-footer-status">
            ${answeredCount}/${total} respondidas
          </span>
          <span class="quiz-footer-hint">
            ${hasAnsweredCurrent ? 'Siguiente momento...' : 'Elige una opción para continuar'}
          </span>
        </div>
      </div>
    `;

    root.querySelectorAll<HTMLButtonElement>('[data-quiz-choice]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (typeof answers[q.id] === 'number') return;
        const chosen = Number(btn.dataset.quizChoice);
        answers[q.id] = chosen;
        render();

        const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        const delay = reduced ? 160 : 580;
        const momentForStep = momentDeck.length > 0 ? momentDeck[currentIdx % momentDeck.length] : null;
        const correctOpt = q.options.find((o) => o.origIdx === q.answer);

        autoTimer = window.setTimeout(() => {
          if (momentForStep) {
            activeMoment = {
              moment: momentForStep,
              isHit: chosen === q.answer,
              correctLabel: correctOpt?.label ?? '',
              stepIdx: currentIdx,
            };
            render();
            return;
          }
          if (Object.keys(answers).length === total) {
            if (onWordSubmit) {
              showWordStep = true;
            } else {
              showSummary = true;
            }
            render();
          } else if (currentIdx < total - 1) {
            currentIdx += 1;
            render();
          }
        }, delay);
      });
    });
  };

  render();
}
