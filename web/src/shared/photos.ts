import {
  enableClosedByFallback,
  showModalWithSafeLightDismiss,
  type LightboxController,
} from './lightbox';

export interface PhotoCrop {
  x: number;
  y: number;
  zoom: number;
}

export interface GuestPhotoItem {
  id: string;
  firstName: string;
  lastName: string;
  message?: string;
  mediaType?: 'image' | 'video';
  cropX?: number;
  cropY?: number;
  cropZoom?: number;
  url: string;
  width: number;
  height: number;
  uploadedAt: string;
  canEdit?: boolean;
  editsLeft?: number;
  canDelete?: boolean;
  edited?: boolean;
}

interface PhotosApiResponse {
  uploadEnabled?: boolean;
  unlocked?: boolean;
  photos?: GuestPhotoItem[];
  photo?: GuestPhotoItem;
  added?: GuestPhotoItem[];
  deletedId?: string;
  error?: string;
}

const STORAGE_FIRST_NAME = 'bettsy_album_first_name_v1';
const STORAGE_LAST_NAME = 'bettsy_album_last_name_v1';
const MAX_FILES_PER_UPLOAD = 8;
const MAX_IMAGE_DIMENSION = 1920;
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const MAX_MESSAGE_LENGTH = 280;
const AUTOPLAY_INTERVAL_MS = 3300;
const LONG_PRESS_MS = 420;
const LONG_PRESS_MOVE_PX = 12;
const DEFAULT_CROP: PhotoCrop = { x: 50, y: 22, zoom: 1 };

interface SelectedPhoto {
  id: string;
  file: File;
  kind: 'image' | 'video';
  previewUrl: string;
  crop: PhotoCrop;
  customized: boolean;
}

function isVideoFile(file: File): boolean {
  return file.type.startsWith('video/') || /\.(mp4|mov|m4v|webm|3gp)$/i.test(file.name);
}

function isImageFile(file: File): boolean {
  return file.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|heic)$/i.test(file.name);
}

