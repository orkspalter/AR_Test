// Start der Seite: Kundenlink, AR/VR-Knopf und Offline-Betrieb
import { test, expect } from './helpers.js';

const ui = page => page.locator('#ui');
const xrButton = page => page.locator('#xrButton');

test('Start im Werkstattmodus ohne Fehlermeldung', async ({ app, page }) => {
  await app.open();
  await expect(ui(page)).not.toHaveClass(/customer-mode/);
  await expect(page.locator('#errBox')).toHaveText('');
  await expect(page.locator('#undoBtn')).toBeDisabled();
});

test('Kundenlink öffnet den Kundenmodus, auch nach dem Neuladen', async ({ app, page }) => {
  await app.open('?ansicht=kunde');
  await expect(ui(page)).toHaveClass(/customer-mode/);
  await expect(page.locator('#tab-project')).toBeHidden();
  await expect(page.locator('#tab-stone')).toBeVisible();
  await page.reload();
  await expect(ui(page)).toHaveClass(/customer-mode/);
  await page.locator('#exitCustomerBtn').click();
  await expect(ui(page)).not.toHaveClass(/customer-mode/);
});

// Ersetzt navigator.xr durch eine simulierte Brille
function mockHeadset(supported) {
  const xr = new EventTarget();
  xr.isSessionSupported = mode => Promise.resolve(Boolean(supported[mode]));
  xr.connect = mode => {
    supported[mode] = true;
    xr.dispatchEvent(new Event('devicechange'));
  };
  Object.defineProperty(Navigator.prototype, 'xr', { get: () => xr, configurable: true });
}

test('AR/VR-Knopf: gesperrt ohne Brille, frei nach dem Verbinden', async ({ app, page }) => {
  await page.addInitScript(mockHeadset, {});
  await app.open();
  await expect(xrButton(page)).toHaveText('Keine AR/VR-Brille gefunden');
  await expect(xrButton(page)).toBeDisabled();
  await page.evaluate(() => navigator.xr.connect('immersive-ar'));
  await expect(xrButton(page)).toHaveText('AR starten');
  await expect(xrButton(page)).toBeEnabled();
});

for (const [mode, text] of [['immersive-ar', 'AR starten'], ['immersive-vr', 'VR starten']]) {
  test(`AR/VR-Knopf: „${text}“ mit passender Brille`, async ({ app, page }) => {
    await page.addInitScript(mockHeadset, { [mode]: true });
    await app.open();
    await expect(xrButton(page)).toHaveText(text);
    await expect(xrButton(page)).toBeEnabled();
  });
}

test.describe('Offline', () => {
  test.use({ serviceWorkers: 'allow' });

  test('Seite startet nach dem ersten Besuch ohne Internet', async ({ app, page, context }) => {
    await app.open();
    await expect(page.locator('#offlineInfo')).toContainText('Offline bereit', { timeout: 20_000 });
    await context.setOffline(true);
    await app.open('?ansicht=kunde');
    await expect(ui(page)).toHaveClass(/customer-mode/);
    await expect(page.locator('#errBox')).toHaveText('');
  });
});

test('Ruhezustand: es wird kaum gezeichnet, Änderungen erscheinen sofort', async ({ app, page }) => {
  await app.open();
  const frames = () => page.evaluate(async () => (await import('/js/scene.js')).renderer.info.render.frame);
  await page.waitForTimeout(1500);
  const idle = await frames();
  await page.waitForTimeout(3000);
  expect(await frames() - idle).toBeLessThanOrEqual(5);

  const before = await page.locator('canvas').first().screenshot();
  await page.evaluate(() => document.querySelector('.lightBtn[data-light="evening"]').click());
  await page.waitForTimeout(400); // kürzer als das eine Bild pro Sekunde im Ruhezustand
  expect((await page.locator('canvas').first().screenshot()).equals(before)).toBe(false);
});

test('Gescheiterter AR-Start: Meldung auf Deutsch, Sitzung wird beendet', async ({ app, page }) => {
  await page.addInitScript(mockHeadset, { 'immersive-ar': true });
  await app.open();
  await page.evaluate(() => {
    window.ended = 0;
    // Three.js scheitert an dieser unvollständigen Sitzung
    navigator.xr.requestSession = async () => {
      const session = new EventTarget();
      session.inputSources = [];
      session.end = async () => {
        window.ended += 1;
        session.dispatchEvent(new Event('end'));
      };
      return session;
    };
  });
  await xrButton(page).click();
  await expect(page.locator('#errBox')).toContainText('AR/VR konnte nicht gestartet werden.');
  expect(await page.evaluate(() => window.ended)).toBe(1);
  // Three.js räumt eine halb gestartete Sitzung nicht fehlerfrei auf, das darf die Meldung nicht verdrängen
  app.scriptErrors = app.scriptErrors.filter(message => !message.includes('cancelAnimationFrame'));
});

test('Sicherheitsregel (CSP) erlaubt nur eigene Skripte und stört die Seite nicht', async ({ app, page }) => {
  const messages = [];
  page.on('console', message => { if (/Content Security Policy/i.test(message.text())) messages.push(message.text()); });
  await app.open();
  await page.waitForTimeout(500);
  expect(messages).toEqual([]);
  const ran = await page.evaluate(async () => {
    const script = document.createElement('script');
    script.textContent = 'window.injected = true';
    document.body.append(script);
    return Boolean(window.injected);
  });
  expect(ran).toBe(false);
});
