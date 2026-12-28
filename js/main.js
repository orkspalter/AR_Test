// ==========================================================================
// 1. Imports
// ==========================================================================
import * as THREE from 'three';
import { CM_TO_METERS } from './config.js';
import { state, dom } from './state.js';
import { inscriptionsChanged, modelReset, partsChanged } from './events.js';
import {
  scene,
  camera,
  renderer,
  updateSunLightPosition,
  applyDesktopBackground,
  applyLightingPreset,
  setSunAzimuth,
  isRenderDue,
  getHeadPose,
  loadCustomHdri,
  handleResize,
  updateDesktopView
} from './scene.js';
import {
  initGround,
  isClippingActiveNow,
  groundClipPlane,
  setSinkDepthMeters,
  clearSlopeMarkers,
  updateSlopeVisuals,
  syncSlopeUI,
  resetSlope,
  cancelSlopeCalibration
} from './ground.js';
import { updateArPanel } from './hud.js';
import { setPartsFromGeometries, loadModelFile } from './models.js';
import { setDimFrameVisible } from './dimensions.js';
import { flashSelectedParts } from './highlight.js';
import {
  setTileSizeMeters,
  applyFinish,
  rotateUVGrain,
  updateTextureWrapping,
  applyManualColorFile,
  applyManualFinishFile,
  clearFinishMaps,
  getPartSources
} from './materials.js';
import {
  updateCustomerHeader,
  setCustomerMode,
  askToSaveProject,
  initSaveDialog,
  loadProjectFromFile
} from './project.js';
import { hideProjectNotice } from './notice.js';
import { pushUndoSnapshot, updateUndoButton } from './undo.js';
import { undoLastAction } from './undo-restore.js';
import {
  setVrKeyColorHex,
  setPositionLocked,
  togglePlacementMode,
  initXRButton,
  startXRSession,
  setupXRControllers,
  updateGrabTransform,
  updateLaserAndHover,
  updateTriggerHoldProgress,
  handleXRGamepads
} from './xr.js';
import { refreshArMenu } from './menu.js';
import { setTheme, syncThemeButtons } from './menu-panel.js';
import { clearLibraryOffline, loadLibraries, refreshOfflineStatus, saveLibraryOffline } from './library.js';
import { exportModel, exportStone } from './library-export.js';
import { initPages, refreshPages } from './pages.js';
import { initLayout, onLayoutChange } from './layout.js';
import { selectNextVariant } from './variants.js';
import { initInscription } from './inscription.js';
import {
  handleInscriptionClick,
  initInscriptionEditor,
  setInscriptionPlaceMode,
  stopInscriptionEditing
} from './inscription-editor.js';
import {
  initPhoto,
  isAdjustingPhoto,
  loadPhoto,
  placeNewModelInPhoto,
  deletePhoto,
  resetPhotoPlacement,
  restartCorners,
  savePhotoMontage,
  setAdjusting,
  setGraveSize,
  setPhotoVisible,
  setPhotoYaw
} from './photo.js';
import { loadStoredFonts } from './fonts.js';
import { askForNewProject, hasProjectWork, initAutosave, initNewProjectDialog } from './autosave.js';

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

// Beim Modellwechsel gehen Material, Varianten und Inschriften verloren, Licht und Foto bleiben
const hasMaterial = part => getPartSources(part).length > 0 || part.finishKey !== 'polished' || part.uvRotationDeg !== 0;
const hasModelWork = () => state.variants.length > 1 || state.inscriptions.length > 0 || state.modelParts.some(hasMaterial);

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

// Speichert die Seite im Browser, damit sie ohne Internet startet (siehe sw.js)
const enableOfflineUse = async () => {
  if (!('serviceWorker' in navigator)) return;
  try {
    await navigator.serviceWorker.register('./sw.js');
    await navigator.serviceWorker.ready;
    navigator.storage?.persist?.(); // bittet den Browser, die Kopie nicht selbst zu löschen
    dom.offlineInfo.textContent = 'Offline bereit: Die Seite startet auch ohne Internet.';
    dom.offlineInfo.hidden = false;
    await refreshOfflineStatus();
  } catch (err) {
    console.warn('Offline-Betrieb nicht verfügbar:', err);
  }
};

