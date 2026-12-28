// Projektdateien: speichern, laden, ältere Fassungen und automatisches Sichern
import { test, expect, beispiel, boxStl } from './helpers.js';

const notice = page => page.locator('#projectNoticeText');

test.beforeEach(({ app }) => app.open());

// Ein Projekt, in dem möglichst viel vom Startzustand abweicht
async function buildProject(app, page) {
  await app.loadModel(boxStl('stele.stl', 60, 90, 14));
  await app.expectModel('stele.stl');
  await page.locator('#projectNameInput').fill('Familie Beispiel');
  await page.locator('#projectNoteInput').fill('Grab 12');

  await app.openTab('light');
  await page.locator('.lightBtn[data-light="evening"]').click();
  await page.locator('#sunAzimuthSlider').fill('210');

  await app.openTab('stone');
  await page.locator('#texInput').setInputFiles(await app.image(32, 32, '#884422', 'farbe.png'));
  await expect.poll(async () => (await app.project()).variants[0].parts[0].textures.map).toBeTruthy();
  await app.openTab('variants');
  await page.locator('#variantAddBtn').click();
  await app.openTab('stone');
  await page.locator('.finishBtn[data-finish="brushed"]').click();

  await app.openTab('photo');
  await app.loadPhoto(await app.image(800, 600, '#77aa88'));
  for (const [x, y] of [[0.2, 0.9], [0.8, 0.9], [0.65, 0.45], [0.35, 0.45]]) await app.tapPhoto(x, y);
  await page.locator('#photoAdjustBtn').click();
  await page.locator('#graveWidthInput').fill('100');
}

async function saveProject(page) {
  await page.locator('#tab-project').click();
  await page.locator('#saveProjectBtn').click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#saveDialog button[value="save"]').click()
  ]);
  return { name: download.suggestedFilename(), path: await download.path() };
}

// Dateinamen im Archiv werden beim Speichern neu durchgezählt
const withoutFileNumbers = data => JSON.parse(JSON.stringify(data).replace(/\/\d+_/g, '/'));

test('Gespeichertes Projekt kommt nach dem Laden vollständig zurück', async ({ app, page }) => {
  await buildProject(app, page);
  const before = withoutFileNumbers(await app.project());
  expect(before.photo.corners).toHaveLength(4);
  expect(before.variants.map(v => v.parts[0].finishKey)).toEqual(['polished', 'brushed']);
  const saved = await saveProject(page);
  expect(saved.name).toBe('familie-beispiel.projekt.zip');

  await app.open();
  expect(await app.project()).not.toEqual(before);
  await app.loadProject(await asUpload(saved));
  await expect(notice(page)).toContainText('vollständig wiederhergestellt');
  expect(withoutFileNumbers(await app.project())).toEqual(before);
  expect(await app.undoSteps()).toBe(0);
});

async function asUpload({ name, path }) {
  const { readFile } = await import('node:fs/promises');
  return { name, mimeType: 'application/zip', buffer: await readFile(path) };
}

test('Projekt der Version 2 (JSON, 25.12.2026) lässt sich laden', async ({ app, page }) => {
  // Damals lag das Modell nicht in der Datei, es wird zuerst von Hand geladen
  await app.loadModel(boxStl('stele_cm.stl', 60, 90, 14));
  await app.expectModel('stele_cm.stl');
  await app.loadProject(beispiel('alt-v2.projekt.json'));
  await expect(notice(page)).toContainText('vollständig wiederhergestellt');

  const data = await app.project();
  expect(data).toMatchObject({
    projectName: 'Altprojekt v2',
    customerNote: 'Notiz v2',
    transform: { sinkDepthMeters: 0.08 },
    settings: { lightingPreset: 'sunny', sunAzimuthDeg: 120 }
  });
  expect(data.variants).toHaveLength(1);
  expect(data.variants[0].parts[0]).toMatchObject({ finishKey: 'flamed', tileSizeMeters: 0.4, uvRotationDeg: 45 });
  expect(data.inscriptions.items.map(item => item.text)).toEqual(['Unvergessen']);
});

test('Projekt der Version 2 ohne geladenes Modell nennt die fehlende Datei', async ({ app, page }) => {
  await app.loadProject(beispiel('alt-v2.projekt.json'));
  await expect(notice(page)).toContainText('„stele_cm.stl“ bitte manuell laden');
});

test('Projekt der Version 3 (ZIP, 28.12.2026) lässt sich laden', async ({ app, page }) => {
  await app.loadProject(beispiel('alt-v3.projekt.zip'));
  await expect(notice(page)).toContainText('vollständig wiederhergestellt');

  const data = await app.project();
  expect(data).toMatchObject({
    projectName: 'Altprojekt v3',
    modelInfo: { fileName: 'stele_cm.stl', dimensionsCm: { x: 60, y: 90, z: 14 } },
    settings: { lightingPreset: 'sunny', sunAzimuthDeg: 120 },
    activeVariant: 'B'
  });
  const parts = data.variants.map(variant => variant.parts[0]);
  expect(parts.map(part => part.finishKey)).toEqual(['flamed', 'polished']);
  for (const part of parts) {
    expect(part.textures.map.file).toMatch(/farbe\.png$/);
    expect(part.finishMaps[part.finishKey].normalMap.file).toMatch(/struktur\.png$/);
  }
  expect(data.inscriptions.items.map(item => item.text)).toEqual(['Unvergessen']);
});

test('Ungültige Projektdateien werden abgelehnt, der Stand bleibt', async ({ app, page }) => {
  await page.locator('#projectNameInput').fill('Bleibt');
  const upload = (name, text) => ({ name, mimeType: 'application/json', buffer: Buffer.from(text) });
  await app.loadProject(upload('leer.projekt.json', '{"a":1}'));
  await expect(page.locator('#errBox')).toHaveText('Projektdatei hat nicht das erwartete Format.');
  await app.loadProject(upload('kaputt.projekt.json', 'hallo'));
  await expect(page.locator('#errBox')).toHaveText('Projektdatei ungültig: Sie enthält keine lesbaren Projektdaten.');
  expect((await app.project()).projectName).toBe('Bleibt');
});

test('Projekt laden fragt nach, wenn schon gearbeitet wurde', async ({ app, page }) => {
  await page.locator('#projectNameInput').fill('Meine Arbeit');
  app.answer = false;
  await app.loadProject(beispiel('alt-v3.projekt.zip'));
  await expect.poll(() => app.questions.length).toBe(1);
  expect((await app.project()).projectName).toBe('Meine Arbeit');
});

test('Automatisch gesicherter Stand wird nach dem Neuladen angeboten', async ({ app, page }) => {
  await app.loadModel(boxStl('stele.stl', 60, 90, 14));
  await app.expectModel('stele.stl');
  await page.locator('#projectNameInput').fill('Gesichert');
  await expect(page.locator('#autosaveInfo')).toContainText('Automatisch gesichert um', { timeout: 15_000 });
  await expect.poll(() => page.evaluate(async () => {
    const { STORES, requestResult, transact } = await import('/js/storage.js');
    const session = await transact([STORES.sessions], 'readonly', tx => requestResult(tx.objectStore(STORES.sessions).get('current')));
    return session?.data.projectName;
  }), { timeout: 15_000 }).toBe('Gesichert');

  await app.open();
  await expect(page.locator('#restoreText')).toContainText('„Gesichert“');
  await page.locator('#restoreBtn').click();
  await app.expectModel('stele.stl');
  await expect(notice(page)).toContainText('vollständig wiederhergestellt');
  expect((await app.project()).projectName).toBe('Gesichert');
});
