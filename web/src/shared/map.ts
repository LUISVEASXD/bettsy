export function mountMapWidgets(): void {
  const widgets = document.querySelectorAll<HTMLElement>('[data-map-widget]');
  widgets.forEach((widget) => {
    const views = widget.querySelectorAll<HTMLElement>('[data-map-layer]');
    const zoomBtns = widget.querySelectorAll<HTMLButtonElement>('[data-map-zoom]');

    zoomBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.mapZoom;
        zoomBtns.forEach((b) => {
          b.setAttribute('aria-pressed', String(b === btn));
        });
        views.forEach((layer) => {
          layer.hidden = layer.dataset.mapLayer !== target;
        });
      });
    });
  });
}
