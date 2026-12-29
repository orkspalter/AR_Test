import * as THREE from 'three';
import { FINISH_PRESETS, slugify } from './config.js';
import { state, dom, getPrimaryPart } from './state.js';
import { createZip, downloadBlob } from './archive.js';
import { camera, modelGroup, pivotGroup, renderer, scene } from './scene.js';
import { renderWithoutGuides } from './ground.js';
import { rawLibrary } from './library.js';
import { createSafeCanvasFromImage, loadTextureFromSource } from './materials.js';
import { showProjectNotice } from './notice.js';

// ==========================================================================
// Aktuellen Stein oder aktuelles Modell als ZIP für die Bibliothek ausgeben
//
// Das ZIP enthält verkleinerte Dateien in der richtigen Ordnerstruktur samt ergänzter JSON-Datei
// und wird entpackt auf GitHub hochgeladen (siehe BIBLIOTHEK.md).
// ==========================================================================
const TEXTURE_PX = 2048;
// Auf großen Kacheln verteilen sich die Pixel auf mehr Fläche, in der Brille wirkte der Stein aus der Nähe weich
const LARGE_TILE_CM = 100;
const LARGE_TILE_TEXTURE_PX = 4096;
const PREVIEW_PX = 192;
const COLOR_QUALITY = 0.85;
const DATA_QUALITY = 0.92; // Kompressionsfehler in Normal-Maps wären als Wellen im Glanz sichtbar
const BROWSER_UPLOAD_LIMIT_MB = 25;
const GITHUB_FILE_LIMIT_MB = 100;

const toMb = bytes => bytes / 1024 / 1024;

async function toWebp(image, maxPx, quality) {
  const canvas = createSafeCanvasFromImage(image, maxPx);
  const blob = await new Promise(resolve => { canvas.toBlob(resolve, 'image/webp', quality); });
  if (blob?.type !== 'image/webp') throw new Error('Dieser Browser kann keine WebP-Bilder schreiben (bitte Chrome oder Edge verwenden).');
  return blob;
}

function askName(kind, suggestion) {
  return window.prompt(`Name für die Bibliothek (${kind}):`, suggestion)?.trim();
}

// Ersetzt einen Eintrag mit gleicher ID, sonst wird er angehängt. Der Eintrag bleibt für weitere Exporte gemerkt.
function addEntry(key, entry) {
  const list = rawLibrary[key];
  const idx = list.findIndex(item => item.id === entry.id);
  if (idx >= 0) list[idx] = entry;
  else list.push(entry);
  return new Blob([JSON.stringify({ [key]: list }, null, 2)], { type: 'application/json' });
}

async function downloadEntry(key, entry, files) {
  const zip = await createZip([...files, { name: `${key}.json`, blob: addEntry(key, entry) }]);
  downloadBlob(zip, `bibliothek-${entry.id}.zip`);

  const largestMb = toMb(Math.max(...files.map(({ blob }) => blob.size)));
  let hint = '';
  if (largestMb > GITHUB_FILE_LIMIT_MB) hint = `\nAchtung: Die größte Datei hat ${Math.round(largestMb)} MB. GitHub nimmt höchstens ${GITHUB_FILE_LIMIT_MB} MB an.`;
  else if (largestMb > BROWSER_UPLOAD_LIMIT_MB) hint = `\nAchtung: Die größte Datei hat ${Math.round(largestMb)} MB. Über den Browser nimmt GitHub höchstens ${BROWSER_UPLOAD_LIMIT_MB} MB an.`;
  const size = toMb(zip.size).toFixed(1).replace('.', ',');
  showProjectNotice(`„${entry.name}“ exportiert (${size} MB). ZIP entpacken und den Inhalt auf GitHub hochladen.${hint}`);
}

async function runExport(key, exporter) {
  dom.errBox.textContent = '';
  try {
    if (!rawLibrary[key]) throw new Error(`${key}.json konnte nicht gelesen werden, bestehende Einträge gingen sonst verloren.`);
    await exporter();
  } catch (err) {
    dom.errBox.textContent = `Export nicht möglich: ${err?.message || String(err)}`;
  }
}

