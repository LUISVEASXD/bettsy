import { describe, expect, it } from 'vitest';
import {
  computeDotWindow,
  computeDotWindowState,
  MAX_WINDOW_DOTS,
} from '../../src/shared/carousel-dots';

describe('computeDotWindow', () => {
  it('shows all dots at full size when total <= maxVisible', () => {
    const slots = computeDotWindow(5, 2);
    expect(slots).toHaveLength(5);
    expect(slots.map((s) => s.slideIndex)).toEqual([0, 1, 2, 3, 4]);
    expect(slots.map((s) => s.size)).toEqual(['full', 'full', 'active', 'full', 'full']);
  });

  it('caps rendered dots at 7 and tapers trailing dots near the start', () => {
    const slots = computeDotWindow(28, 0);
    expect(slots).toHaveLength(MAX_WINDOW_DOTS);
    expect(slots.map((s) => s.slideIndex)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(slots.map((s) => s.size)).toEqual(['active', 'full', 'full', 'full', 'full', 'md', 'sm']);
  });

  it('centers active dot on initial middle render and slides window step-by-step on continued movement', () => {
    const initial = computeDotWindowState(200, 99, null);
    expect(initial.windowStart).toBe(96);
    expect(initial.slots.map((s) => s.slideIndex)).toEqual([96, 97, 98, 99, 100, 101, 102]);
    expect(initial.slots.map((s) => s.size)).toEqual(['sm', 'md', 'full', 'active', 'full', 'md', 'sm']);

    // Stepping right once moves active dot visibly into slot 4 without jumping window yet
    const stepRight1 = computeDotWindowState(200, 100, initial.windowStart);
    expect(stepRight1.windowStart).toBe(96);
    expect(stepRight1.slots.findIndex((s) => s.active)).toBe(4);

    // Next step right advances windowStart by +1 so the entire dot rail glides left
    const stepRight2 = computeDotWindowState(200, 101, stepRight1.windowStart);
    expect(stepRight2.windowStart).toBe(97);
    expect(stepRight2.slots.map((s) => s.slideIndex)).toEqual([97, 98, 99, 100, 101, 102, 103]);

    // Reversing left immediately moves active dot left across inner slots (4 -> 3 -> 2) before pulling rail right
    const rev1 = computeDotWindowState(200, 100, stepRight2.windowStart);
    expect(rev1.windowStart).toBe(97);
    expect(rev1.slots.findIndex((s) => s.active)).toBe(3);

    const rev2 = computeDotWindowState(200, 99, rev1.windowStart);
    expect(rev2.windowStart).toBe(97);
    expect(rev2.slots.findIndex((s) => s.active)).toBe(2);

    const rev3 = computeDotWindowState(200, 98, rev2.windowStart);
    expect(rev3.windowStart).toBe(96);
    expect(rev3.slots.findIndex((s) => s.active)).toBe(2);
  });

  it('tapers only leading dots near the end of the carousel', () => {
    const slots = computeDotWindow(200, 199);
    expect(slots).toHaveLength(MAX_WINDOW_DOTS);
    expect(slots.map((s) => s.slideIndex)).toEqual([193, 194, 195, 196, 197, 198, 199]);
    expect(slots.map((s) => s.size)).toEqual(['sm', 'md', 'full', 'full', 'full', 'full', 'active']);
  });
});
