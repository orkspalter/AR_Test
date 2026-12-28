import { test as base, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';

export { expect };
export const beispiel = name => fileURLToPath(new URL(`beispiele/${name}`, import.meta.url));

// ==========================================================================
// Testseite: app.open() startet die Seite, jeder unerwartete Skriptfehler lässt den Test scheitern
// ==========================================================================
export const test = base.extend({
  app: async ({ page }, use) => {
    const app = new App(page);
    await use(app);
    expect(app.scriptErrors, 'Skriptfehler auf der Seite').toEqual([]);
  }
});

class App {
  constructor(page) {
    this.page = page;
    this.scriptErrors = [];
    this.questions = []; // Texte der Rückfragen
    this.answer = true;
    page.on('pageerror', err => this.scriptErrors.push(err.message));
    page.on('dialog', dialog => {
      this.questions.push(dialog.message());
      return this.answer ? dialog.accept() : dialog.dismiss();
    });
  }

  async open(query = '') {
    await this.page.goto(`./${query}`);
    await this.page.waitForFunction(() => window.__viewerStarted);
    // Bibliothek geladen: erst dann ist die Seite in Ruhe
    await expect.poll(() => this.page.evaluate(async () => {
      const { rawLibrary } = await import('/js/library.js');
      return Boolean(rawLibrary.steine && rawLibrary.modelle);
    })).toBe(true);
  }

  openTab(name) {
    return this.page.locator(`#tab-${name}`).click();
  }

  // Vollständiger Projektstand, wie er auch gespeichert würde
  project() {
    return this.page.evaluate(async () => {
      const { collectProject } = await import('/js/project.js');
      const { savedAt, ...data } = collectProject().data;
      return data;
    });
  }

  undoSteps() {
    return this.page.evaluate(async () => (await import('/js/state.js')).state.undoStack.length);
  }

  async undo() {
    await this.page.locator('#undoBtn').click();
    await expect.poll(() => this.page.evaluate(async () => (await import('/js/state.js')).state.undoInProgress)).toBe(false);
  }

  async loadModel(file) {
    await this.page.locator('#modelInput').setInputFiles(file);
  }

  async loadProject(file) {
    await this.page.locator('#loadProjectInput').setInputFiles(file);
  }

  async expectModel(fileName) {
    await expect(this.page.locator('#modelFileNameLabel')).toHaveText(fileName);
    await expect.poll(async () => (await this.project()).modelInfo.fileName).toBe(fileName);
  }

  // Einfarbiges Bild als Datei
  async image(width, height, color, name = 'bild.png') {
    const base64 = await this.page.evaluate(([w, h, fill]) => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = fill;
      ctx.fillRect(0, 0, w, h);
      return canvas.toDataURL('image/png').split(',')[1];
    }, [width, height, color]);
    return { name, mimeType: 'image/png', buffer: Buffer.from(base64, 'base64') };
  }

  // Tippt im Foto der Grabstelle, x und y als Anteil des Fotos
  async tapPhoto(x, y) {
    const box = await this.page.locator('#photoCorners').boundingBox();
    await this.page.mouse.click(box.x + x * box.width, box.y + y * box.height);
  }

  async loadPhoto(file) {
    await this.page.locator('#photoInput').setInputFiles(file);
    await expect(this.page.locator('#photoCorners')).toBeVisible();
  }
}

// ==========================================================================
// 3D-Dateien
// ==========================================================================
const FACES = [
  [0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4],
  [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]
];

// Quader als STL, z zeigt nach oben wie im CAD
export function boxStl(name, width, height, depth) {
  const corners = [
    [0, 0, 0], [width, 0, 0], [width, depth, 0], [0, depth, 0],
    [0, 0, height], [width, 0, height], [width, depth, height], [0, depth, height]
  ];
  const buffer = Buffer.alloc(84 + 50 * FACES.length);
  buffer.writeUInt32LE(FACES.length, 80);
  FACES.forEach((face, i) => face.forEach((corner, k) => corners[corner].forEach((value, axis) => {
    buffer.writeFloatLE(value, 84 + 50 * i + 12 + 12 * k + 4 * axis);
  })));
  return { name, mimeType: 'model/stl', buffer };
}

// Dreieck als GLTF mit eingebetteten Daten, Maße in Metern, y zeigt nach oben
export function triangleGltf(name, width, height) {
  const points = Buffer.from(new Float32Array([0, 0, 0, width, 0, 0, 0, height, 0]).buffer);
  const gltf = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [width, height, 0] }],
    bufferViews: [{ buffer: 0, byteLength: 36 }],
    buffers: [{ uri: `data:application/octet-stream;base64,${points.toString('base64')}`, byteLength: 36 }]
  };
  return { name, mimeType: 'model/gltf+json', buffer: Buffer.from(JSON.stringify(gltf)) };
}
