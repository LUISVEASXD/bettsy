const HIBERNATE_DELAY_MS = 15_000;
const STALE_HIDDEN_MS = 4_000;
const STALE_OFFSCREEN_MS = 10_000;

export function mountMapWidgets(): void {
  const widgets = document.querySelectorAll<HTMLElement>('[data-map-widget]');

  widgets.forEach((shell) => {
    let currentFrame = shell.querySelector<HTMLIFrameElement>('iframe[data-google-map]');
    if (!currentFrame) return;

    const embedUrl = currentFrame.dataset.embedSrc || currentFrame.getAttribute('src') || '';
    if (!embedUrl) return;

    let hibernated = false;
    let hiddenSince: number | null = null;
    let offscreenSince: number | null = null;
    let inViewport = true;
    let hibernateTimer: number | null = null;

    const clearHibernateTimer = () => {
      if (hibernateTimer !== null) {
        window.clearTimeout(hibernateTimer);
        hibernateTimer = null;
      }
    };

    // Replace the <iframe> node so Chromium spawns a fresh OOPIF even if Android evicted the old process
    const recreateFrame = () => {
      clearHibernateTimer();
      const fresh = document.createElement('iframe');
      fresh.className = currentFrame!.className;
      fresh.title = currentFrame!.title;
      fresh.allowFullscreen = true;
      fresh.referrerPolicy = 'strict-origin-when-cross-origin';
      fresh.dataset.googleMap = '';
      fresh.dataset.embedSrc = embedUrl;
      fresh.src = embedUrl;
      currentFrame!.replaceWith(fresh);
      currentFrame = fresh;
      hibernated = false;
    };

    const hibernateFrame = () => {
      if (hibernated || !currentFrame) return;
      currentFrame.src = 'about:blank';
      hibernated = true;
    };

    const scheduleHibernate = () => {
      clearHibernateTimer();
      hibernateTimer = window.setTimeout(() => {
        if (document.hidden || !inViewport) {
          hibernateFrame();
        }
      }, HIBERNATE_DELAY_MS);
    };

    // 1) Viewport tracking: free background WebGL RAM when scrolled far away and revive cleanly before re-entry
    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            inViewport = entry.isIntersecting;
            if (!inViewport) {
              if (offscreenSince === null) offscreenSince = Date.now();
              scheduleHibernate();
            } else {
              clearHibernateTimer();
              const awayMs = offscreenSince !== null ? Date.now() - offscreenSince : 0;
              offscreenSince = null;
              if (!document.hidden && (hibernated || awayMs >= STALE_OFFSCREEN_MS)) {
                recreateFrame();
              }
            }
          }
        },
        { rootMargin: '650px 0px' },
      );
      io.observe(shell);
    }

    // 2) Tab / app switch recovery on Android & iOS
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        hiddenSince = Date.now();
        scheduleHibernate();
      } else {
        clearHibernateTimer();
        const hiddenMs = hiddenSince !== null ? Date.now() - hiddenSince : 0;
        hiddenSince = null;
        if (inViewport && (hibernated || hiddenMs >= STALE_HIDDEN_MS)) {
          recreateFrame();
        }
      }
    });

    // 3) BFCache & network reconnect recovery
    window.addEventListener('pageshow', (e) => {
      if (e.persisted && inViewport) {
        recreateFrame();
      }
    });

    window.addEventListener('online', () => {
      if (inViewport && !document.hidden) {
        recreateFrame();
      }
    });

    shell.querySelector<HTMLButtonElement>('[data-map-reload]')?.addEventListener('click', () => {
      recreateFrame();
    });
  });
}
