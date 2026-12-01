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

export function mountQuiz(
  root: HTMLElement | null,
  quiz: QuizData,
  onScored?: (result: QuizScoreResult) => void,
): void {
  if (!root) return;

  const renderForm = () => {
    const questionsHtml = quiz.questions
      .map((q, qIdx) => {
        const optionsHtml = q.options
          .map(
            (opt, oIdx) => `
            <label class="quiz-option" data-option-idx="${oIdx}">
              <input type="radio" name="q-${escapeHtml(q.id)}" value="${oIdx}" required>
              <span class="quiz-option-text">${escapeHtml(opt)}</span>
            </label>
          `,
          )
          .join('');

        return `
          <fieldset class="quiz-question" data-question-id="${escapeHtml(q.id)}">
            <legend class="quiz-legend">
              <span class="quiz-q-index">${qIdx + 1}/${quiz.questions.length}</span>
              <span>${escapeHtml(q.prompt)}</span>
            </legend>
            <div class="quiz-options">${optionsHtml}</div>
          </fieldset>
        `;
      })
      .join('');

    root.innerHTML = `
      <form class="quiz-form" data-quiz-form novalidate>
        <div class="quiz-grid">${questionsHtml}</div>
        <div class="quiz-actions">
          <button type="submit" class="quiz-submit">Ver mi puntaje</button>
          <button type="button" class="quiz-reset" hidden>Volver a intentar</button>
        </div>
        <p class="quiz-error" role="alert" hidden></p>
        <div class="quiz-result" aria-live="polite" hidden></div>
      </form>
    `;

    const form = root.querySelector<HTMLFormElement>('[data-quiz-form]')!;
    const submitBtn = form.querySelector<HTMLButtonElement>('.quiz-submit')!;
    const resetBtn = form.querySelector<HTMLButtonElement>('.quiz-reset')!;
    const errorEl = form.querySelector<HTMLElement>('.quiz-error')!;
    const resultEl = form.querySelector<HTMLElement>('.quiz-result')!;

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      errorEl.hidden = true;

      const answers: Record<string, number> = {};
      const missing: string[] = [];

      for (const q of quiz.questions) {
        const checked = form.querySelector<HTMLInputElement>(
          `input[name="q-${CSS.escape(q.id)}"]:checked`,
        );
        if (!checked) {
          missing.push(q.id);
        } else {
          answers[q.id] = Number(checked.value);
        }
      }

      if (missing.length > 0) {
        errorEl.textContent = `Falta responder ${missing.length === 1 ? '1 pregunta' : `${missing.length} preguntas`} para calcular tu puntaje.`;
        errorEl.hidden = false;
        const firstMissing = form.querySelector<HTMLInputElement>(
          `input[name="q-${CSS.escape(missing[0])}"]`,
        );
        firstMissing?.focus();
        return;
      }

      const result = scoreQuiz(answers, quiz);

      for (const detail of result.details) {
        const fieldset = form.querySelector<HTMLElement>(
          `[data-question-id="${CSS.escape(detail.id)}"]`,
        );
        if (!fieldset) continue;
        fieldset.querySelectorAll<HTMLElement>('.quiz-option').forEach((label) => {
          const idx = Number(label.dataset.optionIdx);
          label.classList.remove('is-correct', 'is-wrong');
          if (idx === detail.expected) {
            label.classList.add('is-correct');
          } else if (idx === detail.selected && !detail.isCorrect) {
            label.classList.add('is-wrong');
          }
        });
        fieldset.querySelectorAll<HTMLInputElement>('input').forEach((inp) => {
          inp.disabled = true;
        });
      }

      resultEl.innerHTML = `
        <div class="quiz-score-line">
          <span class="quiz-score-num" data-quiz-score>${result.correct}/${result.total}</span>
          <strong class="quiz-score-label">${escapeHtml(result.tier.label)}</strong>
        </div>
        <p class="quiz-score-msg">${escapeHtml(result.tier.message)}</p>
        <p class="quiz-score-hint">Tu puntaje se incluyó automáticamente en el mensaje de WhatsApp abajo.</p>
      `;
      resultEl.hidden = false;
      submitBtn.hidden = true;
      resetBtn.hidden = false;

      onScored?.(result);
    });

    resetBtn.addEventListener('click', () => {
      renderForm();
    });
  };

  renderForm();
}
