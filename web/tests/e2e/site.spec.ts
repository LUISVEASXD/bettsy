import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const PAGES = ['/v2/'];

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAG0lEQVR42mP4z8BAEmIY1TCqYVTDCNSAIQAA/f8C/5W0l9sAAAAASUVORK5CYII=';

async function mockExternalMaps(page: Page): Promise<void> {
  await page.route('https://www.google.com/maps**', (routeReq) =>
    routeReq.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<html><body style="margin:0;background:#1a1a1a;color:#ccc;font:12px sans-serif;display:grid;place-items:center;height:100vh">Mapa Santa Birra</body></html>',
    }),
  );
}

interface MockPhotoItem {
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

async function mockGuestPhotosApi(page: Page): Promise<{ photos: MockPhotoItem[]; unlocked: boolean }> {
  const state = {
    photos: [] as MockPhotoItem[],
    unlocked: false,
    words: [] as Array<{ id: string; word: string; score?: number; total?: number; createdAt: string }>,
  };
  await page.route('**/api/words', async (routeReq) => {
    const method = routeReq.request().method();
    if (method === 'GET') {
      await routeReq.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ enabled: true, words: state.words }),
      });
      return;
    }
    if (method === 'POST') {
      const parsed = JSON.parse(routeReq.request().postData() ?? '{}') as {
        word?: string;
        score?: number;
        total?: number;
      };
      const raw = (parsed.word ?? '').trim();
      const cap = raw ? raw[0].toUpperCase() + raw.slice(1) : '';
      const entry = {
        id: `w-mock-${state.words.length + 1}`,
        word: cap,
        score: parsed.score,
        total: parsed.total,
        createdAt: new Date().toISOString(),
      };
      state.words = [entry, ...state.words];
      await routeReq.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ added: entry, words: state.words }),
      });
      return;
    }
    await routeReq.continue();
  });
  await page.route('**/api/photos', async (routeReq) => {
    const method = routeReq.request().method();
    if (method === 'GET') {
      await routeReq.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          uploadEnabled: true,
          unlocked: state.unlocked,
          photos: state.photos,
        }),
      });
      return;
    }
    if (method === 'POST') {
      const bodyStr = routeReq.request().postData() ?? '';
      const hasPin = bodyStr.includes('4242');
      if (!state.unlocked && !hasPin) {
        await routeReq.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'PIN incorrecto. Pídeselo a Bettsy en el grupo.' }),
        });
        return;
      }
      state.unlocked = true;
      const now = new Date().toISOString();
      const hasMsg = bodyStr.includes('noche inolvidable');
      const hasVideo = bodyStr.includes('bettsy-clip.mp4');
      const added: MockPhotoItem[] = hasVideo
        ? [
            {
              id: `mock-vid-${state.photos.length + 1}`,
              firstName: 'Camila',
              lastName: 'Torres',
              message: hasMsg ? '¡Feliz cumple Bettsy, noche inolvidable!' : undefined,
              mediaType: 'video',
              cropX: 50,
              cropY: 50,
              cropZoom: 1,
              url: `/uploads/mock-vid-${state.photos.length + 1}.mp4`,
              width: 0,
              height: 0,
              uploadedAt: now,
              canEdit: true,
              editsLeft: 3,
              canDelete: true,
            },
          ]
        : [
            {
              id: `mock-${state.photos.length + 1}`,
              firstName: 'Camila',
              lastName: 'Torres',
              message: hasMsg ? '¡Feliz cumple Bettsy, noche inolvidable!' : undefined,
              mediaType: 'image',
              cropX: 40,
              cropY: 35,
              cropZoom: 1.3,
              url: `/uploads/mock-${state.photos.length + 1}.jpg`,
              width: 682,
              height: 1170,
              uploadedAt: now,
              canEdit: true,
              editsLeft: 3,
              canDelete: true,
            },
            {
              id: `mock-${state.photos.length + 2}`,
              firstName: 'Kristy Sanchez',
              lastName: 'la mas linda',
              message: hasMsg ? '¡Feliz cumple Bettsy, noche inolvidable!' : undefined,
              mediaType: 'image',
              cropX: 50,
              cropY: 22,
              cropZoom: 1,
              url: `/uploads/mock-${state.photos.length + 2}.jpg`,
              width: 480,
              height: 640,
              uploadedAt: now,
              canEdit: true,
              editsLeft: 3,
              canDelete: true,
            },
          ];
      state.photos = [...added, ...state.photos];
      await routeReq.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          unlocked: true,
          added,
          photos: state.photos,
        }),
      });
      return;
    }
    await routeReq.continue();
  });
  await page.route('**/api/photos/lock', async (routeReq) => {
    state.unlocked = false;
    await routeReq.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ unlocked: false }),
    });
  });
  await page.route('**/api/photos/*', async (routeReq) => {
    const reqUrl = routeReq.request().url();
    if (reqUrl.endsWith('/lock')) {
      await routeReq.continue();
      return;
    }
    const id = reqUrl.split('/').pop()!;
    const method = routeReq.request().method();
    if (method === 'PATCH') {
      const target = state.photos.find((p) => p.id === id);
      if (target) {
        target.message = 'Frase editada';
        target.cropX = 32;
        target.cropY = 48;
        target.cropZoom = 1.45;
        const left = Math.max(0, (target.editsLeft ?? 3) - 1);
        target.editsLeft = left;
        target.canEdit = left > 0;
        target.edited = true;
      }
      await routeReq.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ photo: target, photos: state.photos }),
      });
      return;
    }
    if (method === 'DELETE') {
      state.photos = state.photos.filter((p) => p.id !== id);
      await routeReq.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ deletedId: id, photos: state.photos }),
      });
      return;
    }
    await routeReq.continue();
  });
  await page.route('**/uploads/*.jpg', async (routeReq) => {
    await routeReq.fulfill({
      status: 200,
      contentType: 'image/png',
      body: Buffer.from(TINY_PNG_BASE64, 'base64'),
    });
  });
  await page.route('**/uploads/*.mp4', async (routeReq) => {
    await routeReq.fulfill({
      status: 200,
      contentType: 'video/mp4',
      body: Buffer.from([
        0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d,
        0x00, 0x00, 0x02, 0x00, 0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31,
      ]),
    });
  });
  return state;
}

