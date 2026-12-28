import * as THREE from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { CM_TO_METERS, MAX_SEPARATE_PARTS } from './config.js';
import { state, dom } from './state.js';
import { hudChanged, modelLoaded, modelReset, partsChanged } from './events.js';
import { scene, modelGroup, pivotGroup, releaseModelGrab, setModelUpright } from './scene.js';
import { applyClippingStateToMaterials, updateModelGroundPosition, updateSlopeVisuals } from './ground.js';
import { computeModelBox, getOrientedDimensionsCm, refreshDimensionReadout, updateDimensionFrame } from './dimensions.js';
import { TEXTURE_SLOTS, createBaseStoneMaterial, pruneTextureCache, updateMetricUVsForPart } from './materials.js';
import { resetVariants } from './variants.js';
import { clearUndoHistory } from './undo.js';
import { hideProjectNotice, showProjectNotice } from './notice.js';
import { clearAllInscriptionMeshes, pruneUnusedAssets } from './inscription.js';

const stlLoader = new STLLoader();
const gltfLoader = new GLTFLoader();
const objLoader = new OBJLoader();
// Längste Seite: Außerhalb dieser Grenzen ist die Datei vermutlich in einer anderen Einheit gespeichert
const PLAUSIBLE_SIZE_CM = { min: 5, max: 400 };
const ALLOWED_MODEL_EXTS = new Set(['stl', 'glb', 'gltf', 'obj']);
let modelLoadToken = 0;

export function updateFloorAlignment() {
  pivotGroup.position.set(0, 0, 0);
  const box = computeModelBox();

  if (!box.isEmpty()) pivotGroup.position.y = -box.min.y;
  if (state.plumbLockEnabled) updateModelGroundPosition();
  updateSlopeVisuals();
  updateDimensionFrame();
  refreshDimensionReadout();
  hudChanged();
}

export function setPlumbLock(enabled) {
  const wasPlumbLocked = state.plumbLockEnabled;
  state.plumbLockEnabled = Boolean(enabled);
  dom.modePlumbBtn.classList.toggle('active', state.plumbLockEnabled);
  dom.modeFreeBtn.classList.toggle('active', !state.plumbLockEnabled);
  if (state.plumbLockEnabled) {
    // BUG-10: Modell sauber vom XR-Controller lösen, falls es während aktivem Grip umgestellt wird
    if ((!wasPlumbLocked && state.grabbedBy !== null) || (modelGroup.parent && modelGroup.parent !== scene)) {
      releaseModelGrab();
    }
    setModelUpright();
    updateModelGroundPosition();
  }
  if (state.modelParts.length > 0) hudChanged();
}

export function setPartsFromGeometries(partSpecs) {
  // BUG-09: Laufende Textur-Ladevorgänge, Bibliothek-Index und Highlight-Timer invalidieren
  state.materialLoadToken += 1;
  state.currentLibIndex = -1;
  if (state.highlightTimeout) {
    clearTimeout(state.highlightTimeout);
    state.highlightTimeout = null;
  }

  // BUG-04: Decal-Meshes vor pivotGroup.clear() disposen, State & Undo-Stack vor GC leeren
  clearAllInscriptionMeshes();
  if (Array.isArray(state.inscriptions)) {
    state.inscriptions.length = 0;
  } else {
    state.inscriptions = [];
  }
  state.inscriptionPlaceMode = false;
  clearUndoHistory();
  resetVariants();
  pruneUnusedAssets();

  const uniqueTextures = new Set();
  state.modelParts.forEach(p => {
    if (p.mesh.geometry) p.mesh.geometry.dispose();
    if (p.material) {
      TEXTURE_SLOTS.forEach(slot => { if (p.material[slot]) uniqueTextures.add(p.material[slot]); });
      p.material.dispose();
    }
  });
  uniqueTextures.forEach(tex => tex.dispose());

  pivotGroup.clear();
  pivotGroup.rotation.set(0, 0, 0);
  state.modelParts = [];
  state.hoveredPartIndex = -1;

  partSpecs.forEach((spec, idx) => {
    const mat = createBaseStoneMaterial();
    const mesh = new THREE.Mesh(spec.geometry, mat);
    mesh.scale.set(CM_TO_METERS, CM_TO_METERS, CM_TO_METERS);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    pivotGroup.add(mesh);

    const partObj = {
      name: spec.name || `Bauteil ${idx + 1}`,
      mesh,
      material: mat,
      tileSizeMeters: 0.65,
      uvRotationDeg: 0,
      finishKey: 'polished',
      wrapMode: THREE.RepeatWrapping,
      libraryIndex: -1,
      libraryKey: '',
      hasManualColor: false,
      colorSource: null,
      finishMaps: {}, // eigene Maps je Bearbeitung: { polished: { normalMap, roughnessMap }, … }
      baseLabel: 'Standard-Oberfläche'
    };
    updateMetricUVsForPart(partObj);
    state.modelParts.push(partObj);
  });

  pruneTextureCache();

  state.selectedPartIndex = 0;
  applyClippingStateToMaterials(true);
  partsChanged();
  updateFloorAlignment();
  modelReset();
}

