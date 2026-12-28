// ==========================================================================
// 1. Imports & Konstanten
// ==========================================================================
import * as THREE from 'three';
import { DecalGeometry } from 'three/addons/geometries/DecalGeometry.js';
import { CM_TO_METERS, WORLD_Z_AXIS, round4, clamp01 } from './config.js';
import { state } from './state.js';
import { clippingChanged } from './events.js';
import { MAX_GPU_TEX, requestRender } from './scene.js';
import { isClippingActiveNow, groundClipPlane } from './ground.js';

export const MAX_INSCRIPTIONS = 12;
export const MAX_TEXT_LENGTH = 400;
const MAX_IMAGE_DIM_PX = 1024;
const MIN_FONT_PX = 6;
const MIN_DECAL_FACING = 0.15; // Flächen, die mehr als ca. 81° abgewandt sind, bleiben frei
const ALLOWED_MIME = new Set(['image/png', 'image/webp']);
const SAFE_DATA_URL_RE = /^data:image\/(png|webp);base64,[A-Za-z0-9+/=]+$/;

export const INSCRIPTION_STYLES = Object.freeze({
  gold:     { label: 'Blattgold', color: '#d4af37', metalness: 0.90, roughness: 0.24 },
  bronze:   { label: 'Bronze',    color: '#8c6239', metalness: 0.85, roughness: 0.34 },
  silver:   { label: 'Silber',    color: '#cfd4d8', metalness: 0.88, roughness: 0.28 },
  white:    { label: 'Weiß',      color: '#f0efe9', metalness: 0.00, roughness: 0.72 },
  dark:     { label: 'Dunkel',    color: '#1b1d1f', metalness: 0.00, roughness: 0.85 },
  original: { label: 'Original',  color: '#ffffff', metalness: 0.00, roughness: 0.65 }
});

// Laufzeit-Cache (wird NICHT in .projekt.json gespeichert)
const decalMeshes = new Map();
let lastClipActive = false;

// ==========================================================================
// 2. Initialisierung & Bodenschnitt-Synchronisation
// ==========================================================================
export function initInscription() {
  if (!Array.isArray(state.inscriptions)) state.inscriptions = [];
  if (!(state.inscriptionAssets instanceof Map)) state.inscriptionAssets = new Map();
  lastClipActive = isClippingActiveNow();
}

function syncInscriptionClipping() {
  const clipActive = isClippingActiveNow();
  if (clipActive === lastClipActive) return;
  lastClipActive = clipActive;

  const planes = clipActive ? [groundClipPlane] : [];
  for (const mesh of decalMeshes.values()) {
    mesh.material.clippingPlanes = planes;
    mesh.material.needsUpdate = true;
  }
}

clippingChanged.listen(syncInscriptionClipping);

