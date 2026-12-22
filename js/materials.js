import * as THREE from 'three';
import { CM_TO_METERS, FINISH_PRESETS } from './config.js';
import { state, dom, getTargetParts } from './state.js';
import { MAX_GPU_TEX, MAX_ANISO } from './scene.js';
import { isClippingActiveNow, groundClipPlane } from './ground.js';
import { syncUIWithSelectedPart } from './models.js';
import { pushUndoSnapshot } from './project.js';

export function createBaseStoneMaterial() {
  const clippingActive = isClippingActiveNow();
  return new THREE.MeshPhysicalMaterial({
    color: 0x9e9b95,
    roughness: 0.18,
    metalness: 0.02,
    clearcoat: 0.45,
    clearcoatRoughness: 0.14,
    reflectivity: 0.80,
    normalScale: new THREE.Vector2(0.45, 0.45),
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

export function updateMaterialLabel(part) {
  const segments = [];
  segments.push(part.baseLabel || 'Standard-Oberfläche');
  if (part.normalLabel) segments.push(part.normalLabel);
  if (part.roughnessLabel) segments.push(part.roughnessLabel);
  part.materialLabel = segments.join(' + ');
}

export function getLibraryKey(item, idx) {
  return item.id || item.color || item.colorMap || item.name || item.titel || `idx_${idx}`;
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
}

function createSafeCanvasFromImage(img, maxDim = MAX_GPU_TEX) {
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

export function loadImageAsTexture(src, isColorMap, wrapMode, revokeAfterLoad = false) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const safeCanvas = createSafeCanvasFromImage(img, MAX_GPU_TEX);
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

export function applyFinishToParts(key, targets) {
  const preset = FINISH_PRESETS[key];
  if (!preset) return;
  targets.forEach(part => {
    part.finishKey = key;
    const hasRoughMap = Boolean(part.material.roughnessMap);

    if (hasRoughMap) {
      if (key === 'pbr') {
        part.material.roughness = 1.00;
        part.material.clearcoat = 0.00;
        part.material.clearcoatRoughness = 0.00;
        part.material.normalScale.set(1.00, 1.00);
      } else if (key === 'polished') {
        part.material.roughness = 0.65;
        part.material.clearcoat = 0.42;
        part.material.clearcoatRoughness = 0.14;
        part.material.normalScale.set(0.60, 0.60);
      } else if (key === 'honed') {
        part.material.roughness = 0.88;
        part.material.clearcoat = 0.08;
        part.material.clearcoatRoughness = 0.35;
        part.material.normalScale.set(0.95, 0.95);
      } else if (key === 'rough') {
        part.material.roughness = 1.00;
        part.material.clearcoat = 0.00;
        part.material.clearcoatRoughness = 1.00;
        part.material.normalScale.set(1.55, 1.55);
      }
    } else {
      part.material.roughness = key === 'pbr' ? 0.50 : preset.roughness;
      part.material.clearcoat = preset.clearcoat;
      part.material.clearcoatRoughness = preset.clearcoatRoughness;
      part.material.normalScale.set(preset.normalStrength, preset.normalStrength);
    }
    part.material.needsUpdate = true;
  });
}

export function applyFinish(key) {
  pushUndoSnapshot(`Bearbeitung: ${FINISH_PRESETS[key] ? FINISH_PRESETS[key].label : key}`);
  applyFinishToParts(key, getTargetParts());
  syncUIWithSelectedPart();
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
    part.wrapMode = mode;
    [part.material.map, part.material.normalMap, part.material.roughnessMap].forEach(tex => {
      if (tex) {
        tex.wrapS = mode;
        tex.wrapT = mode;
        tex.needsUpdate = true;
      }
    });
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
      const objUrl = URL.createObjectURL(file);
      const { tex, width, height } = await loadImageAsTexture(objUrl, true, part.wrapMode, true);
      if (myToken !== state.materialLoadToken) { tex.dispose(); return; }
      const oldTex = part.material.map;
      part.material.color.setHex(0xe5e5e5);
      part.material.map = tex;
      part.material.needsUpdate = true;
      disposeTextureIfUnused(oldTex);
      part.libraryIndex = -1;
      part.libraryKey = '';
      part.hasManualColor = true;
      part.manualColorFile = file;
      part.baseLabel = `${file.name} (${width}×${height})`;
      updateMaterialLabel(part);
    }
    syncUIWithSelectedPart();
  } catch (err) {
    if (myToken === state.materialLoadToken) dom.errBox.textContent = err.message;
  }
}

export async function applyManualNormalFile(file) {
  pushUndoSnapshot(`Normal-Map: ${file.name}`);
  const myToken = ++state.materialLoadToken;
  dom.statusLine.textContent = `Lade Normal-Map (${file.name})...`;

  try {
    const targets = getTargetParts();
    for (const part of targets) {
      const objUrl = URL.createObjectURL(file);
      const { tex, width, height } = await loadImageAsTexture(objUrl, false, part.wrapMode, true);
      if (myToken !== state.materialLoadToken) { tex.dispose(); return; }
      const oldTex = part.material.normalMap;
      part.material.normalMap = tex;
      part.material.needsUpdate = true;
      disposeTextureIfUnused(oldTex);
      part.hasManualNormal = true;
      part.manualNormalFile = file;
      part.normalLabel = `Normal (${width}×${height})`;
      updateMaterialLabel(part);
    }
    syncUIWithSelectedPart();
  } catch (err) {
    if (myToken === state.materialLoadToken) dom.errBox.textContent = err.message;
  }
}

export async function applyManualRoughnessFile(file) {
  pushUndoSnapshot(`Roughness-Map: ${file.name}`);
  const myToken = ++state.materialLoadToken;
  dom.statusLine.textContent = `Lade Roughness-Map (${file.name})...`;

  try {
    const targets = getTargetParts();
    for (const part of targets) {
      const objUrl = URL.createObjectURL(file);
      const { tex, width, height } = await loadImageAsTexture(objUrl, false, part.wrapMode, true);
      if (myToken !== state.materialLoadToken) { tex.dispose(); return; }
      const oldTex = part.material.roughnessMap;
      part.material.roughnessMap = tex;
      part.material.needsUpdate = true;
      disposeTextureIfUnused(oldTex);
      part.hasManualRoughness = true;
      part.manualRoughnessFile = file;
      part.roughnessLabel = `Roughness (${width}×${height})`;
      updateMaterialLabel(part);
    }
    applyFinishToParts('pbr', targets);
    syncUIWithSelectedPart();
  } catch (err) {
    if (myToken === state.materialLoadToken) dom.errBox.textContent = err.message;
  }
}

export function clearRoughnessMap() {
  pushUndoSnapshot('Roughness-Map entfernt');
  dom.roughnessInput.value = '';
  const targets = getTargetParts();
  targets.forEach(part => {
    const oldTex = part.material.roughnessMap;
    part.material.roughnessMap = null;
    part.material.needsUpdate = true;
    disposeTextureIfUnused(oldTex);
    part.hasManualRoughness = false;
    part.manualRoughnessFile = null;
    part.roughnessLabel = '';
    updateMaterialLabel(part);
  });
  applyFinishToParts('polished', targets);
  syncUIWithSelectedPart();
}

export function findLibraryIndexForSavedPart(savedPart) {
  if (state.stoneLibrary.length === 0) return -1;
  const key = savedPart.libraryKey;
  if (key) {
    const byId = state.stoneLibrary.findIndex(item => item.id && item.id === key);
    if (byId >= 0) return byId;
    const byColor = state.stoneLibrary.findIndex(item => (item.color || item.colorMap) === key);
    if (byColor >= 0) return byColor;
    const byName = state.stoneLibrary.findIndex(item => (item.name || item.titel) === key);
    if (byName >= 0) return byName;
  }
  if (
    typeof savedPart.libraryIndex === 'number' &&
    savedPart.libraryIndex >= 0 &&
    savedPart.libraryIndex < state.stoneLibrary.length
  ) {
    return savedPart.libraryIndex;
  }
  return -1;
}

export async function applyLibraryPresetToParts(index, targets, expectedToken = undefined) {
  if (state.stoneLibrary.length === 0 || targets.length === 0) return;
  const libIdx = (index + state.stoneLibrary.length) % state.stoneLibrary.length;
  const item = state.stoneLibrary[libIdx];
  const libKey = getLibraryKey(item, libIdx);

  const title = item.name || item.titel || `Stein #${libIdx + 1}`;
  const colorPath = item.color || item.colorMap;
  const normalPath = item.normal || item.normalMap;
  const roughPath = item.roughness || item.roughnessMap;
  const tileCm = item.tileCm || item.kachelCm;
  const finish = item.finish || item.bearbeitung;
  const wrap = item.wrap;
  const targetWrap = (wrap === 'mirror' || wrap === 'mirrored')
    ? THREE.MirroredRepeatWrapping
    : (wrap === 'repeat' ? THREE.RepeatWrapping : targets[0].wrapMode);

  let newColor = null, newNormal = null, newRough = null;
  try {
    const [colorRes, normalRes, roughRes] = await Promise.all([
      colorPath ? loadImageAsTexture(colorPath, true, targetWrap).then(r => { newColor = r.tex; return r; }) : Promise.resolve(null),
      normalPath ? loadImageAsTexture(normalPath, false, targetWrap).then(r => { newNormal = r.tex; return r; }) : Promise.resolve(null),
      roughPath ? loadImageAsTexture(roughPath, false, targetWrap).then(r => { newRough = r.tex; return r; }) : Promise.resolve(null)
    ]);

    if (expectedToken !== undefined && expectedToken !== state.materialLoadToken) {
      if (newColor) newColor.dispose();
      if (newNormal) newNormal.dispose();
      if (newRough) newRough.dispose();
      return;
    }

    for (const part of targets) {
      if (wrap === 'mirror' || wrap === 'mirrored') part.wrapMode = THREE.MirroredRepeatWrapping;
      else if (wrap === 'repeat') part.wrapMode = THREE.RepeatWrapping;

      if (newColor) {
        newColor.wrapS = part.wrapMode;
        newColor.wrapT = part.wrapMode;
        newColor.needsUpdate = true;
        const oldTex = part.material.map;
        part.material.color.setHex(0xe5e5e5);
        part.material.map = newColor;
        disposeTextureIfUnused(oldTex);
        part.baseLabel = `${title} (${colorRes.width}×${colorRes.height})`;
      }
      if (newNormal) {
        newNormal.wrapS = part.wrapMode;
        newNormal.wrapT = part.wrapMode;
        newNormal.needsUpdate = true;
        const oldNorm = part.material.normalMap;
        part.material.normalMap = newNormal;
        disposeTextureIfUnused(oldNorm);
        part.normalLabel = `Normal (${normalRes.width}×${normalRes.height})`;
      } else {
        const oldNorm = part.material.normalMap;
        part.material.normalMap = null;
        disposeTextureIfUnused(oldNorm);
        part.normalLabel = '';
      }
      if (newRough) {
        newRough.wrapS = part.wrapMode;
        newRough.wrapT = part.wrapMode;
        newRough.needsUpdate = true;
        const oldRough = part.material.roughnessMap;
        part.material.roughnessMap = newRough;
        disposeTextureIfUnused(oldRough);
        part.roughnessLabel = `Roughness (${roughRes.width}×${roughRes.height})`;
      } else {
        const oldRough = part.material.roughnessMap;
        part.material.roughnessMap = null;
        disposeTextureIfUnused(oldRough);
        part.roughnessLabel = '';
      }

      part.libraryIndex = libIdx;
      part.libraryKey = libKey;
      part.hasManualColor = false;
      part.manualColorFile = null;
      part.hasManualNormal = false;
      part.manualNormalFile = null;
      part.hasManualRoughness = false;
      part.manualRoughnessFile = null;
      updateMaterialLabel(part);

      if (typeof tileCm === 'number' && tileCm > 0) {
        part.tileSizeMeters = tileCm / 100;
        updateMetricUVsForPart(part);
      }
      if (finish && FINISH_PRESETS[finish]) {
        applyFinishToParts(finish, [part]);
      }
      part.material.needsUpdate = true;
    }
    newColor = null; newNormal = null; newRough = null;
  } catch (err) {
    if (newColor) disposeTextureIfUnused(newColor);
    if (newNormal) disposeTextureIfUnused(newNormal);
    if (newRough) disposeTextureIfUnused(newRough);
    throw err;
  }
}

export async function applyLibraryPreset(index) {
  if (state.stoneLibrary.length === 0) return;
  state.currentLibIndex = (index + state.stoneLibrary.length) % state.stoneLibrary.length;
  const item = state.stoneLibrary[state.currentLibIndex];
  const title = item.name || item.titel || `Stein #${state.currentLibIndex + 1}`;
  pushUndoSnapshot(`Material: ${title}`);
  const myToken = ++state.materialLoadToken;

  dom.statusLine.textContent = `Lade Bibliothek: ${title}...`;
  dom.errBox.textContent = '';

  try {
    await applyLibraryPresetToParts(state.currentLibIndex, getTargetParts(), myToken);
    if (myToken === state.materialLoadToken) syncUIWithSelectedPart();
  } catch (err) {
    if (myToken === state.materialLoadToken) dom.errBox.textContent = err.message;
  }
}

export async function loadStoneLibrary() {
  try {
    const res = await fetch('./steine.json', { cache: 'no-store' });
    if (!res.ok) throw new Error('Nicht gefunden');
    const data = await res.json();
    state.stoneLibrary = Array.isArray(data) ? data : (data.steine || []);

    if (state.stoneLibrary.length === 0) {
      dom.libraryContent.textContent = 'steine.json ist leer (manueller Upload aktiv)';
      return;
    }

    dom.libraryContent.innerHTML = '';
    state.stoneLibrary.forEach((item, idx) => {
      const btn = document.createElement('button');
      btn.className = 'libBtn';
      btn.textContent = item.name || item.titel || `Material ${idx + 1}`;
      btn.addEventListener('click', () => applyLibraryPreset(idx));
      dom.libraryContent.appendChild(btn);
    });
    syncUIWithSelectedPart();
  } catch (_) {
    dom.libraryContent.textContent = 'Keine steine.json im Ordner (manueller Upload aktiv)';
  }
}