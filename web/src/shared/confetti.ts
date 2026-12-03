interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  aspect: number;
  color: string;
  angle: number;
  spin: number;
  tilt: number;
  tiltSpeed: number;
  shape: 'rect' | 'circle';
}

const CONFETTI_COLORS = ['#e3c3ad', '#f4d7a8', '#c46a77', '#a8293b', '#efe6df', '#d9a45b'];
const DURATION_MS = 3800;

let activeCleanup: (() => void) | null = null;

export function launchFullScreenConfetti(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

  activeCleanup?.();

  const canvas = document.createElement('canvas');
  canvas.className = 'quiz-confetti-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.dataset.confettiActive = 'true';
  document.body.appendChild(canvas);

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    canvas.remove();
    return;
  }

  let width = window.innerWidth;
  let height = window.innerHeight;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  const resize = () => {
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  resize();
  window.addEventListener('resize', resize, { passive: true });

  const count = width < 640 ? 78 : 120;
  const particles: Particle[] = [];

  for (let i = 0; i < count; i++) {
    const mode = i % 3;
    let x: number;
    let y: number;
    let vx: number;
    let vy: number;

    if (mode === 0) {
      // Left cannon
      x = -12;
      y = height * (0.28 + Math.random() * 0.25);
      vx = 6 + Math.random() * 9.5;
      vy = -(6 + Math.random() * 8.5);
    } else if (mode === 1) {
      // Right cannon
      x = width + 12;
      y = height * (0.28 + Math.random() * 0.25);
      vx = -(6 + Math.random() * 9.5);
      vy = -(6 + Math.random() * 8.5);
    } else {
      // Top festive shower across full width
      x = Math.random() * width;
      y = -18 - Math.random() * 180;
      vx = (Math.random() - 0.5) * 4.5;
      vy = 2.2 + Math.random() * 4.8;
    }

    particles.push({
      x,
      y,
      vx,
      vy,
      size: 6 + Math.random() * 6,
      aspect: 0.45 + Math.random() * 0.45,
      color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
      angle: Math.random() * Math.PI * 2,
      spin: (Math.random() - 0.5) * 0.22,
      tilt: Math.random() * Math.PI * 2,
      tiltSpeed: 0.08 + Math.random() * 0.14,
      shape: i % 5 === 0 ? 'circle' : 'rect',
    });
  }

  let rafId = 0;
  const start = performance.now();

  const cleanup = () => {
    if (rafId) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    window.removeEventListener('resize', resize);
    canvas.remove();
    if (activeCleanup === cleanup) {
      activeCleanup = null;
    }
  };
  activeCleanup = cleanup;

  const tick = (now: number) => {
    const elapsed = now - start;
    if (elapsed >= DURATION_MS) {
      cleanup();
      return;
    }

    const fadeStart = DURATION_MS - 900;
    const globalAlpha = elapsed > fadeStart ? Math.max(0, 1 - (elapsed - fadeStart) / 900) : 1;

    ctx.clearRect(0, 0, width, height);
    ctx.globalAlpha = globalAlpha;

    let anyVisible = false;
    for (const p of particles) {
      p.vy += 0.22; // gravity
      p.vx *= 0.992; // gentle air drag
      p.x += p.vx;
      p.y += p.vy;
      p.angle += p.spin;
      p.tilt += p.tiltSpeed;

      if (p.y < height + 40) {
        anyVisible = true;
      } else {
        continue;
      }

      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.angle);
      ctx.fillStyle = p.color;
      const scaleY = Math.max(0.22, Math.abs(Math.cos(p.tilt)));
      if (p.shape === 'circle') {
        ctx.beginPath();
        ctx.ellipse(0, 0, p.size * 0.45, p.size * 0.45 * scaleY, 0, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillRect(-p.size / 2, (-p.size * p.aspect * scaleY) / 2, p.size, p.size * p.aspect * scaleY);
      }
      ctx.restore();
    }

    if (!anyVisible) {
      cleanup();
      return;
    }
    rafId = window.requestAnimationFrame(tick);
  };

  rafId = window.requestAnimationFrame(tick);
}
