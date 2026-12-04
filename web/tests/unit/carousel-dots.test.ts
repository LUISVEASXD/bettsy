import { describe, expect, it } from 'vitest';
import { computeDotWindow, MAX_WINDOW_DOTS } from '../../src/shared/carousel-dots';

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

  it('centers active dot with symmetric edge tapering in the middle of 200 items', () => {
    const slots = computeDotWindow(200, 99);
    expect(slots).toHaveLength(MAX_WINDOW_DOTS);
    expect(slots.map((s) => s.slideIndex)).toEqual([96, 97, 98, 99, 100, 101, 102]);
    expect(slots.map((s) => s.size)).toEqual(['sm', 'md', 'full', 'active', 'full', 'md', 'sm']);
  });

  it('tapers only leading dots near the end of the carousel', () => {
    const slots = computeDotWindow(200, 199);
    expect(slots).toHaveLength(MAX_WINDOW_DOTS);
    expect(slots.map((s) => s.slideIndex)).toEqual([193, 194, 195, 196, 197, 198, 199]);
    expect(slots.map((s) => s.size)).toEqual(['sm', 'md', 'full', 'full', 'full', 'full', 'active']);
  });
});
