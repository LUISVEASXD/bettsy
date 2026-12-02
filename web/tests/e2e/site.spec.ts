import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const PAGES = ['/v2/'];

async function mockExternalAndApi(page: Page): Promise<void> {
  await page.route('https://www.google.com/maps**', (routeReq) =>
    routeReq.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<html><body style="margin:0;background:#1a1a1a;color:#ccc;font:12px sans-serif;display:grid;place-items:center;height:100vh">Mapa Santa Birra</body></html>',
    }),
  );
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

    await mockExternalAndApi(page);

    const response = await page.goto(route, { waitUntil: 'networkidle' });
    expect(response?.ok()).toBe(true);

    // Scroll each image into view so loading="lazy" triggers deterministically, then wait for naturalWidth > 0
    await page.evaluate(async () => {
      const imgs = Array.from(document.querySelectorAll('img'));
      for (const img of imgs) {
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
        .filter((img) => !img.complete || img.naturalWidth === 0)
        .map((img) => img.getAttribute('src'));
    });

    expect(brokenImages).toEqual([]);
    expect(errors).toEqual([]);

    // Ensure removed terms/sections do not appear
    const bodyText = await page.locator('body').innerText();
    expect(bodyText.toLowerCase()).not.toContain('dress code');
    expect(bodyText.toLowerCase()).not.toContain('piscina');
    expect(bodyText).not.toContain('Capítulos');
    expect(bodyText).not.toContain('Su mundo');
  });

  test(`page ${route} has no horizontal overflow on mobile 390x844`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockExternalAndApi(page);

    await page.goto(route, { waitUntil: 'networkidle' });
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));

    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
  });
}

test('root redirects to /v2/', async ({ page }) => {
  await mockExternalAndApi(page);
  await page.goto('/');
  await expect(page).toHaveURL(/\/v2\/$/);
});

test('interactive flows (order, step quiz, clean WhatsApp RSVP, .ics, lightbox) on /v2/', async ({
  page,
}) => {
  await mockExternalAndApi(page);

  await page.goto('/v2/', { waitUntil: 'networkidle' });

  // Clean title & OG metadata without "Edición Bordeaux", plus official Google Maps /maps/embed URL
  await expect(page).toHaveTitle('Bettsy — Sábado 5 de diciembre en Santa Birra');
  const ogTitle = await page.locator('meta[property="og:title"]').getAttribute('content');
  expect(ogTitle).toBe('Bettsy — Sábado 5 de diciembre en Santa Birra');
  expect(ogTitle).not.toContain('Bordeaux');

  const mapSrc = await page.locator('iframe.map-frame').getAttribute('src');
  expect(mapSrc).toBeTruthy();
  expect(mapSrc!.startsWith('https://www.google.com/maps/embed?pb=')).toBe(true);
  expect(mapSrc).toContain('0x4620fd87b36d7e01');

  // No links to removed editions or review studio, and phone number not shown visibly in RSVP
  await expect(
    page.locator('a[href*="/v1/"], a[href*="/v3/"], a[href*="/review"]'),
  ).toHaveCount(0);
  await expect(page.locator('[data-rsvp-root]')).not.toContainText('+593 90 000 0000');

  // 0) Invitation action order: 1st Google Calendar, 2nd Google Maps
  const actionLinks = page.locator('[data-invite-actions] a');
  await expect(actionLinks).toHaveCount(2);
  await expect(actionLinks.nth(0)).toHaveAttribute('data-gcal-link', '');
  const firstHref = await actionLinks.nth(0).getAttribute('href');
  const secondHref = await actionLinks.nth(1).getAttribute('href');
  expect(firstHref).toContain('calendar.google.com/calendar/render');
  expect(secondHref).toContain('https://maps.app.goo.gl/');

  // Reading progress indicator exists
  await expect(page.locator('.reading-progress')).toHaveCount(1);

  // 1) Interactive Quiz Deck: answer all 5 questions (nombre:1, playa:1 Salinas, fecha:1, lugar:2, color:2)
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

  // 2) RSVP WhatsApp link uses direct api.whatsapp.com URL without broken surrogate/emoji
  await page.locator('[data-rsvp-name]').fill('Camila Torres');
  await page.locator('label.rsvp-seg-option', { hasText: 'Con acompañante' }).click();

  const waHref = await page.locator('[data-rsvp-link]').getAttribute('href');
  expect(waHref).toBeTruthy();
  expect(waHref!.startsWith('https://api.whatsapp.com/send/?phone=593900000000&text=')).toBe(
    true,
  );
  const decoded = decodeURIComponent(waHref!.split('text=')[1]);
  expect(decoded).toContain('Camila Torres');
  expect(decoded).toContain('acompañante');
  expect(decoded).toContain('5/5');
  expect(decoded).not.toContain('\uFFFD');
  expect(decoded).not.toContain('🎉');

  // 3) Calendar .ics download
  const downloadPromise = page.waitForEvent('download');
  await page.locator('[data-download-ics]').first().click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('cumple-bettsy.ics');
  const path = await download.path();
  expect(path).toBeTruthy();
  const icsText = readFileSync(path!, 'utf-8');
  expect(icsText).toContain('BEGIN:VCALENDAR');
  expect(icsText).toContain('DTSTART:20261206T010000Z');
  expect(icsText).toContain('Santa Birra');

  // 4) Native <dialog> lightbox opens and closes
  await page.locator('[data-lightbox-slug]').first().click();
  const dialog = page.locator('dialog.lightbox-dialog');
  await expect(dialog).toBeVisible();
  await page.locator('.lightbox-close').click();
  await expect(dialog).toBeHidden();
});
