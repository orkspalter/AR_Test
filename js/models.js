import * as THREE from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { CM_TO_METERS, MAX_SEPARATE_PARTS, drawRoundedRect } from './config.js';
import { state, dom, getTargetParts, getPrimaryPart } from './state.js';
import { scene, modelGroup, pivotGroup, dimFrameGroup } from './scene.js';
import { applyClippingStateToMaterials, updateModelGroundPosition, updateSlopeVisuals } from './ground.js';
import { updateArHud, updateArLegend } from './hud.js';
import { createBaseStoneMaterial, updateMetricUVsForPart } from './materials.js';
import { clearUndoHistory } from './project.js';
import { clearAllInscriptionMeshes, pruneUnusedAssets } from './inscription.js';

const stlLoader = new STLLoader();
const gltfLoader = new GLTFLoader();
const objLoader = new OBJLoader();
const ALLOWED_MODEL_EXTS = new Set(['stl', 'glb', 'gltf', 'obj']);
let modelLoadToken = 0;

export function getOrientedDimensionsCm() {
  const prevPos = modelGroup.position.clone();
  const prevRot = modelGroup.rotation.clone();
  modelGroup.position.set(0, 0, 0);
  modelGroup.rotation.set(0, 0, 0);
  modelGroup.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(pivotGroup);

  modelGroup.position.copy(prevPos);
  modelGroup.rotation.copy(prevRot);
  modelGroup.updateMatrixWorld(true);

  if (box.isEmpty()) return state.rawSizeCm.clone();
  const sizeMeters = new THREE.Vector3();
  box.getSize(sizeMeters);
  return sizeMeters.multiplyScalar(100);
}

export function getDimensionSummaryCm() {
  const dims = getOrientedDimensionsCm();
  const sx = dims.x.toFixed(1).replace('.', ',');
  const sy = dims.y.toFixed(1).replace('.', ',');
  const sz = dims.z.toFixed(1).replace('.', ',');
  return `${sx} × ${sy} × ${sz} cm`;
}

export function refreshDimensionReadout() {
  const primary = getPrimaryPart();
  const tileM = primary ? primary.tileSizeMeters : 0.65;
  const dims = getOrientedDimensionsCm();
  const maxMeters = Math.max(dims.x, dims.y, dims.z) * CM_TO_METERS;
  const repeats = (maxMeters / tileM).toFixed(1).replace('.', ',');
  if (state.customerMode) {
    dom.dims.textContent = `Maße (B×H×T): ${getDimensionSummaryCm()}`;
  } else {
    dom.dims.textContent =
      `Maße (B×H×T): ${getDimensionSummaryCm()} | Bauteile: ${state.modelParts.length} | Wiederholung: ${repeats}×`;
  }
}

function createMeasureSprite(text) {
  const c = document.createElement('canvas');
  c.width = 360;
  c.height = 76;
  const ctx = c.getContext('2d');

  ctx.fillStyle = 'rgba(10, 14, 22, 0.86)';
  ctx.strokeStyle = '#00d2ff';
  ctx.lineWidth = 3;
  drawRoundedRect(ctx, 4, 4, c.width - 8, c.height - 8, 14);
  ctx.fill();
  ctx.stroke();

  ctx.font = 'bold 30px sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, c.width / 2, c.height / 2 + 2);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, depthTest: false });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(0.24, 0.05, 1);
  sprite.renderOrder = 998;
  return sprite;
}

