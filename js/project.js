import * as THREE from 'three';
import { LIGHTING_PRESETS, FINISH_PRESETS, MAX_UNDO_STEPS, round4, slugifyFilename } from './config.js';
import { state, dom } from './state.js';
import { modelGroup, applyLightingPreset, applyDesktopBackground, updateSunLightPosition } from './scene.js';
import {
  updateModelGroundPosition,
  rebuildSlopeMarkers,
  resetSlope,
  syncSlopeUI
} from './ground.js';
import { updateArLegend } from './hud.js';
import {
  getOrientedDimensionsCm,
  refreshDimensionReadout,
  syncUIWithSelectedPart,
  updateFloorAlignment,
  setPlumbLock,
  setDimFrameVisible
} from './models.js';
import {
  loadImageAsTexture,
  disposeTextureIfUnused,
  updateMaterialLabel,
  updateMetricUVsForPart,
  applyFinishToParts,
  findLibraryIndexForSavedPart,
  applyLibraryPresetToParts
} from './materials.js';
import { setVrKeyColorHex, setPositionLocked } from './xr.js';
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
  updateCustomerHeader();
  refreshDimensionReadout();
}

export function updateUndoButton() {
  const count = state.undoStack.length;
  dom.undoBtn.disabled = count === 0;
  dom.undoBtn.textContent = `Rückgängig (${count}/${MAX_UNDO_STEPS})`;
  if (count > 0) {
    const last = state.undoStack[count - 1];
    dom.undoBtn.title = `Rückgängig: ${last.label} (Strg+Z oder Y 0,6 s halten)`;
  } else {
    dom.undoBtn.title = 'Keine Aktion zum Rückgängigmachen';
  }
}

