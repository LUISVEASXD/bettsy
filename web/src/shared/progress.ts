/**
 * Reading progress indicator fallback for browsers without CSS `animation-timeline: scroll()`.
 * When native scroll-driven animations are supported, CSS handles the bar on the compositor thread.
 */
export function mountReadingProgress(): () => void {
  const bar = document.querySelector<HTMLElement>('.reading-progress');
  if (!bar) return () => {};

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reducedMotion) return () => {};

  if (typeof CSS !== 'undefined' && CSS.supports('animation-timeline: scroll()')) {
    return () => {};
  }

  let rafId = 0;
  const update = () => {
    rafId = 0;
    const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
    const ratio = maxScroll > 0 ? Math.min(1, Math.max(0, window.scrollY / maxScroll)) : 0;
    bar.style.transform = `scaleX(${ratio})`;
  };

  const onScroll = () => {
    if (!rafId) {
      rafId = window.requestAnimationFrame(update);
    }
  };

  update();
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll, { passive: true });

  return () => {
    window.removeEventListener('scroll', onScroll);
    window.removeEventListener('resize', onScroll);
    if (rafId) window.cancelAnimationFrame(rafId);
  };
}
