import { launchFullScreenConfetti } from './confetti';
import type { QuizData, QuizResultTier } from './types';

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

  let deck = buildShuffledQuizQuestions(quiz);
  const total = deck.length;
  const answers: Record<string, number> = {};
  let currentIdx = 0;
  let showWordStep = false;
  let showSummary = false;
  let submittedWord = false;
  let confettiFiredForRun = false;
  let autoTimer: number | null = null;
  const progressId = `quiz-progress-${Math.random().toString(36).slice(2, 8)}`;

  const clearTimer = () => {
    if (autoTimer !== null) {
      window.clearTimeout(autoTimer);
      autoTimer = null;
    }
  };

  const render = () => {
    clearTimer();
    const answeredCount = Object.keys(answers).length;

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

      if (isPerfect && !confettiFiredForRun) {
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
            <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
              <path d="M8 0l2.1 5.9L16 8l-5.9 2.1L8 16l-2.1-5.9L0 8l5.9-2.1z" />
            </svg>
            <span><strong>¡Te ganaste un recuerdo!</strong> Reclámalo con Bettsy.</span>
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
            <div class="quiz-summary-actions">
              <a class="quiz-cta-primary" href="#confirmar">Confirmar en WhatsApp</a>
              <button type="button" class="quiz-cta-ghost" data-quiz-reset>Jugar otra vez</button>
            </div>
          </div>
        </div>
      `;

      root.querySelector<HTMLButtonElement>('[data-quiz-reset]')?.addEventListener('click', () => {
        for (const key of Object.keys(answers)) {
          delete answers[key];
        }
        deck = buildShuffledQuizQuestions(quiz);
        currentIdx = 0;
        showWordStep = false;
        showSummary = false;
        submittedWord = false;
        confettiFiredForRun = false;
        render();
      });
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
            ${hasAnsweredCurrent ? 'Avanzando...' : 'Elige una opción para continuar'}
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
        const delay = reduced ? 120 : 420;
        autoTimer = window.setTimeout(() => {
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