function captureSnapshot(label) {
  return {
    label,
    modelPosition: [modelGroup.position.x, modelGroup.position.y, modelGroup.position.z],
    modelRotation: [modelGroup.rotation.x, modelGroup.rotation.y, modelGroup.rotation.z],
    selectedPartIndex: state.selectedPartIndex,
    sinkDepthMeters: state.sinkDepthMeters,
    groundClipEnabled: state.groundClipEnabled,
    slopeState: {
      active: state.slopeActive,
      normal: [state.groundNormal.x, state.groundNormal.y, state.groundNormal.z],
      anchor: [state.groundAnchor.x, state.groundAnchor.y, state.groundAnchor.z],
      angleDeg: state.slopeAngleDeg,
      gradePct: state.slopeGradePct,
      points: state.slopePoints.map(p => [p.x, p.y, p.z])
    },
    parts: state.modelParts.map(p => ({
      libraryIndex: p.libraryIndex,
      libraryKey: p.libraryKey,
      hasManualColor: p.hasManualColor,
      manualColorFile: p.manualColorFile || null,
      hasManualNormal: p.hasManualNormal,
      manualNormalFile: p.manualNormalFile || null,
      hasManualRoughness: p.hasManualRoughness,
      manualRoughnessFile: p.manualRoughnessFile || null,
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

export async function undoLastAction() {
  if (state.undoInProgress || state.undoStack.length === 0) return;
  const snap = state.undoStack.pop();
  state.undoInProgress = true;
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
      state.slopePoints = (snap.slopeState.points || []).map(arr => new THREE.Vector3(arr[0], arr[1], arr[2]));
      rebuildSlopeMarkers();
    }
    state.sinkDepthMeters = typeof snap.sinkDepthMeters === 'number' ? snap.sinkDepthMeters : 0;
    if (typeof snap.groundClipEnabled === 'boolean') state.groundClipEnabled = snap.groundClipEnabled;

    modelGroup.position.set(snap.modelPosition[0], snap.modelPosition[1], snap.modelPosition[2]);
    modelGroup.rotation.set(snap.modelRotation[0], snap.modelRotation[1], snap.modelRotation[2]);
    if (state.plumbLockEnabled) updateModelGroundPosition();

    const count = Math.min(state.modelParts.length, snap.parts.length);
    for (let i = 0; i < count; i++) {
      if (myToken !== state.materialLoadToken) break;
      const part = state.modelParts[i];
      const sp = snap.parts[i];

      const matChanged = (
        part.libraryKey !== sp.libraryKey ||
        part.libraryIndex !== sp.libraryIndex ||
        part.hasManualColor !== sp.hasManualColor ||
        part.manualColorFile !== sp.manualColorFile ||
        part.hasManualNormal !== sp.hasManualNormal ||
        part.manualNormalFile !== sp.manualNormalFile ||
        part.hasManualRoughness !== sp.hasManualRoughness ||
        part.manualRoughnessFile !== sp.manualRoughnessFile
      );

      if (matChanged) {
        if (!sp.hasManualColor && !sp.hasManualNormal && !sp.hasManualRoughness && sp.libraryKey) {
          const libIdx = findLibraryIndexForSavedPart(sp);
          if (libIdx >= 0) {
            await applyLibraryPresetToParts(libIdx, [part], myToken);
          }
        } else {
          if (part.hasManualColor !== sp.hasManualColor || part.manualColorFile !== sp.manualColorFile || (!sp.hasManualColor && part.libraryKey !== sp.libraryKey)) {
            if (sp.hasManualColor && sp.manualColorFile) {
              const res = await loadImageAsTexture(URL.createObjectURL(sp.manualColorFile), true, sp.wrapMode, true);
              if (myToken !== state.materialLoadToken) { res.tex.dispose(); break; }
              const old = part.material.map;
              part.material.color.setHex(0xe5e5e5);
              part.material.map = res.tex;
              disposeTextureIfUnused(old);
            } else {
              const old = part.material.map;
              part.material.map = null;
              part.material.color.setHex(0x9e9b95);
              disposeTextureIfUnused(old);
            }
          }
          if (part.hasManualNormal !== sp.hasManualNormal || part.manualNormalFile !== sp.manualNormalFile || part.libraryKey !== sp.libraryKey) {
            if (sp.hasManualNormal && sp.manualNormalFile) {
              const res = await loadImageAsTexture(URL.createObjectURL(sp.manualNormalFile), false, sp.wrapMode, true);
              if (myToken !== state.materialLoadToken) { res.tex.dispose(); break; }
              const old = part.material.normalMap;
              part.material.normalMap = res.tex;
              disposeTextureIfUnused(old);
            } else {
              const old = part.material.normalMap;
              part.material.normalMap = null;
              disposeTextureIfUnused(old);
            }
          }
          if (part.hasManualRoughness !== sp.hasManualRoughness || part.manualRoughnessFile !== sp.manualRoughnessFile || part.libraryKey !== sp.libraryKey) {
            if (sp.hasManualRoughness && sp.manualRoughnessFile) {
              const res = await loadImageAsTexture(URL.createObjectURL(sp.manualRoughnessFile), false, sp.wrapMode, true);
              if (myToken !== state.materialLoadToken) { res.tex.dispose(); break; }
              const old = part.material.roughnessMap;
              part.material.roughnessMap = res.tex;
              disposeTextureIfUnused(old);
            } else {
              const old = part.material.roughnessMap;
              part.material.roughnessMap = null;
              disposeTextureIfUnused(old);
            }
          }
          part.libraryIndex = sp.libraryIndex;
          part.libraryKey = sp.libraryKey;
          part.hasManualColor = sp.hasManualColor;
          part.manualColorFile = sp.manualColorFile;
          part.hasManualNormal = sp.hasManualNormal;
          part.manualNormalFile = sp.manualNormalFile;
          part.hasManualRoughness = sp.hasManualRoughness;
          part.manualRoughnessFile = sp.manualRoughnessFile;
          part.baseLabel = sp.baseLabel;
          part.normalLabel = sp.normalLabel;
          part.roughnessLabel = sp.roughnessLabel;
          updateMaterialLabel(part);
          part.material.needsUpdate = true;
        }
      }

      if (myToken !== state.materialLoadToken) break;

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

export function saveProjectFile() {
  const dims = getOrientedDimensionsCm();
  const projectData = {
    format: 'naturstein-ar-projekt',
    version: 2,
    savedAt: new Date().toISOString(),
    projectName: dom.projectNameInput.value.trim(),
    customerNote: dom.projectNoteInput.value.trim(),
    modelInfo: {
      fileName: state.currentModelFileName,
      type: state.loadedModelRaw ? state.loadedModelRaw.type : 'default',
      cadZUp: true,
      dimensionsCm: {
        x: Math.round(dims.x * 10) / 10,
        y: Math.round(dims.y * 10) / 10,
        z: Math.round(dims.z * 10) / 10
      }
    },
    transform: {
      modelPosition: [round4(modelGroup.position.x), round4(modelGroup.position.y), round4(modelGroup.position.z)],
      modelRotation: [round4(modelGroup.rotation.x), round4(modelGroup.rotation.y), round4(modelGroup.rotation.z)],
      sinkDepthMeters: round4(state.sinkDepthMeters),
      groundClipEnabled: state.groundClipEnabled,
      slopeState: {
        active: state.slopeActive,
        normal: [round4(state.groundNormal.x), round4(state.groundNormal.y), round4(state.groundNormal.z)],
        anchor: [round4(state.groundAnchor.x), round4(state.groundAnchor.y), round4(state.groundAnchor.z)],
        angleDeg: Math.round(state.slopeAngleDeg * 10) / 10,
        gradePct: Math.round(state.slopeGradePct * 10) / 10,
        points: state.slopePoints.map(p => [round4(p.x), round4(p.y), round4(p.z)])
      }
    },
    settings: {
      lightingPreset: state.currentLightingKey === 'custom_hdr' ? 'overcast' : state.currentLightingKey,
      customHdrFileName: state.currentLightingKey === 'custom_hdr' ? state.customHdrFileName : '',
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
    parts: state.modelParts.map((part, idx) => ({
      index: idx,
      name: part.name,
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
      wrapMode: part.wrapMode === THREE.MirroredRepeatWrapping ? 'mirror' : 'repeat'
    })),
    inscriptions: serializeInscriptionsForProject()
  };

  const blob = new Blob([JSON.stringify(projectData, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = slugifyFilename(projectData.projectName || state.currentModelFileName.replace(/\.[^.]+$/, ''));
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);

  showProjectNotice(`Projekt gespeichert: ${a.download}`);
}

export async function loadProjectFromFile(file) {
  dom.errBox.textContent = '';
  hideProjectNotice();

  let data;
  try {
    const text = await file.text();
    data = JSON.parse(text);
  } catch (err) {
    dom.errBox.textContent = `Projektdatei ungültig: ${err.message}`;
    return;
  }

  if (!data || typeof data !== 'object' || !Array.isArray(data.parts)) {
    dom.errBox.textContent = 'Projektdatei hat nicht das erwartete .projekt.json-Format.';
    return;
  }

  const warnings = [];
  clearUndoHistory();

  dom.projectNameInput.value = typeof data.projectName === 'string' ? data.projectName : '';
  dom.projectNoteInput.value = typeof data.customerNote === 'string' ? data.customerNote : '';
  updateCustomerHeader();

  if (data.modelInfo && data.modelInfo.cadZUp === false) {
    warnings.push('Hinweis: CAD-Achse ist in dieser Version fest auf Z-Oben eingestellt.');
  }

  if (data.modelInfo && data.modelInfo.fileName && data.modelInfo.fileName !== state.currentModelFileName) {
    warnings.push(`3D-Modell „${data.modelInfo.fileName}“ bitte manuell laden (Browser öffnen lokale Dateien nicht automatisch). Erst Modell laden, dann .projekt.json anwenden.`);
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
    if (data.settings.customHdrFileName) {
      warnings.push(`Eigenes Außen-HDRI „${data.settings.customHdrFileName}“ bitte bei Bedarf erneut laden.`);
    }
    if (typeof data.settings.desktopSkyVisible === 'boolean') {
      state.desktopSkyVisible = data.settings.desktopSkyVisible;
      dom.desktopSkyBtn.classList.toggle('active', state.desktopSkyVisible);
      dom.desktopSkyBtn.textContent = `Himmel (Desktop): ${state.desktopSkyVisible ? 'AN' : 'AUS'}`;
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
      dom.legendBtn.classList.toggle('active', state.arLegendVisible);
      dom.legendBtn.textContent = `AR-Legende: ${state.arLegendVisible ? 'AN' : 'AUS'}`;
      updateArLegend();
    }
  }

  if (data.transform) {
    if (data.transform.slopeState && data.transform.slopeState.active) {
      const st = data.transform.slopeState;
      state.slopeActive = true;
      state.slopeCalibrationActive = false;
      state.groundNormal.set(st.normal[0], st.normal[1], st.normal[2]).normalize();
      state.groundAnchor.set(st.anchor[0], st.anchor[1], st.anchor[2]);
      state.slopeAngleDeg = st.angleDeg || 0;
      state.slopeGradePct = st.gradePct || 0;
      state.slopePoints = (st.points || []).map(arr => new THREE.Vector3(arr[0], arr[1], arr[2]));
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
    if (Array.isArray(data.transform.modelPosition) && data.transform.modelPosition.length === 3) {
      modelGroup.position.set(
        data.transform.modelPosition[0],
        data.transform.modelPosition[1],
        data.transform.modelPosition[2]
      );
    }
    if (Array.isArray(data.transform.modelRotation) && data.transform.modelRotation.length === 3) {
      modelGroup.rotation.set(
        state.plumbLockEnabled ? 0 : data.transform.modelRotation[0],
        data.transform.modelRotation[1],
        state.plumbLockEnabled ? 0 : data.transform.modelRotation[2]
      );
    }
    if (state.plumbLockEnabled) updateModelGroundPosition();
    syncSlopeUI();
    updateFloorAlignment();
    updateSunLightPosition();
  }

  const usedPartIndices = new Set();
  let unmatchedParts = 0;
  const myToken = ++state.materialLoadToken;

  for (const savedPart of data.parts) {
    if (myToken !== state.materialLoadToken) return;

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

    if (savedPart.hasManualColor) {
      warnings.push(`Manuelle Color-Map für „${targetPart.name}“ (${savedPart.baseLabel || 'unbekannt'}) bitte erneut laden.`);
    } else if (savedPart.libraryKey || (typeof savedPart.libraryIndex === 'number' && savedPart.libraryIndex >= 0)) {
      const libIdx = findLibraryIndexForSavedPart(savedPart);
      if (libIdx >= 0) {
        try {
          await applyLibraryPresetToParts(libIdx, [targetPart], myToken);
        } catch (err) {
          if (myToken !== state.materialLoadToken) return;
          warnings.push(`Bibliotheks-Material für „${targetPart.name}“ konnte nicht geladen werden (${err.message}).`);
        }
        if (myToken !== state.materialLoadToken) return;
      } else {
        warnings.push(`Material „${savedPart.baseLabel || savedPart.libraryKey}“ für „${targetPart.name}“ fehlt in der aktuellen steine.json.`);
      }
    }

    if (savedPart.hasManualNormal) {
      warnings.push(`Manuelle Normal-Map für „${targetPart.name}“ (${savedPart.normalLabel || 'Normal'}) bitte erneut laden.`);
    }
    if (savedPart.hasManualRoughness) {
      warnings.push(`Manuelle Roughness-Map für „${targetPart.name}“ (${savedPart.roughnessLabel || 'Roughness'}) bitte erneut laden.`);
    }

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

  if (myToken !== state.materialLoadToken) return;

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

  try {
    await deserializeInscriptionsFromProject(data.inscriptions);
  } catch (err) {
    warnings.push(`Inschriften konnten nicht vollständig geladen werden (${err.message}).`);
  }

  if (myToken !== state.materialLoadToken) return;

  syncUIWithSelectedPart();

  if (warnings.length > 0) {
    showProjectNotice(`Projekt „${file.name}“ geladen – Hinweise:\n• ` + warnings.join('\n• '));
  } else {
    showProjectNotice(`Projekt „${file.name}“ vollständig wiederhergestellt.`);
  }
}