export function updateDimensionFrame() {
  while (dimFrameGroup.children.length > 0) {
    const child = dimFrameGroup.children[0];
    if (child.geometry) child.geometry.dispose();
    if (child.material) {
      if (child.material.map) child.material.map.dispose();
      child.material.dispose();
    }
    dimFrameGroup.remove(child);
  }

  dimFrameGroup.visible = state.dimFrameVisible;
  if (!state.dimFrameVisible) return;

  const prevPos = modelGroup.position.clone();
  const prevRot = modelGroup.rotation.clone();
  modelGroup.position.set(0, 0, 0);
  modelGroup.rotation.set(0, 0, 0);
  modelGroup.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(pivotGroup);

  modelGroup.position.copy(prevPos);
  modelGroup.rotation.copy(prevRot);
  modelGroup.updateMatrixWorld(true);

  if (box.isEmpty()) return;

  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  const edges = new THREE.EdgesGeometry(new THREE.BoxGeometry(size.x, size.y, size.z));
  const line = new THREE.LineSegments(
    edges,
    new THREE.LineBasicMaterial({ color: 0x00d2ff, transparent: true, opacity: 0.85 })
  );
  line.position.copy(center);
  dimFrameGroup.add(line);

  const wCm = (size.x * 100).toFixed(1).replace('.', ',');
  const hCm = (size.y * 100).toFixed(1).replace('.', ',');
  const dCm = (size.z * 100).toFixed(1).replace('.', ',');

  const wLabel = createMeasureSprite(`B: ${wCm} cm`);
  wLabel.position.set(center.x, box.min.y + 0.03, box.max.z + 0.05);
  dimFrameGroup.add(wLabel);

  const hLabel = createMeasureSprite(`H: ${hCm} cm`);
  hLabel.position.set(box.max.x + 0.13, center.y, box.max.z);
  dimFrameGroup.add(hLabel);

  const dLabel = createMeasureSprite(`T: ${dCm} cm`);
  dLabel.position.set(box.max.x + 0.13, box.min.y + 0.03, center.z);
  dimFrameGroup.add(dLabel);
}

export function refreshPartEmissive() {
  if (state.highlightTimeout) return;
  state.modelParts.forEach((p, idx) => {
    if (idx === state.hoveredPartIndex) p.material.emissive.setHex(0x0c3d59);
    else p.material.emissive.setHex(0x000000);
  });
}

export function flashSelectedParts() {
  if (state.highlightTimeout) clearTimeout(state.highlightTimeout);
  state.modelParts.forEach(p => p.material.emissive.setHex(0x000000));

  getTargetParts().forEach(p => p.material.emissive.setHex(0x1e5799));

  state.highlightTimeout = setTimeout(() => {
    state.highlightTimeout = null;
    refreshPartEmissive();
  }, 360);
}

export function renderPartButtons() {
  dom.partsButtons.innerHTML = '';

  state.modelParts.forEach((part, idx) => {
    const btn = document.createElement('button');
    btn.className = 'partBtn' + (state.selectedPartIndex === idx ? ' active' : '');
    btn.textContent = part.name;
    btn.addEventListener('click', () => {
      state.selectedPartIndex = idx;
      syncUIWithSelectedPart();
      flashSelectedParts();
    });
    dom.partsButtons.appendChild(btn);
  });

  if (state.modelParts.length > 1) {
    const allBtn = document.createElement('button');
    allBtn.className = 'partBtn' + (state.selectedPartIndex === -1 ? ' active' : '');
    allBtn.textContent = 'Alle zugleich';
    allBtn.addEventListener('click', () => {
      state.selectedPartIndex = -1;
      syncUIWithSelectedPart();
      flashSelectedParts();
    });
    dom.partsButtons.appendChild(allBtn);
  }
}

export function syncUIWithSelectedPart() {
  renderPartButtons();
  const primary = getPrimaryPart();
  if (!primary) return;

  dom.tileSizeSlider.value = primary.tileSizeMeters.toFixed(2);
  const cm = Math.round(primary.tileSizeMeters * 100);
  dom.tileSizeVal.textContent = `${cm} cm (${primary.tileSizeMeters.toFixed(2).replace('.', ',')} m)`;

  dom.uvRotBtn.textContent = `Maserung: ${primary.uvRotationDeg}° (+45°)`;

  document.querySelectorAll('.finishBtn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.finish === primary.finishKey);
  });

  document.querySelectorAll('.libBtn').forEach((btn, i) => {
    btn.classList.toggle('active', primary.libraryIndex === i);
  });

  dom.wrapRepeat.classList.toggle('active', primary.wrapMode === THREE.RepeatWrapping);
  dom.wrapMirror.classList.toggle('active', primary.wrapMode === THREE.MirroredRepeatWrapping);

  const scopeName = state.selectedPartIndex === -1 ? 'Alle Bauteile' : primary.name;
  dom.statusLine.textContent = `[${scopeName}] Aktiv – ${primary.materialLabel}`;

  refreshDimensionReadout();
  updateArHud();
}

