import { describe, expect, it } from 'vitest';
import { diffParts } from '../../src/shared/countdown';

describe('countdown diffParts', () => {
  it('splits remaining time into days, hours, minutes, seconds', () => {
    const now = Date.parse('2026-12-01T20:00:00-05:00');
    const target = '2026-12-05T20:00:00-05:00';
    const res = diffParts(now, target);
    expect(res).toEqual({
      passed: false,
      days: 4,
      hours: 0,
      minutes: 0,
      seconds: 0,
    });
  });

  it('handles partial hours, minutes, and seconds', () => {
    const now = Date.parse('2026-12-05T18:29:45-05:00');
    const target = '2026-12-05T20:00:00-05:00';
    const res = diffParts(now, target);
    expect(res).toEqual({
      passed: false,
      days: 0,
      hours: 1,
      minutes: 30,
      seconds: 15,
    });
  });

  it('marks event as passed when target is in the past', () => {
    const now = Date.parse('2026-12-06T03:00:00-05:00');
    const target = '2026-12-05T20:00:00-05:00';
    const res = diffParts(now, target);
    expect(res.passed).toBe(true);
    expect(res.days).toBe(0);
  });
});