for (const route of PAGES) {
  test(`page ${route} loads without console errors, broken images, or removed sections`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        errors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      errors.push(err.message);
    });

    await mockExternalMaps(page);
    await mockGuestPhotosApi(page);

    const response = await page.goto(route, { waitUntil: 'networkidle' });
    expect(response?.ok()).toBe(true);

    // Scroll each image into view so loading="lazy" triggers deterministically, then wait for naturalWidth > 0
    await page.evaluate(async () => {
      const imgs = Array.from(document.querySelectorAll('img'));
      for (const img of imgs) {
        if (img.closest('[hidden]')) continue;
        img.scrollIntoView({ behavior: 'instant', block: 'center' });
        if (!img.complete || img.naturalWidth === 0) {
          await new Promise<void>((resolve) => {
            const done = () => resolve();
            img.addEventListener('load', done, { once: true });
            img.addEventListener('error', done, { once: true });
            setTimeout(done, 5000);
          });
        }
      }
      window.scrollTo({ top: 0, behavior: 'instant' });
    });

    const brokenImages = await page.evaluate(() => {
      const imgs = Array.from(document.querySelectorAll('img'));
      return imgs
        .filter((img) => !img.closest('[hidden]') && (!img.complete || img.naturalWidth === 0))
        .map((img) => img.getAttribute('src'));
    });

    expect(brokenImages).toEqual([]);
    expect(errors).toEqual([]);

    // Ensure removed terms/sections and phone digits never appear in page text or HTML
    const bodyText = await page.locator('body').innerText();
    expect(bodyText.toLowerCase()).not.toContain('dress code');
    expect(bodyText.toLowerCase()).not.toContain('piscina');
    expect(bodyText).not.toContain('Capítulos');
    expect(bodyText).not.toContain('Su mundo');
    expect(bodyText).not.toContain('Postales');
    expect(bodyText).not.toContain('Sábado 5 de diciembre');
    expect(bodyText).not.toContain('8:00 p. m.');
    expect(bodyText).not.toContain('¿En qué playa se tomó');
    expect(bodyText).not.toContain('¿Qué día celebramos');
    expect(bodyText).not.toContain('looks favoritos');
    expect(bodyText.toLowerCase()).not.toContain('la protagonista de la noche');
    expect(bodyText).toContain('Llega el estreno de una nueva temporada');
    expect(bodyText).toContain('Bettsy estrena una nueva entrega');
    expect(bodyText).toContain('nueva temporada en la serie de su vida');
    expect(bodyText).toContain('Sábado 12 de diciembre');
    expect(bodyText).toContain('10:00 p. m.');
    expect(bodyText).toContain('Valor de la entrada');
    expect(bodyText).toContain('$20');
    expect(bodyText).toContain('Te esperamos y no olvides desearle tus mejores deseos.');
    expect(bodyText).toContain('¿Tienes fotos con Bettsy?');
    expect(bodyText).toContain('Sube tus recuerdos con Bettsy y déjale un bonito mensaje.');
    expect(bodyText).toContain('¿Bettsy en una palabra?');
    expect(bodyText).toContain('El álbum espera su primera foto');

    const rawHtml = await page.content();
    expect(rawHtml).not.toMatch(/593\s*9\d/);
  });

  test(`page ${route} has no horizontal overflow and uses requested mobile section order on 390x844`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockExternalMaps(page);
    await mockGuestPhotosApi(page);
    await page.goto(route, { waitUntil: 'networkidle' });
    const check = await page.evaluate(() => {
      const yOf = (sel: string) => document.querySelector(sel)?.getBoundingClientRect().top ?? -1;
      return {
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        heroY: yOf('.bx-hero'),
        textoY: yOf('#invitacion'),
        confirmarY: yOf('#confirmar'),
        datosY: yOf('#datos'),
        quizY: yOf('#quiz'),
        fotosY: yOf('#fotos'),
        palabrasY: yOf('#palabras'),
        footerY: yOf('.bx-footer'),
      };
    });

    expect(check.scrollWidth).toBeLessThanOrEqual(check.clientWidth);
    expect(check.heroY).toBeLessThan(check.textoY);
    expect(check.textoY).toBeLessThan(check.confirmarY);
    expect(check.confirmarY).toBeLessThan(check.datosY);
    expect(check.datosY).toBeLessThan(check.quizY);
    expect(check.quizY).toBeLessThan(check.fotosY);
    expect(check.fotosY).toBeLessThan(check.palabrasY);
    expect(check.palabrasY).toBeLessThan(check.footerY);
  });
}

