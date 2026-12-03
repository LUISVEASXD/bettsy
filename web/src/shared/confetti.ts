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
  swayPhase: number;
  swaySpeed: number;
  swayAmp: number;
  shape: 'rect' | 'circle' | 'ribbon';
}

const CONFETTI_COLORS = [
  '#e3c3ad',
  '#f4d7a8',
  '#d9a45b',
  '#c46a77',
  '#a8293b',
  '#efe6df',
  '#f0b59c',
];
const DURATION_MS = 7400;
const FADE_MS = 1500;

let activeCleanup: (() => void) | null = null;

function pickShape(idx: number): Particle['shape'] {
  const mod = idx % 6;
  if (mod === 0) return 'circle';
  if (mod === 1 || mod === 2) return 'ribbon';
  return 'rect';
}

function makeParticle(
  idx: number,
  x: number,
  y: number,
  vx: number,
  vy: number,
): Particle {
  const shape = pickShape(idx);
  return {
    x,
    y,
    vx,
    vy,
    size: shape === 'ribbon' ? 10 + Math.random() * 6 : 7 + Math.random() * 6,
    aspect: shape === 'ribbon' ? 0.36 + Math.random() * 0.2 : 0.55 + Math.random() * 0.35,
    color: CONFETTI_COLORS[idx % CONFETTI_COLORS.length],
    angle: Math.random() * Math.PI * 2,
    spin: (Math.random() - 0.5) * 0.11,
    tilt: Math.random() * Math.PI * 2,
    tiltSpeed: 0.045 + Math.random() * 0.075,
    swayPhase: Math.random() * Math.PI * 2,
    swaySpeed: 0.03 + Math.random() * 0.04,
    swayAmp: 0.45 + Math.random() * 0.85,
    shape,
  };
}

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

  const isMobile = width < 640;
  const particles: Particle[] = [];
  let colorCursor = 0;

  const spawnSideCannons = (count: number) => {
    const half = Math.ceil(count / 2);
    for (let i = 0; i < half; i++) {
      // Left cannon sweeping slowly upward and across
      particles.push(
        makeParticle(
          colorCursor++,
          -10,
          height * (0.34 + Math.random() * 0.24),
          4.2 + Math.random() * 6.4,
          -(4.4 + Math.random() * 5.2),
        ),
      );
      // Right cannon mirroring
      particles.push(
        makeParticle(
          colorCursor++,
          width + 10,
          height * (0.34 + Math.random() * 0.24),
          -(4.2 + Math.random() * 6.4),
          -(4.4 + Math.random() * 5.2),
        ),
      );
    }
  };

  const spawnRadialBurst = (cx: number, cy: number, count: number) => {
    for (let i = 0; i < count; i++) {
      const theta = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.35;
      const speed = 2.6 + Math.random() * 5.4;
      particles.push(
        makeParticle(
          colorCursor++,
          cx,
          cy,
          Math.cos(theta) * speed,
          Math.sin(theta) * speed - 2.4,
        ),
      );
    }
  };

  const spawnTopShower = (count: number) => {
    for (let i = 0; i < count; i++) {
      particles.push(
        makeParticle(
          colorCursor++,
          Math.random() * width,
          -16 - Math.random() * 140,
          (Math.random() - 0.5) * 2.4,
          1.1 + Math.random() * 2.1,
        ),
      );
    }
  };

  interface Wave {
    atMs: number;
    fired: boolean;
    run: () => void;
  }

  const waves: Wave[] = [
    {
      atMs: 0,
      fired: false,
      run: () => spawnSideCannons(isMobile ? 28 : 42),
    },
    {
      atMs: 850,
      fired: false,
      run: () => {
        spawnRadialBurst(width * 0.24, height * 0.28, isMobile ? 16 : 24);
        spawnRadialBurst(width * 0.76, height * 0.25, isMobile ? 16 : 24);
      },
    },
    {
      atMs: 1850,
      fired: false,
      run: () => spawnTopShower(isMobile ? 28 : 42),
    },
    {
      atMs: 2950,
      fired: false,
      run: () => {
        spawnRadialBurst(width * 0.5, height * 0.22, isMobile ? 22 : 34);
        spawnSideCannons(isMobile ? 14 : 20);
      },
    },
  ];

  // Fire Wave 1 immediately
  waves[0].fired = true;
  waves[0].run();

  let rafId = 0;
  const start = performance.now();
  let lastNow = start;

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

    // Frame-rate independent step (normalized to 60fps so 120Hz phones stay equally slow)
    const dt = Math.min(34, Math.max(4, now - lastNow)) / 16.667;
    lastNow = now;

    for (const wave of waves) {
      if (!wave.fired && elapsed >= wave.atMs) {
        wave.fired = true;
        wave.run();
      }
    }

    const fadeStart = DURATION_MS - FADE_MS;
    const globalAlpha = elapsed > fadeStart ? Math.max(0, 1 - (elapsed - fadeStart) / FADE_MS) : 1;

    ctx.clearRect(0, 0, width, height);
    ctx.globalAlpha = globalAlpha;

    const drag = Math.pow(0.978, dt);
    let anyVisible = false;

    for (const p of particles) {
      p.vy = Math.min(p.vy + 0.062 * dt, 2.85);
      p.vx *= drag;
      p.swayPhase += p.swaySpeed * dt;
      p.x += (p.vx + Math.sin(p.swayPhase) * p.swayAmp) * dt;
      p.y += p.vy * dt;
      p.angle += p.spin * dt;
      p.tilt += p.tiltSpeed * dt;

      if (p.y < height + 44) {
        anyVisible = true;
      } else {
        continue;
      }

      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.angle);
      ctx.fillStyle = p.color;
      const scaleY = Math.max(0.24, Math.abs(Math.cos(p.tilt)));
      if (p.shape === 'circle') {
        ctx.beginPath();
        ctx.ellipse(0, 0, p.size * 0.44, p.size * 0.44 * scaleY, 0, 0, Math.PI * 2);
        ctx.fill();
      } else {
        const h = p.size * p.aspect * scaleY;
        ctx.fillRect(-p.size / 2, -h / 2, p.size, h);
      }
      ctx.restore();
    }

    const hasPendingWaves = waves.some((w) => !w.fired);
    if (!anyVisible && !hasPendingWaves) {
      cleanup();
      return;
    }
    rafId = window.requestAnimationFrame(tick);
  };

  rafId = window.requestAnimationFrame(tick);
}
