import type { ImageManifest, PhotoMeta } from './types';

export function enableClosedByFallback(dialog: HTMLDialogElement, canDismiss?: () => boolean): void {
  if ('closedBy' in HTMLDialogElement.prototype) return;

  const isOutside = (e: PointerEvent) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };

  let pressedOutside = false;
  dialog.addEventListener('pointerdown', (e) => {
    pressedOutside = isOutside(e);
  });
  dialog.addEventListener('pointerup', (e) => {
    if (pressedOutside && isOutside(e) && (!canDismiss || canDismiss())) {
      dialog.close();
    }
  });
}

export interface LightboxController {
  openImage(opts: {
    src: string;
    alt: string;
    title: string;
    caption: string;
    message?: string;
    width?: number;
    height?: number;
    crop?: { x: number; y: number; zoom: number };
    deferLightDismiss?: boolean;
  }): void;
  openVideo(opts: {
    src: string;
    title: string;
    caption: string;
    message?: string;
    deferLightDismiss?: boolean;
  }): void;
}

export function mountLightbox(photos: PhotoMeta[], manifest: ImageManifest): LightboxController {
  const triggers = document.querySelectorAll<HTMLElement>('[data-lightbox-slug]');
  const photoMap = new Map(photos.map((p) => [p.slug, p]));
  const base = import.meta.env.BASE_URL.endsWith('/')
    ? import.meta.env.BASE_URL
    : `${import.meta.env.BASE_URL}/`;

  const dialog = document.createElement('dialog');
  dialog.className = 'lightbox-dialog';
  dialog.setAttribute('closedby', 'any');
  dialog.setAttribute('aria-labelledby', 'lightbox-caption');
  dialog.innerHTML = `
    <div class="lightbox-inner">
      <form method="dialog" class="lightbox-bar">
        <span class="lightbox-counter" data-lightbox-title>Fotografía</span>
        <button type="submit" class="lightbox-close" aria-label="Cerrar fotografía" autofocus>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
            <path d="M18 6L6 18M6 6l12 12" />
          </svg>
        </button>
      </form>
      <figure class="lightbox-figure">
        <div class="lightbox-media" data-lightbox-media></div>
        <blockquote class="lightbox-message" data-lightbox-message hidden></blockquote>
        <figcaption id="lightbox-caption" class="lightbox-caption"></figcaption>
      </figure>
    </div>
  `;
  document.body.appendChild(dialog);
  enableClosedByFallback(dialog);

  const mediaHost = dialog.querySelector<HTMLElement>('[data-lightbox-media]')!;
  const messageEl = dialog.querySelector<HTMLElement>('[data-lightbox-message]')!;
  const captionEl = dialog.querySelector<HTMLElement>('#lightbox-caption')!;
  const titleEl = dialog.querySelector<HTMLElement>('[data-lightbox-title]')!;

  const stopActiveVideos = () => {
    mediaHost.querySelectorAll('video').forEach((v) => {
      v.pause();
      v.removeAttribute('src');
      v.load();
    });
  };

  dialog.addEventListener('close', () => {
    dialog.returnValue = '';
    stopActiveVideos();
    mediaHost.innerHTML = '';
  });

  const openPhoto = (slug: string) => {
    const entry = manifest[slug];
    const meta = photoMap.get(slug);
    if (!entry || !meta) return;

    const maxW = entry.widths[entry.widths.length - 1];
    const webpSrcset = entry.widths.map((w) => `${base}img/${slug}-${w}.webp ${w}w`).join(', ');
    const jpgSrc = `${base}img/${slug}-${maxW}.${entry.fallbackExt}`;

    mediaHost.innerHTML = '';
    const picture = document.createElement('picture');
    const source = document.createElement('source');
    source.type = 'image/webp';
    source.srcset = webpSrcset;
    source.sizes = '(max-width: 900px) 92vw, 75vw';

    const img = document.createElement('img');
    img.src = jpgSrc;
    img.width = entry.width;
    img.height = entry.height;
    img.alt = meta.alt;
    img.decoding = 'async';
    img.className = 'lightbox-img';
    if (entry.color && entry.color !== 'transparent') {
      img.style.backgroundColor = entry.color;
    }

    picture.append(source, img);
    mediaHost.appendChild(picture);

    titleEl.textContent = meta.caption.split('·')[0].trim();
    messageEl.textContent = '';
    messageEl.hidden = true;
    captionEl.textContent = meta.caption;

    if (!dialog.open) {
      dialog.showModal();
    }
  };

  const openImage: LightboxController['openImage'] = (opts) => {
    mediaHost.innerHTML = '';
    const img = document.createElement('img');
    img.src = opts.src;
    img.alt = opts.alt;
    if (opts.width) img.width = opts.width;
    if (opts.height) img.height = opts.height;
    img.decoding = 'async';
    img.className = 'lightbox-img';
    if (opts.crop) {
      const frame = document.createElement('div');
      frame.className = 'lightbox-crop-frame';
      img.style.setProperty('--crop-x', `${opts.crop.x}%`);
      img.style.setProperty('--crop-y', `${opts.crop.y}%`);
      img.style.setProperty('--crop-zoom', String(opts.crop.zoom));
      frame.appendChild(img);
      mediaHost.appendChild(frame);
    } else {
      mediaHost.appendChild(img);
    }

    titleEl.textContent = opts.title;
    const cleanMsg = opts.message?.trim() ?? '';
    if (cleanMsg) {
      messageEl.textContent = `“${cleanMsg}”`;
      messageEl.hidden = false;
    } else {
      messageEl.textContent = '';
      messageEl.hidden = true;
    }
    captionEl.textContent = opts.caption;

    if (opts.deferLightDismiss) {
      // Prevent the releasing pointerup/click from a long-press from immediately light-dismissing the dialog
      dialog.setAttribute('closedby', 'closerequest');
      const restoreLightDismiss = () => {
        window.setTimeout(() => {
          dialog.setAttribute('closedby', 'any');
        }, 60);
      };
      window.addEventListener('pointerup', restoreLightDismiss, { once: true });
      window.addEventListener('pointercancel', restoreLightDismiss, { once: true });
    } else {
      dialog.setAttribute('closedby', 'any');
    }

    if (!dialog.open) {
      dialog.showModal();
    }
  };

  const openVideo: LightboxController['openVideo'] = (opts) => {
    stopActiveVideos();
    mediaHost.innerHTML = '';
    const video = document.createElement('video');
    video.src = opts.src;
    video.controls = true;
    video.autoplay = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.className = 'lightbox-video';
    mediaHost.appendChild(video);

    titleEl.textContent = opts.title;
    const cleanMsg = opts.message?.trim() ?? '';
    if (cleanMsg) {
      messageEl.textContent = `“${cleanMsg}”`;
      messageEl.hidden = false;
    } else {
      messageEl.textContent = '';
      messageEl.hidden = true;
    }
    captionEl.textContent = opts.caption;

    if (opts.deferLightDismiss) {
      dialog.setAttribute('closedby', 'closerequest');
      const restoreLightDismiss = () => {
        window.setTimeout(() => {
          dialog.setAttribute('closedby', 'any');
        }, 60);
      };
      window.addEventListener('pointerup', restoreLightDismiss, { once: true });
      window.addEventListener('pointercancel', restoreLightDismiss, { once: true });
    } else {
      dialog.setAttribute('closedby', 'any');
    }

    if (!dialog.open) {
      dialog.showModal();
    }
    void video.play().catch(() => {});
  };

  triggers.forEach((el) => {
    el.addEventListener('click', () => {
      const slug = el.dataset.lightboxSlug;
      if (slug) openPhoto(slug);
    });
  });

  return { openImage, openVideo };
}
