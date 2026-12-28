// 3D-Modelle laden: Maße, Maßwarnung und Rückfrage vor dem Ersetzen
import { test, expect, boxStl, triangleGltf } from './helpers.js';

const notice = page => page.locator('#projectNoticeText');

test.beforeEach(({ app }) => app.open());

test('STL wird in Zentimetern gelesen, ohne Warnung', async ({ app, page }) => {
  await app.loadModel(boxStl('stele.stl', 60, 90, 14));
  await app.expectModel('stele.stl');
  expect((await app.project()).modelInfo.dimensionsCm).toEqual({ x: 60, y: 90, z: 14 });
  await expect(notice(page)).toHaveText('');
});

test('GLTF wird in Metern gelesen, ohne Warnung', async ({ app, page }) => {
  await app.loadModel(triangleGltf('stele.gltf', 0.6, 0.9));
  await app.expectModel('stele.gltf');
  expect((await app.project()).modelInfo.dimensionsCm).toEqual({ x: 60, y: 90, z: 0 });
  await expect(notice(page)).toHaveText('');
});

test('Falsche Einheit löst die Maßwarnung aus, ein passendes Modell räumt sie weg', async ({ app, page }) => {
  await app.loadModel(boxStl('millimeter.stl', 600, 900, 140));
  await expect(notice(page)).toContainText('misst 900 cm. STL und OBJ werden in Zentimetern gelesen');
  await app.loadModel(boxStl('meter.stl', 0.6, 0.9, 0.14));
  await expect(notice(page)).toContainText('misst 0,9 cm');
  await app.loadModel(triangleGltf('zentimeter.gltf', 60, 90));
  await expect(notice(page)).toContainText('misst 9.000 cm. GLB und GLTF werden in Metern gelesen');
  await app.loadModel(boxStl('passt.stl', 60, 90, 14));
  await app.expectModel('passt.stl');
  await expect(notice(page)).toHaveText('');
});

test('Defekte Datei: Fehlermeldung, das bisherige Modell bleibt', async ({ app, page }) => {
  await app.loadModel(boxStl('stele.stl', 60, 90, 14));
  await app.expectModel('stele.stl');
  await app.loadModel({ name: 'kaputt.stl', mimeType: 'model/stl', buffer: Buffer.from('hallo') });
  await expect(page.locator('#errBox')).toHaveText('Modell „kaputt.stl“ konnte nicht geladen werden: Die Datei ist beschädigt oder unvollständig. Bitte neu exportieren.');
  await app.expectModel('stele.stl');
});

test('Modellwechsel fragt nach, sobald Varianten verloren gingen', async ({ app, page }) => {
  await app.loadModel(boxStl('erste.stl', 60, 90, 14));
  await app.expectModel('erste.stl');
  expect(app.questions, 'ohne Arbeit keine Rückfrage').toEqual([]);

  await app.openTab('variants');
  await page.locator('#variantAddBtn').click();
  app.answer = false;
  await app.loadModel(boxStl('zweite.stl', 50, 80, 12));
  await expect.poll(() => app.questions.length).toBe(1);
  await app.expectModel('erste.stl');
  expect((await app.project()).variants).toHaveLength(2);

  app.answer = true;
  await app.loadModel(boxStl('zweite.stl', 50, 80, 12));
  await app.expectModel('zweite.stl');
  expect((await app.project()).variants).toHaveLength(1);
});

test('Modellwechsel fragt auch bei geänderter Bearbeitung nach, bei reinem Licht nicht', async ({ app, page }) => {
  await app.openTab('light');
  await page.locator('.lightBtn[data-light="sunny"]').click();
  await app.loadModel(boxStl('erste.stl', 60, 90, 14));
  await app.expectModel('erste.stl');
  expect(app.questions).toEqual([]);

  await app.openTab('stone');
  await page.locator('.finishBtn[data-finish="flamed"]').click();
  await app.loadModel(boxStl('zweite.stl', 50, 80, 12));
  await app.expectModel('zweite.stl');
  expect(app.questions).toHaveLength(1);
});

test('GLTF mit ausgelagerten Daten: Hinweis auf GLB', async ({ app, page }) => {
  const file = triangleGltf('extern.gltf', 0.6, 0.9);
  const gltf = JSON.parse(file.buffer.toString());
  gltf.buffers[0].uri = 'extern.bin';
  await app.loadModel({ ...file, buffer: Buffer.from(JSON.stringify(gltf)) });
  await expect(page.locator('#errBox')).toContainText('Bitte als GLB exportieren');
});

test('Sehr detailliertes STL mit über 10 Teilen lässt sich laden', async ({ app }) => {
  // 11 große Platten und ein kleines, sehr feines Gitter
  const triangles = [];
  for (let i = 0; i < 11; i++) triangles.push([[i * 20, 0, 0], [i * 20 + 15, 0, 0], [i * 20, 15, 15]]);
  const point = (x, y) => [300 + x * 0.02, y * 0.02, 0];
  for (let x = 0; x < 300; x++) {
    for (let y = 0; y < 300; y++) {
      triangles.push([point(x, y), point(x + 1, y), point(x + 1, y + 1)], [point(x, y), point(x + 1, y + 1), point(x, y + 1)]);
    }
  }
  const buffer = Buffer.alloc(84 + 50 * triangles.length);
  buffer.writeUInt32LE(triangles.length, 80);
  triangles.forEach((triangle, i) => triangle.flat().forEach((value, k) => buffer.writeFloatLE(value, 96 + 50 * i + 4 * k)));
  await app.loadModel({ name: 'fein.stl', mimeType: 'model/stl', buffer });
  await app.expectModel('fein.stl');
  const parts = (await app.project()).variants[0].parts;
  expect(parts).toHaveLength(11);
  expect(parts.at(-1).name).toBe('Kleinteile / Schrift');
});
