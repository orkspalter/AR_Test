import * as THREE from 'three';
import { LIGHTING_PRESETS, FINISH_PRESETS, MAX_UNDO_STEPS, round4, slugify } from './config.js';
import { state, dom } from './state.js';
import { refreshPages } from './pages.js';
import { createZip, downloadBlob, isZipFile, readZip } from './archive.js';
import {
  modelGroup,
  applyLightingPreset,
  loadCustomHdri,
  applyDesktopBackground,
  updateSunLightPosition,
  getModelWorldTransform,
  releaseModelGrab,
  setModelUpright
} from './scene.js';
import {
  updateModelGroundPosition,
  rebuildSlopeMarkers,
  resetSlope,
  syncSlopeUI
} from './ground.js';
import { syncArMenuButton, updateArHud } from './hud.js';
import {
  getOrientedDimensionsCm,
  refreshDimensionReadout,
  syncUIWithSelectedPart,
  updateFloorAlignment,
  setPlumbLock,
  setDimFrameVisible,
  loadModelFile
} from './models.js';
import {
  TEXTURE_SLOTS,
  assignTexture,
  loadTextureFromSource,
  resetPartMaterial,
  updateMaterialLabel,
  updateMetricUVsForPart,
  applyFinishToParts,
  findLibraryIndexForSavedPart,
  applyLibraryPresetToParts
} from './materials.js';
import { MAX_VARIANTS, activateVariant, addVariant, getVariantParts, resetVariants } from './variants.js';
import { setVrKeyColorHex, setPositionLocked } from './xr.js';
import { loadProjectFonts, serializeUsedFonts } from './fonts.js';
import {
  snapshotInscriptions,
  restoreInscriptions,
  serializeInscriptionsForProject,
  deserializeInscriptionsFromProject
} from './inscription.js';

let onInscriptionUISyncCallback = null;

export function setOnInscriptionUISyncCallback(fn) {
  onInscriptionUISyncCallback = typeof fn === 'function' ? fn : null;
}

export function showProjectNotice(message) {
  dom.projectNoticeText.textContent = message;
  dom.projectNotice.classList.add('visible');
}

export function hideProjectNotice() {
  dom.projectNotice.classList.remove('visible');
  dom.projectNoticeText.textContent = '';
}

export function updateCustomerHeader() {
  const name = dom.projectNameInput.value.trim();
  const note = dom.projectNoteInput.value.trim();
  dom.customerProjectTitle.textContent = name || 'Naturstein Beratung';
  dom.customerProjectNote.textContent = note;
  dom.customerProjectNote.style.display = note ? 'block' : 'none';
}

export function setCustomerMode(enabled) {
  state.customerMode = Boolean(enabled);
  // BUG-07: Platzierungsmodus beim Wechsel in den Kundenmodus (auch über Projektdatei) beenden
  if (state.customerMode && state.inscriptionPlaceMode) {
    state.inscriptionPlaceMode = false;
    onInscriptionUISyncCallback?.();
  }
  dom.ui.classList.toggle('customer-mode', state.customerMode);
  refreshPages();
  updateCustomerHeader();
  refreshDimensionReadout();
}

export function updateUndoButton() {
  const count = state.undoStack.length;
  dom.undoBtn.disabled = count === 0;
  dom.undoBtn.textContent = `Rückgängig (${count}/${MAX_UNDO_STEPS})`;
  if (count > 0) {
    const last = state.undoStack[count - 1];
    dom.undoBtn.title = `Rückgängig: ${last.label} (Strg+Z oder Steuerkreuz oben 0,6 s halten)`;
  } else {
    dom.undoBtn.title = 'Keine Aktion zum Rückgängigmachen';
  }
}

