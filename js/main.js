// ==========================================================================
// 1. Imports
// ==========================================================================
import * as THREE from 'three';
import { CM_TO_METERS } from './config.js';
import { state, dom } from './state.js';
import {
  scene,
  camera,
  renderer,
  updateEnvironmentRotation,
  updateSunLightPosition,
  applyDesktopBackground,
  applyLightingPreset,
  loadCustomHdri,
  handleResize
} from './scene.js';
import {
  isClippingActiveNow,
  groundClipPlane,
  updateModelGroundPosition,
  clearSlopeMarkers,
  updateSlopeVisuals,
  syncSlopeUI,
  resetSlope
} from './ground.js';
import { attachHudToCamera, updateArLegend, toggleArLegend } from './hud.js';
import {
  syncUIWithSelectedPart,
  flashSelectedParts,
  setPlumbLock,
  setDimFrameVisible,
  setPartsFromGeometries,
  loadModelFile
} from './models.js';
import {
  setTileSizeMeters,
  applyFinish,
  rotateUVGrain,
  updateTextureWrapping,
  applyManualColorFile,
  applyManualNormalFile,
  applyManualRoughnessFile,
  clearRoughnessMap,
  loadStoneLibrary
} from './materials.js';
import {
  hideProjectNotice,
  updateCustomerHeader,
  setCustomerMode,
  updateUndoButton,
  pushUndoSnapshot,
  undoLastAction,
  saveProjectFile,
  loadProjectFromFile
} from './project.js';
import {
  setVrKeyColorHex,
  setPositionLocked,
  initXRButton,
  startXRSession,
  setupXRControllers,
  updateGrabTransform,
  updateLaserAndHover,
  updateTriggerHoldProgress,
  handleXRGamepads
} from './xr.js';
import { initInscription } from './inscription.js';

// ==========================================================================
// 2. Hilfsfunktionen (Fehleranzeige, Datei-Uploads, Slider-Undo, UI-Sync)
// ==========================================================================
const showError = (msg) => {
  if (dom.errBox) {
    dom.errBox.textContent = 'Fehler: ' + msg;
  }
};

const bindFileInput = (inputEl, handler) => {
  inputEl?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      handler(file);
    } finally {
      // Ermöglicht erneutes Laden derselben Datei nach Änderungen
      e.target.value = '';
    }
  });
};

const bindRangeUndo = (slider, stateFlag, label, onValue) => {
  slider.addEventListener('pointerdown', () => { state[stateFlag] = false; });
  slider.addEventListener('pointercancel', () => { state[stateFlag] = false; });
  slider.addEventListener('blur', () => { state[stateFlag] = false; });
  slider.addEventListener('input', (e) => {
    const val = parseFloat(e.target.value);
    if (!Number.isFinite(val)) return;
    if (!state[stateFlag]) {
      pushUndoSnapshot(label);
      state[stateFlag] = true;
    }
    onValue(val);
  });
  slider.addEventListener('change', () => { state[stateFlag] = false; });
};

const syncDesktopSkyButton = () => {
  const visible = Boolean(state.desktopSkyVisible);
  dom.desktopSkyBtn.classList.toggle('active', visible);
  dom.desktopSkyBtn.setAttribute('aria-pressed', String(visible));
  dom.desktopSkyBtn.textContent = `Himmel (Desktop): ${visible ? 'AN' : 'AUS'}`;
};

// ==========================================================================
// 3. Globale Fehler-, Promise-, Resize- & WebGL-Context-Loss-Handler
// ==========================================================================
window.addEventListener('error', (e) => {
  showError(e.message || 'Unbekannter Laufzeitfehler');
});

window.addEventListener('unhandledrejection', (e) => {
  const reason = e.reason?.message || String(e.reason || 'Unbekannter Promise-Fehler');
  showError(reason);
});

window.addEventListener('resize', handleResize);

renderer.domElement.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  showError('Grafikkontext verloren – bitte Tab kurz neu laden.');
});

renderer.domElement.addEventListener('webglcontextrestored', () => {
  if (dom.errBox) {
    dom.errBox.textContent = '';
  }
  handleResize();
});

