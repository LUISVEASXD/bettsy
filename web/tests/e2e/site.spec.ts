import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const PAGES = ['/', '/v1/', '/v2/', '/v3/', '/review/'];

async function mockExternalAndApi(page: Page): Promise<void> {
  await page.route('https://www.google.com/maps**', (routeReq) =>
    routeReq.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<html><body style="margin:0;background:#1a1a1a;color:#ccc;font:12px sans-serif;display:grid;place-items:center;height:100vh">Mapa Santa Birra</body></html>',
    }),
  );

  // When running against Vite static preview (no Go server), provide an in-memory /api/annotations mock
  if (!process.env.E2E_BASE_URL) {
    const items: Array<Record<string, unknown>> = [];
    let seq = 1;
    await page.route('**/api/annotations**', async (routeReq) => {
      const method = routeReq.request().method();
      const url = new URL(routeReq.request().url());
      if (method === 'GET') {
        await routeReq.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ items }),
        });
        return;
      }
      if (method === 'POST') {
        const body = routeReq.request().postDataJSON() as Record<string, unknown>;
        const cat = String(body.category ?? 'cambiar');
        const colMap: Record<string, number> = { bien: 0, cambiar: 1, quitar: 2, idea: 3 };
        const sameCol = items.filter((it) => it.category === cat).length;
        const created = {
          id: `mock-${seq++}`,
          page: body.page ?? 'v1',
          category: cat,
          author: body.author ?? 'Bettsy',
          text: body.text ?? '',
          xPct: body.xPct ?? 50,
          yRatio: body.yRatio ?? 0.2,
          boardX: 24 + (colMap[cat] ?? 1) * 285,
          boardY: 74 + sameCol * 215,
          resolved: false,
          createdAt: new Date().toISOString(),
        };
        items.push(created);
        await routeReq.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify(created),
        });
        return;
      }
      const id = url.pathname.split('/').pop() ?? '';
      if (method === 'PATCH') {
        const patch = routeReq.request().postDataJSON() as Record<string, unknown>;
        const found = items.find((item) => item.id === id);
        if (!found) {
          await routeReq.fulfill({ status: 404, body: '{}' });
          return;
        }
        Object.assign(found, patch);
        await routeReq.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(found),
        });
        return;
      }
      if (method === 'DELETE') {
        const idx = items.findIndex((item) => item.id === id);
        if (idx >= 0) items.splice(idx, 1);
        await routeReq.fulfill({ status: 204, body: '' });
        return;
      }
      await routeReq.continue();
    });

    const strokes: Array<Record<string, unknown>> = [];
    let strokeSeq = 1;
    await page.route('**/api/strokes**', async (routeReq) => {
      const method = routeReq.request().method();
      const url = new URL(routeReq.request().url());
      if (method === 'GET') {
        await routeReq.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ items: strokes }),
        });
        return;
      }
      if (method === 'POST') {
        const body = routeReq.request().postDataJSON() as Record<string, unknown>;
        const created = {
          id: `mock-stroke-${strokeSeq++}`,
          page: body.page ?? 'v1',
          author: body.author ?? 'Bettsy',
          color: body.color ?? '#ff4d5e',
          width: body.width ?? 5,
          points: body.points ?? [],
          createdAt: new Date().toISOString(),
        };
        strokes.push(created);
        await routeReq.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify(created),
        });
        return;
      }
      if (method === 'DELETE') {
        const pageFilter = url.searchParams.get('page');
        if (pageFilter) {
          let deleted = 0;
          for (let i = strokes.length - 1; i >= 0; i--) {
            if (strokes[i].page === pageFilter) {
              strokes.splice(i, 1);
              deleted++;
            }
          }
          await routeReq.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ deleted }),
          });
          return;
        }
        const id = url.pathname.split('/').pop() ?? '';
        const idx = strokes.findIndex((s) => s.id === id);
        if (idx >= 0) strokes.splice(idx, 1);
        await routeReq.fulfill({ status: 204, body: '' });
        return;
      }
      await routeReq.continue();
    });
  }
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

