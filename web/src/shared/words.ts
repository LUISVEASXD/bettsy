export interface AnonymousWordItem {
  id: string;
  word: string;
  score?: number;
  total?: number;
  createdAt: string;
}

interface WordsApiResponse {
  enabled?: boolean;
  words?: AnonymousWordItem[];
  added?: AnonymousWordItem;
  error?: string;
}

export interface AnonymousWordsController {
  submitWord(
    word: string,
    score?: { correct: number; total: number },
  ): Promise<{ ok: boolean; error?: string }>;
}

const WORDS_AUTOPLAY_MS = 2700;

export function mountAnonymousWords(root: HTMLElement | null): AnonymousWordsController {
  const base = import.meta.env.BASE_URL.endsWith('/')
    ? import.meta.env.BASE_URL
    : `${import.meta.env.BASE_URL}/`;
  const apiUrl = `${base}api/words`;

  const stageEl = root?.querySelector<HTMLElement>('[data-words-stage]') ?? null;
  let words: AnonymousWordItem[] = [];
  let cleanupCarousel: (() => void) | null = null;

  const renderStage = () => {
    if (!stageEl) return;
    if (cleanupCarousel) {
      cleanupCarousel();
      cleanupCarousel = null;
    }

    stageEl.innerHTML = '';

    if (words.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'words-empty';
      empty.innerHTML = `
        <p class="words-empty-text">
          Aún no hay palabras aquí. Completa el quiz y describe a Bettsy en una palabra de forma completamente anónima.
        </p>
        <a class="bx-pill-btn words-empty-cta" href="#quiz">Ir al quiz</a>
      `;
      stageEl.appendChild(empty);
      return;
    }

    const total = words.length;
    const carousel = document.createElement('div');
    carousel.className = 'words-carousel';
    carousel.setAttribute('role', 'region');
    carousel.setAttribute('aria-roledescription', 'carousel');
    carousel.setAttribute('aria-label', 'Carrusel anónimo de palabras sobre Bettsy');

    const controls = document.createElement('div');
    controls.className = 'photos-controls words-controls';
    controls.hidden = total <= 1;

    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'photos-arrow';
    prevBtn.setAttribute('aria-label', 'Palabra anterior');
    prevBtn.innerHTML =
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>';

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'photos-arrow';
    nextBtn.setAttribute('aria-label', 'Siguiente palabra');
    nextBtn.innerHTML =
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M9 18l6-6-6-6"/></svg>';

    controls.append(prevBtn, nextBtn);

    const track = document.createElement('div');
    track.className = 'words-track';
    if (total <= 3) {
      track.classList.add('is-few');
    }
    track.tabIndex = 0;
    track.setAttribute('role', 'group');
    track.setAttribute('aria-label', 'Palabras anónimas para Bettsy');

    const slides: HTMLElement[] = words.map((entry, idx) => {
      const slide = document.createElement('article');
      slide.className = 'word-slide';
      slide.setAttribute('role', 'group');
      slide.setAttribute('aria-roledescription', 'slide');
      slide.setAttribute('aria-label', `${idx + 1} de ${total}`);

      const card = document.createElement('div');
      card.className = 'word-card';

      const wordEl = document.createElement('p');
      wordEl.className = 'word-card-text';
      wordEl.dataset.anonymousWord = '';
      wordEl.textContent = entry.word;

      const meta = document.createElement('div');
      meta.className = 'word-card-meta';
      if (typeof entry.score === 'number' && typeof entry.total === 'number' && entry.total > 0) {
        const scoreEl = document.createElement('span');
        scoreEl.className = 'word-card-score';
        scoreEl.dataset.wordQuizScore = '';
        scoreEl.textContent = `Quiz ${entry.score}/${entry.total}`;
        meta.appendChild(scoreEl);
      }

      const tag = document.createElement('span');
      tag.className = 'word-card-tag';
      tag.textContent = 'Anónimo';
      meta.appendChild(tag);

      card.append(wordEl, meta);
      slide.appendChild(card);
      track.appendChild(slide);
      return slide;
    });

    const footerBar = document.createElement('div');
    footerBar.className = 'photos-footer-bar';
    footerBar.hidden = total <= 1;

    const markersNav = document.createElement('nav');
    markersNav.className = 'photos-markers';
    markersNav.setAttribute('aria-label', 'Elegir palabra');

    const markers: HTMLButtonElement[] = slides.map((_s, idx) => {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'photos-marker';
      dot.setAttribute('aria-label', `Ir a la palabra ${idx + 1} de ${total}`);
      if (idx === 0) dot.setAttribute('aria-current', 'true');
      dot.addEventListener('click', () => scrollToSlide(idx));
      markersNav.appendChild(dot);
      return dot;
    });

    const autoplayBtn = document.createElement('button');
    autoplayBtn.type = 'button';
    autoplayBtn.className = 'photos-autoplay-btn';
    autoplayBtn.dataset.wordsAutoplay = '';

    footerBar.append(markersNav, autoplayBtn);
    carousel.append(controls, track, footerBar);
    stageEl.appendChild(carousel);

    const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let activeIdx = 0;
    let pendingTarget: number | null = null;
    let rafId: number | null = null;
    let fallbackTimer: number | null = null;
    let autoplayTimer: number | null = null;
    let userPaused = false;
    let interactionPaused = false;

    const slideCenterDelta = (slide: HTMLElement): number => {
      const tr = track.getBoundingClientRect();
      const sr = slide.getBoundingClientRect();
      return sr.left + sr.width / 2 - (tr.left + tr.width / 2);
    };

    const nearestIndex = (): number => {
      let best = 0;
      let bestDist = Infinity;
      for (let i = 0; i < slides.length; i++) {
        const d = Math.abs(slideCenterDelta(slides[i]));
        if (d < bestDist) {
          bestDist = d;
          best = i;
        }
      }
      return best;
    };

    const setActiveMarker = (idx: number) => {
      if (idx === activeIdx && markers[idx]?.getAttribute('aria-current') === 'true') return;
      activeIdx = idx;
      markers.forEach((btn, i) => {
        if (i === idx) btn.setAttribute('aria-current', 'true');
        else btn.removeAttribute('aria-current');
      });
    };

    const scrollToSlide = (targetIdx: number) => {
      const wrapped = ((targetIdx % total) + total) % total;
      pendingTarget = wrapped;
      setActiveMarker(wrapped);
      track.scrollBy({
        left: slideCenterDelta(slides[wrapped]),
        behavior: reducedMotion() ? 'auto' : 'smooth',
      });
    };

    const onSettled = () => {
      pendingTarget = null;
      setActiveMarker(nearestIndex());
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
          fallbackTimer = window.setTimeout(onSettled, 140);
        }
      },
      { passive: true },
    );
    if (supportsScrollEnd) {
      track.addEventListener('scrollend', onSettled);
    }

    const syncAutoplayBtn = () => {
      autoplayBtn.setAttribute('aria-pressed', userPaused ? 'true' : 'false');
      autoplayBtn.setAttribute(
        'aria-label',
        userPaused ? 'Reanudar carrusel de palabras' : 'Pausar carrusel de palabras',
      );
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
      if (total < 2 || userPaused || interactionPaused || document.hidden) return;
      autoplayTimer = window.setInterval(() => {
        if (document.hidden || document.querySelector('dialog[open]')) return;
        const baseIdx = pendingTarget !== null ? pendingTarget : nearestIndex();
        scrollToSlide(baseIdx + 1);
      }, WORDS_AUTOPLAY_MS);
    };

    autoplayBtn.addEventListener('click', () => {
      userPaused = !userPaused;
      syncAutoplayBtn();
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

    carousel.addEventListener('pointerenter', onPauseEnter);
    carousel.addEventListener('pointerleave', onPauseLeave);
    carousel.addEventListener('focusin', onPauseEnter);
    carousel.addEventListener('focusout', (e) => {
      if (!carousel.contains(e.relatedTarget as Node | null)) onPauseLeave();
    });
    document.addEventListener('visibilitychange', onVisibility);

    cleanupCarousel = () => {
      stopAutoplay();
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (fallbackTimer !== null) window.clearTimeout(fallbackTimer);
      document.removeEventListener('visibilitychange', onVisibility);
    };

    setActiveMarker(0);
    syncAutoplayBtn();
    startAutoplay();
  };

  renderStage();

  void (async () => {
    try {
      const res = await fetch(apiUrl, { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as WordsApiResponse;
      if (Array.isArray(data.words)) {
        words = data.words;
        renderStage();
      }
    } catch {
      // Static preview or offline: keep clean empty state
    }
  })();

  const submitWord: AnonymousWordsController['submitWord'] = async (rawWord, score) => {
    const clean = rawWord.trim();
    if (!clean) return { ok: true };
    if (/\s/.test(clean)) {
      return { ok: false, error: 'Escribe solo una palabra (sin espacios).' };
    }
    if (!/^[\p{L}][\p{L}-]{1,19}$/u.test(clean)) {
      return { ok: false, error: 'Usa solo letras (entre 2 y 20 caracteres).' };
    }
    try {
      const payload: { word: string; score?: number; total?: number } = { word: clean };
      if (score && score.total > 0) {
        payload.score = score.correct;
        payload.total = score.total;
      }
      const res = await fetch(apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as WordsApiResponse;
      if (!res.ok) {
        return { ok: false, error: data.error || 'No se pudo guardar tu palabra.' };
      }
      if (Array.isArray(data.words)) {
        words = data.words;
        renderStage();
      }
      return { ok: true };
    } catch {
      return { ok: false, error: 'Error de conexión. Puedes omitir o intentar de nuevo.' };
    }
  };

  return { submitWord };
}