export function splitStlIntoConnectedParts(geometry) {
  const pos = geometry.attributes.position;
  const triCount = Math.floor(pos.count / 3);
  if (triCount === 0) return [{ name: 'Gesamtmodell', geometry }];

  const parent = new Int32Array(triCount);
  for (let i = 0; i < triCount; i++) parent[i] = i;

  const find = (a) => {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]];
      a = parent[a];
    }
    return a;
  };
  const union = (a, b) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const vertexToTri = new Map();

  for (let t = 0; t < triCount; t++) {
    for (let k = 0; k < 3; k++) {
      const idx = t * 3 + k;
      const ix = Math.round(pos.getX(idx) * 100);
      const iy = Math.round(pos.getY(idx) * 100);
      const iz = Math.round(pos.getZ(idx) * 100);
      const key = `${ix}_${iy}_${iz}`;

      const ownerTri = vertexToTri.get(key);
      if (ownerTri === undefined) {
        vertexToTri.set(key, t);
      } else {
        union(t, ownerTri);
      }
    }
  }

  const groups = new Map();
  for (let t = 0; t < triCount; t++) {
    const root = find(t);
    let list = groups.get(root);
    if (!list) {
      list = [];
      groups.set(root, list);
    }
    list.push(t);
  }

  if (groups.size <= 1) {
    return [{ name: 'Gesamtmodell', geometry }];
  }

  const buildGeometryFromTriList = (triIndices) => {
    const subPos = new Float32Array(triIndices.length * 9);
    for (let i = 0; i < triIndices.length; i++) {
      const srcBase = triIndices[i] * 9;
      subPos.set(pos.array.subarray(srcBase, srcBase + 9), i * 9);
    }
    const subGeom = new THREE.BufferGeometry();
    subGeom.setAttribute('position', new THREE.BufferAttribute(subPos, 3));
    subGeom.computeVertexNormals();
    subGeom.computeBoundingBox();
    const sz = new THREE.Vector3();
    subGeom.boundingBox.getSize(sz);
    const volume = (sz.x + 0.1) * (sz.y + 0.1) * (sz.z + 0.1);
    return { geometry: subGeom, volume, triIndices };
  };

  const rawParts = [];
  for (const triIndices of groups.values()) {
    rawParts.push(buildGeometryFromTriList(triIndices));
  }
  rawParts.sort((a, b) => b.volume - a.volume);

  const result = [];
  const limit = Math.min(rawParts.length, MAX_SEPARATE_PARTS);

  for (let i = 0; i < limit; i++) {
    result.push({
      name: `Bauteil ${i + 1}`,
      geometry: rawParts[i].geometry
    });
  }

  if (rawParts.length > MAX_SEPARATE_PARTS) {
    const mergedTris = [];
    for (let i = MAX_SEPARATE_PARTS; i < rawParts.length; i++) {
      rawParts[i].geometry.dispose();
      for (const tri of rawParts[i].triIndices) mergedTris.push(tri); // push(...) scheitert an sehr vielen Werten
    }
    const merged = buildGeometryFromTriList(mergedTris);
    result.push({
      name: 'Kleinteile / Schrift',
      geometry: merged.geometry
    });
  }

  geometry.dispose();
  return result;
}

export function extractMeshesFromObject3D(rootObj) {
  rootObj.updateMatrixWorld(true);
  const extracted = [];
  let counter = 1;

  rootObj.traverse((child) => {
    if (!child.isMesh || !child.geometry) return;
    let g = child.geometry.clone();
    g.applyMatrix4(child.matrixWorld);
    if (g.index) {
      const nonIdx = g.toNonIndexed();
      g.dispose();
      g = nonIdx;
    }
    const cleanName = (child.name && !child.name.startsWith('mesh_'))
      ? child.name
      : (child.parent && child.parent.name && child.parent.name !== 'Scene' ? child.parent.name : `Bauteil ${counter}`);
    counter++;
    extracted.push({ name: cleanName, geometry: g });
  });

  return extracted;
}

export function rebuildModelFromRaw() {
  if (!state.loadedModelRaw) return;

  // Intern gilt cm und Y-Oben. STL/OBJ kommen als CAD-Daten (cm, Z-Oben),
  // GLB/GLTF laut Spezifikation in Metern mit Y-Oben.
  if (state.loadedModelRaw.type === 'stl') {
    const geom = state.loadedModelRaw.stlGeom.clone();
    geom.rotateX(-Math.PI / 2);
    geom.computeVertexNormals();
    geom.center();

    const parts = splitStlIntoConnectedParts(geom);
    setPartsFromGeometries(parts);
  } else if (state.loadedModelRaw.type === 'scene') {
    const overallBox = new THREE.Box3();
    const clonedParts = state.loadedModelRaw.partList.map(item => {
      const g = item.geometry.clone();
      if (state.loadedModelRaw.isGltf) g.scale(1 / CM_TO_METERS, 1 / CM_TO_METERS, 1 / CM_TO_METERS);
      else g.rotateX(-Math.PI / 2);
      g.computeVertexNormals();
      g.computeBoundingBox();
      overallBox.union(g.boundingBox);
      return { name: item.name, geometry: g };
    });

    const center = new THREE.Vector3();
    overallBox.getCenter(center);
    clonedParts.forEach(p => p.geometry.translate(-center.x, -center.y, -center.z));

    setPartsFromGeometries(clonedParts);
  }
}