export function exportStone() {
  return runExport('steine', async () => {
    const part = getPrimaryPart();
    const { map } = part.material;
    if (!map) throw new Error('Bitte zuerst unter „Eigene Farbe“ eine Farbtextur laden.');
    const name = askName('Material', part.baseLabel.replace(/ \(\d+×\d+\)$/, '').replace(/\.[^.]+$/, ''));
    if (!name) return;

    const id = slugify(name, 'stein');
    const folder = `steine/${id}`;
    const tileCm = Math.round(part.tileSizeMeters * 100);
    const colorPx = tileCm >= LARGE_TILE_CM ? LARGE_TILE_TEXTURE_PX : TEXTURE_PX;
    const files = [
      { name: `${folder}/farbe.webp`, blob: await toWebp(map.image, colorPx, COLOR_QUALITY) },
      { name: `${folder}/vorschau.webp`, blob: await toWebp(map.image, PREVIEW_PX, COLOR_QUALITY) }
    ];
    const entry = { id, name, color: `./${folder}/farbe.webp`, preview: `./${folder}/vorschau.webp` };
    // Eigene Maps je Bearbeitung. Ohne eigene Maps nimmt der Viewer seine mitgelieferten Strukturen.
    for (const [finishKey, own] of Object.entries(part.finishMaps)) {
      for (const [slot, name] of [['normalMap', 'normal'], ['roughnessMap', 'roughness']]) {
        if (!own[slot]) continue;
        const { tex } = await loadTextureFromSource(own[slot], slot, THREE.RepeatWrapping);
        const file = `${folder}/${slugify(FINISH_PRESETS[finishKey].label)}-${name}.webp`;
        files.push({ name: file, blob: await toWebp(tex.image, TEXTURE_PX, DATA_QUALITY) });
        entry.maps ??= {};
        entry.maps[finishKey] = { ...entry.maps[finishKey], [name]: `./${file}` };
      }
    }
    entry.tileCm = tileCm;
    entry.finish = part.finishKey;
    if (part.wrapMode === THREE.MirroredRepeatWrapping) entry.wrap = 'mirror';
    await downloadEntry('steine', entry, files);
  });
}

// Zeichnet nur das Modell in die Ecke der Zeichenfläche und schneidet das Quadrat aus
function renderModelPreview() {
  const size = renderer.getSize(new THREE.Vector2());
  const side = Math.min(size.x, size.y);
  const sphere = new THREE.Box3().setFromObject(pivotGroup).getBoundingSphere(new THREE.Sphere());
  const previewCamera = new THREE.PerspectiveCamera(30, 1, 0.01, 100);
  const distance = sphere.radius / Math.sin(THREE.MathUtils.degToRad(15));
  previewCamera.position.set(0.5, 0.3, 1).normalize().multiplyScalar(distance)
    .applyQuaternion(modelGroup.quaternion).add(sphere.center);
  previewCamera.lookAt(sphere.center);

  const { background } = scene;
  scene.background = null;
  renderer.setViewport(0, 0, side, side);
  renderWithoutGuides(() => renderer.render(scene, previewCamera));

  const ratio = renderer.domElement.height / size.y;
  const pixels = Math.round(side * ratio);
  const canvas = document.createElement('canvas');
  canvas.width = pixels;
  canvas.height = pixels;
  canvas.getContext('2d').drawImage(renderer.domElement, 0, renderer.domElement.height - pixels, pixels, pixels, 0, 0, pixels, pixels);

  renderer.setViewport(0, 0, size.x, size.y);
  scene.background = background;
  renderer.render(scene, camera);
  return canvas;
}

export function exportModel() {
  return runExport('modelle', async () => {
    const file = state.currentModelFile;
    if (!file) throw new Error('Bitte zuerst ein Modell laden.');
    if (renderer.xr.isPresenting) throw new Error('Bitte zuerst die AR/VR-Sitzung beenden.');
    const name = askName('Modell', file.name.replace(/\.[^.]+$/, ''));
    if (!name) return;

    const id = slugify(name, 'modell');
    const modelPath = `modelle/${id}.${file.name.split('.').pop().toLowerCase()}`;
    const previewPath = `modelle/${id}.webp`;
    await downloadEntry('modelle', { id, name, file: `./${modelPath}`, preview: `./${previewPath}` }, [
      { name: modelPath, blob: file },
      { name: previewPath, blob: await toWebp(renderModelPreview(), PREVIEW_PX, COLOR_QUALITY) }
    ]);
  });
}
