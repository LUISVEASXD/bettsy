import '@fontsource/hanken-grotesk/400.css';
import '@fontsource/hanken-grotesk/500.css';
import '@fontsource/hanken-grotesk/600.css';
import '@fontsource/instrument-serif/400.css';

import '../shared/base.css';
import './review.css';

type PageKey = 'v1' | 'v2' | 'v3' | 'board';
type Category = 'bien' | 'cambiar' | 'quitar' | 'idea';

interface Annotation {
  id: string;
  page: PageKey;
  category: Category;
  author: string;
  text: string;
  xPct: number;
  yRatio: number;
  boardX: number;
  boardY: number;
  resolved: boolean;
  createdAt: string;
}

const CAT_LABELS: Record<Category, string> = {
  bien: 'Bien',
  cambiar: 'Cambiar',
  quitar: 'Quitar',
  idea: 'Idea',
};

const PAGE_LABELS: Record<PageKey, string> = {
  v1: 'V1 Noir',
  v2: 'V2 Bordeaux',
  v3: 'V3 Revista',
  board: 'Pizarra',
};

const LOCAL_STORAGE_KEY = 'bettsy_review_annotations_fallback_v1';
const AUTHOR_STORAGE_KEY = 'bettsy_review_author_v1';

const base = import.meta.env.BASE_URL.endsWith('/')
  ? import.meta.env.BASE_URL
  : `${import.meta.env.BASE_URL}/`;

let usingLocalFallback = false;

function readLocalItems(): Annotation[] {
  try {
    const raw = window.localStorage.getItem(LOCAL_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Annotation[]) : [];
  } catch {
    return [];
  }
}

function writeLocalItems(items: Annotation[]): void {
  try {
    window.localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // ignore storage quota errors
  }
}

function defaultBoardCoords(cat: Category, index: number): { boardX: number; boardY: number } {
  const colMap: Record<Category, number> = { bien: 0, cambiar: 1, quitar: 2, idea: 3 };
  return {
    boardX: 24 + colMap[cat] * 300 + (index % 2) * 8,
    boardY: 74 + (index % 5) * 210,
  };
}

async function fetchAnnotations(): Promise<Annotation[]> {
  try {
    const res = await fetch('/api/annotations', { headers: { Accept: 'application/json' } });
    const ct = res.headers.get('content-type') ?? '';
    if (!res.ok || !ct.includes('application/json')) {
      throw new Error('non-json');
    }
    const data = (await res.json()) as { items?: Annotation[] };
    usingLocalFallback = false;
    return Array.isArray(data.items) ? data.items : [];
  } catch {
    usingLocalFallback = true;
    return readLocalItems();
  }
}

async function createAnnotation(payload: {
  page: PageKey;
  category: Category;
  author: string;
  text: string;
  xPct?: number;
  yRatio?: number;
}): Promise<Annotation> {
  if (!usingLocalFallback) {
    try {
      const res = await fetch('/api/annotations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const ct = res.headers.get('content-type') ?? '';
      if (res.ok && ct.includes('application/json')) {
        return (await res.json()) as Annotation;
      }
    } catch {
      usingLocalFallback = true;
    }
  }

  const list = readLocalItems();
  const coords = defaultBoardCoords(payload.category, list.length);
  const item: Annotation = {
    id: `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    page: payload.page,
    category: payload.category,
    author: payload.author || 'Invitado',
    text: payload.text,
    xPct: payload.xPct ?? 50,
    yRatio: payload.yRatio ?? 0.2,
    boardX: coords.boardX,
    boardY: coords.boardY,
    resolved: false,
    createdAt: new Date().toISOString(),
  };
  list.push(item);
  writeLocalItems(list);
  return item;
}

async function patchAnnotation(
  id: string,
  patch: Partial<Pick<Annotation, 'text' | 'category' | 'resolved' | 'boardX' | 'boardY'>>,
): Promise<Annotation | null> {
  if (!usingLocalFallback) {
    try {
      const res = await fetch(`/api/annotations/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (res.ok) {
        return (await res.json()) as Annotation;
      }
    } catch {
      usingLocalFallback = true;
    }
  }

  const list = readLocalItems();
  const found = list.find((a) => a.id === id);
  if (!found) return null;
  Object.assign(found, patch);
  writeLocalItems(list);
  return found;
}

