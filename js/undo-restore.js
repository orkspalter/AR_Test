import * as THREE from 'three';
import { state, dom } from './state.js';
import { inscriptionsChanged, partsChanged } from './events.js';
import {
  modelGroup,
  getLighting,
  restoreLighting,
  getModelWorldTransform,
  releaseModelGrab,
  setModelUpright
} from './scene.js';
import { rebuildSlopeMarkers, syncSlopeUI, updateModelGroundPosition } from './ground.js';
import {
  applyFinishToParts,
  loadTextureFromSource,
  setColorTexture,
  setPartWrapMode,
  updateMetricUVsForPart
} from './materials.js';
import { setPlumbLock } from './models.js';
import { restorePhotoState } from './photo.js';
import { releaseVariants, restoreVariants } from './variants.js';
import { restoreInscriptions, snapshotInscriptions } from './inscription.js';
import { setUndoHandlers, updateUndoButton } from './undo.js';

// ==========================================================================
// Rückgängig: Zustand vor einer Änderung aufnehmen und wiederherstellen
// ==========================================================================
function captureSnapshot(label) {
  const { position, rotation } = getModelWorldTransform();
  return {
    label,
    variant: state.activeVariant,
    variants: [...state.variants],
    lighting: getLighting(),
    photo: state.photo && { ...state.photo },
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
      colorSource: p.colorSource,
      finishMaps: p.finishMaps,
      baseLabel: p.baseLabel,
      tileSizeMeters: p.tileSizeMeters,
      uvRotationDeg: p.uvRotationDeg,
      finishKey: p.finishKey,
      wrapMode: p.wrapMode
    })),
    inscriptions: snapshotInscriptions()
  };
}

setUndoHandlers({ captureSnapshot, releaseVariants });

async function restoreColorTexture(part, { colorSource, wrapMode }, token) {
  if (part.colorSource === colorSource) return;
  const loaded = colorSource ? await loadTextureFromSource(colorSource, 'map', wrapMode) : null;
  if (token !== state.materialLoadToken) loaded?.tex.dispose();
  else setColorTexture(part, loaded?.tex ?? null, colorSource);
}

export async function undoLastAction() {
  if (state.undoInProgress || state.undoStack.length === 0) return;
  const snap = state.undoStack.pop();
  state.undoInProgress = true;
  restoreVariants(snap.variants, snap.variant);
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

    await restorePhotoState(snap.photo);
    await restoreLighting(snap.lighting);

    const count = Math.min(state.modelParts.length, snap.parts.length);
    for (let i = 0; i < count; i++) {
      if (myToken !== state.materialLoadToken) break;
      const part = state.modelParts[i];
      const sp = snap.parts[i];

      await restoreColorTexture(part, sp, myToken);
      if (myToken !== state.materialLoadToken) break;

      part.libraryIndex = sp.libraryIndex;
      part.libraryKey = sp.libraryKey;
      part.hasManualColor = sp.hasManualColor;
      part.finishMaps = sp.finishMaps;
      part.baseLabel = sp.baseLabel;
      setPartWrapMode(part, sp.wrapMode);
      part.tileSizeMeters = sp.tileSizeMeters;
      part.uvRotationDeg = sp.uvRotationDeg;
      updateMetricUVsForPart(part);
      await applyFinishToParts(sp.finishKey, [part]);
    }

    if (myToken !== state.materialLoadToken) return;

    if (snap.selectedPartIndex === -1 && state.modelParts.length > 1) state.selectedPartIndex = -1;
    else if (snap.selectedPartIndex >= 0 && snap.selectedPartIndex < state.modelParts.length) state.selectedPartIndex = snap.selectedPartIndex;

    syncSlopeUI();
    if (Array.isArray(snap.inscriptions)) {
      restoreInscriptions(snap.inscriptions);
    }
    partsChanged();
    dom.statusLine.textContent = `Rückgängig ausgeführt: ${snap.label}`;
  } catch (err) {
    dom.errBox.textContent = 'Undo-Fehler: ' + err.message;
  } finally {
    state.undoInProgress = false;
    updateUndoButton();
    inscriptionsChanged();
  }
}
