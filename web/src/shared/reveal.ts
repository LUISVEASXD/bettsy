/**
 * Triggers the single orchestrated hero entrance on load when motion is allowed.
 * Scroll-linked gallery reveals are handled declaratively in CSS via `animation-timeline: view()`.
 */
export function mountReveal(): void {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    document.documentElement.classList.add('is-loaded');
    return;
  }
  window.requestAnimationFrame(() => {
    document.documentElement.classList.add('is-loaded');
  });
}