async function deleteAnnotation(id: string): Promise<void> {
  if (!usingLocalFallback) {
    try {
      const res = await fetch(`/api/annotations/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (res.ok || res.status === 404) return;
    } catch {
      usingLocalFallback = true;
    }
  }

  const next = readLocalItems().filter((a) => a.id !== id);
  writeLocalItems(next);
}

function escapeHtml(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

// State
let annotations: Annotation[] = [];
let activeView: PageKey = 'v1';
let activeFilter: 'all' | Category = 'all';
let draftCategory: Category = 'cambiar';
let draftPin: { xPct: number; yRatio: number } | null = null;
let highlightedId: string | null = null;

// DOM refs
const viewTabs = document.querySelectorAll<HTMLButtonElement>('[data-view-target]');
const totalBadge = document.querySelector<HTMLElement>('[data-total-count]')!;
const pageControls = document.querySelector<HTMLElement>('[data-page-controls]')!;
const workspacePage = document.querySelector<HTMLElement>('[data-workspace-page]')!;
const workspaceBoard = document.querySelector<HTMLElement>('[data-workspace-board]')!;
const frameShell = document.querySelector<HTMLElement>('[data-frame-shell]')!;
const iframe = document.querySelector<HTMLIFrameElement>('[data-preview-iframe]')!;
const pinLayer = document.querySelector<HTMLElement>('[data-pin-layer]')!;
const dropOverlay = document.querySelector<HTMLElement>('[data-drop-overlay]')!;
const composer = document.querySelector<HTMLFormElement>('[data-pin-composer]')!;
const composerText = document.querySelector<HTMLTextAreaElement>('[data-composer-text]')!;
const composerCatBtns = composer.querySelectorAll<HTMLButtonElement>('[data-cat]');
const notesList = document.querySelector<HTMLElement>('[data-notes-list]')!;
const sidebarTitle = document.querySelector<HTMLElement>('[data-sidebar-title]')!;
const syncStatus = document.querySelector<HTMLElement>('[data-sync-status]')!;
const authorInput = document.querySelector<HTMLInputElement>('[data-author-input]')!;
const stickyLayer = document.querySelector<HTMLElement>('[data-sticky-layer]')!;
const miroCanvas = document.querySelector<HTMLElement>('[data-miro-canvas]')!;
const boardForm = document.querySelector<HTMLFormElement>('[data-board-form]')!;
const boardCat = document.querySelector<HTMLSelectElement>('[data-board-cat]')!;
const boardText = document.querySelector<HTMLInputElement>('[data-board-text]')!;
const announcer = document.querySelector<HTMLElement>('[data-live-announcer]')!;

const savedAuthor = window.localStorage.getItem(AUTHOR_STORAGE_KEY);
if (savedAuthor) {
  authorInput.value = savedAuthor;
}
authorInput.addEventListener('input', () => {
  window.localStorage.setItem(AUTHOR_STORAGE_KEY, authorInput.value.trim() || 'Bettsy');
});

function announce(msg: string): void {
  announcer.textContent = '';
  window.requestAnimationFrame(() => {
    announcer.textContent = msg;
  });
}

function getIframeScrollMetrics(): { scrollY: number; scrollHeight: number } {
  try {
    const win = iframe.contentWindow;
    const doc = iframe.contentDocument;
    if (win && doc) {
      return {
        scrollY: win.scrollY,
        scrollHeight: Math.max(doc.documentElement.scrollHeight, doc.body?.scrollHeight ?? 1, 1),
      };
    }
  } catch {
    // cross-origin fallback
  }
  return { scrollY: 0, scrollHeight: Math.max(frameShell.clientHeight, 1) };
}

function renderPins(): void {
  if (activeView === 'board') return;
  const pageItems = annotations.filter((a) => a.page === activeView);
  const { scrollY, scrollHeight } = getIframeScrollMetrics();
  const viewH = frameShell.clientHeight;

  pinLayer.innerHTML = '';
  pageItems.forEach((item, idx) => {
    const docY = item.yRatio * scrollHeight;
    const screenY = docY - scrollY;
    if (screenY < -28 || screenY > viewH + 28) return;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `rv-pin${item.resolved ? ' is-resolved' : ''}${highlightedId === item.id ? ' is-highlighted' : ''}`;
    btn.dataset.cat = item.category;
    btn.style.left = `${item.xPct}%`;
    btn.style.top = `${screenY}px`;
    btn.textContent = String(idx + 1);
    btn.title = `${item.author}: ${item.text}`;
    btn.setAttribute('aria-label', `Nota ${idx + 1} (${CAT_LABELS[item.category]}): ${item.text}`);
    btn.addEventListener('click', () => {
      highlightedId = item.id;
      renderPins();
      const card = notesList.querySelector<HTMLElement>(`[data-note-id="${CSS.escape(item.id)}"]`);
      card?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    pinLayer.appendChild(btn);
  });
}

function scrollIframeTo(item: Annotation): void {
  try {
    const win = iframe.contentWindow;
    const { scrollHeight } = getIframeScrollMetrics();
    if (win) {
      const targetY = Math.max(0, item.yRatio * scrollHeight - frameShell.clientHeight * 0.35);
      win.scrollTo({ top: targetY, behavior: 'smooth' });
      highlightedId = item.id;
      window.setTimeout(renderPins, 250);
    }
  } catch {
    // ignore
  }
}

function renderSidebar(): void {
  totalBadge.textContent = String(annotations.length);
  syncStatus.textContent = usingLocalFallback
    ? 'Guardado local en este navegador'
    : 'Guardado en vivo en el servidor';

  if (activeView === 'board') return;
  sidebarTitle.textContent = `Notas en ${PAGE_LABELS[activeView]}`;

  const pageNotes = annotations.filter((a) => a.page === activeView);
  const visible =
    activeFilter === 'all' ? pageNotes : pageNotes.filter((a) => a.category === activeFilter);

  if (visible.length === 0) {
    notesList.innerHTML = `<p class="rv-empty">Todavía no hay notas aquí. Activa <strong>Poner nota</strong> y haz clic sobre la página.</p>`;
    return;
  }

  notesList.innerHTML = visible
    .map((item) => {
      const num = pageNotes.findIndex((x) => x.id === item.id) + 1;
      return `
        <article class="rv-note-card ${item.resolved ? 'is-resolved' : ''}" data-note-id="${escapeHtml(item.id)}">
          <div class="rv-note-top">
            <span class="rv-note-tag" data-cat="${item.category}">#${num} · ${CAT_LABELS[item.category]}</span>
            <span class="rv-note-author">${escapeHtml(item.author)}</span>
          </div>
          <p class="rv-note-text">${escapeHtml(item.text)}</p>
          <div class="rv-note-actions">
            <button type="button" class="rv-mini-btn" data-toggle-resolve="${escapeHtml(item.id)}">
              ${item.resolved ? 'Reabrir' : 'Resuelto'}
            </button>
            <button type="button" class="rv-mini-btn" data-delete-note="${escapeHtml(item.id)}">
              Borrar
            </button>
          </div>
        </article>
      `;
    })
    .join('');

  notesList.querySelectorAll<HTMLElement>('.rv-note-card').forEach((card) => {
    const id = card.dataset.noteId!;
    card.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('button')) return;
      const item = annotations.find((a) => a.id === id);
      if (item) scrollIframeTo(item);
    });
  });

  notesList.querySelectorAll<HTMLButtonElement>('[data-toggle-resolve]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.toggleResolve!;
      const item = annotations.find((a) => a.id === id);
      if (!item) return;
      const updated = await patchAnnotation(id, { resolved: !item.resolved });
      if (updated) {
        Object.assign(item, updated);
        renderAll();
      }
    });
  });

  notesList.querySelectorAll<HTMLButtonElement>('[data-delete-note]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.deleteNote!;
      await deleteAnnotation(id);
      annotations = annotations.filter((a) => a.id !== id);
      renderAll();
    });
  });
}

function attachStickyDrag(card: HTMLElement, handle: HTMLButtonElement, item: Annotation): void {
  let offsetX = 0;
  let offsetY = 0;

  const clampPos = (left: number, top: number) => {
    const maxL = Math.max(0, miroCanvas.clientWidth - card.offsetWidth - 12);
    const maxT = Math.max(0, miroCanvas.clientHeight - card.offsetHeight - 12);
    return {
      x: Math.round(Math.max(12, Math.min(left, maxL))),
      y: Math.round(Math.max(58, Math.min(top, maxT))),
    };
  };

  const applyPos = (x: number, y: number) => {
    card.style.left = `${x}px`;
    card.style.top = `${y}px`;
    item.boardX = x;
    item.boardY = y;
  };

  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const canvasRect = miroCanvas.getBoundingClientRect();
    offsetX = e.clientX - canvasRect.left - item.boardX;
    offsetY = e.clientY - canvasRect.top - item.boardY;
    handle.setPointerCapture(e.pointerId);
    handle.classList.add('is-dragging');
  });

  handle.addEventListener('pointermove', (e) => {
    if (!handle.hasPointerCapture(e.pointerId)) return;
    const canvasRect = miroCanvas.getBoundingClientRect();
    const pos = clampPos(e.clientX - canvasRect.left - offsetX, e.clientY - canvasRect.top - offsetY);
    applyPos(pos.x, pos.y);
  });

  handle.addEventListener('lostpointercapture', async () => {
    handle.classList.remove('is-dragging');
    await patchAnnotation(item.id, { boardX: item.boardX, boardY: item.boardY });
    announce(`Nota de ${item.author} movida en el tablero.`);
  });

  handle.addEventListener('keydown', async (e) => {
    const step = 18;
    let dx = 0;
    let dy = 0;
    if (e.key === 'ArrowLeft') dx = -step;
    else if (e.key === 'ArrowRight') dx = step;
    else if (e.key === 'ArrowUp') dy = -step;
    else if (e.key === 'ArrowDown') dy = step;
    else return;

    e.preventDefault();
    const pos = clampPos(item.boardX + dx, item.boardY + dy);
    applyPos(pos.x, pos.y);
    await patchAnnotation(item.id, { boardX: item.boardX, boardY: item.boardY });
    announce(`Nota movida.`);
  });
}

function renderBoard(): void {
  stickyLayer.innerHTML = '';

  annotations.forEach((item) => {
    const card = document.createElement('article');
    card.className = `rv-sticky${item.resolved ? ' is-resolved' : ''}`;
    card.dataset.cat = item.category;
    card.dataset.stickyId = item.id;
    card.style.left = `${item.boardX}px`;
    card.style.top = `${item.boardY}px`;

    card.innerHTML = `
      <button type="button" class="rv-sticky-handle" aria-label="Mover nota de ${escapeHtml(item.author)}. Usa las flechas del teclado para mover.">
        <span>${PAGE_LABELS[item.page]} · ${escapeHtml(item.author)}</span>
        <span>${CAT_LABELS[item.category]}</span>
      </button>
      <div class="rv-sticky-body">
        <p class="rv-sticky-text">${escapeHtml(item.text)}</p>
        <div class="rv-sticky-move-row">
          ${(['bien', 'cambiar', 'quitar', 'idea'] as Category[])
            .filter((c) => c !== item.category)
            .map(
              (c) =>
                `<button type="button" class="rv-mini-btn" data-move-cat="${c}">→ ${CAT_LABELS[c]}</button>`,
            )
            .join('')}
        </div>
        <div class="rv-sticky-foot">
          ${
            item.page !== 'board'
              ? `<button type="button" class="rv-mini-btn" data-jump-page="${item.page}">Ver en ${PAGE_LABELS[item.page]}</button>`
              : '<span></span>'
          }
          <div class="rv-note-actions">
            <button type="button" class="rv-mini-btn" data-board-resolve>
              ${item.resolved ? 'Reabrir' : 'Resuelto'}
            </button>
            <button type="button" class="rv-mini-btn" data-board-delete>Borrar</button>
          </div>
        </div>
      </div>
    `;

    const handle = card.querySelector<HTMLButtonElement>('.rv-sticky-handle')!;
    attachStickyDrag(card, handle, item);

    card.querySelectorAll<HTMLButtonElement>('[data-move-cat]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const nextCat = btn.dataset.moveCat as Category;
        const coords = defaultBoardCoords(nextCat, annotations.indexOf(item));
        const updated = await patchAnnotation(item.id, {
          category: nextCat,
          boardX: coords.boardX,
          boardY: coords.boardY,
        });
        if (updated) {
          Object.assign(item, updated);
          renderAll();
          announce(`Nota movida a ${CAT_LABELS[nextCat]}.`);
        }
      });
    });

    card.querySelector<HTMLButtonElement>('[data-jump-page]')?.addEventListener('click', () => {
      setActiveView(item.page);
      window.setTimeout(() => scrollIframeTo(item), 500);
    });

    card.querySelector<HTMLButtonElement>('[data-board-resolve]')?.addEventListener('click', async () => {
      const updated = await patchAnnotation(item.id, { resolved: !item.resolved });
      if (updated) {
        Object.assign(item, updated);
        renderAll();
      }
    });

    card.querySelector<HTMLButtonElement>('[data-board-delete]')?.addEventListener('click', async () => {
      await deleteAnnotation(item.id);
      annotations = annotations.filter((a) => a.id !== item.id);
      renderAll();
    });

    stickyLayer.appendChild(card);
  });
}

function renderAll(): void {
  renderSidebar();
  renderPins();
  renderBoard();
}

function setTool(tool: 'browse' | 'annotate'): void {
  document.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((b) => {
    b.classList.toggle('is-active', b.dataset.tool === tool);
  });
  dropOverlay.hidden = tool !== 'annotate';
  if (tool === 'browse') {
    composer.hidden = true;
    draftPin = null;
  }
}

function setActiveView(view: PageKey): void {
  activeView = view;
  viewTabs.forEach((t) => {
    const active = t.dataset.viewTarget === view;
    t.classList.toggle('is-active', active);
    t.setAttribute('aria-selected', String(active));
  });

  const isBoard = view === 'board';
  workspacePage.hidden = isBoard;
  pageControls.hidden = isBoard;
  workspaceBoard.hidden = !isBoard;
  composer.hidden = true;

  if (!isBoard) {
    const targetSrc = `${base}${view}/`;
    if (!iframe.src.endsWith(targetSrc)) {
      iframe.src = targetSrc;
    }
  }
  renderAll();
}

// Wire toolbar tabs
viewTabs.forEach((tab) => {
  tab.addEventListener('click', () => {
    setActiveView(tab.dataset.viewTarget as PageKey);
  });
});

document.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((btn) => {
  btn.addEventListener('click', () => setTool(btn.dataset.tool as 'browse' | 'annotate'));
});

document.querySelectorAll<HTMLButtonElement>('[data-device]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const dev = btn.dataset.device;
    document.querySelectorAll<HTMLButtonElement>('[data-device]').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.device === dev);
    });
    frameShell.classList.toggle('is-mobile', dev === 'mobile');
    window.setTimeout(renderPins, 250);
  });
});

document.querySelectorAll<HTMLButtonElement>('[data-filter]').forEach((btn) => {
  btn.addEventListener('click', () => {
    activeFilter = btn.dataset.filter as 'all' | Category;
    document.querySelectorAll<HTMLButtonElement>('[data-filter]').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.filter === activeFilter);
    });
    renderSidebar();
  });
});

// Wire pin dropping on live page
dropOverlay.addEventListener('click', (e) => {
  const rect = frameShell.getBoundingClientRect();
  const relX = e.clientX - rect.left;
  const relY = e.clientY - rect.top;
  const xPct = Math.round((relX / rect.width) * 1000) / 10;
  const { scrollY, scrollHeight } = getIframeScrollMetrics();
  const yRatio = Math.max(0, Math.min(1, (scrollY + relY) / scrollHeight));

  draftPin = { xPct, yRatio };
  const popLeft = Math.max(12, Math.min(relX - 140, rect.width - 324));
  const popTop = Math.max(12, Math.min(relY + 12, rect.height - 245));
  composer.style.left = `${popLeft}px`;
  composer.style.top = `${popTop}px`;
  composer.hidden = false;
  composerText.value = '';
  composerText.focus();
});

document.querySelector<HTMLButtonElement>('[data-quick-add-btn]')?.addEventListener('click', () => {
  setTool('annotate');
  const { scrollY, scrollHeight } = getIframeScrollMetrics();
  draftPin = {
    xPct: 50,
    yRatio: Math.max(0, Math.min(1, (scrollY + frameShell.clientHeight * 0.3) / scrollHeight)),
  };
  composer.style.left = '24px';
  composer.style.top = '24px';
  composer.hidden = false;
  composerText.value = '';
  composerText.focus();
});

composerCatBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    draftCategory = btn.dataset.cat as Category;
    composerCatBtns.forEach((b) => b.classList.toggle('is-selected', b === btn));
  });
});

composer.querySelectorAll<HTMLButtonElement>('[data-composer-cancel]').forEach((btn) => {
  btn.addEventListener('click', () => {
    composer.hidden = true;
    draftPin = null;
  });
});

composer.addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = composerText.value.trim();
  if (!text || !draftPin || activeView === 'board') return;

  const created = await createAnnotation({
    page: activeView,
    category: draftCategory,
    author: authorInput.value.trim() || 'Bettsy',
    text,
    xPct: draftPin.xPct,
    yRatio: draftPin.yRatio,
  });
  annotations.push(created);
  composer.hidden = true;
  draftPin = null;
  highlightedId = created.id;
  setTool('browse');
  renderAll();
  announce('Anotación guardada.');
});

// Wire Miro board new sticky form
boardForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = boardText.value.trim();
  if (!text) return;
  const created = await createAnnotation({
    page: 'board',
    category: boardCat.value as Category,
    author: authorInput.value.trim() || 'Bettsy',
    text,
  });
  annotations.push(created);
  boardText.value = '';
  renderAll();
  announce('Post-it agregado al tablero.');
});

// Sync pins with iframe scroll/resize
iframe.addEventListener('load', () => {
  try {
    iframe.contentWindow?.addEventListener('scroll', renderPins, { passive: true });
    iframe.contentWindow?.addEventListener('resize', renderPins, { passive: true });
  } catch {
    // ignore
  }
  renderPins();
});

document.querySelector<HTMLButtonElement>('[data-refresh-btn]')?.addEventListener('click', async () => {
  annotations = await fetchAnnotations();
  renderAll();
});

// Initial load
(async () => {
  annotations = await fetchAnnotations();
  renderAll();
})();
