import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

const PAGES = ['/', '/v1/', '/v2/'];

for (const route of PAGES) {
  test(`page ${route} loads without console errors or broken images`, async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        errors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      errors.push(err.message);
    });

    // Block external Google Maps embeds during automated verification so third-party console noise cannot flake tests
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

for (const edition of ['/v1/', '/v2/']) {
  test(`interactive flows (quiz, WhatsApp RSVP, .ics download, lightbox) on ${edition}`, async ({
    page,
  }) => {
    await page.route('https://www.google.com/maps**', (routeReq) =>
      routeReq.fulfill({ status: 200, contentType: 'text/html', body: '<html></html>' }),
    );

    await page.goto(edition, { waitUntil: 'networkidle' });

    // 1) Quiz: answer all 5 questions correctly
    await page.locator('input[name="q-nombre"][value="1"]').check();
    await page.locator('input[name="q-fecha"][value="1"]').check();
    await page.locator('input[name="q-lugar"][value="2"]').check();
    await page.locator('input[name="q-escenario"][value="1"]').check();
    await page.locator('input[name="q-color"][value="2"]').check();
    await page.locator('.quiz-submit').click();

    await expect(page.locator('[data-quiz-score]')).toHaveText('5/5');

    // 2) RSVP WhatsApp link includes name, companion, and quiz score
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
