import { describe, expect, it } from 'vitest';
import eventData from '../../../content/event.json';
import { buildShuffledQuizQuestions, scoreQuiz } from '../../src/shared/quiz';
import type { EventContent } from '../../src/shared/types';

const quiz = (eventData as EventContent).quiz;

describe('quiz scoring', () => {
  it('scores 8/8 as VIP tier', () => {
    const allRight = Object.fromEntries(quiz.questions.map((q) => [q.id, q.answer]));
    const res = scoreQuiz(allRight, quiz);
    expect(res.correct).toBe(8);
    expect(res.total).toBe(8);
    expect(res.tier.label).toContain('VIP');
  });

  it('scores 0/8 as lowest tier', () => {
    const allWrong = Object.fromEntries(
      quiz.questions.map((q) => [q.id, (q.answer + 1) % q.options.length]),
    );
    const res = scoreQuiz(allWrong, quiz);
    expect(res.correct).toBe(0);
    expect(res.total).toBe(8);
    expect(res.tier.min).toBe(0);
  });

  it('scores 5/8 as middle tier', () => {
    const mixed = Object.fromEntries(
      quiz.questions.map((q, idx) => [q.id, idx < 5 ? q.answer : (q.answer + 1) % q.options.length]),
    );
    const res = scoreQuiz(mixed, quiz);
    expect(res.correct).toBe(5);
    expect(res.tier.min).toBe(4);
  });

  it('shuffles both question and option order while preserving exact correct answer mapping', () => {
    let seed = 42;
    const seededRng = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const shuffled = buildShuffledQuizQuestions(quiz, seededRng);
    expect(shuffled).toHaveLength(quiz.questions.length);
    expect(shuffled.map((q) => q.id)).not.toEqual(quiz.questions.map((q) => q.id));

    const answers: Record<string, number> = {};
    for (const q of shuffled) {
      const orig = quiz.questions.find((item) => item.id === q.id)!;
      expect(q.options).toHaveLength(orig.options.length);
      const rightOpt = q.options.find((o) => o.origIdx === q.answer)!;
      expect(rightOpt.label).toBe(orig.options[orig.answer]);
      answers[q.id] = rightOpt.origIdx;
    }
    expect(scoreQuiz(answers, quiz).correct).toBe(quiz.questions.length);
  });
});
