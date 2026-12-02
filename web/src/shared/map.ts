const HIDDEN_HIBERNATE_MS = 20_000;
const STALE_HIDDEN_MS = 6_000;

export function mountMapWidgets(): void {
  const widgets = document.querySelectorAll<HTMLElement>('[data-map-widget]');

  widgets.forEach((shell) => {
    let currentFrame = shell.querySelector<HTMLIFrameElement>('iframe[data-google-map]');
    if (!currentFrame) return;

    const embedUrl = currentFrame.dataset.embedSrc || currentFrame.getAttribute('src') || '';
    if (!embedUrl) return;

    let hibernated = false;
    let hiddenSince: number | null = null;
    let hibernateTimer: number | null = null;

    const clearHibernateTimer = () => {
      if (hibernateTimer !== null) {
        window.clearTimeout(hibernateTimer);
        hibernateTimer = null;
      }
    };

    // Replace the <iframe> cleanly only when returning from background/bfcache/offline or manual reload
    // (avoiding WebGL destroy/recreate churn during normal scrolling on mobile GPUs)
    const recreateFrame = () => {
      clearHibernateTimer();
      const fresh = document.createElement('iframe');
      fresh.className = currentFrame!.className;
      fresh.title = currentFrame!.title;
      fresh.loading = 'lazy';
      fresh.allowFullscreen = true;
      fresh.referrerPolicy = 'strict-origin-when-cross-origin';
      fresh.dataset.googleMap = '';
      fresh.dataset.embedSrc = embedUrl;
      fresh.src = embedUrl;
      currentFrame!.replaceWith(fresh);
      currentFrame = fresh;
      hibernated = false;
    };

    // Tab / app switch recovery on Android & iOS
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        hiddenSince = Date.now();
        clearHibernateTimer();
        hibernateTimer = window.setTimeout(() => {
          if (document.hidden && !hibernated && currentFrame) {
            currentFrame.src = 'about:blank';
            hibernated = true;
          }
        }, HIDDEN_HIBERNATE_MS);
      } else {
        clearHibernateTimer();
        const hiddenMs = hiddenSince !== null ? Date.now() - hiddenSince : 0;
        hiddenSince = null;
        if (hibernated || hiddenMs >= STALE_HIDDEN_MS) {
          recreateFrame();
        }
      }
    });

    // BFCache & network reconnect recovery
    window.addEventListener('pageshow', (e) => {
      if (e.persisted) {
        recreateFrame();
      }
    });

    window.addEventListener('online', () => {
      if (!document.hidden) {
        recreateFrame();
      }
    });

    shell.querySelector<HTMLButtonElement>('[data-map-reload]')?.addEventListener('click', () => {
      recreateFrame();
    });
  });
}