function captureSnapshot(label) {
  const { position, rotation } = getModelWorldTransform();
  return {
    label,
    variant: state.activeVariant,
    modelPosition: [position.x, position.y, position.z],
    modelRotation: [rotation.x, rotation.y, rotation.z],
    selectedPartIndex: state.selectedPartIndex,
    plumbLockEnabled: state.plumbLockEnabled,
    sinkDepthMeters: state.sinkDepthMeters,
    groundClipEnabled: state.groundClipEnabled,
    slopeState: {
      active: state.slopeActive,
      normal: [state.groundNormal.x, state.groundNormal.y, state.groundNormal.z],
      anchor: [state.groundAnchor.x, state.groundAnchor.y, state.groundAnchor.z],
      angleDeg: state.slopeAngleDeg,
      gradePct: state.slopeGradePct,
      points: state.activeSlopePoints.map(p => [p.x, p.y, p.z])
    },
    parts: state.modelParts.map(p => ({
      libraryIndex: p.libraryIndex,
      libraryKey: p.libraryKey,
      hasManualColor: p.hasManualColor,
      hasManualNormal: p.hasManualNormal,
      hasManualRoughness: p.hasManualRoughness,
      textureSources: { ...p.textureSources },
      baseLabel: p.baseLabel,
      normalLabel: p.normalLabel,
      roughnessLabel: p.roughnessLabel,
      tileSizeMeters: p.tileSizeMeters,
      uvRotationDeg: p.uvRotationDeg,
      finishKey: p.finishKey,
      wrapMode: p.wrapMode
    })),
    inscriptions: snapshotInscriptions()
  };
}

export function pushUndoSnapshot(label) {
  if (state.undoInProgress || state.modelParts.length === 0) return;
  state.undoStack.push(captureSnapshot(label));
  if (state.undoStack.length > MAX_UNDO_STEPS) state.undoStack.shift();
  updateUndoButton();
}

export function clearUndoHistory() {
  state.undoStack = [];
  updateUndoButton();
}

async function restorePartTextures(part, sp, token) {
  const slots = TEXTURE_SLOTS.filter(slot => part.textureSources[slot] !== sp.textureSources[slot]);
  const results = await Promise.allSettled(slots.map(slot => (
    sp.textureSources[slot] ? loadTextureFromSource(sp.textureSources[slot], slot, sp.wrapMode) : null
  )));

  const failed = results.find(r => r.status === 'rejected');
  if (failed || token !== state.materialLoadToken) {
    results.forEach(r => r.value?.tex.dispose());
    if (failed && token === state.materialLoadToken) throw failed.reason;
    return;
  }
  slots.forEach((slot, i) => assignTexture(part, slot, results[i].value?.tex ?? null, sp.textureSources[slot]));
}