// ==========================================================================
// 3. Text-Canvas & PNG/WebP-Asset-Lader
// ==========================================================================
function createTextTexture(item) {
  const style = INSCRIPTION_STYLES[item.styleKey] || INSCRIPTION_STYLES.gold;
  // Canvas im exakten Seitenverhältnis der Inschrift, sonst wird die Schrift verzerrt
  const aspect = item.widthCm / Math.max(1, item.heightCm);
  const ratio = Math.max(aspect, 1 / aspect);
  const longSide = Math.min(MAX_GPU_TEX, Math.max(1024, Math.round(200 * ratio)));
  const shortSide = Math.max(1, Math.round(longSide / ratio));
  const width = aspect >= 1 ? longSide : shortSide;
  const height = aspect >= 1 ? shortSide : longSide;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.clearRect(0, 0, width, height);
  const lines = String(item.text || '').slice(0, MAX_TEXT_LENGTH).split(/\r?\n/);
  const fontFamily = item.fontFamily || 'Georgia, serif';
  const maxW = width * 0.90;
  const maxH = height * 0.88;

  // Schriftgröße iterativ einpassen
  let fontSize = Math.max(MIN_FONT_PX, Math.floor(maxH / Math.max(1, lines.length * 1.25)));
  ctx.font = `600 ${fontSize}px ${fontFamily}`;
  while (fontSize > MIN_FONT_PX && Math.max(...lines.map((l) => ctx.measureText(l).width)) > maxW) {
    fontSize = Math.max(MIN_FONT_PX, fontSize - 2);
    ctx.font = `600 ${fontSize}px ${fontFamily}`;
  }

  ctx.textBaseline = 'middle';
  ctx.textAlign = item.align || 'center';
  const x = item.align === 'left' ? width * 0.05 : (item.align === 'right' ? width * 0.95 : width / 2);
  const lineH = fontSize * 1.25;
  const startY = (height - lineH * (lines.length - 1)) / 2;

  lines.forEach((line, i) => {
    const y = startY + i * lineH;
    if (item.engraved) {
      // Subtiler V-Schnitt-Schatten + Lichtsaum
      ctx.fillStyle = 'rgba(0, 0, 0, 0.52)';
      ctx.fillText(line, x + 2, y + 2);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
      ctx.fillText(line, x - 1, y - 1);
    }
    ctx.fillStyle = style.color;
    ctx.fillText(line, x, y);
  });

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

export async function loadInscriptionImageAsset(file) {
  if (!file || !ALLOWED_MIME.has(file.type)) {
    throw new Error('Nur PNG- oder WebP-Dateien erlaubt (kein SVG).');
  }

  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_IMAGE_DIM_PX / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();

  const mime = file.type === 'image/webp' ? 'image/webp' : 'image/png';
  const dataUrl = canvas.toDataURL(mime, 0.92);
  const assetId = `asset_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const img = await decodeDataUrlImage(dataUrl);

  state.inscriptionAssets.set(assetId, { mime, dataUrl, image: img, width: w, height: h });
  return assetId;
}

function decodeDataUrlImage(dataUrl) {
  if (!SAFE_DATA_URL_RE.test(dataUrl)) {
    return Promise.reject(new Error('Ungültige Bilddaten in Inschrift.'));
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Bild-Decodierung fehlgeschlagen.'));
    img.src = dataUrl;
  });
}

// ==========================================================================
// 4. Anker-Berechnung & DecalGeometry-Erzeugung (Lokalraum-Fix!)
// ==========================================================================
export function computeLocalAnchorFromHit(partMesh, hitWorldPoint, hitWorldNormal, rollDeg = 0) {
  partMesh.updateWorldMatrix(true, false);
  const invWorld = new THREE.Matrix4().copy(partMesh.matrixWorld).invert();
  const normalMat = new THREE.Matrix3().getNormalMatrix(invWorld);

  const localPos = hitWorldPoint.clone().applyMatrix4(invWorld);
  const localNormal = hitWorldNormal.clone().applyMatrix3(normalMat).normalize();
  // Mini-Versatz gegen Z-Fighting in WebXR-Tiefenpuffern
  localPos.addScaledVector(localNormal, 0.0005);

  const refUp = Math.abs(localNormal.y) > 0.96
    ? new THREE.Vector3(0, 0, -1)
    : new THREE.Vector3(0, 1, 0);
  const target = localPos.clone();
  const eye = localPos.clone().add(localNormal);
  const lookMat = new THREE.Matrix4().lookAt(eye, target, refUp);
  const localQuat = new THREE.Quaternion().setFromRotationMatrix(lookMat);

  if (Number.isFinite(rollDeg) && rollDeg !== 0) {
    const rollQ = new THREE.Quaternion().setFromAxisAngle(
      localNormal,
      THREE.MathUtils.degToRad(rollDeg)
    );
    localQuat.premultiply(rollQ);
  }

  return {
    localPos: [round4(localPos.x), round4(localPos.y), round4(localPos.z)],
    localQuat: [round4(localQuat.x), round4(localQuat.y), round4(localQuat.z), round4(localQuat.w)]
  };
}

// DecalGeometry projiziert durch das ganze Bauteil: Rückseiten und Kanten dünner Platten entfernen
function removeAwayFacing(geometry, localNormal) {
  const pos = geometry.attributes.position;
  const keep = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const faceNormal = new THREE.Vector3();
  for (let i = 0; i < pos.count; i += 3) {
    a.fromBufferAttribute(pos, i);
    b.fromBufferAttribute(pos, i + 1);
    c.fromBufferAttribute(pos, i + 2);
    THREE.Triangle.getNormal(a, b, c, faceNormal);
    if (faceNormal.dot(localNormal) > MIN_DECAL_FACING) keep.push(i, i + 1, i + 2);
  }
  if (keep.length === pos.count) return;

  for (const [name, attr] of Object.entries(geometry.attributes)) {
    const filtered = new Float32Array(keep.length * attr.itemSize);
    keep.forEach((src, dst) => {
      for (let k = 0; k < attr.itemSize; k++) {
        filtered[dst * attr.itemSize + k] = attr.array[src * attr.itemSize + k];
      }
    });
    geometry.setAttribute(name, new THREE.BufferAttribute(filtered, attr.itemSize));
  }
}

function buildDecalGeometry(item, partMesh) {
  partMesh.updateWorldMatrix(true, false);

  const worldPos = new THREE.Vector3(...item.localPos).applyMatrix4(partMesh.matrixWorld);
  const worldQuat = new THREE.Quaternion();
  const parentWorldQuat = new THREE.Quaternion();
  partMesh.getWorldQuaternion(parentWorldQuat);
  worldQuat.copy(parentWorldQuat).multiply(new THREE.Quaternion(...item.localQuat));
  const worldEuler = new THREE.Euler().setFromQuaternion(worldQuat, 'XYZ');

  const size = new THREE.Vector3(
    Math.max(0.02, item.widthCm * CM_TO_METERS),
    Math.max(0.02, item.heightCm * CM_TO_METERS),
    Math.max(0.01, (item.depthCm ?? 6) * CM_TO_METERS)
  );

  // DecalGeometry arbeitet im Weltkoordinatensystem → zurück in Lokalraum von part.mesh!
  const decalGeo = new DecalGeometry(partMesh, worldPos, worldEuler, size);
  const invWorld = new THREE.Matrix4().copy(partMesh.matrixWorld).invert();
  decalGeo.applyMatrix4(invWorld);
  removeAwayFacing(decalGeo, new THREE.Vector3(0, 0, 1).applyQuaternion(new THREE.Quaternion(...item.localQuat)));

  return decalGeo;
}

function buildDecalMaterial(item) {
  let map = null;
  if (item.type === 'text') {
    map = createTextTexture(item);
  } else if (item.type === 'image') {
    const asset = state.inscriptionAssets.get(item.assetId);
    if (!asset?.image) return null;
    map = new THREE.Texture(asset.image);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 4;
    map.needsUpdate = true;
  }

  if (!map) return null;

  const style = INSCRIPTION_STYLES[item.styleKey] || INSCRIPTION_STYLES.original;
  const useTint = item.type === 'image' && item.styleKey !== 'original';
  return new THREE.MeshStandardMaterial({
    map,
    color: useTint ? new THREE.Color(style.color) : 0xffffff,
    metalness: style.metalness,
    roughness: style.roughness,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
    clippingPlanes: isClippingActiveNow() ? [groundClipPlane] : []
  });

}

function buildDecalMesh(item, part) {
  requestRender();
  if (!part?.mesh?.geometry) return null;
  const material = buildDecalMaterial(item);
  if (!material) return null;
  const mesh = new THREE.Mesh(buildDecalGeometry(item, part.mesh), material);
  mesh.renderOrder = 2;
  mesh.name = `inscription_${item.id}`;
  mesh.userData.inscriptionId = item.id;
  part.mesh.add(mesh);
  return mesh;
}

// ==========================================================================
// 5. Neuaufbau, Disposal & Asset-Garbage-Collection
// ==========================================================================
export function disposeInscriptionMesh(id) {
  requestRender();
  const mesh = decalMeshes.get(id);
  if (!mesh) return;
  mesh.parent?.remove(mesh);
  mesh.geometry?.dispose();
  mesh.material?.map?.dispose();
  mesh.material?.dispose();
  decalMeshes.delete(id);
}

export function clearAllInscriptionMeshes() {
  for (const id of [...decalMeshes.keys()]) {
    disposeInscriptionMesh(id);
  }
}

export function rebuildAllInscriptions() {
  clearAllInscriptionMeshes();
  lastClipActive = isClippingActiveNow();

  for (const item of state.inscriptions) {
    const part = resolveTargetPart(item);
    if (!part) continue;
    const mesh = buildDecalMesh(item, part);
    if (mesh) decalMeshes.set(item.id, mesh);
  }
}

// Nach dem Bearbeiten nur diese Inschrift erneuern. Ohne geänderte Lage oder Größe genügt das Material,
// das Projizieren auf große Modelle dauert spürbar länger.
export function refreshInscription(item, geometryChanged) {
  requestRender();
  const mesh = decalMeshes.get(item.id);
  if (mesh && !geometryChanged) {
    const material = buildDecalMaterial(item);
    if (!material) return;
    mesh.material.map?.dispose();
    mesh.material.dispose();
    mesh.material = material;
    return;
  }
  disposeInscriptionMesh(item.id);
  const rebuilt = buildDecalMesh(item, resolveTargetPart(item));
  if (rebuilt) decalMeshes.set(item.id, rebuilt);
}

export function setInscriptionRoll(item, rollDeg) {
  const delta = new THREE.Quaternion().setFromAxisAngle(WORLD_Z_AXIS, THREE.MathUtils.degToRad(rollDeg - item.rollDeg));
  item.localQuat = new THREE.Quaternion(...item.localQuat).multiply(delta).normalize().toArray();
  item.rollDeg = rollDeg;
}

// Oberste Inschrift unter dem Strahl, sofern sie nicht hinter dem Stein liegt
export function findInscriptionAt(raycaster, maxDistance) {
  const ids = raycaster.intersectObjects([...decalMeshes.values()], false)
    .filter(hit => hit.distance <= maxDistance)
    .map(hit => hit.object.userData.inscriptionId);
  return state.inscriptions.findLast(item => ids.includes(item.id)) ?? null;
}

let selectionFrame = null;

// Rahmen um die Inschrift, die gerade bearbeitet wird (null = keiner)
export function showInscriptionFrame(item) {
  requestRender();
  if (selectionFrame) {
    selectionFrame.removeFromParent();
    selectionFrame.geometry.dispose();
    selectionFrame.material.dispose();
    selectionFrame = null;
  }
  const part = item && resolveTargetPart(item);
  if (!part) return;
  const plane = new THREE.PlaneGeometry(item.widthCm, item.heightCm); // Bauteile sind intern in cm
  selectionFrame = new THREE.LineSegments(
    new THREE.EdgesGeometry(plane),
    new THREE.LineBasicMaterial({ color: 0xffa502, depthTest: false, transparent: true })
  );
  plane.dispose();
  selectionFrame.position.fromArray(item.localPos);
  selectionFrame.quaternion.fromArray(item.localQuat);
  selectionFrame.renderOrder = 997;
  part.mesh.add(selectionFrame);
}

function resolveTargetPart(item) {
  const byIdx = state.modelParts[item.partIndex];
  if (byIdx && (!item.partName || byIdx.name === item.partName)) return byIdx;
  if (item.partName) {
    return state.modelParts.find((p) => p?.name === item.partName) ?? null;
  }
  return byIdx ?? null;
}

export function pruneUnusedAssets() {
  const used = new Set();
  if (state.pendingInscriptionAssetId) {
    used.add(state.pendingInscriptionAssetId);
  }
  for (const item of state.inscriptions) {
    if (item.assetId) used.add(item.assetId);
  }
  for (const snap of state.undoStack) {
    const list = snap?.inscriptions;
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (item.assetId) used.add(item.assetId);
    }
  }
  for (const assetId of [...state.inscriptionAssets.keys()]) {
    if (!used.has(assetId)) state.inscriptionAssets.delete(assetId);
  }
}

// ==========================================================================
// 6. Undo-Snapshots & .projekt.json-Serialisierung
// ==========================================================================
export function snapshotInscriptions() {
  // Schlanke Kopie ohne Base64-Bilddaten — nur Metadaten + assetId
  return structuredClone(state.inscriptions);
}

export function restoreInscriptions(snapshot) {
  state.inscriptions = Array.isArray(snapshot) ? structuredClone(snapshot) : [];
  rebuildAllInscriptions();
  pruneUnusedAssets();
}

export function serializeInscriptionsForProject() {
  const assets = {};
  for (const item of state.inscriptions) {
    if (item.assetId && state.inscriptionAssets.has(item.assetId)) {
      const a = state.inscriptionAssets.get(item.assetId);
      assets[item.assetId] = { mime: a.mime, dataUrl: a.dataUrl, width: a.width, height: a.height };
    }
  }
  return { items: structuredClone(state.inscriptions), assets };
}

export async function deserializeInscriptionsFromProject(payload) {
  clearAllInscriptionMeshes();
  state.inscriptions = [];
  if (!payload || !Array.isArray(payload.items)) {
    pruneUnusedAssets();
    return;
  }

  // Assets sicher validieren & laden (nur PNG/WebP)
  const loadedAssets = new Set();
  if (payload.assets && typeof payload.assets === 'object') {
    for (const [assetId, raw] of Object.entries(payload.assets)) {
      if (!raw || typeof raw.dataUrl !== 'string' || !SAFE_DATA_URL_RE.test(raw.dataUrl)) continue;
      if (!ALLOWED_MIME.has(raw.mime)) continue;
      const img = await decodeDataUrlImage(raw.dataUrl);
      state.inscriptionAssets.set(assetId, {
        mime: raw.mime,
        dataUrl: raw.dataUrl,
        image: img,
        width: Number.isFinite(raw.width) ? raw.width : img.naturalWidth,
        height: Number.isFinite(raw.height) ? raw.height : img.naturalHeight
      });
      loadedAssets.add(assetId);
    }
  }

  for (const raw of payload.items.slice(0, MAX_INSCRIPTIONS)) {
    if (!raw || (raw.type !== 'text' && raw.type !== 'image')) continue;
    if (raw.type === 'image' && !loadedAssets.has(raw.assetId) && !state.inscriptionAssets.has(raw.assetId)) continue;
    if (!Array.isArray(raw.localPos) || raw.localPos.length !== 3 || !raw.localPos.every(Number.isFinite)) continue;
    if (!Array.isArray(raw.localQuat) || raw.localQuat.length !== 4 || !raw.localQuat.every(Number.isFinite)) continue;

    state.inscriptions.push({
      id: typeof raw.id === 'string' ? raw.id.slice(0, 64) : `ins_${Math.random().toString(36).slice(2, 9)}`,
      type: raw.type,
      partIndex: Number.isInteger(raw.partIndex) ? raw.partIndex : 0,
      partName: typeof raw.partName === 'string' ? raw.partName.slice(0, 80) : '',
      localPos: raw.localPos.map(round4),
      localQuat: raw.localQuat.map(round4),
      widthCm: clamp01((raw.widthCm - 2) / 198) * 198 + 2,
      heightCm: clamp01((raw.heightCm - 2) / 198) * 198 + 2,
      depthCm: clamp01(((raw.depthCm ?? 6) - 1) / 19) * 19 + 1,
      rollDeg: Number.isFinite(raw.rollDeg) ? ((raw.rollDeg % 360) + 360) % 360 : 0,
      text: raw.type === 'text' ? String(raw.text ?? '').slice(0, MAX_TEXT_LENGTH) : '',
      fontFamily: typeof raw.fontFamily === 'string' ? raw.fontFamily.slice(0, 80) : 'Georgia, serif',
      align: ['left', 'center', 'right'].includes(raw.align) ? raw.align : 'center',
      styleKey: INSCRIPTION_STYLES[raw.styleKey] ? raw.styleKey : (raw.type === 'text' ? 'gold' : 'original'),
      engraved: Boolean(raw.engraved),
      assetId: raw.type === 'image' ? raw.assetId : null
    });
  }

  rebuildAllInscriptions();
  pruneUnusedAssets();
}
