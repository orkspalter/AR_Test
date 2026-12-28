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