export async function undoLastAction() {
  if (state.undoInProgress || state.undoStack.length === 0) return;
  const snap = state.undoStack.pop();
  state.undoInProgress = true;
  activateVariant(snap.variant);
  const myToken = ++state.materialLoadToken;
  updateUndoButton();
  dom.statusLine.textContent = `Stelle wieder her: ${snap.label}...`;

  try {
    if (snap.slopeState) {
      state.slopeCalibrationActive = false;
      state.slopeActive = Boolean(snap.slopeState.active);
      state.groundNormal.set(snap.slopeState.normal[0], snap.slopeState.normal[1], snap.slopeState.normal[2]).normalize();
      state.groundAnchor.set(snap.slopeState.anchor[0], snap.slopeState.anchor[1], snap.slopeState.anchor[2]);
      state.slopeAngleDeg = snap.slopeState.angleDeg || 0;
      state.slopeGradePct = snap.slopeState.gradePct || 0;
      state.activeSlopePoints = (snap.slopeState.points || []).map(arr => new THREE.Vector3(arr[0], arr[1], arr[2]));
      state.slopePoints = state.activeSlopePoints.map(p => p.clone());
      rebuildSlopeMarkers();
    }
    state.sinkDepthMeters = typeof snap.sinkDepthMeters === 'number' ? snap.sinkDepthMeters : 0;
    if (typeof snap.groundClipEnabled === 'boolean') state.groundClipEnabled = snap.groundClipEnabled;

    releaseModelGrab();
    if (snap.plumbLockEnabled !== state.plumbLockEnabled) setPlumbLock(snap.plumbLockEnabled);
    modelGroup.position.set(snap.modelPosition[0], snap.modelPosition[1], snap.modelPosition[2]);
    modelGroup.rotation.set(snap.modelRotation[0], snap.modelRotation[1], snap.modelRotation[2]);
    if (state.plumbLockEnabled) {
      setModelUpright();
      updateModelGroundPosition();
    }

    const count = Math.min(state.modelParts.length, snap.parts.length);
    for (let i = 0; i < count; i++) {
      if (myToken !== state.materialLoadToken) break;
      const part = state.modelParts[i];
      const sp = snap.parts[i];

      await restorePartTextures(part, sp, myToken);
      if (myToken !== state.materialLoadToken) break;

      part.libraryIndex = sp.libraryIndex;
      part.libraryKey = sp.libraryKey;
      part.hasManualColor = sp.hasManualColor;
      part.hasManualNormal = sp.hasManualNormal;
      part.hasManualRoughness = sp.hasManualRoughness;
      part.baseLabel = sp.baseLabel;
      part.normalLabel = sp.normalLabel;
      part.roughnessLabel = sp.roughnessLabel;
      updateMaterialLabel(part);

      part.wrapMode = sp.wrapMode;
      [part.material.map, part.material.normalMap, part.material.roughnessMap].forEach(tex => {
        if (tex) {
          tex.wrapS = sp.wrapMode;
          tex.wrapT = sp.wrapMode;
          tex.needsUpdate = true;
        }
      });
      part.tileSizeMeters = sp.tileSizeMeters;
      part.uvRotationDeg = sp.uvRotationDeg;
      updateMetricUVsForPart(part);
      if (sp.finishKey && FINISH_PRESETS[sp.finishKey]) {
        applyFinishToParts(sp.finishKey, [part]);
      }
    }

    if (myToken !== state.materialLoadToken) return;

    if (snap.selectedPartIndex === -1 && state.modelParts.length > 1) state.selectedPartIndex = -1;
    else if (snap.selectedPartIndex >= 0 && snap.selectedPartIndex < state.modelParts.length) state.selectedPartIndex = snap.selectedPartIndex;

    syncSlopeUI();
    if (Array.isArray(snap.inscriptions)) {
      restoreInscriptions(snap.inscriptions);
    }
    syncUIWithSelectedPart();
    dom.statusLine.textContent = `Rückgängig ausgeführt: ${snap.label}`;
  } catch (err) {
    dom.errBox.textContent = 'Undo-Fehler: ' + err.message;
  } finally {
    state.undoInProgress = false;
    updateUndoButton();
    onInscriptionUISyncCallback?.();
  }
}

// Steine aus der Bibliothek wandern mit ins Projekt, damit es auch ohne Internet und nach Änderungen
// an der Bibliothek vollständig bleibt. Liefert Map: Pfad -> Datei
async function fetchLibraryTextures() {
  const parts = state.variants.flatMap(getVariantParts);
  const paths = new Set(parts.flatMap(part => Object.values(part.textureSources))
    .filter(source => typeof source === 'string'));
  const files = new Map();
  await Promise.all([...paths].map(async path => {
    try {
      const res = await fetch(path);
      if (res.ok) files.set(path, new File([await res.blob()], path.split('/').slice(-2).join('-')));
    } catch { /* nicht erreichbar: das Projekt verweist dann nur auf die Bibliothek */ }
  }));
  return files;
}

// Vollständige Materialbeschreibung eines Bauteils; addFile nimmt Bilddateien ins Archiv auf
function serializePart(part, idx, addFile, libraryFiles) {
  const textures = Object.fromEntries(TEXTURE_SLOTS.map(slot => {
    const source = part.textureSources[slot];
    if (!source) return [slot, null];
    if (source instanceof Blob) return [slot, { file: addFile('texturen', source) }];
    const file = libraryFiles.get(source);
    return [slot, { path: source, file: file ? addFile('texturen', file) : null }];
  }));
  return {
    index: idx,
    name: state.modelParts[idx].name,
    libraryIndex: part.libraryIndex,
    libraryKey: part.libraryKey,
    hasManualColor: part.hasManualColor,
    hasManualNormal: part.hasManualNormal,
    hasManualRoughness: part.hasManualRoughness,
    baseLabel: part.baseLabel,
    normalLabel: part.normalLabel,
    roughnessLabel: part.roughnessLabel,
    tileSizeMeters: round4(part.tileSizeMeters),
    uvRotationDeg: part.uvRotationDeg,
    finishKey: part.finishKey,
    wrapMode: part.wrapMode === THREE.MirroredRepeatWrapping ? 'mirror' : 'repeat',
    textures
  };
}

