// Export für die Bibliothek: Auflösung der Texturen
import { readFile } from 'node:fs/promises';
import { test, expect } from './helpers.js';

async function exportStone(page, tileCm) {
  await page.locator('#tileSizeSlider').evaluate((slider, meters) => {
    slider.value = meters;
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    slider.dispatchEvent(new Event('change', { bubbles: true }));
  }, tileCm / 100);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#exportStoneBtn').evaluate(button => button.click())
  ]);
  const zip = (await readFile(await download.path())).toString('base64');
  return page.evaluate(async base64 => {
    const { readZip } = await import('/js/archive.js');
    const files = await readZip(new Blob([Uint8Array.from(atob(base64), char => char.charCodeAt(0))]));
    const size = async ending => {
      const name = [...files.keys()].find(key => key.endsWith(ending));
      const { width, height } = await createImageBitmap(files.get(name));
      return [width, height];
    };
    const { steine } = JSON.parse(await files.get('steine.json').text());
    return { color: await size('farbe.webp'), normal: await size('normal.webp'), tileCm: steine.at(-1).tileCm };
  }, zip);
}

test('Stein-Export: große Kacheln behalten bis zu 4096 Pixel, Struktur-Maps 2048', async ({ app, page }) => {
  await app.open();
  await page.evaluate(() => { window.prompt = () => 'Testplatte'; });
  await page.locator('#texInput').setInputFiles(await app.image(4400, 2200, '#887766'));
  await expect.poll(async () => (await app.project()).variants[0].parts[0].hasManualColor).toBe(true);
  await page.locator('#normalInput').setInputFiles(await app.image(3000, 3000, '#8080ff', 'normal.png'));
  await expect(page.locator('#clearFinishMapsBtn')).toBeEnabled();

  expect(await exportStone(page, 99)).toEqual({ color: [2048, 1024], normal: [2048, 2048], tileCm: 99 });
  expect(await exportStone(page, 100)).toEqual({ color: [4096, 2048], normal: [2048, 2048], tileCm: 100 });
});

test('Stein-Export: kleine Bilder werden nicht vergrößert', async ({ app, page }) => {
  await app.open();
  await page.evaluate(() => { window.prompt = () => 'Testplatte'; });
  await page.locator('#texInput').setInputFiles(await app.image(600, 600, '#887766'));
  await expect.poll(async () => (await app.project()).variants[0].parts[0].hasManualColor).toBe(true);
  await page.locator('#normalInput').setInputFiles(await app.image(300, 300, '#8080ff', 'normal.png'));
  await expect(page.locator('#clearFinishMapsBtn')).toBeEnabled();
  expect(await exportStone(page, 200)).toEqual({ color: [600, 600], normal: [300, 300], tileCm: 200 });
});
