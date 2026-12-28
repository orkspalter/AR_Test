// „Rückgängig“: Jeder Schritt muss den Projektstand genau wiederherstellen
import { test, expect, boxStl } from './helpers.js';

test.beforeEach(({ app }) => app.open());

// Führt eine Aktion aus, nimmt sie zurück und vergleicht den Projektstand davor und danach
async function expectUndoable(app, action, isDone) {
  const before = await app.project();
  const steps = await app.undoSteps();
  await action();
  await expect.poll(async () => isDone(await app.project())).toBe(true);
  expect(await app.undoSteps(), 'genau ein Schritt').toBe(steps + 1);
  await app.undo();
  await expect.poll(() => app.project()).toEqual(before);
  expect(await app.undoSteps()).toBe(steps);
}

test('Licht: Wetter und Sonnenrichtung', async ({ app, page }) => {
  await app.openTab('light');
  await expectUndoable(app,
    () => page.locator('.lightBtn[data-light="sunny"]').click(),
    data => data.settings.lightingPreset === 'sunny');
  await expect(page.locator('.lightBtn.active')).toHaveText('Bewölkt');
  await expectUndoable(app,
    () => page.locator('#sunAzimuthSlider').fill('200'),
    data => data.settings.sunAzimuthDeg === 200);
  await expect(page.locator('#sunAzimuthSlider')).toHaveValue('35');

  await page.locator('.lightBtn[data-light="overcast"]').click();
  expect(await app.undoSteps(), 'schon aktives Wetter zählt nicht').toBe(0);
});

test('Licht: eigene Umgebung', async ({ app, page }) => {
  const pixel = Buffer.from([0x80, 0x60, 0x40, 0x81]);
  const buffer = Buffer.concat([Buffer.from('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 4 +X 4\n'), ...Array(16).fill(pixel)]);
  await app.openTab('light');
  await expectUndoable(app,
    () => page.locator('#hdrInput').setInputFiles({ name: 'himmel.hdr', mimeType: 'application/octet-stream', buffer }),
    data => data.settings.customHdrFileName === 'himmel.hdr');
  await expect(page.locator('#hdrStatus')).toHaveText('');

  await page.locator('#hdrInput').setInputFiles({ name: 'kaputt.hdr', mimeType: 'application/octet-stream', buffer: Buffer.from('hallo') });
  await expect(page.locator('#errBox')).toHaveText('HDRI „kaputt.hdr“ kann nicht gelesen werden. Bitte eine unbeschädigte Radiance-Datei (.hdr) wählen.');
  expect(await app.undoSteps(), 'defekte Datei ist kein Schritt').toBe(0);
});

test('Material: Farbbild, Bearbeitung und Maserung', async ({ app, page }) => {
  const image = await app.image(32, 32, '#884422', 'farbe.png');
  await app.openTab('stone');
  await expectUndoable(app,
    () => page.locator('#texInput').setInputFiles(image),
    data => Boolean(data.variants[0].parts[0].textures.map));
  await expectUndoable(app,
    () => page.locator('.finishBtn[data-finish="flamed"]').click(),
    data => data.variants[0].parts[0].finishKey === 'flamed');
  await expectUndoable(app,
    () => page.locator('#uvRotBtn').click(),
    data => data.variants[0].parts[0].uvRotationDeg === 45);
});

test('Varianten: anlegen und löschen, frühere Schritte bleiben erhalten', async ({ app, page }) => {
  await app.openTab('variants');
  await expectUndoable(app, () => page.locator('#variantAddBtn').click(), data => data.variants.length === 2);

  const start = await app.project();
  await page.locator('#variantAddBtn').click();
  await app.openTab('stone');
  await page.locator('.finishBtn[data-finish="honed"]').click();
  await app.openTab('variants');
  await expectUndoable(app, async () => {
    await page.locator('#variantDeleteBtn').click();
    await expect(page.locator('#variantDeleteBtn')).toHaveText('Wirklich löschen?');
    await page.locator('#variantDeleteBtn').click();
  }, data => data.variants.length === 1);
  expect((await app.project()).variants[1].parts[0].finishKey).toBe('honed');

  await app.undo();
  await app.undo();
  expect(await app.project()).toEqual(start);
});

test('Foto: laden, Ecken, Maße und Entfernen', async ({ app, page }) => {
  const photo = await app.image(800, 600, '#77aa88');
  await app.loadModel(boxStl('stele.stl', 60, 90, 14));
  await app.expectModel('stele.stl');
  await app.openTab('photo');
  await expectUndoable(app, () => app.loadPhoto(photo), data => Boolean(data.photo));

  await app.loadPhoto(photo);
  for (const [i, [x, y]] of [[0.2, 0.9], [0.8, 0.9], [0.65, 0.45]].entries()) {
    await app.tapPhoto(x, y);
    await expect.poll(async () => (await app.project()).photo.corners.length).toBe(i + 1);
  }
  // Mit der vierten Ecke wandert auch der Stein an seinen Platz
  await expectUndoable(app, () => app.tapPhoto(0.35, 0.45), data => data.photo.corners.length === 4);
  await app.tapPhoto(0.35, 0.45);

  await expectUndoable(app, async () => {
    await page.locator('#graveWidthInput').fill('120');
    await page.locator('#graveWidthInput').blur();
  }, data => data.photo.widthCm === 120);
  await expectUndoable(app, () => page.locator('#photoRestartBtn').click(), data => data.photo.corners.length === 0);
  await expectUndoable(app, () => page.locator('#photoRemoveBtn').click(), data => data.photo === null);
  await expect(page.locator('#photoSaveBtn')).toBeEnabled();
});

test('Strg+Z während des Ziehens einer Ecke bleibt ohne Fehler', async ({ app, page }) => {
  await app.openTab('photo');
  await app.loadPhoto(await app.image(800, 600, '#77aa88'));
  for (const [x, y] of [[0.2, 0.9], [0.8, 0.9], [0.65, 0.45]]) await app.tapPhoto(x, y);
  const box = await page.locator('#photoCorners').boundingBox();
  await page.mouse.move(box.x + 0.35 * box.width, box.y + 0.45 * box.height);
  await page.mouse.down();
  for (let left = await app.undoSteps(); left > 0; left--) {
    await page.keyboard.press('Control+z');
    await expect.poll(() => app.undoSteps()).toBe(left - 1);
  }
  await page.mouse.move(box.x + 50, box.y + 50, { steps: 3 });
  await page.mouse.up();
  expect((await app.project()).photo).toBeNull();
});

test('Höchstens 20 Schritte', async ({ app, page }) => {
  await app.openTab('stone');
  for (let i = 0; i < 22; i++) await page.locator('#uvRotBtn').click();
  await expect(page.locator('#undoBtn')).toHaveText('Rückgängig (20/20)');
});