test('root redirects to /v2/', async ({ page }) => {
  await mockExternalMaps(page);
  await mockGuestPhotosApi(page);
  await page.goto('/');
  await expect(page).toHaveURL(/\/v2\/$/);
});

test('interactive flows (Dec 12 date, live Google Maps embed & recovery, quiz, private /rsvp, .ics, lightbox, guest photo carousel & remembered PIN) on /v2/', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await mockExternalMaps(page);
  await mockGuestPhotosApi(page);
  await page.goto('/v2/', { waitUntil: 'networkidle' });

  // Clean title & OG metadata with December 12 and without "Edición Bordeaux"
  await expect(page).toHaveTitle('Bettsy — Sábado 12 de diciembre en Santa Birra');
  const ogTitle = await page.locator('meta[property="og:title"]').getAttribute('content');
  expect(ogTitle).toBe('Bettsy — Sábado 12 de diciembre en Santa Birra');
  expect(ogTitle).not.toContain('Bordeaux');

  // Real Google Maps embed iframe + manual/auto frame recreation
  const mapFrame = page.locator('iframe[data-google-map]');
  await expect(mapFrame).toBeVisible();
  const mapSrc = await mapFrame.getAttribute('src');
  expect(mapSrc).toBeTruthy();
  expect(mapSrc!.startsWith('https://www.google.com/maps/embed?pb=')).toBe(true);
  expect(mapSrc).toContain('0x4620fd87b36d7e01');

  await page.evaluate(() => {
    document.querySelector('iframe[data-google-map]')?.setAttribute('data-stale-marker', 'old');
  });
  await page.locator('[data-map-reload]').click();
  await expect(page.locator('iframe[data-google-map]')).not.toHaveAttribute(
    'data-stale-marker',
    'old',
  );

  // No links to removed editions or review studio
  await expect(
    page.locator('a[href*="/v1/"], a[href*="/v3/"], a[href*="/review"]'),
  ).toHaveCount(0);

  // 0) Invitation action order: 1st Google Calendar, 2nd Google Maps
  const actionLinks = page.locator('[data-invite-actions] a');
  await expect(actionLinks).toHaveCount(2);
  await expect(actionLinks.nth(0)).toHaveAttribute('data-gcal-link', '');
  const firstHref = await actionLinks.nth(0).getAttribute('href');
  const secondHref = await actionLinks.nth(1).getAttribute('href');
  expect(firstHref).toContain('calendar.google.com/calendar/render');
  expect(firstHref).toContain('20261213T030000Z');
  expect(firstHref).toContain('ctz=America%2FGuayaquil');
  expect(secondHref).toContain('https://maps.app.goo.gl/');

  // 1) Interactive Quiz Deck: linear shuffled 6-question trivia (no manual prev/next or dot skipping)
  await expect(page.locator('[data-quiz-prev], [data-quiz-next], [data-step-goto]')).toHaveCount(0);

  const rightAnswerById: Record<string, number> = {
    nombre: 2,
    scout: 3,
    clima: 0,
    'caen-mal': 2,
    ojo: 1,
    nacimiento: 3,
  };

  const seenIds = new Set<string>();
  const seenMoments = new Set<string>();
  for (let i = 0; i < 6; i++) {
    const deckEl = page.locator('[data-active-question]');
    await expect(deckEl).toBeVisible({ timeout: 5000 });
    const activeId = (await deckEl.getAttribute('data-active-question')) ?? '';
    expect(seenIds.has(activeId)).toBe(false);
    seenIds.add(activeId);
    const rightIdx = rightAnswerById[activeId];
    expect(rightIdx).toBeDefined();
    await page
      .locator(`[data-question-id="${activeId}"][data-quiz-choice="${rightIdx}"]`)
      .click();

    // Kahoot-style moment interstitial appears between every question with photo & title (no "¡Correcto!" badge)
    const momentEl = page.locator('[data-quiz-moment]');
    await expect(momentEl).toBeVisible({ timeout: 5000 });
    expect(await momentEl.innerText()).not.toContain('Correcto');
    const momentId = (await momentEl.getAttribute('data-quiz-moment')) ?? '';
    expect(momentId).toBeTruthy();
    seenMoments.add(momentId);
    await expect(page.locator('[data-quiz-moment-title]')).not.toBeEmpty();
    await page.locator('[data-quiz-moment-next]').click();
  }
  expect(seenIds.size).toBe(6);
  expect(seenMoments.size).toBe(6);

  // Optional anonymous one-word step inside the quiz (20-char max, can be skipped or submitted)
  await expect(page.locator('[data-quiz-word-step]')).toBeVisible({ timeout: 5000 });
  await expect(page.locator('[data-quiz-word-skip]')).toBeVisible();
  await expect(page.locator('[data-quiz-word-input]')).toHaveAttribute('maxlength', '20');
  await page.locator('[data-quiz-word-input]').fill('auténtica');
  await page.locator('[data-quiz-word-submit]').click();

  // Answering "Describe en una palabra a Bettsy" shows the video in-deck just like the moment photos (no modal popup, no video on final score)
  await expect(page.locator('[data-quiz-reward-video]')).toBeVisible({ timeout: 5000 });
  await expect(page.locator('dialog.quiz-video-dialog')).toHaveCount(0);
  await page.locator('[data-quiz-reward-video-el]').dispatchEvent('ended');

  await expect(page.locator('[data-quiz-score]')).toHaveText('6/6', { timeout: 5000 });
  await expect(page.locator('[data-quiz-inline-video]')).toHaveCount(0);
  await expect(page.locator('canvas.quiz-confetti-canvas[data-confetti-active="true"]')).toBeVisible();
  await expect(page.locator('[data-quiz-prize]')).toBeVisible();
  await expect(page.locator('[data-quiz-prize]')).toContainText('Te ganaste un recuerdo');
  await expect(page.locator('[data-quiz-prize]')).toContainText('Bettsy');
  await expect(page.locator('[data-quiz-prize] svg')).toHaveCount(0);

  // Anonymous one-word carousel appears right below #fotos with the word + quiz score badge (no stars, no subtitle)
  const fotosSecBox = await page.locator('#fotos').boundingBox();
  const palabrasSecBox = await page.locator('#palabras').boundingBox();
  expect(fotosSecBox).toBeTruthy();
  expect(palabrasSecBox).toBeTruthy();
  expect(palabrasSecBox!.y).toBeGreaterThan(fotosSecBox!.y);
  await expect(page.locator('[data-anonymous-word]').first()).toHaveText('Auténtica');
  await expect(page.locator('[data-word-quiz-score]').first()).toHaveText('Quiz 6/6');
  await expect(page.locator('.word-card svg')).toHaveCount(0);

  // 2) RSVP link routes through server-side /rsvp?text=... with Dec 12 date & zero phone digits in DOM
  await page.locator('[data-rsvp-name]').fill('Camila Torres');
  await page.locator('label.rsvp-seg-option', { hasText: 'Con acompañante' }).click();

  const rsvpHref = await page.locator('[data-rsvp-link]').getAttribute('href');
  expect(rsvpHref).toBeTruthy();
  expect(rsvpHref!.startsWith('/rsvp?text=')).toBe(true);
  expect(rsvpHref).not.toMatch(/\d{8,}/);
  const decoded = decodeURIComponent(rsvpHref!.split('text=')[1]);
  expect(decoded).toContain('Camila Torres');
  expect(decoded).toContain('12 de diciembre');
  expect(decoded).toContain('10:00 p. m.');
  expect(decoded).toContain('acompañante');
  expect(decoded).toContain('6/6');

  // 3) Calendar .ics download (Dec 12 22:00 -05:00 = Dec 13 03:00 UTC)
  const downloadPromise = page.waitForEvent('download');
  await page.locator('[data-download-ics]').first().click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('cumple-bettsy.ics');
  const path = await download.path();
  expect(path).toBeTruthy();
  const icsText = readFileSync(path!, 'utf-8');
  expect(icsText).toContain('BEGIN:VCALENDAR');
  expect(icsText).toContain('DTSTART:20261213T030000Z');
  expect(icsText).toContain('TRIGGER:-P1D');
  expect(icsText).toContain('Santa Birra');

  // 4) Native <dialog> lightbox opens and closes
  await page.locator('[data-lightbox-slug]').first().click();
  const dialog = page.locator('dialog.lightbox-dialog');
  await expect(dialog).toBeVisible();
  await dialog.locator('.lightbox-close').click();
  await expect(dialog).toBeHidden();

  // 5) Guest photos carousel is at the bottom (after #confirmar), starts empty, supports multi-photo upload & remembers Name/Surname/PIN across reloads
  const confirmarBox = await page.locator('#confirmar').boundingBox();
  const fotosBox = await page.locator('#fotos').boundingBox();
  expect(confirmarBox).toBeTruthy();
  expect(fotosBox).toBeTruthy();
  expect(fotosBox!.y).toBeGreaterThan(confirmarBox!.y);

  await expect(page.locator('.photos-empty')).toBeVisible();
  await page.locator('[data-photos-open-empty]').click();
  const uploadDialog = page.locator('dialog[aria-labelledby="upload-dialog-title"]');
  await expect(uploadDialog).toBeVisible();

  await page.locator('[data-upload-first]').fill('Camila');
  await page.locator('[data-upload-last]').fill('Torres');
  await page.locator('[data-upload-pin]').fill('4242');
  await page.locator('[data-upload-message]').fill('¡Feliz cumple Bettsy, noche inolvidable!');

  const pngBuf = Buffer.from(TINY_PNG_BASE64, 'base64');
  await page.locator('[data-upload-files]').setInputFiles([
    { name: 'bettsy-1.png', mimeType: 'image/png', buffer: pngBuf },
    { name: 'bettsy-2.png', mimeType: 'image/png', buffer: pngBuf },
  ]);
  await expect(page.locator('.upload-preview-item')).toHaveCount(2);

  // Open interactive 4:5 crop dialog on the first selected thumbnail during upload
  await page.locator('[data-upload-crop-item]').first().click();
  const cropDlg = page.locator('dialog.crop-dialog');
  await expect(cropDlg).toBeVisible();
  await cropDlg.locator('[data-crop-zoom]').fill('1.35');
  await cropDlg.locator('[data-crop-zoom]').dispatchEvent('input');
  await cropDlg.locator('[data-crop-apply]').click();
  await expect(cropDlg).toBeHidden();
  await expect(page.locator('.upload-preview-crop-pill').first()).toHaveText('Ajustado');

  await page.locator('[data-upload-submit]').click();
  await expect(uploadDialog).toBeHidden();
  await expect(page.locator('.photos-carousel')).toBeVisible();
  await expect(page.locator('.photos-slide')).toHaveCount(2);
  await expect(page.locator('.photos-card-author').first()).toHaveText('Camila Torres');

  // Regression guard: long author names never expand .photo-flip-front or overflow into adjacent slides
  const cardBoundsOk = await page.evaluate(() => {
    const slides = Array.from(document.querySelectorAll<HTMLElement>('.photos-slide'));
    return slides.every((slide) => {
      const face = slide.querySelector<HTMLElement>('.photo-flip-front');
      const frame = slide.querySelector<HTMLElement>('.photos-card-frame');
      const meta = slide.querySelector<HTMLElement>('.photos-card-meta');
      if (!face || !frame || !meta) return false;
      const sr = slide.getBoundingClientRect();
      const fr = face.getBoundingClientRect();
      const imr = frame.getBoundingClientRect();
      const mr = meta.getBoundingClientRect();
      return (
        fr.right <= sr.right + 1 &&
        imr.right <= fr.right + 1 &&
        mr.right <= fr.right + 1 &&
        face.scrollWidth <= face.clientWidth + 1
      );
    });
  });
  expect(cardBoundsOk).toBe(true);
  await expect(page.locator('[data-carousel-autoplay]')).toHaveCount(0);
  await expect(page.locator('.photos-counter')).toHaveCount(0);
  await expect(page.locator('[data-photos-count]')).toContainText('Sube tus recuerdos con Bettsy y déjale un bonito mensaje.');
  await expect(page.locator('[data-photos-count]')).toContainText('Toca una tarjeta para voltearla');
  await expect(page.locator('[data-photos-count]')).toContainText('Mantén presionada para ampliar');

  // Clicking the card flips it in place (3D flip card) to reveal the guest's words, without opening the lightbox
  const firstCard = page.locator('[data-flip-card]').first();
  const firstFront = firstCard.locator('[data-flip-front]');
  await expect(firstFront).toHaveAttribute('aria-expanded', 'false');
  await firstFront.click();
  await expect(firstFront).toHaveAttribute('aria-expanded', 'true');
  await expect(firstCard).toHaveClass(/is-flipped/);
  await expect(firstCard.locator('[data-flip-message]')).toContainText('noche inolvidable');
  await expect(dialog).toBeHidden();

  // Up to 3 edits on own flipped card: author name & photo file are locked (no name or file inputs), cropper works, and counter decrements 3 -> 2
  await expect(firstCard.locator('[data-photo-edit]')).toContainText('Editar (3)');
  await firstCard.locator('[data-photo-edit]').click();
  const editDlg = page.locator('dialog[aria-labelledby="edit-photo-title"]');
  await expect(editDlg).toBeVisible();
  await expect(editDlg.locator('input[name="firstName"], input[name="lastName"], input[type="file"]')).toHaveCount(0);
  await expect(editDlg.locator('[data-edit-author]')).toHaveText('Camila Torres');
  await editDlg.locator('[data-edit-crop]').click();
  await expect(cropDlg).toBeVisible();
  await cropDlg.locator('[data-crop-apply]').click();
  await expect(cropDlg).toBeHidden();
  await editDlg.locator('[data-edit-message]').fill('Frase editada');
  await editDlg.locator('[data-edit-submit]').click();
  await expect(editDlg).toBeHidden();

  const updatedFirstCard = page.locator('[data-flip-card]').first();
  await updatedFirstCard.locator('[data-flip-front]').click();
  await expect(updatedFirstCard.locator('[data-flip-message]')).toContainText('Frase editada');
  await expect(updatedFirstCard.locator('[data-photo-edit]')).toContainText('Editar (2)');

  // Flip back to front and verify press-and-hold (>=420ms) enlarges with the saved 4:5 crop applied, unclipped bottom caption & zero scrollbars
  await updatedFirstCard.locator('[data-flip-return]').click();
  await expect(updatedFirstCard).not.toHaveClass(/is-flipped/);
  await page.waitForTimeout(550);
  const frontBox = await updatedFirstCard.locator('[data-flip-front]').boundingBox();
  expect(frontBox).toBeTruthy();
  await page.mouse.move(frontBox!.x + frontBox!.width / 2, frontBox!.y + frontBox!.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(520);
  await page.mouse.up();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.lightbox-crop-frame')).toBeVisible();
  const lbCheck = await page.evaluate(() => {
    const d = document.querySelector('dialog.lightbox-dialog') as HTMLElement | null;
    const cap = document.querySelector('#lightbox-caption') as HTMLElement | null;
    if (!d || !cap) return null;
    const dr = d.getBoundingClientRect();
    const cr = cap.getBoundingClientRect();
    return {
      captionInside: cr.bottom <= dr.bottom - 4,
      noVerticalScroll: d.scrollHeight <= d.clientHeight + 2,
    };
  });
  expect(lbCheck).toEqual({ captionInside: true, noVerticalScroll: true });
  await dialog.locator('.lightbox-close').click();
  await expect(dialog).toBeHidden();

  // Green status banner auto-dismisses cleanly on its own
  await expect(page.locator('[data-photos-banner]')).toBeHidden({ timeout: 6500 });

  // Delete one own photo via confirmation dialog -> count drops from 2 to 1
  await updatedFirstCard.locator('[data-flip-front]').click();
  await updatedFirstCard.locator('[data-photo-delete]').click();
  const deleteDlg = page.locator('dialog.confirm-delete-dialog');
  await expect(deleteDlg).toBeVisible();
  await deleteDlg.locator('[data-delete-confirm]').click();
  await expect(deleteDlg).toBeHidden();
  await expect(page.locator('.photos-slide')).toHaveCount(1);

  // Reload page (simulating returning to the site) -> Name, Surname, and verified PIN remain remembered + video upload works
  await page.reload({ waitUntil: 'networkidle' });
  await expect(page.locator('.photos-slide')).toHaveCount(1);
  await page.locator('[data-photos-open-header]').click();
  await expect(uploadDialog).toBeVisible();
  await expect(page.locator('[data-upload-first]')).toHaveValue('Camila');
  await expect(page.locator('[data-upload-last]')).toHaveValue('Torres');
  await expect(page.locator('[data-pin-remembered]')).toBeVisible();

  const mp4Buf = Buffer.from([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d,
    0x00, 0x00, 0x02, 0x00, 0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31,
  ]);
  await page.locator('[data-upload-files]').setInputFiles([
    { name: 'bettsy-clip.mp4', mimeType: 'video/mp4', buffer: mp4Buf },
  ]);
  await expect(page.locator('[data-upload-video-preview]')).toHaveCount(1);
  await page.locator('[data-upload-submit]').click();
  await expect(uploadDialog).toBeHidden();
  await expect(page.locator('.photos-slide')).toHaveCount(2);
  await expect(page.locator('[data-video-play]').first()).toBeVisible();

  // Clicking play button on video card opens lightbox with native video player
  await page.locator('[data-video-play]').first().click();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('video.lightbox-video')).toBeVisible();
  await dialog.locator('.lightbox-close').click();
  await expect(dialog).toBeHidden();
});

