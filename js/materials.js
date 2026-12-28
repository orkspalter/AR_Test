import * as THREE from 'three';
import { CM_TO_METERS, FINISH_PRESETS, RELIEF_TILE_METERS } from './config.js';
import { state, dom, getPrimaryPart, getTargetParts } from './state.js';
import { MAX_DATA_TEX, MAX_GPU_TEX, MAX_ANISO, requestRender } from './scene.js';
import { isClippingActiveNow, groundClipPlane } from './ground.js';
import { syncUIWithSelectedPart } from './models.js';
import { pushUndoSnapshot } from './project.js';

const BASE_STONE_COLOR = 0x9e9b95;
const TEXTURED_STONE_COLOR = 0xe5e5e5;
export const DATA_SLOTS = ['normalMap', 'roughnessMap'];
export const TEXTURE_SLOTS = ['map', ...DATA_SLOTS];
const RELIEF_SOURCES = Object.values(FINISH_PRESETS).flatMap(({ relief }) => Object.values(relief ?? {}));

export function createBaseStoneMaterial() {
  const clippingActive = isClippingActiveNow();
  return new THREE.MeshPhysicalMaterial({
    color: BASE_STONE_COLOR,
    roughness: 0.18,
    metalness: 0.02,
    clearcoat: 0.45,
    clearcoatRoughness: 0.14,
    reflectivity: 0.80,
    clippingPlanes: clippingActive ? [groundClipPlane] : [],
    clipShadows: clippingActive
  });
}

export function disposeTextureIfUnused(texToDispose) {
  if (!texToDispose) return;
  const stillInUse = state.modelParts.some(p =>
    p.material.map === texToDispose ||
    p.material.normalMap === texToDispose ||
    p.material.roughnessMap === texToDispose
  );
  if (!stillInUse) texToDispose.dispose();
}

function setTexture(material, slot, tex) {
  const oldTex = material[slot];
  material[slot] = tex;
  material.needsUpdate = true;
  requestRender();
  if (oldTex !== tex) disposeTextureIfUnused(oldTex);
}

// Rauer Stein streut mehr Licht und wirkt heller als polierter
function updateColorFactor(material, finishKey) {
  material.color.setHex(material.map ? TEXTURED_STONE_COLOR : BASE_STONE_COLOR)
    .multiplyScalar(FINISH_PRESETS[finishKey].brightness);
}

// Setzt die Farbtextur samt Quelle (File oder Pfad). Über die Quelle lädt Undo sie später neu.
export function setColorTexture(part, tex, source) {
  setTexture(part.material, 'map', tex);
  part.colorSource = tex ? source : null;
  updateColorFactor(part.material, part.finishKey);
  pruneTextureCache();
}

// Eigene Textur-Instanz (Wrapping unabhängig), die sich Bilddaten und Grafikspeicher mit dem Original teilt
export function shareTexture(tex, wrapMode) {
  const own = tex.clone();
  own.wrapS = wrapMode;
  own.wrapT = wrapMode;
  own.version = tex.version; // needsUpdate würde die geteilten Bilddaten unnötig neu hochladen
  return own;
}

// Bereits dekodierte Bilder: { source, isColor, promise }. So liegt dasselbe Bild nur einmal im Speicher,
// auch wenn mehrere Bauteile oder Varianten es verwenden.
let textureCache = [];

export function loadTextureFromSource(source, slot, wrapMode) {
  const isColor = slot === 'map';
  let entry = textureCache.find(e => e.source === source && e.isColor === isColor);
  if (!entry) {
    const isFile = source instanceof Blob;
    const promise = loadImageAsTexture(isFile ? URL.createObjectURL(source) : source, isColor, wrapMode, isFile);
    entry = { source, isColor, promise };
    textureCache.push(entry);
    promise.catch(() => { textureCache = textureCache.filter(e => e !== entry); });
  }
  return entry.promise.then(({ tex, width, height }) => ({ tex: shareTexture(tex, wrapMode), width, height }));
}

// Alle Bildquellen eines Bauteils, auch die der gerade nicht gezeigten Bearbeitungen
export function getPartSources({ colorSource, finishMaps }) {
  return [colorSource, ...Object.values(finishMaps).flatMap(maps => Object.values(maps))].filter(Boolean);
}

export function pruneTextureCache() {
  const used = new Set(RELIEF_SOURCES);
  [state.modelParts, ...state.variants.map(v => v.parts ?? [])].flat()
    .forEach(part => getPartSources(part).forEach(source => used.add(source)));
  textureCache = textureCache.filter(entry => used.has(entry.source));
}

// Danach muss applyFinishToParts folgen, bis dahin zeigt das Bauteil noch die alte Struktur
export function resetPartMaterial(part) {
  part.finishMaps = {};
  part.libraryIndex = -1;
  part.libraryKey = '';
  part.hasManualColor = false;
  part.baseLabel = 'Standard-Oberfläche';
  setColorTexture(part, null, null);
}