function isVideoItem(item: GuestPhotoItem): boolean {
  return item.mediaType === 'video' || /\.(mp4|webm|mov)$/i.test(item.url);
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function normalizeCrop(crop?: Partial<PhotoCrop> | { cropX?: number; cropY?: number; cropZoom?: number }): PhotoCrop {
  const rawX =
    crop && 'x' in crop && typeof crop.x === 'number'
      ? crop.x
      : crop && 'cropX' in crop && typeof crop.cropX === 'number'
        ? crop.cropX
        : DEFAULT_CROP.x;
  const rawY =
    crop && 'y' in crop && typeof crop.y === 'number'
      ? crop.y
      : crop && 'cropY' in crop && typeof crop.cropY === 'number'
        ? crop.cropY
        : DEFAULT_CROP.y;
  const rawZ =
    crop && 'zoom' in crop && typeof crop.zoom === 'number'
      ? crop.zoom
      : crop && 'cropZoom' in crop && typeof crop.cropZoom === 'number'
        ? crop.cropZoom
        : DEFAULT_CROP.zoom;
  if (!Number.isFinite(rawZ) || rawZ < 1) {
    return { ...DEFAULT_CROP };
  }
  return {
    x: Math.round(clamp(Number.isFinite(rawX) ? rawX : DEFAULT_CROP.x, 0, 100) * 10) / 10,
    y: Math.round(clamp(Number.isFinite(rawY) ? rawY : DEFAULT_CROP.y, 0, 100) * 10) / 10,
    zoom: Math.round(clamp(rawZ, 1, 2.2) * 100) / 100,
  };
}

function applyCropVars(el: HTMLElement, crop: PhotoCrop): void {
  const safe = normalizeCrop(crop);
  el.style.setProperty('--crop-x', `${safe.x}%`);
  el.style.setProperty('--crop-y', `${safe.y}%`);
  el.style.setProperty('--crop-zoom', String(safe.zoom));
}

function hasCustomCrop(crop: PhotoCrop): boolean {
  const safe = normalizeCrop(crop);
  return (
    Math.abs(safe.x - DEFAULT_CROP.x) > 0.1 ||
    Math.abs(safe.y - DEFAULT_CROP.y) > 0.1 ||
    safe.zoom > 1.001
  );
}

function readStored(key: string): string {
  try {
    return window.localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

function writeStored(key: string, value: string): void {
  try {
    if (value.trim()) {
      window.localStorage.setItem(key, value.trim());
    }
  } catch {
    // Ignore storage quota or private-mode restrictions
  }
}

function formatPhotoDate(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('es-EC', {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(dt);
  } catch {
    return '';
  }
}

async function prepareImageFile(file: File): Promise<File> {
  // Compress/convert large camera shots client-side into crisp JPEG <=1920px for fast mobile upload
  if (typeof document === 'undefined' || typeof createImageBitmap === 'undefined') {
    return file;
  }
  try {
    const bitmap = await createImageBitmap(file);
    const { width, height } = bitmap;
    const needsResize = Math.max(width, height) > MAX_IMAGE_DIMENSION;
    const isStandardJpeg = file.type === 'image/jpeg' && file.size <= 1_800_000 && !needsResize;
    if (isStandardJpeg) {
      bitmap.close();
      return file;
    }

    const scale = needsResize ? MAX_IMAGE_DIMENSION / Math.max(width, height) : 1;
    const targetW = Math.max(16, Math.round(width * scale));
    const targetH = Math.max(16, Math.round(height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close();
      return file;
    }
    ctx.drawImage(bitmap, 0, 0, targetW, targetH);
    bitmap.close();

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.86),
    );
    if (!blob || blob.size === 0) {
      return file;
    }
    const baseName = file.name.replace(/\.[^.]+$/, '') || 'foto';
    return new File([blob], `${baseName}.jpg`, { type: 'image/jpeg' });
  } catch {
    return file;
  }
}

function linkFieldError(input: HTMLInputElement, shown: boolean): void {
  const errorId = input.dataset.error;
  if (!errorId) return;
  const ids = (input.getAttribute('aria-describedby') || '')
    .split(/\s+/)
    .filter((id) => id && id !== errorId);
  if (shown) ids.push(errorId);
  if (ids.length > 0) input.setAttribute('aria-describedby', ids.join(' '));
  else input.removeAttribute('aria-describedby');
}

function wireAfterInteractionValidation(form: HTMLFormElement): { resetAll: () => void } {
  const supportsUserInvalid =
    typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('selector(:user-invalid)');
  const dirty = new WeakMap<HTMLInputElement, { interacted: boolean; blurred: boolean }>();

  const syncField = (input: HTMLInputElement, forceShow = false) => {
    if (input.disabled || input.type === 'file') return;
    const isInvalid = supportsUserInvalid
      ? input.matches(':user-invalid') || (forceShow && !input.validity.valid)
      : !input.validity.valid && (forceShow || Boolean(dirty.get(input)?.blurred));

    if (!supportsUserInvalid) {
      input.classList.toggle('user-invalid-fallback', isInvalid);
    }
    input.setAttribute('aria-invalid', isInvalid ? 'true' : 'false');
    linkFieldError(input, isInvalid);
  };

  const textInputs = () =>
    Array.from(form.querySelectorAll<HTMLInputElement>('input[type="text"], input[type="password"]'));

  textInputs().forEach((el) => {
    el.setAttribute('aria-invalid', 'false');
  });

  form.addEventListener(
    'blur',
    (e) => {
      const target = e.target as HTMLInputElement | null;
      if (!target || target.tagName !== 'INPUT') return;
      const st = dirty.get(target) ?? { interacted: false, blurred: false };
      st.blurred = true;
      dirty.set(target, st);
      if (st.interacted) syncField(target);
    },
    true,
  );

  form.addEventListener('input', (e) => {
    const target = e.target as HTMLInputElement | null;
    if (!target || target.tagName !== 'INPUT') return;
    const st = dirty.get(target) ?? { interacted: false, blurred: false };
    st.interacted = true;
    dirty.set(target, st);
    syncField(target);
  });

  form.addEventListener(
    'invalid',
    (e) => {
      const target = e.target as HTMLInputElement | null;
      if (!target || target.tagName !== 'INPUT') return;
      dirty.set(target, { interacted: true, blurred: true });
      syncField(target, true);
    },
    true,
  );

  return {
    resetAll: () => {
      textInputs().forEach((el) => {
        dirty.delete(el);
        el.classList.remove('user-invalid-fallback');
        el.setAttribute('aria-invalid', 'false');
        linkFieldError(el, false);
      });
    },
  };
}

export function mountGuestPhotos(
  root: HTMLElement | null,
  lightbox: LightboxController | null,
): void {
  if (!root) return;

  const base = import.meta.env.BASE_URL.endsWith('/')
    ? import.meta.env.BASE_URL
    : `${import.meta.env.BASE_URL}/`;
  const apiUrl = `${base}api/photos`;
  const lockUrl = `${base}api/photos/lock`;

  const countEl = root.querySelector<HTMLElement>('[data-photos-count]');
  const headerActionBtn = root.querySelector<HTMLButtonElement>('[data-photos-open-header]');
  const stageEl = root.querySelector<HTMLElement>('[data-photos-stage]');
  const feedbackEl = root.querySelector<HTMLElement>('[data-photos-banner]');
  if (!stageEl) return;

  let photos: GuestPhotoItem[] = [];
  let unlocked = false;
  let uploadEnabled = true;
  let isUploading = false;
  let isMutating = false;
  let selected: SelectedPhoto[] = [];
  let cleanupCarousel: (() => void) | null = null;
  let editingPhoto: GuestPhotoItem | null = null;
  let editCrop: PhotoCrop = { ...DEFAULT_CROP };
  let deletingPhoto: GuestPhotoItem | null = null;
  let activeCropApply: ((nextCrop: PhotoCrop) => void) | null = null;
  let draftCrop: PhotoCrop = { ...DEFAULT_CROP };
  let bannerHideTimer: number | null = null;
  let bannerFadeTimer: number | null = null;

  const hideBannerNow = () => {
    if (bannerFadeTimer !== null) {
      window.clearTimeout(bannerFadeTimer);
      bannerFadeTimer = null;
    }
    if (bannerHideTimer !== null) {
      window.clearTimeout(bannerHideTimer);
      bannerHideTimer = null;
    }
    if (feedbackEl) {
      feedbackEl.classList.remove('is-fading');
      feedbackEl.hidden = true;
    }
  };

  const showBanner = (message: string) => {
    if (!feedbackEl) return;
    hideBannerNow();
    feedbackEl.textContent = message;
    feedbackEl.hidden = false;
    bannerFadeTimer = window.setTimeout(() => {
      bannerFadeTimer = null;
      feedbackEl.classList.add('is-fading');
      bannerHideTimer = window.setTimeout(() => {
        bannerHideTimer = null;
        feedbackEl.hidden = true;
        feedbackEl.classList.remove('is-fading');
      }, 340);
    }, 4200);
  };

  feedbackEl?.addEventListener('click', hideBannerNow);

  // Build native <dialog closedby="any"> upload modal once
  const dialog = document.createElement('dialog');
  dialog.className = 'upload-dialog';
  dialog.setAttribute('closedby', 'any');
  dialog.setAttribute('aria-labelledby', 'upload-dialog-title');
  dialog.innerHTML = `
    <div class="upload-dialog-inner">
      <div class="upload-dialog-head">
        <div>
          <h3 id="upload-dialog-title" class="upload-dialog-title">Subir fotos o videos con Bettsy</h3>
          <p class="upload-dialog-sub">Tu nombre y PIN quedan guardados en este navegador.</p>
        </div>
        <button type="button" class="lightbox-close" data-upload-close aria-label="Cerrar ventana de subida">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
            <path d="M18 6L6 18M6 6l12 12" />
          </svg>
        </button>
      </div>

      <form class="upload-form" data-upload-form novalidate>
        <div class="upload-name-grid">
          <div class="upload-field">
            <label class="rsvp-field-label" for="guest-first-name">Nombre</label>
            <input
              id="guest-first-name"
              name="firstName"
              type="text"
              class="upload-input"
              autocomplete="given-name"
              required
              minlength="2"
              maxlength="40"
              placeholder="Ej. Camila"
              data-error="guest-first-name-err"
              data-upload-first
              autofocus
            />
            <span id="guest-first-name-err" class="upload-field-error">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/></svg>
              <span>Escribe tu nombre (mínimo 2 letras).</span>
            </span>
          </div>

          <div class="upload-field">
            <label class="rsvp-field-label" for="guest-last-name">Apellido</label>
            <input
              id="guest-last-name"
              name="lastName"
              type="text"
              class="upload-input"
              autocomplete="family-name"
              required
              minlength="2"
              maxlength="40"
              placeholder="Ej. Torres"
              data-error="guest-last-name-err"
              data-upload-last
            />
            <span id="guest-last-name-err" class="upload-field-error">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/></svg>
              <span>Escribe tu apellido (mínimo 2 letras).</span>
            </span>
          </div>
        </div>

        <div class="upload-field" data-pin-input-wrap>
          <label class="rsvp-field-label" for="guest-upload-pin">PIN de invitación</label>
          <span id="guest-pin-hint" class="upload-hint">4 dígitos numéricos — se recuerda en este dispositivo tras tu primera subida.</span>
          <div class="upload-pin-row">
            <input
              id="guest-upload-pin"
              name="pin"
              type="password"
              inputmode="numeric"
              pattern="[0-9]{4}"
              minlength="4"
              maxlength="4"
              autocomplete="one-time-code"
              required
              placeholder="••••"
              class="upload-input upload-pin-input"
              aria-describedby="guest-pin-hint"
              data-error="guest-pin-err"
              data-upload-pin
            />
            <button type="button" class="upload-pin-toggle" data-pin-toggle aria-label="Mostrar PIN" aria-pressed="false">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
                <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z" />
                <circle cx="12" cy="12" r="3" />
              </svg>
            </button>
          </div>
          <span id="guest-pin-err" class="upload-field-error">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/></svg>
            <span>Ingresa los 4 números del PIN de invitación.</span>
          </span>
        </div>

        <div class="upload-pin-remembered" data-pin-remembered hidden>
          <div class="upload-pin-badge">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" aria-hidden="true">
              <path d="M20 6L9 17l-5-5" />
            </svg>
            <span>PIN verificado y recordado en este navegador</span>
          </div>
          <button type="button" class="upload-pin-forget" data-pin-forget>Cambiar PIN</button>
        </div>

        <div class="upload-field">
          <div class="upload-label-row">
            <label class="rsvp-field-label" for="guest-photo-message">Palabras o recuerdo (opcional)</label>
            <span class="upload-char-count" data-message-count>0 / ${MAX_MESSAGE_LENGTH}</span>
          </div>
          <textarea
            id="guest-photo-message"
            name="message"
            rows="2"
            maxlength="${MAX_MESSAGE_LENGTH}"
            class="upload-input upload-textarea"
            placeholder="Ej. Feliz cumple Bettsy, ¡este día estuvo increíble!"
            data-upload-message
          ></textarea>
        </div>

        <div class="upload-field">
          <div class="upload-label-row">
            <span class="rsvp-field-label">Fotos o videos (1 a ${MAX_FILES_PER_UPLOAD} por envío)</span>
            <span class="upload-char-count" data-upload-crop-hint hidden>Toca una foto para recortar</span>
          </div>
          <label class="upload-dropzone" data-upload-dropzone>
            <input
              type="file"
              accept="image/*,video/mp4,video/quicktime,video/webm,video/*"
              multiple
              class="sr-only"
              data-upload-files
            />
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
              <rect x="3" y="5" width="18" height="14" rx="2" />
              <circle cx="8.5" cy="10" r="1.5" />
              <path d="M21 15l-4.5-4.5L9 18" />
            </svg>
            <span class="upload-dropzone-copy">
              <span class="upload-dropzone-title">Elegir fotos o videos</span>
              <span class="upload-dropzone-meta">JPG, PNG, MP4, MOV o WebM · Hasta 50 MB por video</span>
            </span>
          </label>
          <div class="upload-preview-grid" data-upload-previews hidden></div>
        </div>

        <p class="upload-form-status" role="status" aria-live="polite" data-upload-status hidden></p>
        <p class="upload-form-error" role="alert" data-upload-error hidden></p>

        <div class="upload-actions">
          <button type="button" class="bx-pill-btn" data-upload-cancel>Cancelar</button>
          <button type="submit" class="bx-pill-btn bx-pill-btn-solid" data-upload-submit>
            <span>Subir recuerdos</span>
          </button>
        </div>
      </form>
    </div>
  `;
  document.body.appendChild(dialog);
  enableClosedByFallback(dialog, () => !isUploading);

  dialog.addEventListener('cancel', (e) => {
    if (isUploading) {
      e.preventDefault();
    }
  });
  dialog.addEventListener('close', () => {
    dialog.returnValue = '';
  });

  // Build compact native <dialog closedby="any"> for up to 3 edits (immutable author & photo, editable words & 4:5 crop)
  const editDialog = document.createElement('dialog');
  editDialog.className = 'upload-dialog';
  editDialog.setAttribute('closedby', 'any');
  editDialog.setAttribute('aria-labelledby', 'edit-photo-title');
  editDialog.innerHTML = `
    <div class="upload-dialog-inner">
      <div class="upload-dialog-head">
        <div>
          <h3 id="edit-photo-title" class="upload-dialog-title">Editar tarjeta</h3>
          <p class="upload-dialog-sub" data-edit-sub>Puedes ajustar tus palabras y el recorte.</p>
        </div>
        <button type="button" class="lightbox-close" data-edit-close aria-label="Cerrar edición">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
            <path d="M18 6L6 18M6 6l12 12" />
          </svg>
        </button>
      </div>

      <form class="upload-form" data-edit-form novalidate>
        <div class="edit-author-readonly">
          <span class="edit-author-main">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true">
              <rect x="4" y="11" width="16" height="10" rx="2" />
              <path d="M8 11V7a4 4 0 0 1 8 0v4" />
            </svg>
            <span class="edit-author-name" data-edit-author></span>
          </span>
          <span class="edit-author-tag">Nombre fijo</span>
        </div>

        <div class="upload-field">
          <div class="upload-label-row">
            <label class="rsvp-field-label" for="edit-photo-message">Palabras o recuerdo (opcional)</label>
            <span class="upload-char-count" data-edit-message-count>0 / ${MAX_MESSAGE_LENGTH}</span>
          </div>
          <textarea id="edit-photo-message" name="message" rows="2" maxlength="${MAX_MESSAGE_LENGTH}" class="upload-input upload-textarea" placeholder="Escribe unas palabras para Bettsy..." data-edit-message autofocus></textarea>
        </div>

        <div class="upload-field" data-edit-crop-field>
          <span class="rsvp-field-label">Recorte de la foto (4:5)</span>
          <div class="edit-photo-row">
            <div class="edit-photo-thumb-wrap">
              <img class="edit-photo-thumb" alt="Vista previa del recorte" data-edit-thumb hidden />
            </div>
            <div class="edit-photo-controls">
              <span class="upload-dropzone-meta">La foto y tu nombre son fijos.</span>
              <div class="edit-photo-btn-row">
                <button type="button" class="edit-mini-btn" data-edit-crop>
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                    <path d="M6 2v14a2 2 0 0 0 2 2h14" />
                    <path d="M18 22V8a2 2 0 0 0-2-2H2" />
                  </svg>
                  <span>Ajustar recorte</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        <p class="upload-form-status" role="status" aria-live="polite" data-edit-status hidden></p>
        <p class="upload-form-error" role="alert" data-edit-error hidden></p>

        <div class="upload-actions">
          <button type="button" class="bx-pill-btn" data-edit-cancel>Cancelar</button>
          <button type="submit" class="bx-pill-btn bx-pill-btn-solid" data-edit-submit>Guardar cambios</button>
        </div>
      </form>
    </div>
  `;
  document.body.appendChild(editDialog);
  enableClosedByFallback(editDialog, () => !isMutating);

  // Build interactive 4:5 Crop <dialog> (stacks in Top Layer above Upload or Edit modal)
  const cropDialog = document.createElement('dialog');
  cropDialog.className = 'upload-dialog crop-dialog';
  cropDialog.setAttribute('closedby', 'any');
  cropDialog.setAttribute('aria-labelledby', 'crop-dialog-title');
  cropDialog.innerHTML = `
    <div class="upload-dialog-inner">
      <div class="upload-dialog-head">
        <div>
          <h3 id="crop-dialog-title" class="upload-dialog-title">Ajustar recorte</h3>
          <p class="upload-dialog-sub">Este encuadre 4:5 se verá en la tarjeta y al ampliarla.</p>
        </div>
        <button type="button" class="lightbox-close" data-crop-close aria-label="Cerrar recorte">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
            <path d="M18 6L6 18M6 6l12 12" />
          </svg>
        </button>
      </div>
      <div class="crop-body">
        <div class="crop-stage" tabindex="0" role="application" aria-label="Encuadre 4:5: arrastra para mover la foto o usa las flechas del teclado" data-crop-stage>
          <img class="crop-stage-img" alt="Vista previa del recorte 4:5" draggable="false" data-crop-img hidden />
          <div class="crop-grid-overlay" aria-hidden="true"></div>
        </div>
        <p class="crop-hint">Arrastra la imagen para moverla · Usa el zoom para acercar</p>
        <div class="crop-zoom-row">
          <label for="crop-zoom-range">Zoom</label>
          <input id="crop-zoom-range" type="range" min="1" max="2.2" step="0.05" value="1" class="crop-zoom-slider" data-crop-zoom />
          <span class="crop-zoom-val" data-crop-zoom-val>1.0×</span>
        </div>
        <div class="crop-actions">
          <button type="button" class="crop-reset-btn" data-crop-reset>Centrar</button>
          <div class="crop-actions-right">
            <button type="button" class="bx-pill-btn" data-crop-cancel>Cancelar</button>
            <button type="button" class="bx-pill-btn bx-pill-btn-solid" data-crop-apply>Aplicar recorte</button>
          </div>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(cropDialog);
  enableClosedByFallback(cropDialog);
  cropDialog.addEventListener('close', () => {
    cropDialog.returnValue = '';
    activeCropApply = null;
    cropImg.hidden = true;
    cropImg.removeAttribute('src');
  });

  const cropStage = cropDialog.querySelector<HTMLElement>('[data-crop-stage]')!;
  const cropImg = cropDialog.querySelector<HTMLImageElement>('[data-crop-img]')!;
  const cropZoomInput = cropDialog.querySelector<HTMLInputElement>('[data-crop-zoom]')!;
  const cropZoomVal = cropDialog.querySelector<HTMLElement>('[data-crop-zoom-val]')!;
  const cropResetBtn = cropDialog.querySelector<HTMLButtonElement>('[data-crop-reset]')!;
  const cropCancelBtn = cropDialog.querySelector<HTMLButtonElement>('[data-crop-cancel]')!;
  const cropCloseBtn = cropDialog.querySelector<HTMLButtonElement>('[data-crop-close]')!;
  const cropApplyBtn = cropDialog.querySelector<HTMLButtonElement>('[data-crop-apply]')!;

  const syncCropStageUi = () => {
    draftCrop = normalizeCrop(draftCrop);
    applyCropVars(cropImg, draftCrop);
    cropZoomInput.value = String(draftCrop.zoom);
    cropZoomVal.textContent = `${draftCrop.zoom.toFixed(1)}×`;
  };

  const openCropModal = (src: string, initial: PhotoCrop, onApply: (next: PhotoCrop) => void) => {
    draftCrop = normalizeCrop(initial);
    activeCropApply = onApply;
    cropImg.src = src;
    cropImg.hidden = false;
    syncCropStageUi();
    if (!cropDialog.open) {
      showModalWithSafeLightDismiss(cropDialog);
    }
  };

  cropZoomInput.addEventListener('input', () => {
    draftCrop.zoom = parseFloat(cropZoomInput.value) || 1;
    syncCropStageUi();
  });

  cropResetBtn.addEventListener('click', () => {
    draftCrop = { ...DEFAULT_CROP };
    syncCropStageUi();
  });

  cropCancelBtn.addEventListener('click', () => cropDialog.close());
  cropCloseBtn.addEventListener('click', () => cropDialog.close());
  cropApplyBtn.addEventListener('click', () => {
    const chosen = normalizeCrop(draftCrop);
    const cb = activeCropApply;
    cropDialog.close();
    cb?.(chosen);
  });

  // 1:1 pointer drag panning inside the 4:5 crop stage
  let dragPointerId: number | null = null;
  let dragStartClientX = 0;
  let dragStartClientY = 0;
  let dragStartCropX = 50;
  let dragStartCropY = 22;

  cropStage.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    dragPointerId = e.pointerId;
    dragStartClientX = e.clientX;
    dragStartClientY = e.clientY;
    dragStartCropX = draftCrop.x;
    dragStartCropY = draftCrop.y;
    cropStage.classList.add('is-dragging');
    try {
      cropStage.setPointerCapture(e.pointerId);
    } catch {
      // ignore if capture unsupported
    }
  });

  cropStage.addEventListener('pointermove', (e) => {
    if (dragPointerId !== e.pointerId) return;
    const rect = cropStage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const natW = cropImg.naturalWidth || rect.width;
    const natH = cropImg.naturalHeight || rect.height;
    const imgRatio = natW / natH;
    const boxRatio = rect.width / rect.height;

    const coverW = imgRatio > boxRatio ? rect.height * imgRatio : rect.width;
    const coverH = imgRatio > boxRatio ? rect.height : rect.width / imgRatio;
    const slackX = coverW * draftCrop.zoom - rect.width;
    const slackY = coverH * draftCrop.zoom - rect.height;

    const dx = e.clientX - dragStartClientX;
    const dy = e.clientY - dragStartClientY;

    if (slackX > 2) {
      draftCrop.x = clamp(dragStartCropX - (dx / slackX) * 100, 0, 100);
    }
    if (slackY > 2) {
      draftCrop.y = clamp(dragStartCropY - (dy / slackY) * 100, 0, 100);
    }
    syncCropStageUi();
  });

  const endCropDrag = (e: PointerEvent) => {
    if (dragPointerId !== e.pointerId) return;
    dragPointerId = null;
    cropStage.classList.remove('is-dragging');
    try {
      if (cropStage.hasPointerCapture(e.pointerId)) {
        cropStage.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
  };
  cropStage.addEventListener('pointerup', endCropDrag);
  cropStage.addEventListener('pointercancel', endCropDrag);

  cropStage.addEventListener('keydown', (e) => {
    const step = 4;
    if (e.key === 'ArrowLeft') {
      draftCrop.x = clamp(draftCrop.x - step, 0, 100);
    } else if (e.key === 'ArrowRight') {
      draftCrop.x = clamp(draftCrop.x + step, 0, 100);
    } else if (e.key === 'ArrowUp') {
      draftCrop.y = clamp(draftCrop.y - step, 0, 100);
    } else if (e.key === 'ArrowDown') {
      draftCrop.y = clamp(draftCrop.y + step, 0, 100);
    } else {
      return;
    }
    e.preventDefault();
    syncCropStageUi();
  });

  editDialog.addEventListener('cancel', (e) => {
    if (isMutating) e.preventDefault();
  });
  editDialog.addEventListener('close', () => {
    editDialog.returnValue = '';
    editThumbImg.hidden = true;
    editThumbImg.removeAttribute('src');
  });

  // Build clean native confirmation <dialog> for deleting own photo (safe Cancel autofocused)
  const deleteDialog = document.createElement('dialog');
  deleteDialog.className = 'upload-dialog confirm-delete-dialog';
  deleteDialog.setAttribute('closedby', 'any');
  deleteDialog.setAttribute('aria-labelledby', 'delete-photo-title');
  deleteDialog.innerHTML = `
    <div class="upload-dialog-inner">
      <div class="upload-dialog-head">
        <h3 id="delete-photo-title" class="upload-dialog-title" data-delete-title>¿Eliminar esta foto?</h3>
        <button type="button" class="lightbox-close" data-delete-close aria-label="Cerrar confirmación">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
            <path d="M18 6L6 18M6 6l12 12" />
          </svg>
        </button>
      </div>
      <div class="upload-form">
        <p class="delete-dialog-copy">La tarjeta se quitará del álbum de Bettsy inmediatamente.</p>
        <p class="upload-form-error" role="alert" data-delete-error hidden></p>
        <div class="upload-actions">
          <button type="button" class="bx-pill-btn" data-delete-cancel autofocus>Cancelar</button>
          <button type="button" class="bx-pill-btn bx-pill-btn-danger" data-delete-confirm>Eliminar</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(deleteDialog);
  enableClosedByFallback(deleteDialog, () => !isMutating);
  deleteDialog.addEventListener('cancel', (e) => {
    if (isMutating) e.preventDefault();
  });
  deleteDialog.addEventListener('close', () => {
    deleteDialog.returnValue = '';
  });

  const editForm = editDialog.querySelector<HTMLFormElement>('[data-edit-form]')!;
  const editSubEl = editDialog.querySelector<HTMLElement>('[data-edit-sub]')!;
  const editAuthorEl = editDialog.querySelector<HTMLElement>('[data-edit-author]')!;
  const editMessageInput = editDialog.querySelector<HTMLTextAreaElement>('[data-edit-message]')!;
  const editMessageCount = editDialog.querySelector<HTMLElement>('[data-edit-message-count]')!;
  const editCropField = editDialog.querySelector<HTMLElement>('[data-edit-crop-field]')!;
  const editThumbImg = editDialog.querySelector<HTMLImageElement>('[data-edit-thumb]')!;
  const editCropBtn = editDialog.querySelector<HTMLButtonElement>('[data-edit-crop]')!;
  const editStatusEl = editDialog.querySelector<HTMLElement>('[data-edit-status]')!;
  const editErrorEl = editDialog.querySelector<HTMLElement>('[data-edit-error]')!;
  const editSubmitBtn = editDialog.querySelector<HTMLButtonElement>('[data-edit-submit]')!;
  const editCancelBtn = editDialog.querySelector<HTMLButtonElement>('[data-edit-cancel]')!;
  const editCloseBtn = editDialog.querySelector<HTMLButtonElement>('[data-edit-close]')!;

  const deleteTitleEl = deleteDialog.querySelector<HTMLElement>('[data-delete-title]')!;
  const deleteErrorEl = deleteDialog.querySelector<HTMLElement>('[data-delete-error]')!;
  const deleteCancelBtn = deleteDialog.querySelector<HTMLButtonElement>('[data-delete-cancel]')!;
  const deleteCloseBtn = deleteDialog.querySelector<HTMLButtonElement>('[data-delete-close]')!;
  const deleteConfirmBtn = deleteDialog.querySelector<HTMLButtonElement>('[data-delete-confirm]')!;

  const syncEditCount = () => {
    editMessageCount.textContent = `${editMessageInput.value.length} / ${MAX_MESSAGE_LENGTH}`;
  };
  editMessageInput.addEventListener('input', syncEditCount);

  const syncEditPreview = () => {
    const isVid = editingPhoto ? isVideoItem(editingPhoto) : false;
    editCropField.hidden = isVid;
    const src = !isVid ? editingPhoto?.url || '' : '';
    if (src) {
      editThumbImg.src = src;
      editThumbImg.hidden = false;
    } else {
      editThumbImg.hidden = true;
      editThumbImg.removeAttribute('src');
    }
    applyCropVars(editThumbImg, editCrop);
  };

  editCropBtn.addEventListener('click', () => {
    const src = editingPhoto?.url || '';
    if (!src) return;
    openCropModal(src, editCrop, (next) => {
      editCrop = next;
      syncEditPreview();
    });
  });

  const openEditModal = (photo: GuestPhotoItem) => {
    editingPhoto = photo;
    editCrop = normalizeCrop(photo);
    const left = photo.editsLeft ?? 1;
    editSubEl.textContent =
      left === 1
        ? 'Esta es tu última edición disponible.'
        : `Te quedan ${left} ediciones disponibles.`;
    editAuthorEl.textContent = `${photo.firstName} ${photo.lastName}`.trim();
    editMessageInput.value = photo.message ?? '';
    editErrorEl.hidden = true;
    editStatusEl.hidden = true;
    syncEditCount();
    syncEditPreview();
    if (!editDialog.open) {
      showModalWithSafeLightDismiss(editDialog);
    }
  };

  const closeEditModal = () => {
    if (isMutating) return;
    editDialog.close();
  };
  editCancelBtn.addEventListener('click', closeEditModal);
  editCloseBtn.addEventListener('click', closeEditModal);

  editForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isMutating || !editingPhoto) return;
    editErrorEl.hidden = true;

    isMutating = true;
    editSubmitBtn.disabled = true;
    editCancelBtn.disabled = true;
    editCloseBtn.disabled = true;
    editCropBtn.disabled = true;
    editStatusEl.textContent = 'Guardando cambios...';
    editStatusEl.hidden = false;

    try {
      const isVid = isVideoItem(editingPhoto);
      const safeCrop = normalizeCrop(editCrop);
      const payload = isVid
        ? { message: editMessageInput.value.trim() }
        : {
            message: editMessageInput.value.trim(),
            cropX: safeCrop.x,
            cropY: safeCrop.y,
            cropZoom: safeCrop.zoom,
          };
      const res = await fetch(`${apiUrl}/${encodeURIComponent(editingPhoto.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        credentials: 'same-origin',
      });
      const data = (await res.json().catch(() => ({}))) as PhotosApiResponse;
      if (!res.ok) {
        editErrorEl.textContent = data.error || 'No se pudieron guardar los cambios.';
        editErrorEl.hidden = false;
        editStatusEl.hidden = true;
        return;
      }

      if (Array.isArray(data.photos)) {
        photos = data.photos;
      }
      const leftAfter = data.photo?.editsLeft ?? 0;
      editDialog.close();
      renderStage();
      showBanner(
        leftAfter > 0
          ? `Tarjeta actualizada (te ${leftAfter === 1 ? 'queda 1 edición' : `quedan ${leftAfter} ediciones`}).`
          : 'Tarjeta actualizada (usaste tus 3 ediciones).',
      );
    } catch {
      editErrorEl.textContent = 'Error de conexión al guardar los cambios.';
      editErrorEl.hidden = false;
    } finally {
      isMutating = false;
      editSubmitBtn.disabled = false;
      editCancelBtn.disabled = false;
      editCloseBtn.disabled = false;
      editCropBtn.disabled = false;
      editStatusEl.hidden = true;
    }
  });

  const openDeleteModal = (photo: GuestPhotoItem) => {
    deletingPhoto = photo;
    const isVid = isVideoItem(photo);
    deleteTitleEl.textContent = isVid ? '¿Eliminar este video?' : '¿Eliminar esta foto?';
    deleteConfirmBtn.textContent = isVid ? 'Eliminar video' : 'Eliminar foto';
    deleteErrorEl.hidden = true;
    if (!deleteDialog.open) {
      showModalWithSafeLightDismiss(deleteDialog);
    }
  };
  const closeDeleteModal = () => {
    if (isMutating) return;
    deleteDialog.close();
  };
  deleteCancelBtn.addEventListener('click', closeDeleteModal);
  deleteCloseBtn.addEventListener('click', closeDeleteModal);

  deleteConfirmBtn.addEventListener('click', async () => {
    if (isMutating || !deletingPhoto) return;
    deleteErrorEl.hidden = true;
    isMutating = true;
    deleteConfirmBtn.disabled = true;
    deleteCancelBtn.disabled = true;
    deleteCloseBtn.disabled = true;

    try {
      const res = await fetch(`${apiUrl}/${encodeURIComponent(deletingPhoto.id)}`, {
        method: 'DELETE',
        credentials: 'same-origin',
      });
      const data = (await res.json().catch(() => ({}))) as PhotosApiResponse;
      if (!res.ok) {
        deleteErrorEl.textContent = data.error || 'No se pudo eliminar la fotografía.';
        deleteErrorEl.hidden = false;
        return;
      }
      if (Array.isArray(data.photos)) {
        photos = data.photos;
      } else {
        photos = photos.filter((p) => p.id !== deletingPhoto!.id);
      }
      const wasVideo = isVideoItem(deletingPhoto);
      deleteDialog.close();
      renderStage();
      showBanner(wasVideo ? 'Video eliminado del álbum.' : 'Fotografía eliminada del álbum.');
    } catch {
      deleteErrorEl.textContent = 'Error de conexión al eliminar la fotografía.';
      deleteErrorEl.hidden = false;
    } finally {
      isMutating = false;
      deleteConfirmBtn.disabled = false;
      deleteCancelBtn.disabled = false;
      deleteCloseBtn.disabled = false;
    }
  });

  const form = dialog.querySelector<HTMLFormElement>('[data-upload-form]')!;
  const firstInput = dialog.querySelector<HTMLInputElement>('[data-upload-first]')!;
  const lastInput = dialog.querySelector<HTMLInputElement>('[data-upload-last]')!;
  const pinInput = dialog.querySelector<HTMLInputElement>('[data-upload-pin]')!;
  const pinWrap = dialog.querySelector<HTMLElement>('[data-pin-input-wrap]')!;
  const pinRemembered = dialog.querySelector<HTMLElement>('[data-pin-remembered]')!;
  const pinToggle = dialog.querySelector<HTMLButtonElement>('[data-pin-toggle]')!;
  const pinForgetBtn = dialog.querySelector<HTMLButtonElement>('[data-pin-forget]')!;
  const messageInput = dialog.querySelector<HTMLTextAreaElement>('[data-upload-message]')!;
  const messageCount = dialog.querySelector<HTMLElement>('[data-message-count]')!;
  const fileInput = dialog.querySelector<HTMLInputElement>('[data-upload-files]')!;
  const dropzone = dialog.querySelector<HTMLElement>('[data-upload-dropzone]')!;
  const previewGrid = dialog.querySelector<HTMLElement>('[data-upload-previews]')!;
  const uploadCropHint = dialog.querySelector<HTMLElement>('[data-upload-crop-hint]')!;
  const statusEl = dialog.querySelector<HTMLElement>('[data-upload-status]')!;
  const errorEl = dialog.querySelector<HTMLElement>('[data-upload-error]')!;
  const submitBtn = dialog.querySelector<HTMLButtonElement>('[data-upload-submit]')!;
  const cancelBtn = dialog.querySelector<HTMLButtonElement>('[data-upload-cancel]')!;
  const closeBtn = dialog.querySelector<HTMLButtonElement>('[data-upload-close]')!;

  const validation = wireAfterInteractionValidation(form);

  // Restore saved guest name across browser restarts
  firstInput.value = readStored(STORAGE_FIRST_NAME);
  lastInput.value = readStored(STORAGE_LAST_NAME);

  firstInput.addEventListener('input', () => writeStored(STORAGE_FIRST_NAME, firstInput.value));
  lastInput.addEventListener('input', () => writeStored(STORAGE_LAST_NAME, lastInput.value));

  const syncMessageCount = () => {
    messageCount.textContent = `${messageInput.value.length} / ${MAX_MESSAGE_LENGTH}`;
  };
  messageInput.addEventListener('input', syncMessageCount);
  syncMessageCount();

  pinToggle.addEventListener('click', () => {
    const show = pinInput.type === 'password';
    pinInput.type = show ? 'text' : 'password';
    pinToggle.setAttribute('aria-pressed', show ? 'true' : 'false');
    pinToggle.setAttribute('aria-label', show ? 'Ocultar PIN' : 'Mostrar PIN');
  });

  const syncPinUi = () => {
    pinWrap.hidden = unlocked;
    pinRemembered.hidden = !unlocked;
    pinInput.required = !unlocked;
    pinInput.disabled = unlocked;
    if (unlocked) {
      pinInput.value = '';
    }
  };

  pinForgetBtn.addEventListener('click', async () => {
    try {
      await fetch(lockUrl, { method: 'POST', credentials: 'same-origin' });
    } catch {
      // ignore network issue
    }
    unlocked = false;
    syncPinUi();
    pinInput.focus();
  });

  const clearSelectedFiles = () => {
    for (const item of selected) {
      URL.revokeObjectURL(item.previewUrl);
    }
    selected = [];
    fileInput.value = '';
    renderPreviews();
  };

  const renderPreviews = () => {
    previewGrid.innerHTML = '';
    previewGrid.hidden = selected.length === 0;
    uploadCropHint.hidden = !selected.some((item) => item.kind === 'image');
    for (const item of selected) {
      const card = document.createElement('div');
      card.className = 'upload-preview-item';

      if (item.kind === 'video') {
        const vidBox = document.createElement('div');
        vidBox.className = 'upload-preview-video';
        vidBox.dataset.uploadVideoPreview = item.id;

        const vid = document.createElement('video');
        vid.src = `${item.previewUrl}#t=0.1`;
        vid.muted = true;
        vid.playsInline = true;
        vid.preload = 'metadata';
        vid.className = 'upload-preview-thumb';

        const pill = document.createElement('span');
        pill.className = 'upload-preview-video-pill';
        pill.innerHTML =
          '<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg><span>Video</span>';

        vidBox.append(vid, pill);
        card.appendChild(vidBox);
      } else {
        const cropBtn = document.createElement('button');
        cropBtn.type = 'button';
        cropBtn.className = 'upload-preview-crop';
        cropBtn.dataset.uploadCropItem = item.id;
        cropBtn.setAttribute('aria-label', `Ajustar recorte de ${item.file.name}`);

        const img = document.createElement('img');
        img.src = item.previewUrl;
        img.alt = item.file.name;
        img.className = 'upload-preview-thumb';
        applyCropVars(img, item.crop);

        const pill = document.createElement('span');
        pill.className = 'upload-preview-crop-pill';
        pill.textContent = item.customized ? 'Ajustado' : 'Recortar';

        cropBtn.append(img, pill);
        cropBtn.addEventListener('click', () => {
          if (isUploading) return;
          openCropModal(item.previewUrl, item.crop, (next) => {
            item.crop = next;
            item.customized = true;
            renderPreviews();
          });
        });
        card.appendChild(cropBtn);
      }

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'upload-preview-remove';
      removeBtn.setAttribute('aria-label', `Quitar ${item.file.name}`);
      removeBtn.innerHTML =
        '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg>';
      removeBtn.addEventListener('click', () => {
        if (isUploading) return;
        URL.revokeObjectURL(item.previewUrl);
        selected = selected.filter((entry) => entry.id !== item.id);
        renderPreviews();
      });

      card.appendChild(removeBtn);
      previewGrid.appendChild(card);
    }
    const labelSpan = submitBtn.querySelector('span');
    if (labelSpan && !isUploading) {
      if (selected.length === 0) {
        labelSpan.textContent = 'Subir recuerdos';
      } else {
        const videoCount = selected.filter((s) => s.kind === 'video').length;
        const imageCount = selected.length - videoCount;
        if (videoCount === selected.length) {
          labelSpan.textContent = videoCount === 1 ? 'Subir video' : `Subir ${videoCount} videos`;
        } else if (imageCount === selected.length) {
          labelSpan.textContent = imageCount === 1 ? 'Subir foto' : `Subir ${imageCount} fotos`;
        } else {
          labelSpan.textContent = `Subir ${selected.length} recuerdos`;
        }
      }
    }
  };

  const addFiles = (incoming: FileList | File[]) => {
    errorEl.hidden = true;
    const valid = Array.from(incoming).filter((f) => isImageFile(f) || isVideoFile(f));
    if (valid.length === 0) {
      errorEl.textContent = 'Selecciona fotos (JPG, PNG) o videos (MP4, MOV, WebM) válidos.';
      errorEl.hidden = false;
      return;
    }
    const oversizedVideo = valid.find((f) => isVideoFile(f) && f.size > MAX_VIDEO_BYTES);
    const list = valid.filter((f) => !(isVideoFile(f) && f.size > MAX_VIDEO_BYTES));
    if (oversizedVideo) {
      errorEl.textContent = 'Cada video debe pesar como máximo 50 MB.';
      errorEl.hidden = false;
      if (list.length === 0) return;
    }
    const remaining = MAX_FILES_PER_UPLOAD - selected.length;
    if (remaining <= 0) {
      errorEl.textContent = `Puedes enviar hasta ${MAX_FILES_PER_UPLOAD} archivos por vez.`;
      errorEl.hidden = false;
      return;
    }
    if (list.length > remaining) {
      errorEl.textContent = `Se agregaron ${remaining} archivos (máximo ${MAX_FILES_PER_UPLOAD} por envío).`;
      errorEl.hidden = false;
    }
    for (const file of list.slice(0, remaining)) {
      selected.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        file,
        kind: isVideoFile(file) ? 'video' : 'image',
        previewUrl: URL.createObjectURL(file),
        crop: { ...DEFAULT_CROP },
        customized: false,
      });
    }
    fileInput.value = '';
    renderPreviews();
  };

  fileInput.addEventListener('change', () => {
    if (fileInput.files && fileInput.files.length > 0) {
      addFiles(fileInput.files);
    }
  });

  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('is-dragover');
  });
  dropzone.addEventListener('dragleave', () => {
    dropzone.classList.remove('is-dragover');
  });
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('is-dragover');
    if (e.dataTransfer?.files?.length) {
      addFiles(e.dataTransfer.files);
    }
  });

  const openModal = () => {
    errorEl.hidden = true;
    statusEl.hidden = true;
    validation.resetAll();
    syncPinUi();
    if (!dialog.open) {
      showModalWithSafeLightDismiss(dialog);
      if (firstInput.value.trim() && lastInput.value.trim() && !unlocked) {
        pinInput.focus();
      } else if (!firstInput.value.trim()) {
        firstInput.focus();
      }
    }
  };

  const closeModal = () => {
    if (isUploading) return;
    dialog.close();
  };

  closeBtn.addEventListener('click', closeModal);
  cancelBtn.addEventListener('click', closeModal);
  headerActionBtn?.addEventListener('click', openModal);

  const setUploadingState = (busy: boolean, message = '') => {
    isUploading = busy;
    submitBtn.disabled = busy;
    cancelBtn.disabled = busy;
    closeBtn.disabled = busy;
    firstInput.readOnly = busy;
    lastInput.readOnly = busy;
    pinInput.readOnly = busy;
    messageInput.readOnly = busy;
    if (message) {
      statusEl.textContent = message;
      statusEl.hidden = false;
    } else {
      statusEl.hidden = true;
    }
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isUploading) return;
    errorEl.hidden = true;

    const first = firstInput.value.trim();
    const last = lastInput.value.trim();
    firstInput.value = first;
    lastInput.value = last;

    if (!form.checkValidity()) {
      const firstInvalid = form.querySelector<HTMLElement>(':invalid');
      firstInvalid?.focus();
      return;
    }

    if (selected.length === 0) {
      errorEl.textContent = 'Elige al menos una foto o video antes de subir.';
      errorEl.hidden = false;
      dropzone.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      return;
    }

    writeStored(STORAGE_FIRST_NAME, first);
    writeStored(STORAGE_LAST_NAME, last);

    const hasVideos = selected.some((s) => s.kind === 'video');
    const allVideos = selected.every((s) => s.kind === 'video');
    setUploadingState(
      true,
      hasVideos
        ? selected.length === 1
          ? 'Subiendo tu video... puede tardar unos segundos.'
          : `Subiendo ${selected.length} recuerdos... puede tardar unos segundos.`
        : selected.length === 1
          ? 'Optimizando y subiendo tu foto...'
          : `Optimizando y subiendo ${selected.length} fotos...`,
    );

    try {
      const preparedFiles = await Promise.all(
        selected.map((s) => (s.kind === 'video' ? Promise.resolve(s.file) : prepareImageFile(s.file))),
      );
      const fd = new FormData();
      fd.set('firstName', first);
      fd.set('lastName', last);
      const cleanMsg = messageInput.value.trim();
      if (cleanMsg) {
        fd.set('message', cleanMsg);
      }
      if (!unlocked) {
        fd.set('pin', pinInput.value.trim());
      }
      fd.set(
        'crops',
        JSON.stringify(selected.map((s) => normalizeCrop(s.crop))),
      );
      for (const file of preparedFiles) {
        fd.append('photos', file, file.name);
      }

      const res = await fetch(apiUrl, {
        method: 'POST',
        body: fd,
        credentials: 'same-origin',
      });

      const data = (await res.json().catch(() => ({}))) as PhotosApiResponse;
      if (!res.ok) {
        if (res.status === 401) {
          unlocked = false;
          syncPinUi();
          pinInput.focus();
          pinInput.select();
        }
        errorEl.textContent = data.error || 'No se pudieron subir los archivos. Intenta de nuevo.';
        errorEl.hidden = false;
        setUploadingState(false);
        return;
      }

      unlocked = Boolean(data.unlocked ?? true);
      if (Array.isArray(data.photos)) {
        photos = data.photos;
      }
      const addedCount = Array.isArray(data.added) ? data.added.length : preparedFiles.length;
      messageInput.value = '';
      syncMessageCount();
      clearSelectedFiles();
      setUploadingState(false);
      syncPinUi();
      dialog.close();
      renderStage();

      showBanner(
        addedCount === 1
          ? allVideos
            ? 'Video agregado al álbum de Bettsy.'
            : 'Foto agregada al álbum de Bettsy.'
          : `Se agregaron ${addedCount} recuerdos al álbum de Bettsy.`,
      );
    } catch {
      errorEl.textContent = 'Error de conexión al subir los archivos. Revisa tu señal e intenta de nuevo.';
      errorEl.hidden = false;
      setUploadingState(false);
    }
  });

  // Render empty state or compact accessible scroll-snap carousel with gentle auto-advance
  const renderStage = () => {
    if (cleanupCarousel) {
      cleanupCarousel();
      cleanupCarousel = null;
    }

    if (countEl) {
      countEl.innerHTML =
        photos.length === 0
          ? 'Sube tus recuerdos con Bettsy y déjale un bonito mensaje.'
          : 'Sube tus recuerdos con Bettsy y déjale un bonito mensaje.<span class="photos-gesture-hint">Toca una tarjeta para voltearla · Mantén presionada para ampliar.</span>';
    }

    if (headerActionBtn) {
      headerActionBtn.hidden = photos.length === 0 || !uploadEnabled;
    }

    stageEl.innerHTML = '';

    if (photos.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'photos-empty';
      empty.innerHTML = `
        <div class="photos-empty-icon" aria-hidden="true">
          <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.35">
            <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
            <circle cx="12" cy="13" r="4" />
          </svg>
        </div>
        <h3 class="photos-empty-title">El álbum espera su primera foto</h3>
        <p class="photos-empty-text">
          Cuando quieras, sube fotos o videos con Bettsy usando tu nombre, apellido y el PIN de la invitación.
        </p>
      `;
      if (uploadEnabled) {
        const cta = document.createElement('button');
        cta.type = 'button';
        cta.className = 'bx-pill-btn bx-pill-btn-solid';
        cta.dataset.photosOpenEmpty = '';
        cta.innerHTML = `
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
          <span>Subir fotos o videos</span>
        `;
        cta.addEventListener('click', openModal);
        empty.appendChild(cta);
      }
      stageEl.appendChild(empty);
      return;
    }

    // Native scroll-snap carousel following modern-web-guidance/carousel
    const carousel = document.createElement('div');
    carousel.className = 'photos-carousel';
    carousel.setAttribute('role', 'region');
    carousel.setAttribute('aria-roledescription', 'carousel');
    carousel.setAttribute('aria-label', 'Carrusel de fotos con Bettsy');

    const total = photos.length;

    const controls = document.createElement('div');
    controls.className = 'photos-controls';
    controls.hidden = total <= 1;

    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'photos-arrow';
    prevBtn.dataset.direction = 'previous';
    prevBtn.setAttribute('aria-label', 'Foto anterior');
    prevBtn.innerHTML =
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>';

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'photos-arrow';
    nextBtn.dataset.direction = 'next';
    nextBtn.setAttribute('aria-label', 'Siguiente foto');
    nextBtn.innerHTML =
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M9 18l6-6-6-6"/></svg>';

    controls.append(prevBtn, nextBtn);

    const track = document.createElement('div');
    track.className = 'photos-track';
    if (total <= 3) {
      track.classList.add('is-few');
    }
    track.tabIndex = 0;
    track.setAttribute('role', 'group');
    track.setAttribute('aria-label', 'Fotografías con Bettsy');

    const slides: HTMLElement[] = [];
    const flipCards: HTMLElement[] = [];

    photos.forEach((photo, index) => {
      const slide = document.createElement('article');
      slide.className = 'photos-slide';
      slide.setAttribute('role', 'group');
      slide.setAttribute('aria-roledescription', 'slide');
      slide.setAttribute('aria-label', `${index + 1} de ${total}`);
      slide.dataset.markerName = `Ir a la foto ${index + 1} de ${total}`;

      const fullName = `${photo.firstName} ${photo.lastName}`.trim();
      const dateStr = formatPhotoDate(photo.uploadedAt);
      const cleanMessage = photo.message?.trim() ?? '';
      const hasMessage = cleanMessage.length > 0;

      const isVid = isVideoItem(photo);

      const scene = document.createElement('div');
      scene.className = 'photo-flip-scene';

      const card = document.createElement('div');
      card.className = 'photo-flip-card';
      card.dataset.flipCard = '';
      card.dataset.photoId = photo.id;
      if (isVid) {
        card.dataset.mediaType = 'video';
      }

      // Front face: tap -> flip 3D; hold >=420ms -> open enlarged lightbox (for videos, center play button opens video immediately)
      const front: HTMLElement = isVid
        ? document.createElement('div')
        : document.createElement('button');
      if (front instanceof HTMLButtonElement) {
        front.type = 'button';
      } else {
        front.setAttribute('role', 'button');
        front.tabIndex = 0;
      }
      front.className = `photo-flip-face photo-flip-front${isVid ? ' is-video-card' : ''}`;
      front.dataset.flipFront = '';
      front.setAttribute('aria-expanded', 'false');
      front.setAttribute(
        'aria-label',
        isVid
          ? `Voltear tarjeta de video de ${fullName}, o toca reproducir para ver el video`
          : hasMessage
            ? `Voltear tarjeta de ${fullName} para leer las palabras, o mantén presionado para ampliar la foto`
            : `Voltear tarjeta de ${fullName}, o mantén presionado para ampliar la foto`,
      );

      const frame = document.createElement('span');
      frame.className = 'photos-card-frame';

      const openFullMedia = (deferLightDismiss = true) => {
        if (isVid) {
          lightbox?.openVideo({
            src: photo.url,
            title: fullName,
            message: photo.message,
            caption: dateStr ? `Video compartido por ${fullName} · ${dateStr}` : `Video compartido por ${fullName}`,
            deferLightDismiss,
          });
          return;
        }
        const crop = normalizeCrop(photo);
        lightbox?.openImage({
          src: photo.url,
          alt: `Foto con Bettsy compartida por ${fullName}`,
          title: fullName,
          message: photo.message,
          caption: dateStr ? `Compartida por ${fullName} · ${dateStr}` : `Compartida por ${fullName}`,
          width: photo.width,
          height: photo.height,
          crop: hasCustomCrop(crop) ? crop : undefined,
          deferLightDismiss,
        });
      };

      if (isVid) {
        const vid = document.createElement('video');
        vid.src = `${photo.url}#t=0.1`;
        vid.muted = true;
        vid.playsInline = true;
        vid.preload = 'metadata';
        vid.className = 'photos-card-video';
        frame.appendChild(vid);

        const vidTag = document.createElement('span');
        vidTag.className = 'photos-card-video-tag';
        vidTag.textContent = 'Video';
        frame.appendChild(vidTag);

        const playBtn = document.createElement('button');
        playBtn.type = 'button';
        playBtn.className = 'photos-card-play-btn';
        playBtn.dataset.videoPlay = photo.id;
        playBtn.setAttribute('aria-label', `Reproducir video de ${fullName}`);
        playBtn.innerHTML =
          '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>';
        playBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
        playBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          openFullMedia(false);
        });
        frame.appendChild(playBtn);
      } else {
        const img = document.createElement('img');
        img.src = photo.url;
        img.alt = `Foto con Bettsy compartida por ${fullName}`;
        img.className = 'photos-card-img';
        img.draggable = false;
        img.loading = index < 4 ? 'eager' : 'lazy';
        img.decoding = 'async';
        if (photo.width) img.width = photo.width;
        if (photo.height) img.height = photo.height;
        applyCropVars(img, normalizeCrop(photo));
        frame.appendChild(img);
      }

      const badge = document.createElement('span');
      badge.className = 'photos-card-note-pill';
      badge.setAttribute('aria-hidden', 'true');
      badge.innerHTML = hasMessage
        ? '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg><span>Palabras</span>'
        : '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg><span>Voltear</span>';
      frame.appendChild(badge);

      const meta = document.createElement('span');
      meta.className = 'photos-card-meta';
      const author = document.createElement('strong');
      author.className = 'photos-card-author';
      author.textContent = fullName;
      meta.appendChild(author);

      if (dateStr) {
        const timeEl = document.createElement('span');
        timeEl.className = 'photos-card-date';
        timeEl.textContent = dateStr;
        meta.appendChild(timeEl);
      }

      front.append(frame, meta);

      // Back face: editorial dedication card + optional owner Edit (1x) / Delete controls
      const back = document.createElement('div');
      back.className = 'photo-flip-face photo-flip-back';
      back.dataset.flipBack = '';

      const backTop = document.createElement('div');
      backTop.className = 'flip-back-top';
      backTop.innerHTML =
        '<span>Para Bettsy</span><svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0l2.1 5.9L16 8l-5.9 2.1L8 16l-2.1-5.9L0 8l5.9-2.1z"/></svg>';

      const backBody = document.createElement('div');
      backBody.className = 'flip-back-body';
      if (hasMessage) {
        const quote = document.createElement('p');
        quote.className = 'flip-back-quote';
        quote.dataset.flipMessage = '';
        quote.textContent = `“${cleanMessage}”`;
        backBody.appendChild(quote);
      } else {
        const emptyMsg = document.createElement('p');
        emptyMsg.className = 'flip-back-empty';
        emptyMsg.dataset.flipMessage = '';
        emptyMsg.textContent = `Recuerdo compartido por ${fullName}.`;
        backBody.appendChild(emptyMsg);
      }

      const backFoot = document.createElement('div');
      backFoot.className = 'flip-back-foot';
      const backAuthor = document.createElement('span');
      backAuthor.className = 'flip-back-author';
      backAuthor.textContent = `— ${fullName}`;
      backFoot.appendChild(backAuthor);
      if (dateStr) {
        const backDate = document.createElement('span');
        backDate.className = 'flip-back-date';
        backDate.textContent = photo.edited ? `${dateStr} · editada` : dateStr;
        backFoot.appendChild(backDate);
      }

      if (photo.canEdit || photo.canDelete) {
        const actionsRow = document.createElement('div');
        actionsRow.className = 'flip-back-actions';

        if (photo.canEdit) {
          const left = photo.editsLeft ?? 1;
          const editBtn = document.createElement('button');
          editBtn.type = 'button';
          editBtn.className = 'flip-action-btn';
          editBtn.dataset.photoEdit = photo.id;
          editBtn.innerHTML = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg><span>Editar (${left})</span>`;
          editBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            openEditModal(photo);
          });
          actionsRow.appendChild(editBtn);
        }

        if (photo.canDelete) {
          const delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'flip-action-btn flip-action-danger';
          delBtn.dataset.photoDelete = photo.id;
          delBtn.innerHTML =
            '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg><span>Eliminar</span>';
          delBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            openDeleteModal(photo);
          });
          actionsRow.appendChild(delBtn);
        }
        backFoot.appendChild(actionsRow);
      }

      const returnBtn = document.createElement('button');
      returnBtn.type = 'button';
      returnBtn.className = 'flip-back-return';
      returnBtn.dataset.flipReturn = '';
      returnBtn.textContent = isVid ? 'Volver al video' : 'Volver a la foto';
      backFoot.appendChild(returnBtn);

      back.append(backTop, backBody, backFoot);

      card.append(front, back);
      scene.appendChild(card);
      slide.appendChild(scene);
      track.appendChild(slide);
      slides.push(slide);
      flipCards.push(card);

      // Press-and-hold on front opens full lightbox media; short tap flips 3D card
      let holdTimer: number | null = null;
      let startX = 0;
      let startY = 0;
      let longPressFired = false;

      const cancelHold = () => {
        if (holdTimer !== null) {
          window.clearTimeout(holdTimer);
          holdTimer = null;
        }
        front.classList.remove('is-holding');
      };

      front.addEventListener('contextmenu', (e) => {
        e.preventDefault();
      });

      front.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        if (card.classList.contains('is-flipped')) return;
        if ((e.target as HTMLElement | null)?.closest('[data-video-play]')) return;
        longPressFired = false;
        startX = e.clientX;
        startY = e.clientY;
        cancelHold();
        front.classList.add('is-holding');
        holdTimer = window.setTimeout(() => {
          holdTimer = null;
          longPressFired = true;
          front.classList.remove('is-holding');
          if (typeof navigator.vibrate === 'function') {
            navigator.vibrate(14);
          }
          openFullMedia(true);
        }, LONG_PRESS_MS);
      });

      front.addEventListener('pointermove', (e) => {
        if (holdTimer === null) return;
        if (Math.hypot(e.clientX - startX, e.clientY - startY) > LONG_PRESS_MOVE_PX) {
          cancelHold();
        }
      });

      front.addEventListener('pointerup', cancelHold);
      front.addEventListener('pointercancel', cancelHold);
      front.addEventListener('pointerleave', cancelHold);

      const setFlipped = (nextState: boolean) => {
        card.classList.toggle('is-flipped', nextState);
        front.setAttribute('aria-expanded', nextState ? 'true' : 'false');
        if (nextState) {
          stopAutoplay();
        } else if (!anyCardFlipped()) {
          startAutoplay();
        }
      };

      front.addEventListener('click', (e) => {
        if ((e.target as HTMLElement | null)?.closest('[data-video-play]')) return;
        if (longPressFired) {
          e.preventDefault();
          longPressFired = false;
          return;
        }
        setFlipped(true);
      });
      if (isVid) {
        front.addEventListener('keydown', (e) => {
          if (e.target !== front) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setFlipped(true);
          }
        });
      }

      back.addEventListener('click', (e) => {
        const target = e.target as HTMLElement | null;
        if (target?.closest('[data-photo-edit], [data-photo-delete]')) return;
        setFlipped(false);
      });
    });

    const liveStatus = document.createElement('p');
    liveStatus.className = 'sr-only';
    liveStatus.setAttribute('role', 'status');
    liveStatus.setAttribute('aria-live', 'polite');

    const footerBar = document.createElement('div');
    footerBar.className = 'photos-footer-bar';
    footerBar.hidden = total <= 1;

    const markersNav = document.createElement('nav');
    markersNav.className = 'photos-markers';
    markersNav.setAttribute('aria-label', 'Elegir fotografía');

    const markers: HTMLButtonElement[] = slides.map((slide, idx) => {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'photos-marker';
      dot.setAttribute('aria-label', slide.dataset.markerName || `Ir a la foto ${idx + 1}`);
      if (idx === 0) dot.setAttribute('aria-current', 'true');
      dot.addEventListener('click', () => {
        scrollToSlide(idx);
      });
      markersNav.appendChild(dot);
      return dot;
    });

    const autoplayBtn = document.createElement('button');
    autoplayBtn.type = 'button';
    autoplayBtn.className = 'photos-autoplay-btn';
    autoplayBtn.dataset.carouselAutoplay = '';

    footerBar.append(markersNav, autoplayBtn);
    carousel.append(controls, track, liveStatus, footerBar);
    stageEl.appendChild(carousel);

    // Carousel behavior: measured track.scrollBy, live rAF markers, settled-scroll status & gentle autoplay
    const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let activeMarkerIndex = 0;
    let settledIndex = 0;
    let pendingTarget: number | null = null;
    let rafId: number | null = null;
    let fallbackTimer: number | null = null;
    let autoplayTimer: number | null = null;
    let userPaused = false;
    let interactionPaused = false;

    const anyCardFlipped = () =>
      flipCards.some(
        (c) => c.classList.contains('is-flipped') || Boolean(c.querySelector('.is-holding')),
      );

    const slideCenterDelta = (slide: HTMLElement): number => {
      const trackRect = track.getBoundingClientRect();
      const slideRect = slide.getBoundingClientRect();
      const trackCenter = trackRect.left + trackRect.width / 2;
      const slideCenter = slideRect.left + slideRect.width / 2;
      return slideCenter - trackCenter;
    };

    const nearestIndex = (): number => {
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < slides.length; i++) {
        const dist = Math.abs(slideCenterDelta(slides[i]));
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = i;
        }
      }
      return bestIdx;
    };

    const setActiveMarker = (idx: number) => {
      if (idx === activeMarkerIndex && markers[idx]?.getAttribute('aria-current') === 'true') {
        return;
      }
      activeMarkerIndex = idx;
      markers.forEach((btn, i) => {
        if (i === idx) btn.setAttribute('aria-current', 'true');
        else btn.removeAttribute('aria-current');
      });
    };

    const scrollToSlide = (targetIdx: number) => {
      const wrapped = ((targetIdx % total) + total) % total;
      pendingTarget = wrapped;
      setActiveMarker(wrapped);
      const delta = slideCenterDelta(slides[wrapped]);
      track.scrollBy({
        left: delta,
        behavior: reducedMotion() ? 'auto' : 'smooth',
      });
    };

    const onSettled = (announce: boolean) => {
      const idx = nearestIndex();
      pendingTarget = null;
      setActiveMarker(idx);
      if (announce && idx !== settledIndex) {
        liveStatus.textContent = `Foto ${idx + 1} de ${total}`;
      }
      settledIndex = idx;
    };

    prevBtn.addEventListener('click', () => {
      const baseIdx = pendingTarget !== null ? pendingTarget : nearestIndex();
      scrollToSlide(baseIdx - 1);
    });

    nextBtn.addEventListener('click', () => {
      const baseIdx = pendingTarget !== null ? pendingTarget : nearestIndex();
      scrollToSlide(baseIdx + 1);
    });

    const supportsScrollEnd = 'onscrollend' in window;
    track.addEventListener(
      'scroll',
      () => {
        if (pendingTarget === null && rafId === null) {
          rafId = window.requestAnimationFrame(() => {
            rafId = null;
            setActiveMarker(nearestIndex());
          });
        }
        if (!supportsScrollEnd) {
          if (fallbackTimer !== null) window.clearTimeout(fallbackTimer);
          fallbackTimer = window.setTimeout(() => onSettled(true), 140);
        }
      },
      { passive: true },
    );

    if (supportsScrollEnd) {
      track.addEventListener('scrollend', () => onSettled(true));
    }

    const syncAutoplayButton = () => {
      autoplayBtn.setAttribute('aria-pressed', userPaused ? 'true' : 'false');
      autoplayBtn.setAttribute(
        'aria-label',
        userPaused ? 'Reanudar movimiento automático' : 'Pausar movimiento automático',
      );
      autoplayBtn.title = userPaused ? 'Reanudar carrusel' : 'Pausar carrusel';
      autoplayBtn.innerHTML = userPaused
        ? '<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>'
        : '<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14"/><rect x="14" y="5" width="4" height="14"/></svg>';
    };

    const stopAutoplay = () => {
      if (autoplayTimer !== null) {
        window.clearInterval(autoplayTimer);
        autoplayTimer = null;
      }
    };

    const startAutoplay = () => {
      stopAutoplay();
      if (total < 2 || userPaused || interactionPaused || anyCardFlipped() || document.hidden) return;
      autoplayTimer = window.setInterval(() => {
        if (document.hidden || anyCardFlipped() || document.querySelector('dialog[open]')) return;
        const baseIdx = pendingTarget !== null ? pendingTarget : nearestIndex();
        scrollToSlide(baseIdx + 1);
      }, AUTOPLAY_INTERVAL_MS);
    };

    autoplayBtn.addEventListener('click', () => {
      userPaused = !userPaused;
      syncAutoplayButton();
      if (userPaused) stopAutoplay();
      else startAutoplay();
    });

    const onPauseEnter = () => {
      interactionPaused = true;
      stopAutoplay();
    };
    const onPauseLeave = () => {
      interactionPaused = false;
      startAutoplay();
    };
    const onVisibility = () => {
      if (document.hidden) stopAutoplay();
      else startAutoplay();
    };

    carousel.addEventListener('pointerdown', onPauseEnter);
    carousel.addEventListener('pointerenter', onPauseEnter);
    carousel.addEventListener('pointerleave', onPauseLeave);
    carousel.addEventListener('focusin', onPauseEnter);
    carousel.addEventListener('focusout', (e) => {
      if (!carousel.contains(e.relatedTarget as Node | null)) {
        onPauseLeave();
      }
    });
    document.addEventListener('visibilitychange', onVisibility);

    cleanupCarousel = () => {
      stopAutoplay();
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (fallbackTimer !== null) window.clearTimeout(fallbackTimer);
      document.removeEventListener('visibilitychange', onVisibility);
    };

    setActiveMarker(0);
    syncAutoplayButton();
    startAutoplay();
  };

  // Initial empty render immediately (zero layout jump) and hydrate from /api/photos
  renderStage();

  void (async () => {
    try {
      const res = await fetch(apiUrl, { credentials: 'same-origin', cache: 'no-store' });
      if (!res.ok) {
        uploadEnabled = false;
        renderStage();
        return;
      }
      const data = (await res.json()) as PhotosApiResponse;
      uploadEnabled = data.uploadEnabled !== false;
      unlocked = Boolean(data.unlocked);
      photos = Array.isArray(data.photos) ? data.photos : [];
      syncPinUi();
      renderStage();
    } catch {
      // Offline or static preview without Go API: keep clean empty album UI
      uploadEnabled = false;
      renderStage();
    }
  })();
}