// ==========================================================================
// 4. Tastaturkürzel (Strg+Z = Undo, K = Kundenmodus)
// ==========================================================================
window.addEventListener('keydown', (e) => {
  const el = e.target;
  const tag = el?.tagName ? el.tagName.toLowerCase() : '';
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || el?.isContentEditable) return;
  if (e.repeat) return;

  const key = typeof e.key === 'string' ? e.key.toLowerCase() : '';
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && key === 'z') {
    e.preventDefault();
    undoLastAction();
    return;
  }
  if (!e.ctrlKey && !e.metaKey && !e.altKey && key === 'k') {
    setCustomerMode(!state.customerMode);
  }
});

// ==========================================================================
// 5. UI-Events: Modus, Projekt & Undo
// ==========================================================================
dom.customerModeBtn.addEventListener('click', () => setCustomerMode(true));
dom.exitCustomerBtn.addEventListener('click', () => setCustomerMode(false));
dom.projectNameInput.addEventListener('input', updateCustomerHeader);
dom.projectNoteInput.addEventListener('input', updateCustomerHeader);
dom.saveProjectBtn.addEventListener('click', saveProjectFile);
bindFileInput(dom.loadProjectInput, loadProjectFromFile);
dom.closeNoticeBtn.addEventListener('click', hideProjectNotice);
dom.undoBtn.addEventListener('click', undoLastAction);
dom.posLockBtn.addEventListener('click', () => setPositionLocked(!state.positionLocked));

// ==========================================================================
// 6. UI-Events: 3D-Modell & manuelle Texturen
// ==========================================================================
bindFileInput(dom.modelInput, loadModelFile);
bindFileInput(dom.texInput, applyManualColorFile);
bindFileInput(dom.normalInput, applyManualNormalFile);
bindFileInput(dom.roughnessInput, applyManualRoughnessFile);
dom.clearRoughnessBtn.addEventListener('click', clearRoughnessMap);

// ==========================================================================
// 7. UI-Events: Kachelgröße, Bearbeitung, Maserung & Wrapping
// ==========================================================================
bindRangeUndo(
  dom.tileSizeSlider,
  'tileDragSnapshotSaved',
  'Kachelgröße geändert',
  setTileSizeMeters
);

document.querySelectorAll('.finishBtn').forEach((btn) => {
  btn.addEventListener('click', () => applyFinish(btn.dataset.finish));
});
dom.uvRotBtn.addEventListener('click', () => rotateUVGrain(45));
dom.wrapRepeat.addEventListener('click', () => updateTextureWrapping(THREE.RepeatWrapping));
dom.wrapMirror.addEventListener('click', () => updateTextureWrapping(THREE.MirroredRepeatWrapping));

// ==========================================================================
// 8. UI-Events: Außenlicht & HDRI
// ==========================================================================
document.querySelectorAll('.lightBtn').forEach((btn) => {
  btn.addEventListener('click', () => applyLightingPreset(btn.dataset.light));
});

dom.sunAzimuthSlider.addEventListener('input', (e) => {
  const val = parseFloat(e.target.value);
  if (!Number.isFinite(val)) return;
  state.sunAzimuthDeg = val;
  if (dom.sunAzimuthVal) {
    dom.sunAzimuthVal.textContent = `${Math.round(val)}°`;
  }
  updateEnvironmentRotation();
  updateSunLightPosition();
});

dom.desktopSkyBtn.addEventListener('click', () => {
  state.desktopSkyVisible = !state.desktopSkyVisible;
  syncDesktopSkyButton();
  applyDesktopBackground();
});

bindFileInput(dom.hdrInput, loadCustomHdri);

// ==========================================================================
// 9. UI-Events: Einbautiefe, 3-Punkt-Gefälle & Bodenschnitt
// ==========================================================================
dom.slopeCalibBtn.addEventListener('click', () => {
  if (state.slopeCalibrationActive) {
    state.slopeCalibrationActive = false;
    state.slopePoints = [];
    clearSlopeMarkers();
    syncSlopeUI();
    dom.statusLine.textContent = '3-Punkt-Gefällemessung abgebrochen.';
  } else {
    state.slopeCalibrationActive = true;
    state.slopePoints = [];
    clearSlopeMarkers();
    syncSlopeUI();
    dom.statusLine.textContent = 'Im AR/VR-Modus 3 Bodenpunkte mit der Controller-Spitze + Trigger antippen.';
  }
});

dom.slopeResetBtn.addEventListener('click', () => resetSlope(true));

