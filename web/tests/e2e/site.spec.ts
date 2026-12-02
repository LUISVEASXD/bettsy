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
  url: string;
  width: number;
  height: number;
  uploadedAt: string;
}

async function mockGuestPhotosApi(page: Page): Promise<{ photos: MockPhotoItem[]; unlocked: boolean }> {
  const state = {
    photos: [] as MockPhotoItem[],
    unlocked: false,
  };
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
      const added: MockPhotoItem[] = [
        {
          id: `mock-${state.photos.length + 1}`,
          firstName: 'Camila',
          lastName: 'Torres',
          message: hasMsg ? '¡Feliz cumple Bettsy, noche inolvidable!' : undefined,
          url: `/uploads/mock-${state.photos.length + 1}.jpg`,
          width: 480,
          height: 640,
          uploadedAt: now,
        },
        {
          id: `mock-${state.photos.length + 2}`,
          firstName: 'Camila',
          lastName: 'Torres',
          message: hasMsg ? '¡Feliz cumple Bettsy, noche inolvidable!' : undefined,
          url: `/uploads/mock-${state.photos.length + 2}.jpg`,
          width: 480,
          height: 640,
          uploadedAt: now,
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
  await page.route('**/uploads/*.jpg', async (routeReq) => {
    await routeReq.fulfill({
      status: 200,
      contentType: 'image/png',
      body: Buffer.from(TINY_PNG_BASE64, 'base64'),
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
    expect(bodyText).not.toContain('5 de diciembre');
    expect(bodyText).not.toContain('8:00 p. m.');
    expect(bodyText).toContain('Sábado 12 de diciembre');
    expect(bodyText).toContain('10:00 p. m.');
    expect(bodyText).toContain('Fotos con Bettsy');
    expect(bodyText).toContain('El álbum espera su primera foto');

    const rawHtml = await page.content();
    expect(rawHtml).not.toMatch(/593\s*9\d/);
  });

  test(`page ${route} has no horizontal overflow on mobile 390x844`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockExternalMaps(page);
    await mockGuestPhotosApi(page);
    await page.goto(route, { waitUntil: 'networkidle' });
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));

    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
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
  expect(secondHref).toContain('https://maps.app.goo.gl/');

  // 1) Interactive Quiz Deck: answer all 5 questions (fecha answer 1 = Sábado 12 de diciembre)
  const rightChoices = [
    { id: 'nombre', idx: 1 },
    { id: 'playa', idx: 1 },
    { id: 'fecha', idx: 1 },
    { id: 'lugar', idx: 2 },
    { id: 'color', idx: 2 },
  ];

  for (let i = 0; i < rightChoices.length; i++) {
    const step = rightChoices[i];
    await expect(page.locator(`[data-active-question="${step.id}"]`)).toBeVisible();
    await page
      .locator(`[data-question-id="${step.id}"][data-quiz-choice="${step.idx}"]`)
      .click();
  }

  await expect(page.locator('[data-quiz-score]')).toHaveText('5/5', { timeout: 5000 });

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
  expect(decoded).toContain('5/5');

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
  const uploadDialog = page.locator('dialog.upload-dialog');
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

  await page.locator('[data-upload-submit]').click();
  await expect(uploadDialog).toBeHidden();
  await expect(page.locator('.photos-carousel')).toBeVisible();
  await expect(page.locator('.photos-slide')).toHaveCount(2);
  await expect(page.locator('.photos-card-author').first()).toHaveText('Camila Torres');
  await expect(page.locator('[data-carousel-autoplay]')).toBeVisible();

  // Clicking the card flips it in place (3D flip card) to reveal the guest's words, without opening the lightbox
  const firstCard = page.locator('[data-flip-card]').first();
  await expect(firstCard).toHaveAttribute('aria-pressed', 'false');
  await firstCard.click();
  await expect(firstCard).toHaveAttribute('aria-pressed', 'true');
  await expect(firstCard).toHaveClass(/is-flipped/);
  await expect(firstCard.locator('[data-flip-message]')).toContainText('noche inolvidable');
  await expect(dialog).toBeHidden();

  // Clicking again flips it back to the photo
  await firstCard.click();
  await expect(firstCard).toHaveAttribute('aria-pressed', 'false');

  // Reload page (simulating returning to the site) -> Name, Surname, and verified PIN remain remembered
  await page.reload({ waitUntil: 'networkidle' });
  await expect(page.locator('.photos-slide')).toHaveCount(2);
  await page.locator('[data-photos-open-header]').click();
  await expect(uploadDialog).toBeVisible();
  await expect(page.locator('[data-upload-first]')).toHaveValue('Camila');
  await expect(page.locator('[data-upload-last]')).toHaveValue('Torres');
  await expect(page.locator('[data-pin-remembered]')).toBeVisible();
  await page.locator('[data-upload-cancel]').click();
  await expect(uploadDialog).toBeHidden();
});