export function updateFloorAlignment() {
  pivotGroup.position.set(0, 0, 0);
  const prevPos = modelGroup.position.clone();
  const prevRot = modelGroup.rotation.clone();
  modelGroup.position.set(0, 0, 0);
  modelGroup.rotation.set(0, 0, 0);
  modelGroup.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(pivotGroup);
  modelGroup.position.copy(prevPos);
  modelGroup.rotation.copy(prevRot);

  if (!box.isEmpty()) pivotGroup.position.y = -box.min.y;
  if (state.plumbLockEnabled) updateModelGroundPosition();
  updateSlopeVisuals();
  updateDimensionFrame();
  refreshDimensionReadout();
  updateArHud();
}

export function selectNextPart() {
  if (state.modelParts.length <= 1) return;
  if (state.selectedPartIndex === -1) {
    state.selectedPartIndex = 0;
  } else if (state.selectedPartIndex < state.modelParts.length - 1) {
    state.selectedPartIndex++;
  } else {
    state.selectedPartIndex = -1;
  }
  syncUIWithSelectedPart();
  flashSelectedParts();
}

export function setPlumbLock(enabled) {
  const wasPlumbLocked = state.plumbLockEnabled;
  state.plumbLockEnabled = Boolean(enabled);
  dom.plumbLockBtn.classList.toggle('active', state.plumbLockEnabled);
  dom.plumbLockBtn.textContent = `Lotrecht: ${state.plumbLockEnabled ? 'AN' : 'AUS'}`;
  if (state.plumbLockEnabled) {
    // BUG-10: Modell sauber vom XR-Controller lösen, falls es während aktivem Grip umgestellt wird
    if ((!wasPlumbLocked && state.grabbedBy !== null) || (modelGroup.parent && modelGroup.parent !== scene)) {
      scene.attach(modelGroup);
      state.grabbedBy = null;
    }
    modelGroup.rotation.x = 0;
    modelGroup.rotation.z = 0;
    updateModelGroundPosition();
  }
  if (state.arLegendVisible) updateArLegend();
  if (state.modelParts.length > 0) updateArHud();
}

export function setDimFrameVisible(visible) {
  state.dimFrameVisible = Boolean(visible);
  dom.dimFrameBtn.classList.toggle('active', state.dimFrameVisible);
  dom.dimFrameBtn.textContent = `Maßrahmen: ${state.dimFrameVisible ? 'AN' : 'AUS'}`;
  updateDimensionFrame();
  if (state.modelParts.length > 0) updateArHud();
}

let onModelResetCallback = null;

