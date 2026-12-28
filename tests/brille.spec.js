import { fileURLToPath } from 'node:url';
import { test, expect, beispiel } from './helpers.js';

const IWER = fileURLToPath(import.meta.resolve('iwer/build/iwer.min.js'));

// Simulierte Brille mit zwei Controllern (IWER). Ersetzt keinen Test auf der echten Brille.
async function openWithHeadset(app, page) {
  await page.addInitScript({ path: IWER });
  await page.addInitScript(() => {
    window.headset = new window.IWER.XRDevice(window.IWER.metaQuest3);
    window.headset.installRuntime({ forceInstall: true });
    window.headset.position.set(0, 1.6, 0);
  });
  await app.open();
  await page.locator('#xrButton').click();
  await expect.poll(() => scene(page, ({ renderer }) => renderer.xr.isPresenting)).toBe(true);
}

const scene = (page, read) => page.evaluate(`import('/js/scene.js').then(${read})`);

test('AR-Sitzung: starten, laufend zeichnen, beenden', async ({ app, page }) => {
  await openWithHeadset(app, page);
  const frames = () => scene(page, ({ renderer }) => renderer.info.render.frame);
  const before = await frames();
  await expect.poll(async () => await frames() - before, { timeout: 5000 }).toBeGreaterThan(20);

  const head = await scene(page, ({ getHeadPose }) => getHeadPose().position.toArray());
  expect(head[0], 'Mitte zwischen den Augen').toBeCloseTo(0, 3);
  expect(head[1]).toBeCloseTo(1.6, 3);

  await scene(page, ({ renderer }) => renderer.xr.getSession().end());
  await expect.poll(() => scene(page, ({ renderer }) => renderer.xr.isPresenting)).toBe(false);
  await expect(page.locator('#errBox')).toHaveText('');
});

test('AR-Sitzung: Stein mit dem Controller greifen und verschieben', async ({ app, page }) => {
  await openWithHeadset(app, page);
  const modelX = () => scene(page, ({ modelGroup }) => modelGroup.position.x);
  const setController = (x, squeeze) => page.evaluate(([px, value]) => {
    const { right } = window.headset.controllers;
    right.position.set(px, 1.3, -0.2);
    right.updateButtonValue('squeeze', value);
  }, [x, squeeze]);

  await setController(0.2, 0);
  await page.waitForTimeout(300);
  await setController(0.2, 1);
  await page.waitForTimeout(300);
  await setController(0.4, 1);
  await expect.poll(modelX).toBeCloseTo(0.2, 2);
  await setController(0.4, 0);
});

test('Brillenmenü: Inschrift über die Tastatur ändern, Verlassen der Seite beendet die Auswahl', async ({ app, page }) => {
  await openWithHeadset(app, page);
  await app.loadProject(beispiel('alt-v3.projekt.zip'));
  const readState = () => page.evaluate(async () => {
    const { state } = await import('/js/state.js');
    return { text: state.inscriptions[0]?.text, editing: state.editingInscriptionId !== null, steps: state.undoStack.length };
  });
  await expect.poll(async () => (await readState()).text).toBe('Unvergessen');

  // Knöpfe erscheinen erst, wenn die Tafel neu gezeichnet ist
  const press = async id => {
    await page.waitForTimeout(200);
    await page.evaluate(async name => (await import('/js/menu-panel.js')).pressMenuButton(name), id);
  };
  for (const id of ['page-inscription', 'ins-select-plus', 'ins-text', 'key-and', 'key-done']) await press(id);
  expect(await readState()).toEqual({ text: 'Unvergessen&', editing: true, steps: 1 });

  await press('page-light');
  expect(await readState()).toEqual({ text: 'Unvergessen&', editing: false, steps: 1 });
  await press('undo');
  await expect.poll(readState).toEqual({ text: 'Unvergessen', editing: false, steps: 0 });
});
