export type DotSize = 'active' | 'full' | 'md' | 'sm';

export interface WindowedDotSlot {
  slideIndex: number;
  size: DotSize;
  active: boolean;
}

export const MAX_WINDOW_DOTS = 7;

export function computeDotWindow(
  total: number,
  activeIndex: number,
  maxVisible = MAX_WINDOW_DOTS,
): WindowedDotSlot[] {
  if (total <= 0) return [];
  const safeMax = Math.max(1, Math.floor(maxVisible));
  const safeActive = Math.max(0, Math.min(total - 1, Math.floor(activeIndex)));
  const visible = Math.min(total, safeMax);

  if (total <= visible) {
    return Array.from({ length: visible }, (_v, idx) => ({
      slideIndex: idx,
      size: idx === safeActive ? 'active' : 'full',
      active: idx === safeActive,
    }));
  }

  const half = Math.floor(visible / 2);
  const start = Math.max(0, Math.min(safeActive - half, total - visible));
  const end = start + visible - 1;
  const hasPrev = start > 0;
  const hasNext = end < total - 1;

  const slots: WindowedDotSlot[] = [];
  for (let k = 0; k < visible; k++) {
    const slideIndex = start + k;
    const active = slideIndex === safeActive;
    let size: DotSize = 'full';

    if (active) {
      size = 'active';
    } else if (hasPrev && k === 0) {
      size = 'sm';
    } else if (hasNext && k === visible - 1) {
      size = 'sm';
    } else if (visible >= 7 && hasPrev && k === 1) {
      size = 'md';
    } else if (visible >= 7 && hasNext && k === visible - 2) {
      size = 'md';
    }

    slots.push({ slideIndex, size, active });
  }
  return slots;
}

export interface WindowedMarkersOptions {
  total: number;
  navLabel: string;
  getItemLabel: (slideIndex: number) => string;
  onSelect: (slideIndex: number) => void;
  maxVisible?: number;
}

export interface WindowedMarkersController {
  nav: HTMLElement;
  counter: HTMLElement;
  update(activeIndex: number): void;
}

export function createWindowedMarkers(opts: WindowedMarkersOptions): WindowedMarkersController {
  const { total, navLabel, getItemLabel, onSelect, maxVisible = MAX_WINDOW_DOTS } = opts;
  const slotCount = Math.min(Math.max(0, total), Math.max(1, maxVisible));

  const nav = document.createElement('nav');
  nav.className = 'photos-markers';
  nav.setAttribute('aria-label', navLabel);

  const counter = document.createElement('span');
  counter.className = 'photos-counter';
  counter.setAttribute('aria-hidden', 'true');

  const slotTargets: number[] = new Array<number>(slotCount).fill(0);
  const buttons: HTMLButtonElement[] = [];

  for (let k = 0; k < slotCount; k++) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'photos-marker';

    const dot = document.createElement('span');
    dot.className = 'photos-marker-dot';
    dot.setAttribute('aria-hidden', 'true');
    btn.appendChild(dot);

    btn.addEventListener('click', () => {
      onSelect(slotTargets[k]);
    });
    nav.appendChild(btn);
    buttons.push(btn);
  }

  let lastApplied = -1;

  const update = (activeIndex: number) => {
    if (total <= 0) return;
    const clamped = Math.max(0, Math.min(total - 1, Math.floor(activeIndex)));
    if (clamped === lastApplied) return;
    lastApplied = clamped;

    const slots = computeDotWindow(total, clamped, slotCount);
    slots.forEach((slot, k) => {
      const btn = buttons[k];
      if (!btn) return;
      slotTargets[k] = slot.slideIndex;
      btn.dataset.dotSize = slot.size;
      btn.setAttribute('aria-label', getItemLabel(slot.slideIndex));
      if (slot.active) {
        btn.setAttribute('aria-current', 'true');
      } else {
        btn.removeAttribute('aria-current');
      }
    });

    counter.textContent = `${clamped + 1} / ${total}`;
  };

  update(0);

  return { nav, counter, update };
}
