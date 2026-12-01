export interface CountdownParts {
  passed: boolean;
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
}

export function diffParts(now: Date | number, target: Date | number | string): CountdownParts {
  const nowMs = typeof now === 'number' ? now : now.getTime();
  const targetMs =
    typeof target === 'number'
      ? target
      : typeof target === 'string'
        ? Date.parse(target)
        : target.getTime();

  const delta = targetMs - nowMs;
  if (Number.isNaN(delta) || delta <= 0) {
    return { passed: true, days: 0, hours: 0, minutes: 0, seconds: 0 };
  }

  const totalSeconds = Math.floor(delta / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  return { passed: false, days, hours, minutes, seconds };
}

export function mountCountdown(root: HTMLElement | null, targetISO: string): () => void {
  if (!root) return () => {};

  const pad = (n: number) => String(n).padStart(2, '0');

  const render = () => {
    const parts = diffParts(Date.now(), targetISO);
    if (parts.passed) {
      root.innerHTML = `<p class="countdown-done">¡Fue una noche increíble!</p>`;
      return false;
    }

    const dEl = root.querySelector<HTMLElement>('[data-unit="days"]');
    const hEl = root.querySelector<HTMLElement>('[data-unit="hours"]');
    const mEl = root.querySelector<HTMLElement>('[data-unit="minutes"]');
    const sEl = root.querySelector<HTMLElement>('[data-unit="seconds"]');

    if (dEl && hEl && mEl && sEl) {
      dEl.textContent = String(parts.days);
      hEl.textContent = pad(parts.hours);
      mEl.textContent = pad(parts.minutes);
      sEl.textContent = pad(parts.seconds);
    } else {
      root.innerHTML = `
        <div class="countdown-grid" aria-label="Cuenta regresiva">
          <div class="countdown-cell"><span class="countdown-num" data-unit="days">${parts.days}</span><span class="countdown-label">días</span></div>
          <div class="countdown-cell"><span class="countdown-num" data-unit="hours">${pad(parts.hours)}</span><span class="countdown-label">hrs</span></div>
          <div class="countdown-cell"><span class="countdown-num" data-unit="minutes">${pad(parts.minutes)}</span><span class="countdown-label">min</span></div>
          <div class="countdown-cell"><span class="countdown-num" data-unit="seconds">${pad(parts.seconds)}</span><span class="countdown-label">seg</span></div>
        </div>
      `;
    }
    return true;
  };

  const active = render();
  if (!active) return () => {};
  const timer = window.setInterval(() => {
    if (!render()) {
      window.clearInterval(timer);
    }
  }, 1000);

  return () => window.clearInterval(timer);
}