const syncDesktopSkyButton = () => {
  const visible = Boolean(state.desktopSkyVisible);
  dom.desktopSkyBtn.classList.toggle('active', visible);
  dom.desktopSkyBtn.setAttribute('aria-pressed', String(visible));
  dom.desktopSkyBtn.textContent = `Himmel: ${visible ? 'AN' : 'AUS'}`;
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
// Panelbreite ändert sich z. B. beim Wechsel in den Kundenmodus
new ResizeObserver(updateDesktopView).observe(dom.ui);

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
// 4. Tastaturkürzel (Escape = Platzierung abbrechen, Strg+Z = Undo, K = Kundenmodus)
// ==========================================================================
// Regler und Datei-Felder behalten nach der Bedienung den Fokus, dürfen Kürzel aber nicht blockieren
const NON_TEXT_INPUT_TYPES = new Set(['range', 'file', 'button', 'checkbox', 'radio']);
const isTextEntry = (el) => {
  const tag = el?.tagName ? el.tagName.toLowerCase() : '';
  if (tag === 'input') return !NON_TEXT_INPUT_TYPES.has(el.type);
  return tag === 'textarea' || tag === 'select' || Boolean(el?.isContentEditable);
};

window.addEventListener('keydown', (e) => {
  if (e.repeat || document.querySelector('dialog[open]')) return;
  const key = typeof e.key === 'string' ? e.key.toLowerCase() : '';

  if (key === 'escape' && isAdjustingPhoto()) {
    setAdjusting(false);
    return;
  }

  if (key === 'escape' && state.inscriptionPlaceMode) {
    setInscriptionPlaceMode(false);
    dom.statusLine.textContent = 'Inschriften-Platzierung abgebrochen.';
    return;
  }

  if (key === 'escape' && state.editingInscriptionId) {
    stopInscriptionEditing();
    return;
  }

  if (isTextEntry(e.target)) return;

  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && key === 'z') {
    e.preventDefault();
    undoLastAction();
    return;
  }
  if (!e.ctrlKey && !e.metaKey && !e.altKey && key === 'v') selectNextVariant();
  if (!e.ctrlKey && !e.metaKey && !e.altKey && key === 'k') {
    if (!state.customerMode && state.inscriptionPlaceMode) {
      setInscriptionPlaceMode(false);
    }
    setCustomerMode(!state.customerMode);
  }
});

// ==========================================================================
// 5. UI-Events: Modus, Projekt & Undo
// ==========================================================================
dom.customerModeBtn.addEventListener('click', () => {
  if (state.inscriptionPlaceMode) setInscriptionPlaceMode(false);
  setCustomerMode(true);
});
dom.exitCustomerBtn.addEventListener('click', () => setCustomerMode(false));
dom.projectNameInput.addEventListener('input', updateCustomerHeader);
dom.projectNoteInput.addEventListener('input', updateCustomerHeader);
dom.saveProjectBtn.addEventListener('click', askToSaveProject);
initSaveDialog();
dom.newProjectBtn.addEventListener('click', askForNewProject);
initNewProjectDialog();
bindFileInput(dom.loadProjectInput, (file) => {
  if (hasProjectWork() && !window.confirm('Das geladene Projekt ersetzt alles, was gerade geöffnet ist. Fortfahren?')) return;
  loadProjectFromFile(file).finally(inscriptionsChanged);
});
dom.closeNoticeBtn.addEventListener('click', hideProjectNotice);
dom.undoBtn.addEventListener('click', () => {
  undoLastAction();
});
dom.posFreeBtn.addEventListener('click', () => setPositionLocked(false));
dom.posLockedBtn.addEventListener('click', () => setPositionLocked(true));