export function updateMetricUVsForPart(part) {
  const geometry = part.mesh.geometry;
  if (!geometry || !geometry.attributes.position) return;

  const pos = geometry.attributes.position;
  const uvs = new Float32Array(pos.count * 2);
  const factor = CM_TO_METERS / part.tileSizeMeters;
  const rad = THREE.MathUtils.degToRad(part.uvRotationDeg);
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  const writeRotatedUV = (idx, rawU, rawV) => {
    uvs[idx * 2] = rawU * cos - rawV * sin;
    uvs[idx * 2 + 1] = rawU * sin + rawV * cos;
  };

  if (!geometry.index && pos.count % 3 === 0) {
    const pA = new THREE.Vector3(), pB = new THREE.Vector3(), pC = new THREE.Vector3();
    const cb = new THREE.Vector3(), ab = new THREE.Vector3();

    for (let i = 0; i < pos.count; i += 3) {
      pA.fromBufferAttribute(pos, i);
      pB.fromBufferAttribute(pos, i + 1);
      pC.fromBufferAttribute(pos, i + 2);

      cb.subVectors(pC, pB);
      ab.subVectors(pA, pB);
      cb.cross(ab);

      const nx = Math.abs(cb.x);
      const ny = Math.abs(cb.y);
      const nz = Math.abs(cb.z);

      for (let k = 0; k < 3; k++) {
        const idx = i + k;
        const x = pos.getX(idx), y = pos.getY(idx), z = pos.getZ(idx);
        if (nx >= ny && nx >= nz) writeRotatedUV(idx, z * factor, y * factor);
        else if (ny >= nx && ny >= nz) writeRotatedUV(idx, x * factor, z * factor);
        else writeRotatedUV(idx, x * factor, y * factor);
      }
    }
  } else {
    if (!geometry.attributes.normal) geometry.computeVertexNormals();
    const norm = geometry.attributes.normal;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      const nx = Math.abs(norm.getX(i)), ny = Math.abs(norm.getY(i)), nz = Math.abs(norm.getZ(i));
      if (nx >= ny && nx >= nz) writeRotatedUV(i, z * factor, y * factor);
      else if (ny >= nx && ny >= nz) writeRotatedUV(i, x * factor, z * factor);
      else writeRotatedUV(i, x * factor, y * factor);
    }
  }

  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.attributes.uv.needsUpdate = true;
  DATA_SLOTS.forEach(slot => scaleRelief(part.material[slot], part.tileSizeMeters));
}

// Mitgelieferte Strukturen behalten ihre natürliche Größe, wenn sich die Kachelgröße des Steins ändert
function scaleRelief(tex, tileSizeMeters) {
  if (tex?.userData.isRelief) tex.repeat.setScalar(tileSizeMeters / RELIEF_TILE_METERS);
}

export function setPartWrapMode(part, mode) {
  part.wrapMode = mode;
  TEXTURE_SLOTS.map(slot => part.material[slot]).forEach(tex => {
    if (!tex || tex.userData.isRelief) return;
    tex.wrapS = mode;
    tex.wrapT = mode;
    tex.needsUpdate = true;
  });
}

export function createSafeCanvasFromImage(img, maxDim) {
  const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, w, h);
  return canvas;
}

function loadImageAsTexture(src, isColorMap, wrapMode, revokeAfterLoad = false) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const safeCanvas = createSafeCanvasFromImage(img, isColorMap ? MAX_GPU_TEX : MAX_DATA_TEX);
      if (revokeAfterLoad) URL.revokeObjectURL(src);
      const tex = new THREE.CanvasTexture(safeCanvas);
      tex.wrapS = wrapMode;
      tex.wrapT = wrapMode;
      tex.colorSpace = isColorMap ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      tex.anisotropy = MAX_ANISO;
      tex.needsUpdate = true;
      resolve({ tex, width: safeCanvas.width, height: safeCanvas.height });
    };
    img.onerror = () => {
      if (revokeAfterLoad) URL.revokeObjectURL(src);
      reject(new Error(`Bild konnte nicht geladen werden: ${src}`));
    };
    img.src = src;
  });
}

export function setTileSizeMeters(newMeters) {
  const clamped = Math.min(2.00, Math.max(0.10, newMeters));
  const targets = getTargetParts();
  if (targets.length === 0) return;

  targets.forEach(part => {
    part.tileSizeMeters = clamped;
    updateMetricUVsForPart(part);
  });
  syncUIWithSelectedPart();
}

// Neueste Anforderung je Material: Bei schnellem Umschalten zählt nur die letzte
const finishRequests = new WeakMap();