for (const edition of ['/v1/', '/v2/', '/v3/']) {
  test(`interactive flows (order, step quiz, clean WhatsApp RSVP, .ics, lightbox) on ${edition}`, async ({
    page,
  }) => {
    await mockExternalAndApi(page);

    await page.goto(edition, { waitUntil: 'networkidle' });

    // 0) Invitation action order: 1st Google Calendar, 2nd Google Maps
    const actionLinks = page.locator('[data-invite-actions] a');
    await expect(actionLinks).toHaveCount(2);
    await expect(actionLinks.nth(0)).toHaveAttribute('data-gcal-link', '');
    const firstHref = await actionLinks.nth(0).getAttribute('href');
    const secondHref = await actionLinks.nth(1).getAttribute('href');
    expect(firstHref).toContain('calendar.google.com/calendar/render');
    expect(secondHref).toContain('https://maps.app.goo.gl/');

    // Reading progress indicator exists on all editions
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
}

test('review wrapper and Miro board create, inspect, and delete notes cleanly', async ({ page }) => {
  await mockExternalAndApi(page);
  await page.goto('/review/', { waitUntil: 'networkidle' });

  // Switch to annotate tool and click drop overlay to open composer
  await page.locator('[data-tool="annotate"]').click();
  await expect(page.locator('[data-drop-overlay]')).toBeVisible();
  await page.locator('[data-drop-overlay]').click({ position: { x: 240, y: 200 } });

  await expect(page.locator('[data-pin-composer]')).toBeVisible();
  await page.locator('[data-composer-text]').fill('Probar cambio de frase en portada');
  await page.locator('[data-pin-composer] button[type="submit"]').click();

  // Verify note appears in sidebar and pin is rendered
  await expect(page.locator('[data-notes-list]')).toContainText('Probar cambio de frase en portada');
  await expect(page.locator('[data-pin-layer] .rv-pin')).toHaveCount(1);

  // Switch to pencil draw tool, draw a freehand stroke on the canvas, verify sidebar & undo
  await page.locator('[data-tool="draw"]').click();
  await expect(page.locator('[data-tool="draw"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-draw-bar]')).toBeVisible();
  await expect(page.locator('[data-stroke-undo]')).toHaveAttribute('aria-disabled', 'true');

  const box = await page.locator('[data-draw-canvas]').boundingBox();
  expect(box).toBeTruthy();
  await page.mouse.move(box!.x + 180, box!.y + 220);
  await page.mouse.down();
  await page.mouse.move(box!.x + 260, box!.y + 250, { steps: 6 });
  await page.mouse.move(box!.x + 310, box!.y + 210, { steps: 6 });
  await page.mouse.up();

  await expect(page.locator('[data-stroke-undo]')).toHaveAttribute('aria-disabled', 'false');
  await expect(page.locator('[data-notes-list]')).toContainText('Trazo #1');
  await page.locator('[data-stroke-undo]').click();
  await expect(page.locator('[data-stroke-undo]')).toHaveAttribute('aria-disabled', 'true');

  // Switch to Miro board tab and verify sticky note + add a free sticky
  await page.locator('[data-view-target="board"]').click();
  await expect(page.locator('[data-workspace-board]')).toBeVisible();
  await expect(page.locator('[data-sticky-layer] .rv-sticky')).toHaveCount(1);

  await page.locator('[data-board-text]').fill('Agregar canción favorita al cierre');
  await page.locator('[data-board-form] button[type="submit"]').click();
  await expect(page.locator('[data-sticky-layer] .rv-sticky')).toHaveCount(2);

  // Delete both notes cleanly
  await page.locator('[data-board-delete]').first().click();
  await expect(page.locator('[data-sticky-layer] .rv-sticky')).toHaveCount(1);
  await page.locator('[data-board-delete]').first().click();
  await expect(page.locator('[data-sticky-layer] .rv-sticky')).toHaveCount(0);
});