export function setOnModelResetCallback(fn) {
  onModelResetCallback = typeof fn === 'function' ? fn : null;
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
  pruneUnusedAssets();

  const uniqueTextures = new Set();
  state.modelParts.forEach(p => {
    if (p.mesh.geometry) p.mesh.geometry.dispose();
    if (p.material) {
      if (p.material.map) uniqueTextures.add(p.material.map);
      if (p.material.normalMap) uniqueTextures.add(p.material.normalMap);
      if (p.material.roughnessMap) uniqueTextures.add(p.material.roughnessMap);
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
      manualColorFile: null,
      hasManualNormal: false,
      manualNormalFile: null,
      hasManualRoughness: false,
      manualRoughnessFile: null,
      baseLabel: 'Standard-Oberfläche',
      normalLabel: '',
      roughnessLabel: '',
      materialLabel: 'Standard-Oberfläche'
    };
    updateMetricUVsForPart(partObj);
    state.modelParts.push(partObj);
  });

  state.selectedPartIndex = 0;
  applyClippingStateToMaterials(true);
  syncUIWithSelectedPart();
  updateFloorAlignment();
  onModelResetCallback?.();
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
      mergedTris.push(...rawParts[i].triIndices);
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

  // CAD Z-Oben ist fest aktiv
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
      g.rotateX(-Math.PI / 2);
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

function commitLoadedModel(nextRaw, fileName) {
  const prevRaw = state.loadedModelRaw;
  const prevFileName = state.currentModelFileName;
  state.loadedModelRaw = nextRaw;
  state.currentModelFileName = fileName;
  try {
    rebuildModelFromRaw();
  } catch (err) {
    state.loadedModelRaw = prevRaw;
    state.currentModelFileName = prevFileName;
    disposeLoadedModelRaw(nextRaw);
    dom.errBox.textContent = 'Modell konnte nicht aufgebaut werden: ' + (err?.message || String(err));
    return;
  }
  dom.modelFileNameLabel.textContent = fileName;
  if (prevRaw && prevRaw !== nextRaw) {
    disposeLoadedModelRaw(prevRaw);
  }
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

export function loadModelFile(file) {
  if (!file || typeof file.name !== 'string') {
    dom.errBox.textContent = 'Keine gültige Modelldatei ausgewählt.';
    return;
  }

  const lastDot = file.name.lastIndexOf('.');
  const ext = lastDot >= 0 ? file.name.slice(lastDot + 1).toLowerCase() : '';
  if (!ALLOWED_MODEL_EXTS.has(ext)) {
    dom.errBox.textContent = `Nicht unterstütztes Dateiformat (.${ext || 'ohne Endung'}). Erlaubt: STL, GLB, GLTF, OBJ.`;
    return;
  }

  dom.errBox.textContent = '';
  const token = ++modelLoadToken;
  const reader = new FileReader();

  reader.onerror = () => {
    if (token !== modelLoadToken) return;
    dom.errBox.textContent = `Datei „${file.name}“ konnte nicht gelesen werden: ${reader.error?.message || 'Unbekannter Lesefehler'}`;
  };
  reader.onabort = () => {
    if (token !== modelLoadToken) return;
    dom.errBox.textContent = `Laden von „${file.name}“ wurde abgebrochen.`;
  };

  if (ext === 'stl') {
    reader.onload = (ev) => {
      if (token !== modelLoadToken) return;
      const buffer = ev.target?.result;
      if (!(buffer instanceof ArrayBuffer)) {
        dom.errBox.textContent = 'STL-Datei konnte nicht als Binärdaten gelesen werden.';
        return;
      }
      let geom;
      try {
        geom = stlLoader.parse(buffer);
      } catch (err) {
        dom.errBox.textContent = 'STL-Fehler: ' + (err?.message || String(err));
        return;
      }
      const posAttr = geom?.attributes?.position;
      if (!posAttr || posAttr.count < 3) {
        geom?.dispose?.();
        dom.errBox.textContent = 'STL-Datei enthält keine gültige 3D-Geometrie.';
        return;
      }
      commitLoadedModel({ type: 'stl', stlGeom: geom }, file.name);
    };
    reader.readAsArrayBuffer(file);
  } else if (ext === 'glb' || ext === 'gltf') {
    reader.onload = (ev) => {
      if (token !== modelLoadToken) return;
      const buffer = ev.target?.result;
      if (!(buffer instanceof ArrayBuffer)) {
        dom.errBox.textContent = 'GLB/GLTF-Datei konnte nicht als Binärdaten gelesen werden.';
        return;
      }
      try {
        gltfLoader.parse(buffer, '', (gltf) => {
          if (token !== modelLoadToken) return;
          let partList;
          try {
            partList = extractMeshesFromObject3D(gltf.scene);
          } catch (err) {
            dom.errBox.textContent = 'GLB-Verarbeitungsfehler: ' + (err?.message || String(err));
            return;
          }
          const validParts = filterValidParts(partList);
          if (validParts.length === 0) {
            dom.errBox.textContent = 'Keine gültigen 3D-Meshes in der GLB/GLTF-Datei gefunden.';
            return;
          }
          commitLoadedModel({ type: 'scene', partList: validParts }, file.name);
        }, (err) => {
          if (token !== modelLoadToken) return;
          dom.errBox.textContent = 'GLB-Fehler: ' + (err?.message || String(err));
        });
      } catch (err) {
        if (token !== modelLoadToken) return;
        dom.errBox.textContent = 'GLB-Fehler: ' + (err?.message || String(err));
      }
    };
    reader.readAsArrayBuffer(file);
  } else if (ext === 'obj') {
    reader.onload = (ev) => {
      if (token !== modelLoadToken) return;
      const text = ev.target?.result;
      if (typeof text !== 'string') {
        dom.errBox.textContent = 'OBJ-Datei konnte nicht als Text gelesen werden.';
        return;
      }
      let partList;
      try {
        const objRoot = objLoader.parse(text);
        partList = extractMeshesFromObject3D(objRoot);
      } catch (err) {
        dom.errBox.textContent = 'OBJ-Fehler: ' + (err?.message || String(err));
        return;
      }
      const validParts = filterValidParts(partList);
      if (validParts.length === 0) {
        dom.errBox.textContent = 'Keine gültigen 3D-Meshes in der OBJ-Datei gefunden.';
        return;
      }
      commitLoadedModel({ type: 'scene', partList: validParts }, file.name);
    };
    reader.readAsText(file);
  }
}