function getProjectFileName() {
  const baseName = dom.projectNameInput.value.trim() || state.currentModelFileName.replace(/\.[^.]+$/, '');
  return `${slugify(baseName, 'naturstein-projekt')}.projekt.zip`;
}

// Rückfrage, damit nicht versehentlich gespeichert wird. Esc und Abbrechen speichern nicht.
export function askToSaveProject() {
  if (dom.saveDialog.open) return;
  dom.saveDialogFile.textContent = getProjectFileName();
  dom.saveDialog.returnValue = '';
  dom.saveDialog.showModal();
}

export function initSaveDialog() {
  dom.saveDialog.addEventListener('close', () => {
    if (dom.saveDialog.returnValue === 'save') saveProjectFile();
  });
}

async function saveProjectFile() {
  dom.errBox.textContent = '';
  try {
    await writeProjectArchive();
  } catch (err) {
    // z. B. wenn eine ausgewählte Datei inzwischen verschoben oder gelöscht wurde
    dom.errBox.textContent = `Projekt konnte nicht gespeichert werden: ${err?.message || String(err)}`;
  }
}

// Vollständiger Projektstand: data = Inhalt von projekt.json, files = Map: Datei -> Name im Archiv
export function collectProject(libraryFiles = new Map()) {
  const fileNames = new Map(); // Datei -> Name im Archiv, jede Datei nur einmal
  const addFile = (folder, file) => {
    if (!fileNames.has(file)) fileNames.set(file, `${folder}/${fileNames.size + 1}_${file.name}`);
    return fileNames.get(file);
  };
  const dims = getOrientedDimensionsCm();
  const { position, rotation } = getModelWorldTransform();
  const data = {
    format: 'naturstein-ar-projekt',
    version: 3,
    savedAt: new Date().toISOString(),
    projectName: dom.projectNameInput.value.trim(),
    customerNote: dom.projectNoteInput.value.trim(),
    modelInfo: {
      fileName: state.currentModelFileName,
      file: state.currentModelFile ? addFile('modell', state.currentModelFile) : null,
      type: state.loadedModelRaw ? state.loadedModelRaw.type : 'default',
      cadZUp: !state.loadedModelRaw?.isGltf,
      dimensionsCm: {
        x: Math.round(dims.x * 10) / 10,
        y: Math.round(dims.y * 10) / 10,
        z: Math.round(dims.z * 10) / 10
      }
    },
    transform: {
      modelPosition: [round4(position.x), round4(position.y), round4(position.z)],
      modelRotation: [round4(rotation.x), round4(rotation.y), round4(rotation.z)],
      sinkDepthMeters: round4(state.sinkDepthMeters),
      groundClipEnabled: state.groundClipEnabled,
      slopeState: {
        active: state.slopeActive,
        normal: [round4(state.groundNormal.x), round4(state.groundNormal.y), round4(state.groundNormal.z)],
        anchor: [round4(state.groundAnchor.x), round4(state.groundAnchor.y), round4(state.groundAnchor.z)],
        angleDeg: Math.round(state.slopeAngleDeg * 10) / 10,
        gradePct: Math.round(state.slopeGradePct * 10) / 10,
        points: state.activeSlopePoints.map(p => [round4(p.x), round4(p.y), round4(p.z)])
      }
    },
    settings: {
      lightingPreset: state.currentLightingKey === 'custom_hdr' ? 'overcast' : state.currentLightingKey,
      customHdrFileName: state.currentLightingKey === 'custom_hdr' ? state.customHdrFileName : '',
      customHdrFile: state.customHdrFile ? addFile('umgebung', state.customHdrFile) : null,
      sunAzimuthDeg: Math.round(state.sunAzimuthDeg),
      desktopSkyVisible: state.desktopSkyVisible,
      dimFrameVisible: state.dimFrameVisible,
      plumbLockEnabled: state.plumbLockEnabled,
      positionLocked: state.positionLocked,
      arLegendVisible: state.arLegendVisible,
      customerMode: state.customerMode,
      vrKeyHex: '#' + state.vrKeyColor.getHexString(),
      selectedPartIndex: state.selectedPartIndex
    },
    activeVariant: state.activeVariant.name,
    variants: state.variants.map(v => ({
      name: v.name,
      parts: getVariantParts(v).map((part, idx) => serializePart(part, idx, addFile, libraryFiles))
    })),
    inscriptions: serializeInscriptionsForProject(),
    fonts: serializeUsedFonts(addFile)
  };
  return { data, files: fileNames };
}