function disposeLoadedModelRaw(raw) {
  if (!raw) return;
  if (raw.stlGeom) raw.stlGeom.dispose();
  if (Array.isArray(raw.partList)) {
    raw.partList.forEach(p => p?.geometry?.dispose?.());
  }
}

// STL und OBJ enthalten keine Einheit; ein Export in Millimetern wäre sonst unbemerkt zehnmal zu groß
function checkModelSize(isGltf) {
  const longestCm = Math.max(...getOrientedDimensionsCm().toArray());
  if (longestCm >= PLAUSIBLE_SIZE_CM.min && longestCm <= PLAUSIBLE_SIZE_CM.max) {
    hideProjectNotice();
    return;
  }
  const length = longestCm.toLocaleString('de-DE', { maximumFractionDigits: 1 });
  const rule = isGltf ? 'GLB und GLTF werden in Metern gelesen' : 'STL und OBJ werden in Zentimetern gelesen';
  showProjectNotice(`Bitte Größe prüfen: Die längste Seite des Modells misst ${length} cm. ${rule}. Stimmt das Maß nicht, das Modell bitte in dieser Einheit neu exportieren.`);
}

function commitLoadedModel(nextRaw, file) {
  const prevRaw = state.loadedModelRaw;
  state.loadedModelRaw = nextRaw;
  try {
    rebuildModelFromRaw();
  } catch (err) {
    state.loadedModelRaw = prevRaw;
    disposeLoadedModelRaw(nextRaw);
    console.warn('Modell nicht darstellbar:', err);
    throw new Error('Das Modell kann nicht dargestellt werden. Bitte einfacher oder neu exportieren.');
  }
  state.currentModelFileName = file.name;
  state.currentModelFile = file;
  dom.modelFileNameLabel.textContent = file.name;
  modelLoaded();
  checkModelSize(Boolean(nextRaw.isGltf));
  if (prevRaw && prevRaw !== nextRaw) disposeLoadedModelRaw(prevRaw);
}

function filterValidParts(partList) {
  return partList.filter((p) => {
    const count = p.geometry?.attributes?.position?.count ?? 0;
    if (count < 3) {
      p.geometry?.dispose?.();
      return false;
    }
    return true;
  });
}

// Fehler der Three.js-Lader sind englisch und für Nutzer nicht verständlich
async function readWithLoader(read) {
  try {
    return await read();
  } catch (err) {
    console.warn('Modell nicht lesbar:', err);
    const message = err?.message ?? '';
    if (/failed to load buffer/i.test(message)) {
      throw new Error('Die Datei verweist auf weitere Dateien. Bitte als GLB exportieren, dort ist alles in einer Datei.');
    }
    if (/draco|meshopt/i.test(message)) {
      throw new Error('Die Datei ist komprimiert (Draco oder Meshopt). Bitte ohne Komprimierung exportieren.');
    }
    throw new Error('Die Datei ist beschädigt oder unvollständig. Bitte neu exportieren.');
  }
}

async function parseModelFile(file, ext) {
  if (ext === 'stl') {
    const stlGeom = await readWithLoader(async () => stlLoader.parse(await file.arrayBuffer()));
    if ((stlGeom?.attributes?.position?.count ?? 0) < 3) {
      stlGeom?.dispose?.();
      throw new Error('Die Datei enthält keine 3D-Flächen.');
    }
    return { type: 'stl', stlGeom };
  }

  const isGltf = ext !== 'obj';
  const root = await readWithLoader(async () => (isGltf
    ? (await gltfLoader.parseAsync(await file.arrayBuffer(), '')).scene
    : objLoader.parse(await file.text())));
  const partList = filterValidParts(extractMeshesFromObject3D(root));
  if (partList.length === 0) throw new Error('Die Datei enthält keine 3D-Flächen.');
  return { type: 'scene', isGltf, partList };
}

// Liefert true, wenn das Modell angezeigt wird
export async function loadModelFile(file) {
  const ext = /\.([^.]+)$/.exec(file.name)?.[1].toLowerCase() ?? '';
  if (!ALLOWED_MODEL_EXTS.has(ext)) {
    dom.errBox.textContent = `Nicht unterstütztes Dateiformat (.${ext || 'ohne Endung'}). Erlaubt: STL, GLB, GLTF, OBJ.`;
    return false;
  }

  dom.errBox.textContent = '';
  const token = ++modelLoadToken;
  try {
    const raw = await parseModelFile(file, ext);
    if (token !== modelLoadToken) {
      disposeLoadedModelRaw(raw);
      return false;
    }
    commitLoadedModel(raw, file);
    return true;
  } catch (err) {
    if (token === modelLoadToken) {
      dom.errBox.textContent = `Modell „${file.name}“ konnte nicht geladen werden: ${err?.message || String(err)}`;
    }
    return false;
  }
}