dom.groundClipBtn.addEventListener('click', () => {
  state.groundClipEnabled = !state.groundClipEnabled;
  syncSlopeUI();
});

bindRangeUndo(
  dom.sinkDepthSlider,
  'sinkDragSnapshotSaved',
  'Einbautiefe geändert',
  (val) => {
    state.sinkDepthMeters = val * CM_TO_METERS;
    if (state.plumbLockEnabled) updateModelGroundPosition();
    syncSlopeUI();
  }
);

dom.sinkResetBtn.addEventListener('click', () => {
  if (Math.abs(state.sinkDepthMeters) > 0.0001) {
    pushUndoSnapshot('Einbautiefe auf 0 cm');
    state.sinkDepthMeters = 0;
    state.sinkDragSnapshotSaved = false;
    if (state.plumbLockEnabled) updateModelGroundPosition();
    syncSlopeUI();
  }
});

// ==========================================================================
// 10. UI-Events: Hilfen, VR-Hintergrund & XR-Start
// ==========================================================================
dom.plumbLockBtn.addEventListener('click', () => setPlumbLock(!state.plumbLockEnabled));
dom.dimFrameBtn.addEventListener('click', () => setDimFrameVisible(!state.dimFrameVisible));
dom.legendBtn.addEventListener('click', toggleArLegend);
dom.bgGreen.addEventListener('click', () => setVrKeyColorHex('#00ff00'));
dom.bgBlack.addEventListener('click', () => setVrKeyColorHex('#000000'));
dom.xrButton.addEventListener('click', startXRSession);

// ==========================================================================
// 11. Desktop-Klick Bauteilwahl per Raycasting (Multitouch-sicher)
// ==========================================================================
const desktopRaycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();
let activePointerId = null;
let ptrDownX = 0;
let ptrDownY = 0;

renderer.domElement.addEventListener('pointerdown', (e) => {
  if (!e.isPrimary || e.button !== 0) {
    activePointerId = null;
    return;
  }
  activePointerId = e.pointerId;
  ptrDownX = e.clientX;
  ptrDownY = e.clientY;
});

renderer.domElement.addEventListener('pointercancel', () => {
  activePointerId = null;
});

renderer.domElement.addEventListener('pointerup', (e) => {
  const isSamePointer = e.pointerId === activePointerId;
  activePointerId = null;
  if (!isSamePointer || renderer.xr.isPresenting || e.button !== 0 || state.modelParts.length === 0) return;
  if (Math.hypot(e.clientX - ptrDownX, e.clientY - ptrDownY) > 5) return;

  const rect = renderer.domElement.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;

  pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

  desktopRaycaster.setFromCamera(pointerNDC, camera);
  const meshes = state.modelParts.map((p) => p.mesh).filter((m) => m && m.visible);
  const hits = desktopRaycaster.intersectObjects(meshes, false);
  const clipActive = isClippingActiveNow();
  const validHit = hits.find((h) => !clipActive || groundClipPlane.distanceToPoint(h.point) >= -0.002);

  if (validHit) {
    const idx = state.modelParts.findIndex((p) => p.mesh === validHit.object);
    if (idx >= 0) {
      state.selectedPartIndex = idx;
      syncUIWithSelectedPart();
      flashSelectedParts();
    }
  }
});

// ==========================================================================
// 12. Startzustand aufbauen & Fallback-Wächter deaktivieren
// ==========================================================================
setupXRControllers();
applyLightingPreset('overcast');
setPartsFromGeometries([{
  name: 'Gesamtmodell',
  geometry: new THREE.BoxGeometry(30, 30, 30)
}]);
syncDesktopSkyButton();
syncSlopeUI();
updateCustomerHeader();
updateArLegend();
updateUndoButton();
loadStoneLibrary();
initXRButton();
initInscription();

window.__viewerStarted = true;

// ==========================================================================
// 13. Render-Loop (dt geklemmt gegen Sprünge nach Tab-/Dialogwechsel)
// ==========================================================================
const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.1);

  updateGrabTransform();
  updateSlopeVisuals();
  updateSunLightPosition();
  updateLaserAndHover();
  updateTriggerHoldProgress();

  if (renderer.xr.isPresenting) {
    attachHudToCamera(renderer.xr.getCamera());
  }

  handleXRGamepads(dt);
  renderer.render(scene, camera);
});