// ==========================================================================
// 6. UI-Events: 3D-Modell & manuelle Texturen
// ==========================================================================
bindFileInput(dom.modelInput, (file) => {
  if (hasModelWork() && !window.confirm('Material, Varianten und Inschriften gehen beim Modellwechsel verloren. Fortfahren?')) return;
  loadModelFile(file);
});
bindFileInput(dom.texInput, applyManualColorFile);
bindFileInput(dom.normalInput, file => applyManualFinishFile('normalMap', file));
bindFileInput(dom.roughnessInput, file => applyManualFinishFile('roughnessMap', file));
dom.clearFinishMapsBtn.addEventListener('click', clearFinishMaps);
dom.exportStoneBtn.addEventListener('click', exportStone);
dom.exportModelBtn.addEventListener('click', exportModel);
dom.saveLibraryBtn.addEventListener('click', saveLibraryOffline);
dom.clearLibraryBtn.addEventListener('click', clearLibraryOffline);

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
  btn.addEventListener('click', () => {
    if (state.undoInProgress || btn.dataset.light === state.currentLightingKey) return;
    pushUndoSnapshot(`Wetter: ${btn.textContent}`);
    applyLightingPreset(btn.dataset.light);
  });
});

bindRangeUndo(dom.sunAzimuthSlider, 'sunSnapshotSaved', 'Sonnenrichtung geändert', setSunAzimuth);

dom.desktopSkyBtn.addEventListener('click', () => {
  state.desktopSkyVisible = !state.desktopSkyVisible;
  syncDesktopSkyButton();
  applyDesktopBackground();
});

bindFileInput(dom.hdrInput, file => loadCustomHdri(file, () => pushUndoSnapshot(`Eigene Umgebung: ${file.name}`)));

// ==========================================================================
// 9. UI-Events: Einbautiefe, 3-Punkt-Gefälle & Bodenschnitt
// ==========================================================================
dom.slopeCalibBtn.addEventListener('click', () => {
  if (state.slopeCalibrationActive) {
    cancelSlopeCalibration();
    dom.statusLine.textContent = '3-Punkt-Gefällemessung abgebrochen.';
  } else {
    if (state.inscriptionPlaceMode) setInscriptionPlaceMode(false);
    state.slopeCalibrationActive = true;
    state.slopePoints = [];
    clearSlopeMarkers();
    syncSlopeUI();
    dom.statusLine.textContent = 'Im AR/VR-Modus 3 Bodenpunkte mit der Controller-Spitze + Trigger antippen.';
  }
});

dom.slopeResetBtn.addEventListener('click', () => resetSlope(true));

dom.groundClipBtn.addEventListener('click', () => {
  pushUndoSnapshot(`Bodenschnitt ${state.groundClipEnabled ? 'aus' : 'ein'}geschaltet`);
  state.groundClipEnabled = !state.groundClipEnabled;
  syncSlopeUI();
});

bindRangeUndo(
  dom.sinkDepthSlider,
  'sinkDragSnapshotSaved',
  'Einbautiefe geändert',
  (val) => setSinkDepthMeters(val * CM_TO_METERS)
);

dom.sinkResetBtn.addEventListener('click', () => {
  if (Math.abs(state.sinkDepthMeters) > 0.0001) {
    pushUndoSnapshot('Einbautiefe auf 0 cm');
    state.sinkDragSnapshotSaved = false;
    setSinkDepthMeters(0);
  }
});

// ==========================================================================
// 10. UI-Events: Hilfen, VR-Hintergrund & XR-Start
// ==========================================================================
dom.modePlumbBtn.addEventListener('click', () => { if (!state.plumbLockEnabled) togglePlacementMode(); });
dom.modeFreeBtn.addEventListener('click', () => { if (state.plumbLockEnabled) togglePlacementMode(); });
document.querySelectorAll('.themeBtn').forEach((btn) => {
  btn.addEventListener('click', () => setTheme(btn.dataset.themeKey));
});
dom.dimFrameBtn.addEventListener('click', () => setDimFrameVisible(!state.dimFrameVisible));
dom.bgGreen.addEventListener('click', () => setVrKeyColorHex('#00ff00'));
dom.bgBlack.addEventListener('click', () => setVrKeyColorHex('#000000'));
dom.xrButton.addEventListener('click', startXRSession);