async function writeProjectArchive() {
  const fileName = getProjectFileName();
  const { data: projectData, files } = collectProject(await fetchLibraryTextures());
  const json = new Blob([JSON.stringify(projectData, null, 2)], { type: 'application/json' });
  const blob = await createZip([
    { name: PROJECT_JSON_NAME, blob: json },
    ...[...files].map(([file, name]) => ({ name, blob: file }))
  ]);
  downloadBlob(blob, fileName);

  const sizeMb = (blob.size / 1024 / 1024).toFixed(1).replace('.', ',');
  showProjectNotice(`Projekt gespeichert: ${fileName} (${sizeMb} MB, mit Modell, Texturen, Schriften und Varianten)`);
}

const isVec3 = (v) => Array.isArray(v) && v.length === 3 && v.every(n => Number.isFinite(n));

function parseSlopeState(raw) {
  if (!isVec3(raw.normal) || !isVec3(raw.anchor)) return null;
  const normal = new THREE.Vector3(...raw.normal).normalize();
  if (normal.y < 0.05) return null;
  const angleRad = Math.acos(Math.min(1, normal.y));
  return {
    normal,
    anchor: new THREE.Vector3(...raw.anchor),
    angleDeg: THREE.MathUtils.radToDeg(angleRad),
    gradePct: Math.tan(angleRad) * 100,
    points: (Array.isArray(raw.points) ? raw.points : []).filter(isVec3).map(p => new THREE.Vector3(...p))
  };
}

const PROJECT_JSON_NAME = 'projekt.json';

// [Textur, Bezeichnung, Merker „manuell geladen“, Beschriftung]
const SAVED_TEXTURES = [
  ['map', 'Color-Map', 'hasManualColor', 'baseLabel'],
  ['normalMap', 'Normal-Map', 'hasManualNormal', 'normalLabel'],
  ['roughnessMap', 'Roughness-Map', 'hasManualRoughness', 'roughnessLabel']
];

// Version 3 kennt Varianten, ältere Dateien nur eine Bauteilliste
function readSavedVariants(data) {
  if (!data || typeof data !== 'object') return null;
  const list = Array.isArray(data.variants) ? data.variants : [{ name: 'A', parts: data.parts }];
  const isValid = list.length > 0 && list.every(v => v && Array.isArray(v.parts));
  return isValid ? list.slice(0, MAX_VARIANTS) : null;
}

// Pfade aus Projektdateien nur laden, wenn sie zur eigenen Steinbibliothek gehören
function isLibraryTexture(path) {
  return typeof path === 'string' && state.stoneLibrary.some(item => Object.values(item).includes(path));
}