test('carousel pagination caps markers to a single 7-dot Instagram window with 25 photos & words on mobile', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockExternalMaps(page);
  const now = new Date().toISOString();
  const manyPhotos = Array.from({ length: 25 }, (_v, idx) => ({
    id: `bulk-${idx + 1}`,
    firstName: 'Invitado',
    lastName: `#${idx + 1}`,
    mediaType: 'image',
    cropX: 50,
    cropY: 22,
    cropZoom: 1,
    url: `/uploads/bulk-${idx + 1}.jpg`,
    width: 480,
    height: 640,
    uploadedAt: now,
  }));
  const manyWords = Array.from({ length: 25 }, (_v, idx) => ({
    id: `w-bulk-${idx + 1}`,
    word: `Palabra${idx + 1}`,
    score: 6,
    total: 6,
    createdAt: now,
  }));

  await page.route('**/api/photos', async (routeReq) => {
    await routeReq.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ uploadEnabled: true, unlocked: false, photos: manyPhotos }),
    });
  });
  await page.route('**/api/words', async (routeReq) => {
    await routeReq.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ enabled: true, words: manyWords }),
    });
  });
  await page.route('**/uploads/*.jpg', async (routeReq) => {
    await routeReq.fulfill({
      status: 200,
      contentType: 'image/png',
      body: Buffer.from(TINY_PNG_BASE64, 'base64'),
    });
  });

  await page.goto('/v2/', { waitUntil: 'networkidle' });

  for (const section of ['#fotos', '#palabras']) {
    const visibleMarkers = page.locator(`${section} .photos-marker:not([data-dot-size="hidden"])`);
    await expect(visibleMarkers).toHaveCount(7);
    await expect(visibleMarkers.nth(5)).toHaveAttribute('data-dot-size', 'md');
    await expect(visibleMarkers.nth(6)).toHaveAttribute('data-dot-size', 'sm');
    await expect(page.locator(`${section} .photos-counter`)).toHaveCount(0);
    await expect(page.locator(`${section} .photos-autoplay-btn`)).toHaveCount(0);
    await expect(page.locator(`${section} .photos-arrow`)).toHaveCount(0);
    await expect(page.locator(`${section} .photos-controls`)).toHaveCount(0);

    const singleRow = await page.evaluate((sel) => {
      const bar = document.querySelector<HTMLElement>(`${sel} .photos-footer-bar`);
      const nav = document.querySelector<HTMLElement>(`${sel} .photos-markers`);
      if (!bar || !nav) return false;
      const br = bar.getBoundingClientRect();
      const nr = nav.getBoundingClientRect();
      return (
        nr.height <= 34 &&
        br.height <= 36 &&
        bar.scrollWidth <= bar.clientWidth + 1 &&
        document.documentElement.scrollWidth <= document.documentElement.clientWidth
      );
    }, section);
    expect(singleRow).toBe(true);
  }

  // Stepping forward into the middle via keyboard/dots translates the dot rail; reversing left immediately moves active dot left
  const photosTrack = page.locator('#fotos .photos-track');
  await photosTrack.focus();
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('ArrowRight');
  }
  await page.waitForTimeout(350);
  const afterForward = await page.evaluate(() => {
    const active = document.querySelector<HTMLElement>('#fotos .photos-marker[aria-current="true"]');
    const visible = Array.from(
      document.querySelectorAll<HTMLElement>('#fotos .photos-marker:not([data-dot-size="hidden"])'),
    );
    return {
      activeSlide: active?.dataset.slideIdx ?? '',
      activeTransform: active?.style.transform ?? '',
      visibleCount: visible.length,
      firstSize: visible[0]?.dataset.dotSize ?? '',
      lastSize: visible[visible.length - 1]?.dataset.dotSize ?? '',
    };
  });
  expect(afterForward.activeSlide).toBe('6');
  expect(afterForward.visibleCount).toBe(7);
  expect(afterForward.firstSize).toBe('sm');
  expect(afterForward.lastSize).toBe('sm');

  // Reversing left moves the active dot visibly to the left slot (different transform X)
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(320);
  const afterReverse = await page.evaluate(() => {
    const active = document.querySelector<HTMLElement>('#fotos .photos-marker[aria-current="true"]');
    return {
      activeSlide: active?.dataset.slideIdx ?? '',
      activeTransform: active?.style.transform ?? '',
    };
  });
  expect(afterReverse.activeSlide).toBe('5');
  expect(afterReverse.activeTransform).not.toBe(afterForward.activeTransform);
});
