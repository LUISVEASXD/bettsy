export type DotSize = 'active' | 'full' | 'md' | 'sm';

export interface WindowedDotSlot {
  slideIndex: number;
  size: DotSize;
  active: boolean;
}

export interface DotWindowState {
  windowStart: number;
  slots: WindowedDotSlot[];
}

export const MAX_WINDOW_DOTS = 7;
export const DOT_PITCH_PX = 16;

export function computeWindowStart(
  total: number,
  activeIndex: number,
  prevStart: number | null,
  maxVisible = MAX_WINDOW_DOTS,
): number {
  const safeMax = Math.max(1, Math.floor(maxVisible));
  const visible = Math.min(Math.max(0, total), safeMax);
  if (total <= visible || visible === 0) return 0;

  const maxStart = total - visible;
  const safeActive = Math.max(0, Math.min(total - 1, Math.floor(activeIndex)));

  if (prevStart === null) {
    const half = Math.floor(visible / 2);
    return Math.max(0, Math.min(safeActive - half, maxStart));
  }

  const clampedPrev = Math.max(0, Math.min(prevStart, maxStart));
  const innerMargin = visible >= 7 ? 2 : visible >= 5 ? 1 : 0;
  const minActiveSlot = clampedPrev + innerMargin;
  const maxActiveSlot = clampedPrev + visible - 1 - innerMargin;

  if (safeActive < minActiveSlot) {
    return Math.max(0, safeActive - innerMargin);
  }
  if (safeActive > maxActiveSlot) {
    return Math.min(maxStart, safeActive - (visible - 1 - innerMargin));
  }
  return clampedPrev;
}

export function computeDotWindow(
  total: number,
  activeIndex: number,
  maxVisible = MAX_WINDOW_DOTS,
  prevStart: number | null = null,
): WindowedDotSlot[] {
  return computeDotWindowState(total, activeIndex, prevStart, maxVisible).slots;
}

export function computeDotWindowState(
  total: number,
  activeIndex: number,
  prevStart: number | null = null,
  maxVisible = MAX_WINDOW_DOTS,
): DotWindowState {
  if (total <= 0) return { windowStart: 0, slots: [] };
  const safeMax = Math.max(1, Math.floor(maxVisible));
  const safeActive = Math.max(0, Math.min(total - 1, Math.floor(activeIndex)));
  const visible = Math.min(total, safeMax);

  if (total <= visible) {
    return {
      windowStart: 0,
      slots: Array.from({ length: visible }, (_v, idx) => ({
        slideIndex: idx,
        size: idx === safeActive ? 'active' : 'full',
        active: idx === safeActive,
      })),
    };
  }

  const start = computeWindowStart(total, safeActive, prevStart, visible);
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
  return { windowStart: start, slots };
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
  update(activeIndex: number): void;
  destroy(): void;
}