// Überträgt gespeicherte Bauteile auf die aktive Variante. Liefert die Zahl der nicht zugeordneten
// Bauteile oder null, wenn inzwischen etwas anderes geladen wurde.
async function applySavedParts(savedParts, openFile, warnings) {
  const usedPartIndices = new Set();
  let unmatchedParts = 0;
  const myToken = ++state.materialLoadToken;

  for (const savedPart of savedParts) {
    if (myToken !== state.materialLoadToken) return null;
    if (!savedPart || typeof savedPart !== 'object') continue;

    let targetIdx = state.modelParts.findIndex((p, idx) => !usedPartIndices.has(idx) && p.name === savedPart.name);
    if (targetIdx < 0 && typeof savedPart.index === 'number' && savedPart.index >= 0 && savedPart.index < state.modelParts.length && !usedPartIndices.has(savedPart.index)) {
      targetIdx = savedPart.index;
    }
    if (targetIdx < 0) {
      unmatchedParts++;
      continue;
    }

    usedPartIndices.add(targetIdx);
    const targetPart = state.modelParts[targetIdx];

    // Texturen des vorherigen Projekts dürfen nicht stehen bleiben
    resetPartMaterial(targetPart);

    // Mitgespeicherte Texturen ersetzen einen Stein, der in der Bibliothek fehlt oder gerade nicht erreichbar ist
    const isEmbedded = Boolean(savedPart.textures?.map?.file);
    if (!savedPart.hasManualColor && (savedPart.libraryKey || savedPart.libraryIndex >= 0)) {
      const libIdx = findLibraryIndexForSavedPart(savedPart);
      if (libIdx >= 0) {
        try {
          await applyLibraryPresetToParts(libIdx, [targetPart], myToken);
        } catch (err) {
          if (myToken !== state.materialLoadToken) return null;
          if (!isEmbedded) warnings.push(`Bibliotheks-Material für „${targetPart.name}“ konnte nicht geladen werden (${err.message}).`);
        }
        if (myToken !== state.materialLoadToken) return null;
      } else if (!isEmbedded) {
        warnings.push(`Material „${savedPart.baseLabel || savedPart.libraryKey}“ für „${targetPart.name}“ fehlt in der aktuellen steine.json.`);
      }
    }

    for (const [slot, title, flag, label] of SAVED_TEXTURES) {
      const saved = savedPart.textures?.[slot];
      const isManual = Boolean(savedPart[flag]);
      if (savedPart.textures && !saved && targetPart.textureSources[slot]) assignTexture(targetPart, slot, null, null);

      const isLoaded = saved?.path && saved.path === targetPart.textureSources[slot];
      const source = isLoaded ? null : await openFile(saved?.file) ?? (isLibraryTexture(saved?.path) ? saved.path : null);
      if (myToken !== state.materialLoadToken) return null;
      if (source) {
        try {
          const { tex } = await loadTextureFromSource(source, slot, targetPart.wrapMode);
          if (myToken !== state.materialLoadToken) {
            tex.dispose();
            return null;
          }
          assignTexture(targetPart, slot, tex, source);
        } catch (err) {
          if (myToken !== state.materialLoadToken) return null;
          warnings.push(`${title} für „${targetPart.name}“ konnte nicht geladen werden (${err.message}).`);
        }
      }

      const isRestored = targetPart.textureSources[slot] !== null;
      if (isManual && !isRestored) {
        warnings.push(`Manuelle ${title} für „${targetPart.name}“ (${savedPart[label] || 'unbekannt'}) bitte erneut laden.`);
      } else if (savedPart.textures) {
        targetPart[flag] = isManual;
        if (isRestored && typeof savedPart[label] === 'string') targetPart[label] = savedPart[label];
        else if (slot !== 'map') targetPart[label] = '';
      }
    }
    updateMaterialLabel(targetPart);

    const wrapMode = savedPart.wrapMode === 'mirror' ? THREE.MirroredRepeatWrapping : THREE.RepeatWrapping;
    targetPart.wrapMode = wrapMode;
    [targetPart.material.map, targetPart.material.normalMap, targetPart.material.roughnessMap].forEach(tex => {
      if (tex) {
        tex.wrapS = wrapMode;
        tex.wrapT = wrapMode;
        tex.needsUpdate = true;
      }
    });

    if (typeof savedPart.tileSizeMeters === 'number') {
      targetPart.tileSizeMeters = Math.min(2.00, Math.max(0.10, savedPart.tileSizeMeters));
    }
    if (typeof savedPart.uvRotationDeg === 'number') {
      targetPart.uvRotationDeg = ((savedPart.uvRotationDeg % 360) + 360) % 360;
    }
    updateMetricUVsForPart(targetPart);

    if (savedPart.finishKey && FINISH_PRESETS[savedPart.finishKey]) {
      applyFinishToParts(savedPart.finishKey, [targetPart]);
    }
  }
  return unmatchedParts;
}

export async function loadProjectFromFile(file) {
  dom.errBox.textContent = '';
  hideProjectNotice();

  let data;
  let files = new Map();
  try {
    if (await isZipFile(file)) files = await readZip(file);
    const json = files.size > 0 ? files.get(PROJECT_JSON_NAME) : file;
    if (!json) throw new Error(`${PROJECT_JSON_NAME} fehlt im Archiv.`);
    data = JSON.parse(await json.text());
  } catch (err) {
    dom.errBox.textContent = `Projektdatei ungültig: ${err.message}`;
    return false;
  }
  return applyProject(data, files, `Projekt „${file.name}“`);
}