// Zeigt die eigenen Maps der Bearbeitung, sonst die mitgelieferte Struktur
async function showFinish(part) {
  const { material, finishKey, finishMaps, wrapMode } = part;
  const preset = FINISH_PRESETS[finishKey];
  const own = finishMaps[finishKey] ?? {};
  const request = {};
  finishRequests.set(material, request);

  const loadRelief = async slot => {
    const source = preset.relief?.[slot];
    if (!source) return null;
    const { tex } = await loadTextureFromSource(source, slot, THREE.RepeatWrapping);
    tex.userData.isRelief = true;
    return tex;
  };
  const loadSlot = slot => (own[slot]
    ? loadTextureFromSource(own[slot], slot, wrapMode).then(({ tex }) => tex)
    : loadRelief(slot));

  const results = await Promise.allSettled(DATA_SLOTS.map(loadSlot));
  if (finishRequests.get(material) !== request) return;

  DATA_SLOTS.forEach((slot, i) => {
    const tex = results[i].value ?? null;
    scaleRelief(tex, part.tileSizeMeters);
    setTexture(material, slot, tex);
  });
  // Eine Roughness-Map enthält den Glanz bereits vollständig
  material.roughness = material.roughnessMap ? 1 : preset.roughness;
  material.clearcoat = material.roughnessMap ? 0 : preset.clearcoat;
  updateColorFactor(material, finishKey);

  const failed = results.find(({ status }) => status === 'rejected');
  if (failed) throw failed.reason;
}

export async function applyFinishToParts(key, targets) {
  if (!FINISH_PRESETS[key]) return;
  await Promise.all(targets.map(part => {
    part.finishKey = key;
    return showFinish(part);
  }));
}

export async function applyFinish(key) {
  pushUndoSnapshot(`Bearbeitung: ${FINISH_PRESETS[key] ? FINISH_PRESETS[key].label : key}`);
  dom.errBox.textContent = '';
  const shown = applyFinishToParts(key, getTargetParts());
  syncUIWithSelectedPart();
  try {
    await shown;
  } catch (err) {
    dom.errBox.textContent = err.message;
  }
}

export function rotateUVGrain(deltaDeg = 45) {
  pushUndoSnapshot(`Maserung +${deltaDeg}°`);
  getTargetParts().forEach(part => {
    part.uvRotationDeg = (part.uvRotationDeg + deltaDeg) % 360;
    updateMetricUVsForPart(part);
  });
  syncUIWithSelectedPart();
}

export function updateTextureWrapping(mode) {
  pushUndoSnapshot(mode === THREE.MirroredRepeatWrapping ? 'Kachelung: Gespiegelt' : 'Kachelung: Nahtlos');
  getTargetParts().forEach(part => {
    setPartWrapMode(part, mode);
  });
  syncUIWithSelectedPart();
}

export async function applyManualColorFile(file) {
  pushUndoSnapshot(`Color-Map: ${file.name}`);
  const myToken = ++state.materialLoadToken;
  dom.statusLine.textContent = `Lade Color-Map (${file.name})...`;

  try {
    const targets = getTargetParts();
    for (const part of targets) {
      const { tex, width, height } = await loadTextureFromSource(file, 'map', part.wrapMode);
      if (myToken !== state.materialLoadToken) { tex.dispose(); return; }
      // Die Maps des bisherigen Bibliothekssteins passen nicht zur neuen Farbe
      if (part.libraryKey) part.finishMaps = {};
      part.libraryIndex = -1;
      part.libraryKey = '';
      part.hasManualColor = true;
      part.baseLabel = `${file.name} (${width}×${height})`;
      setColorTexture(part, tex, file);
      await applyFinishToParts(part.finishKey, [part]);
    }
    if (myToken === state.materialLoadToken) syncUIWithSelectedPart();
  } catch (err) {
    if (myToken === state.materialLoadToken) dom.errBox.textContent = err.message;
  }
}

// Eigene Normal- oder Roughness-Map für die gerade gewählte Bearbeitung
export async function applyManualFinishFile(slot, file) {
  const { finishKey } = getPrimaryPart();
  const title = `${slot === 'normalMap' ? 'Normal' : 'Roughness'}-Map für „${FINISH_PRESETS[finishKey].label}“`;
  pushUndoSnapshot(`${title}: ${file.name}`);
  const myToken = ++state.materialLoadToken;
  dom.statusLine.textContent = `Lade ${title} (${file.name})...`;

  try {
    const targets = getTargetParts();
    await loadTextureFromSource(file, slot, THREE.RepeatWrapping);
    if (myToken !== state.materialLoadToken) return;
    targets.forEach(part => {
      part.finishMaps = { ...part.finishMaps, [finishKey]: { ...part.finishMaps[finishKey], [slot]: file } };
    });
    await Promise.all(targets.map(showFinish));
    if (myToken === state.materialLoadToken) syncUIWithSelectedPart();
  } catch (err) {
    if (myToken === state.materialLoadToken) dom.errBox.textContent = err.message;
  }
}

