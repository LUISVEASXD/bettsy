import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

const PAGES = ['/', '/v1/', '/v2/', '/v3/'];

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

    await page.route('https://www.google.com/maps**', (routeReq) =>
      routeReq.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<html><body style="margin:0;background:#1a1a1a;color:#ccc;font:12px sans-serif;display:grid;place-items:center;height:100vh">Mapa Santa Birra</body></html>',
      }),
    );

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
    await page.route('https://www.google.com/maps**', (routeReq) =>
      routeReq.fulfill({ status: 200, contentType: 'text/html', body: '<html></html>' }),
    );

    await page.goto(route, { waitUntil: 'networkidle' });
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));

    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
  });
}

for (const edition of ['/v1/', '/v2/', '/v3/']) {
  test(`interactive flows (step quiz, real WhatsApp RSVP, .ics, lightbox) on ${edition}`, async ({
    page,
  }) => {
    await page.route('https://www.google.com/maps**', (routeReq) =>
      routeReq.fulfill({ status: 200, contentType: 'text/html', body: '<html></html>' }),
    );

    await page.goto(edition, { waitUntil: 'networkidle' });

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

    // 2) RSVP WhatsApp link uses real number 593900000000 + name + companion + 5/5 score
    await page.locator('[data-rsvp-name]').fill('Camila Torres');
    await page.locator('[data-rsvp-companion][value="si"]').check();

    const waHref = await page.locator('[data-rsvp-link]').getAttribute('href');
    expect(waHref).toBeTruthy();
    expect(waHref!.startsWith('https://wa.me/593900000000?text=')).toBe(true);
    const decoded = decodeURIComponent(waHref!.split('text=')[1]);
    expect(decoded).toContain('Camila Torres');
    expect(decoded).toContain('acompañante');
    expect(decoded).toContain('5/5');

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
}