// ==========================================================================
// UI-Events: Fotomontage
// ==========================================================================
bindFileInput(dom.photoInput, loadPhoto);
dom.photoRemoveBtn.addEventListener('click', deletePhoto);
dom.photoToggleBtn.addEventListener('click', () => setPhotoVisible(!state.photo.visible));
dom.photoAdjustBtn.addEventListener('click', () => setAdjusting(!isAdjustingPhoto()));
dom.photoRestartBtn.addEventListener('click', restartCorners);
bindRangeUndo(dom.graveWidthInput, 'graveSizeSnapshotSaved', 'Breite der Grabstelle geändert', val => setGraveSize('widthCm', val));
bindRangeUndo(dom.graveLengthInput, 'graveSizeSnapshotSaved', 'Länge der Grabstelle geändert', val => setGraveSize('lengthCm', val));
bindRangeUndo(dom.photoYawSlider, 'photoYawSnapshotSaved', 'Stein im Foto gedreht', setPhotoYaw);
dom.photoPlaceBtn.addEventListener('click', resetPhotoPlacement);
dom.photoSaveBtn.addEventListener('click', savePhotoMontage);

// ==========================================================================
// 11. Desktop-Klick Bauteilwahl & Inschriften-Platzierung (Multitouch-sicher)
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
  // Ein Finger verrutscht beim Tippen weiter als eine Maus
  if (Math.hypot(e.clientX - ptrDownX, e.clientY - ptrDownY) > (e.pointerType === 'touch' ? 12 : 5)) return;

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
      if (handleInscriptionClick(desktopRaycaster, validHit, idx)) return;
      state.selectedPartIndex = idx;
      partsChanged();
      flashSelectedParts();
    }
  }
});

// ==========================================================================
// 12. Startzustand aufbauen & Fallback-Wächter deaktivieren
// ==========================================================================
initGround();
setupXRControllers();
applyLightingPreset('overcast');
initInscription();
initInscriptionEditor();
modelReset.listen(placeNewModelInPhoto);
const fontsReady = loadStoredFonts();
setPartsFromGeometries([{
  name: 'Gesamtmodell',
  geometry: new THREE.BoxGeometry(30, 30, 30)
}]);
initPages();
initPhoto();
onLayoutChange(() => {
  refreshPages();
  handleResize();
});
initLayout();
initXRButton();
syncThemeButtons();
syncDesktopSkyButton();
syncSlopeUI();
updateCustomerHeader();
updateUndoButton();
// Link für Kunden: …/?ansicht=kunde öffnet gleich den Kundenmodus
if (new URLSearchParams(window.location.search).get('ansicht') === 'kunde') setCustomerMode(true);
const librariesReady = loadLibraries();
initAutosave(Promise.all([librariesReady, fontsReady]));
enableOfflineUse();

window.__viewerStarted = true;

// ==========================================================================
// 13. Render-Loop (dt geklemmt gegen Sprünge nach Tab-/Dialogwechsel)
// ==========================================================================
const timer = new THREE.Timer();
renderer.setAnimationLoop(() => {
  timer.update();
  const dt = Math.min(timer.getDelta(), 0.1);
  if (!renderer.xr.isPresenting && !isRenderDue()) return;

  updateGrabTransform();
  updateSlopeVisuals();
  updateSunLightPosition();
  updateLaserAndHover();
  updateTriggerHoldProgress();

  if (renderer.xr.isPresenting) {
    updateArPanel(getHeadPose());
    refreshArMenu();
  }

  handleXRGamepads(dt);
  renderer.render(scene, camera);
});