let loadingProjects = 0;
export const isProjectLoading = () => loadingProjects > 0;

// files = Map: Name im Archiv -> Blob. Liefert true, wenn das Projekt vollständig angewendet wurde.
export async function applyProject(data, files, title) {
  loadingProjects += 1;
  try {
    return await restoreProject(data, files, title);
  } finally {
    loadingProjects -= 1;
  }
}

async function restoreProject(data, files, title) {
  dom.errBox.textContent = '';
  hideProjectNotice();
  const savedVariants = readSavedVariants(data);
  if (!savedVariants) {
    dom.errBox.textContent = 'Projektdatei hat nicht das erwartete Format.';
    return false;
  }

  const openedFiles = new Map();
  // Kopie im Arbeitsspeicher: Undo und erneutes Speichern gelingen auch, wenn die Projektdatei verschoben wird
  const openFile = async (name) => {
    if (typeof name !== 'string' || !files.has(name)) return null;
    if (!openedFiles.has(name)) {
      const originalName = name.replace(/^.*\//, '').replace(/^\d+_/, '');
      openedFiles.set(name, new File([await files.get(name).arrayBuffer()], originalName));
    }
    return openedFiles.get(name);
  };

  const modelFile = await openFile(data.modelInfo?.file);
  if (modelFile && !await loadModelFile(modelFile)) return false;

  const warnings = [];
  clearUndoHistory();
  resetVariants();

  dom.projectNameInput.value = typeof data.projectName === 'string' ? data.projectName : '';
  dom.projectNoteInput.value = typeof data.customerNote === 'string' ? data.customerNote : '';
  updateCustomerHeader();

  // Ältere Projekte: GLB/GLTF wurde damals als cm/Z-Oben gelesen, gespeicherte Anker passen nicht mehr
  const isGltfProject = /\.(glb|gltf)$/i.test(data.modelInfo?.fileName ?? '');
  if (isGltfProject && data.modelInfo.cadZUp !== false) {
    warnings.push('Projekt stammt aus einer älteren Version: GLB/GLTF wird jetzt in Metern mit Y-Oben geladen. Bitte Lage und Inschriften prüfen.');
  }

  if (data.modelInfo && data.modelInfo.fileName && data.modelInfo.fileName !== state.currentModelFileName) {
    warnings.push(`3D-Modell „${data.modelInfo.fileName}“ bitte manuell laden: Diese ältere Projektdatei enthält es nicht. Erst Modell laden, dann die Projektdatei anwenden.`);
  }

  if (data.settings) {
    if (typeof data.settings.sunAzimuthDeg === 'number') {
      state.sunAzimuthDeg = Math.min(360, Math.max(0, data.settings.sunAzimuthDeg));
      dom.sunAzimuthSlider.value = String(Math.round(state.sunAzimuthDeg));
      dom.sunAzimuthVal.textContent = `${Math.round(state.sunAzimuthDeg)}°`;
    }
    if (data.settings.lightingPreset && LIGHTING_PRESETS[data.settings.lightingPreset]) {
      applyLightingPreset(data.settings.lightingPreset);
    }
    const hdrFile = await openFile(data.settings.customHdrFile);
    if (hdrFile) {
      await loadCustomHdri(hdrFile);
    } else if (data.settings.customHdrFileName) {
      warnings.push(`Eigenes Außen-HDRI „${data.settings.customHdrFileName}“ bitte bei Bedarf erneut laden.`);
    }
    if (typeof data.settings.desktopSkyVisible === 'boolean') {
      state.desktopSkyVisible = data.settings.desktopSkyVisible;
      dom.desktopSkyBtn.classList.toggle('active', state.desktopSkyVisible);
      dom.desktopSkyBtn.textContent = `Himmel: ${state.desktopSkyVisible ? 'AN' : 'AUS'}`;
      applyDesktopBackground();
    }
    if (typeof data.settings.vrKeyHex === 'string') {
      setVrKeyColorHex(data.settings.vrKeyHex);
    }
    if (typeof data.settings.plumbLockEnabled === 'boolean') {
      setPlumbLock(data.settings.plumbLockEnabled);
    }
    if (typeof data.settings.positionLocked === 'boolean') {
      setPositionLocked(data.settings.positionLocked);
    }
    if (typeof data.settings.dimFrameVisible === 'boolean') {
      setDimFrameVisible(data.settings.dimFrameVisible);
    }
    if (typeof data.settings.arLegendVisible === 'boolean') {
      state.arLegendVisible = data.settings.arLegendVisible;
      syncArMenuButton();
      updateArHud();
    }
  }

  if (data.transform) {
    const savedSlope = data.transform.slopeState?.active ? data.transform.slopeState : null;
    const slope = savedSlope ? parseSlopeState(savedSlope) : null;
    if (savedSlope && !slope) {
      warnings.push('Gefälledaten sind unvollständig – Boden wurde eben gesetzt.');
    }
    if (slope) {
      state.slopeActive = true;
      state.slopeCalibrationActive = false;
      state.groundNormal.copy(slope.normal);
      state.groundAnchor.copy(slope.anchor);
      state.slopeAngleDeg = slope.angleDeg;
      state.slopeGradePct = slope.gradePct;
      state.activeSlopePoints = slope.points;
      state.slopePoints = slope.points.map(p => p.clone());
      rebuildSlopeMarkers();
    } else {
      resetSlope(false);
    }
    state.sinkDepthMeters = typeof data.transform.sinkDepthMeters === 'number'
      ? Math.min(0.6, Math.max(0, data.transform.sinkDepthMeters))
      : 0;
    if (typeof data.transform.groundClipEnabled === 'boolean') {
      state.groundClipEnabled = data.transform.groundClipEnabled;
    }
    releaseModelGrab();
    if (isVec3(data.transform.modelPosition)) modelGroup.position.set(...data.transform.modelPosition);
    if (isVec3(data.transform.modelRotation)) modelGroup.rotation.set(...data.transform.modelRotation);
    if (state.plumbLockEnabled) {
      setModelUpright();
      updateModelGroundPosition();
    }
    syncSlopeUI();
    updateFloorAlignment();
    updateSunLightPosition();
  }

  let unmatchedParts = 0;
  for (const [idx, saved] of savedVariants.entries()) {
    if (idx > 0) addVariant();
    const unmatched = await applySavedParts(saved.parts, openFile, warnings);
    if (unmatched === null) return false; // durch eine neuere Aktion abgelöst
    if (idx === 0) unmatchedParts = unmatched;
  }
  const activeIdx = savedVariants.findIndex(v => v.name === data.activeVariant);
  activateVariant(state.variants[Math.max(0, activeIdx)]);
  const myToken = state.materialLoadToken;

  if (unmatchedParts > 0) {
    warnings.push(`${unmatchedParts} gespeicherte Bauteil-Einstellung(en) passten nicht zur Bauteilanzahl des geladenen Modells.`);
  }

  if (data.settings && typeof data.settings.selectedPartIndex === 'number') {
    const sIdx = data.settings.selectedPartIndex;
    if (sIdx === -1 && state.modelParts.length > 1) state.selectedPartIndex = -1;
    else if (sIdx >= 0 && sIdx < state.modelParts.length) state.selectedPartIndex = sIdx;
    else state.selectedPartIndex = 0;
  }

  if (data.settings && typeof data.settings.customerMode === 'boolean') {
    setCustomerMode(data.settings.customerMode);
  }

  await loadProjectFonts(data.fonts, openFile, warnings);
  try {
    await deserializeInscriptionsFromProject(data.inscriptions);
  } catch (err) {
    warnings.push(`Inschriften konnten nicht vollständig geladen werden (${err.message}).`);
  }

  onInscriptionUISyncCallback?.();
  if (myToken !== state.materialLoadToken) return false;

  syncUIWithSelectedPart();

  if (warnings.length > 0) {
    showProjectNotice(`${title} geladen – Hinweise:\n• ` + [...new Set(warnings)].join('\n• '));
  } else {
    showProjectNotice(`${title} vollständig wiederhergestellt.`);
  }
  return true;
}
