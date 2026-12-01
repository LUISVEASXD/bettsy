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

export function mountQuiz(
  root: HTMLElement | null,
  quiz: QuizData,
  onScored?: (result: QuizScoreResult) => void,
): void {
  if (!root) return;

  const total = quiz.questions.length;
  const answers: Record<string, number> = {};
  let currentIdx = 0;
  let showSummary = false;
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

    if (showSummary) {
      const result = scoreQuiz(answers, quiz);
      onScored?.(result);

      const recapDots = result.details
        .map(
          (d, i) => `
          <span class="quiz-recap-pill ${d.isCorrect ? 'is-hit' : 'is-miss'}">
            <span>${i + 1}</span>
            ${
              d.isCorrect
                ? '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" aria-hidden="true"><path d="M5 13l4 4L19 7"/></svg>'
                : '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg>'
            }
          </span>
        `,
        )
        .join('');

      root.innerHTML = `
        <div class="quiz-deck quiz-summary-card" aria-live="polite">
          <div class="quiz-summary-badge">
            <span class="quiz-summary-kicker">Resultado final</span>
            <div class="quiz-summary-score" data-quiz-score>${result.correct}/${result.total}</div>
            <strong class="quiz-summary-tier">${escapeHtml(result.tier.label)}</strong>
          </div>
          <div class="quiz-summary-body">
            <div class="quiz-recap-row" aria-label="Resumen de respuestas">${recapDots}</div>
            <p class="quiz-summary-msg">${escapeHtml(result.tier.message)}</p>
            <p class="quiz-summary-sync">Tu puntaje ya quedó agregado al mensaje de WhatsApp.</p>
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
        currentIdx = 0;
        showSummary = false;
        render();
      });
      return;
    }

    const q = quiz.questions[currentIdx];
    const selectedForCurrent = answers[q.id];
    const hasAnsweredCurrent = typeof selectedForCurrent === 'number';

    const stepPills = quiz.questions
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
        return `<button type="button" class="quiz-step-dot ${stateCls}" data-step-goto="${idx}" aria-label="Ir a la pregunta ${idx + 1}" ${isCurrent ? 'aria-current="step"' : ''}>${idx + 1}</button>`;
      })
      .join('');

    const choicesHtml = q.options
      .map((opt, oIdx) => {
        let stateClass = '';
        let iconHtml = '';
        if (hasAnsweredCurrent) {
          if (oIdx === q.answer) {
            stateClass = 'is-correct';
            iconHtml =
              '<svg class="quiz-choice-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M5 13l4 4L19 7"/></svg>';
          } else if (oIdx === selectedForCurrent) {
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
            data-quiz-choice="${oIdx}"
            data-question-id="${escapeHtml(q.id)}"
            aria-pressed="${selectedForCurrent === oIdx ? 'true' : 'false'}"
          >
            <span class="quiz-choice-key">${LETTERS[oIdx] ?? oIdx + 1}</span>
            <span class="quiz-choice-label">${escapeHtml(opt)}</span>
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
            <div class="quiz-step-dots" role="group" aria-label="Pasos del quiz">${stepPills}</div>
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
          <button type="button" class="quiz-nav-btn" data-quiz-prev ${currentIdx === 0 ? 'disabled' : ''}>
            Anterior
          </button>
          <span class="quiz-footer-status">
            ${answeredCount}/${total} respondidas
          </span>
          <button
            type="button"
            class="quiz-nav-btn quiz-nav-next"
            data-quiz-next
            ${!hasAnsweredCurrent ? 'disabled' : ''}
          >
            ${currentIdx === total - 1 ? 'Ver puntaje' : 'Siguiente'}
          </button>
        </div>
      </div>
    `;

    root.querySelectorAll<HTMLButtonElement>('[data-step-goto]').forEach((btn) => {
      btn.addEventListener('click', () => {
        currentIdx = Number(btn.dataset.stepGoto);
        render();
      });
    });

    root.querySelector<HTMLButtonElement>('[data-quiz-prev]')?.addEventListener('click', () => {
      if (currentIdx > 0) {
        currentIdx -= 1;
        render();
      }
    });

    const goNext = () => {
      if (Object.keys(answers).length === total && currentIdx === total - 1) {
        showSummary = true;
        render();
      } else if (currentIdx < total - 1) {
        currentIdx += 1;
        render();
      } else {
        const nextUnanswered = quiz.questions.findIndex((item) => answers[item.id] === undefined);
        if (nextUnanswered !== -1) {
          currentIdx = nextUnanswered;
          render();
        } else {
          showSummary = true;
          render();
        }
      }
    };

    root.querySelector<HTMLButtonElement>('[data-quiz-next]')?.addEventListener('click', goNext);

    root.querySelectorAll<HTMLButtonElement>('[data-quiz-choice]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const chosen = Number(btn.dataset.quizChoice);
        answers[q.id] = chosen;
        render();

        const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        const delay = reduced ? 120 : 420;
        autoTimer = window.setTimeout(() => {
          if (Object.keys(answers).length === total) {
            showSummary = true;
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