// Zurück zur mitgelieferten Struktur
export async function clearFinishMaps() {
  const { finishKey } = getPrimaryPart();
  const targets = getTargetParts().filter(part => part.finishMaps[finishKey]);
  if (targets.length === 0) return;
  pushUndoSnapshot(`Eigene Maps für „${FINISH_PRESETS[finishKey].label}“ entfernt`);
  targets.forEach(part => {
    const { [finishKey]: removed, ...others } = part.finishMaps;
    part.finishMaps = others;
  });
  await Promise.all(targets.map(showFinish));
  pruneTextureCache();
  syncUIWithSelectedPart();
}

// Farbe und eigene Maps eines Bibliothekseintrags
export const getStoneFiles = ({ color, maps }) => getPartSources({ colorSource: color, finishMaps: maps });

// Ältere Projekte speicherten statt der ID den Pfad oder Namen, ganz alte nur die Position in der Liste
export function findLibraryIndexForSavedPart({ libraryKey: key, libraryIndex: idx }) {
  if (!key) return state.stoneLibrary[idx] ? idx : -1;
  for (const field of ['id', 'color', 'name']) {
    const found = state.stoneLibrary.findIndex(item => item[field] === key);
    if (found >= 0) return found;
  }
  return -1;
}

export async function applyLibraryPresetToParts(index, targets, expectedToken = undefined) {
  if (state.stoneLibrary.length === 0 || targets.length === 0) return;
  const libIdx = (index + state.stoneLibrary.length) % state.stoneLibrary.length;
  const item = state.stoneLibrary[libIdx];
  const { name: title, color, maps, tileCm, wrap } = item;
  const targetWrap = (wrap === 'mirror' || wrap === 'mirrored')
    ? THREE.MirroredRepeatWrapping
    : (wrap === 'repeat' ? THREE.RepeatWrapping : null);

  // Erst alles laden, damit bei einem Fehler das bisherige Material vollständig stehen bleibt
  const finishKeyFor = part => item.finish ?? part.finishKey;
  const shownMaps = [...new Set(targets.map(finishKeyFor))].flatMap(key => Object.entries(maps[key] ?? {}));
  const [colorRes] = await Promise.all([
    color ? loadTextureFromSource(color, 'map', targetWrap ?? targets[0].wrapMode) : null,
    ...shownMaps.map(([slot, source]) => loadTextureFromSource(source, slot, THREE.RepeatWrapping))
  ]);
  if (expectedToken !== undefined && expectedToken !== state.materialLoadToken) {
    colorRes?.tex.dispose();
    return;
  }

  await Promise.all(targets.map((part, partIdx) => {
    if (targetWrap) part.wrapMode = targetWrap;
    part.finishMaps = maps;
    part.finishKey = finishKeyFor(part);
    part.libraryIndex = libIdx;
    part.libraryKey = item.id;
    part.hasManualColor = false;
    if (colorRes) {
      // Eigene Textur-Instanz je Bauteil (Bilddaten bleiben geteilt), damit Wrapping unabhängig ist
      const isOwn = partIdx === 0 && colorRes.tex.wrapS === part.wrapMode;
      setColorTexture(part, isOwn ? colorRes.tex : shareTexture(colorRes.tex, part.wrapMode), color);
      part.baseLabel = `${title} (${colorRes.width}×${colorRes.height})`;
    }
    if (typeof tileCm === 'number' && tileCm > 0) {
      part.tileSizeMeters = tileCm / 100;
      updateMetricUVsForPart(part);
    }
    return applyFinishToParts(part.finishKey, [part]);
  }));
}

export async function applyLibraryPreset(index) {
  if (state.stoneLibrary.length === 0) return;
  state.currentLibIndex = (index + state.stoneLibrary.length) % state.stoneLibrary.length;
  const title = state.stoneLibrary[state.currentLibIndex].name;
  pushUndoSnapshot(`Material: ${title}`);
  const myToken = ++state.materialLoadToken;

  dom.statusLine.textContent = `Lade Bibliothek: ${title}...`;
  dom.errBox.textContent = '';

  try {
    await applyLibraryPresetToParts(state.currentLibIndex, getTargetParts(), myToken);
    if (myToken !== state.materialLoadToken) return;
    syncUIWithSelectedPart();
    // Auch die Maps der übrigen Bearbeitungen in den Offline-Speicher holen
    getStoneFiles(state.stoneLibrary[state.currentLibIndex]).forEach(path => { fetch(path).catch(() => {}); });
  } catch (err) {
    if (myToken === state.materialLoadToken) dom.errBox.textContent = err.message;
  }
}