export function createWindowedMarkers(opts: WindowedMarkersOptions): WindowedMarkersController {
  const { total, navLabel, getItemLabel, onSelect, maxVisible = MAX_WINDOW_DOTS } = opts;
  const visibleCount = Math.min(Math.max(0, total), Math.max(1, maxVisible));

  const nav = document.createElement('nav');
  nav.className = 'photos-markers';
  nav.setAttribute('aria-label', navLabel);
  nav.style.setProperty('--dot-visible', String(visibleCount));
  nav.style.setProperty('--dot-pitch', `${DOT_PITCH_PX}px`);

  const mounted = new Map<number, HTMLButtonElement>();
  let lastActive = -1;
  let currentWindowStart: number | null = null;
  let pruneTimer: number | null = null;

  const createDotButton = (slideIdx: number, initialOffsetSlots: number): HTMLButtonElement => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'photos-marker';
    btn.dataset.slideIdx = String(slideIdx);
    btn.dataset.dotSize = 'hidden';
    btn.setAttribute('aria-label', getItemLabel(slideIdx));
    btn.style.transform = `translate3d(${initialOffsetSlots * DOT_PITCH_PX}px, 0, 0)`;

    const dot = document.createElement('span');
    dot.className = 'photos-marker-dot';
    dot.setAttribute('aria-hidden', 'true');
    btn.appendChild(dot);

    btn.addEventListener('click', () => {
      onSelect(slideIdx);
    });
    return btn;
  };

  const pruneExiting = (activeStart: number, activeEnd: number) => {
    for (const [idx, btn] of mounted.entries()) {
      if (idx < activeStart || idx > activeEnd) {
        btn.remove();
        mounted.delete(idx);
      }
    }
  };

  const update = (activeIndex: number) => {
    if (total <= 0) return;
    const clamped = Math.max(0, Math.min(total - 1, Math.floor(activeIndex)));
    if (clamped === lastActive && currentWindowStart !== null) return;

    const prevStart = currentWindowStart;
    const { windowStart, slots } = computeDotWindowState(total, clamped, prevStart, visibleCount);
    const windowEnd = windowStart + visibleCount - 1;
    const slotMap = new Map(slots.map((s) => [s.slideIndex, s]));

    if (pruneTimer !== null) {
      window.clearTimeout(pruneTimer);
      pruneTimer = null;
    }

    const isInitial = prevStart === null;
    const shift = isInitial ? 0 : windowStart - prevStart;
    const isLargeJump = Math.abs(shift) >= visibleCount;
    let addedNewNodes = false;

    for (const slot of slots) {
      if (!mounted.has(slot.slideIndex)) {
        let initialSlotOffset = slot.slideIndex - windowStart;
        if (!isInitial) {
          if (isLargeJump) {
            initialSlotOffset =
              shift > 0
                ? slot.slideIndex - windowStart + Math.min(visibleCount, 3)
                : slot.slideIndex - windowStart - Math.min(visibleCount, 3);
          } else {
            initialSlotOffset = slot.slideIndex - prevStart;
          }
        }
        const btn = createDotButton(slot.slideIndex, initialSlotOffset);
        let nextSibling: ChildNode | null = null;
        for (const child of Array.from(nav.children)) {
          const childIdx = Number((child as HTMLElement).dataset.slideIdx ?? -1);
          if (childIdx > slot.slideIndex) {
            nextSibling = child;
            break;
          }
        }
        nav.insertBefore(btn, nextSibling);
        mounted.set(slot.slideIndex, btn);
        addedNewNodes = true;
      }
    }

    // Flush newly staged off-edge positions before transitioning to target coordinates
    if (addedNewNodes && !isInitial) {
      void nav.offsetWidth;
    }

    for (const [idx, btn] of mounted.entries()) {
      const slot = slotMap.get(idx);
      if (slot) {
        const targetOffset = (idx - windowStart) * DOT_PITCH_PX;
        btn.style.transform = `translate3d(${targetOffset}px, 0, 0)`;
        btn.dataset.dotSize = slot.size;
        btn.tabIndex = 0;
        btn.removeAttribute('aria-hidden');
        if (slot.active) {
          btn.setAttribute('aria-current', 'true');
        } else {
          btn.removeAttribute('aria-current');
        }
      } else {
        const exitSlot = isLargeJump
          ? shift > 0
            ? -2
            : visibleCount + 1
          : idx - windowStart;
        btn.style.transform = `translate3d(${exitSlot * DOT_PITCH_PX}px, 0, 0)`;
        btn.dataset.dotSize = 'hidden';
        btn.removeAttribute('aria-current');
        btn.setAttribute('aria-hidden', 'true');
        btn.tabIndex = -1;
      }
    }

    lastActive = clamped;
    currentWindowStart = windowStart;

    pruneTimer = window.setTimeout(() => {
      pruneTimer = null;
      pruneExiting(windowStart, windowEnd);
    }, 280);
  };

  const destroy = () => {
    if (pruneTimer !== null) {
      window.clearTimeout(pruneTimer);
      pruneTimer = null;
    }
    mounted.clear();
  };

  update(0);

  return { nav, update, destroy };
}
