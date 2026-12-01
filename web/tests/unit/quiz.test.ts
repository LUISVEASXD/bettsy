import { describe, expect, it } from 'vitest';
import eventData from '../../../content/event.json';
import { scoreQuiz } from '../../src/shared/quiz';
import type { EventContent } from '../../src/shared/types';

const quiz = (eventData as EventContent).quiz;

describe('quiz scoring', () => {
  it('scores 5/5 as VIP tier', () => {
    const allRight = Object.fromEntries(quiz.questions.map((q) => [q.id, q.answer]));
    const res = scoreQuiz(allRight, quiz);
    expect(res.correct).toBe(5);
    expect(res.total).toBe(5);
    expect(res.tier.label).toContain('VIP');
  });

  it('scores 0/5 as lowest tier', () => {
    const allWrong = Object.fromEntries(
      quiz.questions.map((q) => [q.id, (q.answer + 1) % q.options.length]),
    );
    const res = scoreQuiz(allWrong, quiz);
    expect(res.correct).toBe(0);
    expect(res.total).toBe(5);
    expect(res.tier.min).toBe(0);
  });

  it('scores 3/5 as middle tier', () => {
    const mixed = Object.fromEntries(
      quiz.questions.map((q, idx) => [q.id, idx < 3 ? q.answer : (q.answer + 1) % q.options.length]),
    );
    const res = scoreQuiz(mixed, quiz);
    expect(res.correct).toBe(3);
    expect(res.tier.min).toBe(3);
  });
});
