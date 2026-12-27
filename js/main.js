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
  updateSunLightPosition,
  applyDesktopBackground,
  applyLightingPreset,
  setSunAzimuth,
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
import { updateArPanel, toggleArLegend } from './hud.js';
import {
  syncUIWithSelectedPart,
  flashSelectedParts,
  setDimFrameVisible,
  setPartsFromGeometries,
  loadModelFile,
  setOnModelResetCallback
} from './models.js';
import {
  setTileSizeMeters,
  applyFinish,
  rotateUVGrain,
  updateTextureWrapping,
  applyManualColorFile,
  applyManualNormalFile,
  applyManualRoughnessFile,
  clearRoughnessMap
} from './materials.js';
import {
  hideProjectNotice,
  updateCustomerHeader,
  setCustomerMode,
  updateUndoButton,
  pushUndoSnapshot,
  undoLastAction,
  saveProjectFile,
  loadProjectFromFile,
  setOnInscriptionUISyncCallback
} from './project.js';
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
import { setTheme, syncThemeButtons } from './menu.js';
import { clearLibraryOffline, loadLibraries, refreshOfflineStatus, saveLibraryOffline } from './library.js';
import { exportModel, exportStone } from './library-export.js';
import { initPages, refreshPages } from './pages.js';
import { initLayout, onLayoutChange } from './layout.js';
import { selectNextVariant } from './variants.js';
import {
  INSCRIPTION_STYLES,
  initInscription,
  loadInscriptionImageAsset,
  computeLocalAnchorFromHit,
  rebuildAllInscriptions,
  pruneUnusedAssets
} from './inscription.js';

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
  if (e.repeat) return;
  const key = typeof e.key === 'string' ? e.key.toLowerCase() : '';

  if (key === 'escape' && state.inscriptionPlaceMode) {
    setInscriptionPlaceMode(false);
    dom.statusLine.textContent = 'Inschriften-Platzierung abgebrochen.';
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
dom.saveProjectBtn.addEventListener('click', saveProjectFile);
bindFileInput(dom.loadProjectInput, (file) => {
  loadProjectFromFile(file).finally(syncInscriptionUI);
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
bindFileInput(dom.modelInput, loadModelFile);
bindFileInput(dom.texInput, applyManualColorFile);
bindFileInput(dom.normalInput, applyManualNormalFile);
bindFileInput(dom.roughnessInput, applyManualRoughnessFile);
dom.clearRoughnessBtn.addEventListener('click', clearRoughnessMap);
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
  btn.addEventListener('click', () => applyLightingPreset(btn.dataset.light));
});

dom.sunAzimuthSlider.addEventListener('input', (e) => {
  const val = parseFloat(e.target.value);
  if (!Number.isFinite(val)) return;
  setSunAzimuth(val);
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
dom.legendBtn.addEventListener('click', toggleArLegend);
dom.bgGreen.addEventListener('click', () => setVrKeyColorHex('#00ff00'));
dom.bgBlack.addEventListener('click', () => setVrKeyColorHex('#000000'));
dom.xrButton.addEventListener('click', startXRSession);

// ==========================================================================
// 11. Inschriften & Ornamente: Steuerungs-Helfer & UI-Events
// ==========================================================================
const MAX_INSCRIPTIONS = 12;
const MAX_IMG_WARN_BYTES = 1.5 * 1024 * 1024;
let inscriptionLoadToken = 0;

const syncInscriptionUI = () => {
  const active = Boolean(state.inscriptionPlaceMode);
  dom.inscriptionPlaceBtn.classList.toggle('active', active);
  dom.inscriptionPlaceBtn.setAttribute('aria-pressed', String(active));
  dom.inscriptionPlaceBtn.textContent = active
    ? 'Fläche anklicken… (Abbruch)'
    : 'Auf Stein platzieren';

  const engraved = Boolean(state.inscriptionEngraved);
  dom.inscriptionEngravedBtn.classList.toggle('active', engraved);
  dom.inscriptionEngravedBtn.setAttribute('aria-pressed', String(engraved));
  dom.inscriptionEngravedBtn.textContent = `V-Schnitt: ${engraved ? 'AN' : 'AUS'}`;

  const hasImage = Boolean(state.pendingInscriptionAssetId);
  dom.inscriptionClearImgBtn.disabled = !hasImage;
  dom.inscriptionImgLabel.textContent = hasImage
    ? `Aktiv: Bild (${state.pendingInscriptionFileName})`
    : 'Aktiv: Text';

  const count = state.inscriptions.length;
  dom.inscriptionRemoveLastBtn.disabled = count === 0;
  dom.inscriptionClearAllBtn.disabled = count === 0;

  dom.inscriptionWidthVal.textContent = `${Math.round(parseFloat(dom.inscriptionWidthSlider.value) || 32)} cm`;
  dom.inscriptionHeightVal.textContent = `${Math.round(parseFloat(dom.inscriptionHeightSlider.value) || 18)} cm`;
  dom.inscriptionRollVal.textContent = `${Math.round(parseFloat(dom.inscriptionRollSlider.value) || 0)}°`;
};

const setInscriptionPlaceMode = (enabled) => {
  state.inscriptionPlaceMode = Boolean(enabled);
  if (state.inscriptionPlaceMode && state.slopeCalibrationActive) {
    cancelSlopeCalibration();
  }
  syncInscriptionUI();
};

const clearPendingInscriptionImage = () => {
  inscriptionLoadToken += 1;
  state.pendingInscriptionAssetId = null;
  state.pendingInscriptionFileName = '';
  pruneUnusedAssets();
  syncInscriptionUI();
};

// Größen- und Drehungs-Regler (nur Vorschauwerte für die nächste Platzierung)
dom.inscriptionWidthSlider.addEventListener('input', syncInscriptionUI);
dom.inscriptionHeightSlider.addEventListener('input', syncInscriptionUI);
dom.inscriptionRollSlider.addEventListener('input', syncInscriptionUI);

dom.inscriptionEngravedBtn.addEventListener('click', () => {
  state.inscriptionEngraved = !state.inscriptionEngraved;
  syncInscriptionUI();
});

// PNG/WebP-Upload mit Token-Schutz & automatischer Seitenverhältnis-Anpassung
bindFileInput(dom.inscriptionImgInput, (file) => {
  const token = ++inscriptionLoadToken;
  dom.statusLine.textContent = `Lade Ornament „${file.name}“…`;

  loadInscriptionImageAsset(file)
    .then((assetId) => {
      if (token !== inscriptionLoadToken) {
        pruneUnusedAssets();
        return;
      }
      state.pendingInscriptionAssetId = assetId;
      state.pendingInscriptionFileName = file.name;

      // Höhe passend zum Bild-Seitenverhältnis voreinstellen (gegen Verzerrung)
      const asset = state.inscriptionAssets.get(assetId);
      if (asset && asset.width > 0 && asset.height > 0) {
        const wCm = Math.max(4, Math.min(160, parseFloat(dom.inscriptionWidthSlider.value) || 32));
        const hCm = Math.max(4, Math.min(120, Math.round(wCm * (asset.height / asset.width))));
        dom.inscriptionHeightSlider.value = String(hCm);
      }

      if (file.size > MAX_IMG_WARN_BYTES) {
        dom.statusLine.textContent = `Ornament „${file.name}“ geladen (skaliert – große Quelldatei beachten).`;
      } else {
        dom.statusLine.textContent = `Ornament „${file.name}“ bereit – auf „Auf Stein platzieren“ klicken.`;
      }
      syncInscriptionUI();
    })
    .catch((err) => {
      if (token !== inscriptionLoadToken) return;
      showError(err?.message || 'Ornament konnte nicht geladen werden.');
      dom.statusLine.textContent = 'Ornament-Upload fehlgeschlagen.';
    });
});

dom.inscriptionClearImgBtn.addEventListener('click', () => {
  clearPendingInscriptionImage();
  dom.statusLine.textContent = 'Zurück auf Text-Inschrift gewechselt.';
});

dom.inscriptionPlaceBtn.addEventListener('click', () => {
  if (state.inscriptionPlaceMode) {
    setInscriptionPlaceMode(false);
    dom.statusLine.textContent = 'Inschriften-Platzierung abgebrochen.';
    return;
  }
  if (state.inscriptions.length >= MAX_INSCRIPTIONS) {
    dom.statusLine.textContent = `Limit erreicht (max. ${MAX_INSCRIPTIONS} Inschriften). Erst eine löschen.`;
    return;
  }
  const hasImage = Boolean(state.pendingInscriptionAssetId);
  const text = dom.inscriptionTextInput.value.trim();
  if (!hasImage && !text) {
    dom.statusLine.textContent = 'Bitte zuerst Text eingeben oder eine PNG/WebP-Datei wählen.';
    dom.inscriptionTextInput.focus();
    return;
  }
  setInscriptionPlaceMode(true);
  dom.statusLine.textContent = 'Gewünschte Fläche am 3D-Modell anklicken, um die Inschrift zu platzieren.';
});

dom.inscriptionRemoveLastBtn.addEventListener('click', () => {
  if (state.inscriptions.length === 0) return;
  pushUndoSnapshot('Letzte Inschrift gelöscht');
  state.inscriptions.pop();
  rebuildAllInscriptions();
  pruneUnusedAssets();
  syncInscriptionUI();
  dom.statusLine.textContent = 'Letzte Inschrift entfernt.';
});

dom.inscriptionClearAllBtn.addEventListener('click', () => {
  if (state.inscriptions.length === 0) return;
  pushUndoSnapshot('Alle Inschriften gelöscht');
  state.inscriptions = [];
  rebuildAllInscriptions();
  pruneUnusedAssets();
  syncInscriptionUI();
  dom.statusLine.textContent = 'Alle Inschriften entfernt.';
});

// ==========================================================================
// 12. Desktop-Klick Bauteilwahl & Inschriften-Platzierung (Multitouch-sicher)
// ==========================================================================
const desktopRaycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();
const inscriptionNormalMat = new THREE.Matrix3();
let activePointerId = null;
let ptrDownX = 0;
let ptrDownY = 0;

function placeInscriptionAtHit(validHit, partIndex) {
  const part = state.modelParts[partIndex];
  if (!part?.mesh || !validHit.face) return;

  if (state.inscriptions.length >= MAX_INSCRIPTIONS) {
    setInscriptionPlaceMode(false);
    dom.statusLine.textContent = `Limit erreicht (max. ${MAX_INSCRIPTIONS} Inschriften).`;
    return;
  }

  const isImage = Boolean(state.pendingInscriptionAssetId);
  const text = dom.inscriptionTextInput.value.slice(0, 400);
  if (!isImage && !text.trim()) {
    setInscriptionPlaceMode(false);
    dom.statusLine.textContent = 'Kein Text eingegeben – Platzierung abgebrochen.';
    return;
  }

  validHit.object.updateWorldMatrix(true, false);
  inscriptionNormalMat.getNormalMatrix(validHit.object.matrixWorld);
  const hitWorldNormal = validHit.face.normal
    .clone()
    .applyMatrix3(inscriptionNormalMat)
    .normalize();

  // Doppelseitige / umgedreht gewickelte STL-Flächen zur Kamera ausrichten
  if (hitWorldNormal.dot(desktopRaycaster.ray.direction) > 0) {
    hitWorldNormal.negate();
  }

  const widthCm = Math.max(4, Math.min(160, parseFloat(dom.inscriptionWidthSlider.value) || 32));
  const heightCm = Math.max(4, Math.min(120, parseFloat(dom.inscriptionHeightSlider.value) || 18));
  const rollDeg = Math.max(0, Math.min(359, parseFloat(dom.inscriptionRollSlider.value) || 0));
  const rawStyle = dom.inscriptionStyleSelect.value;
  const styleKey = INSCRIPTION_STYLES[rawStyle]
    ? (isImage || rawStyle !== 'original' ? rawStyle : 'gold')
    : (isImage ? 'original' : 'gold');

  const anchor = computeLocalAnchorFromHit(part.mesh, validHit.point, hitWorldNormal, rollDeg);
  const id = typeof crypto?.randomUUID === 'function'
    ? `ins_${crypto.randomUUID()}`
    : `ins_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

  pushUndoSnapshot(isImage ? 'Bild-Inschrift platziert' : 'Text-Inschrift platziert');
  state.inscriptions.push({
    id,
    type: isImage ? 'image' : 'text',
    partIndex,
    partName: part.name || '',
    localPos: anchor.localPos,
    localQuat: anchor.localQuat,
    widthCm,
    heightCm,
    depthCm: 6,
    rollDeg,
    text: isImage ? '' : text,
    fontFamily: dom.inscriptionFontSelect.value || 'Georgia, serif',
    align: 'center',
    styleKey,
    engraved: Boolean(state.inscriptionEngraved),
    assetId: isImage ? state.pendingInscriptionAssetId : null
  });

  rebuildAllInscriptions();
  setInscriptionPlaceMode(false);
  dom.statusLine.textContent = `${isImage ? 'Ornament' : 'Inschrift'} auf „${part.name || 'Bauteil'}“ platziert (${state.inscriptions.length}/${MAX_INSCRIPTIONS}).`;
}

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
      if (state.inscriptionPlaceMode && !state.customerMode) {
        placeInscriptionAtHit(validHit, idx);
        return;
      }
      state.selectedPartIndex = idx;
      syncUIWithSelectedPart();
      flashSelectedParts();
    }
  }
});

// ==========================================================================
// 13. Startzustand aufbauen & Fallback-Wächter deaktivieren
// ==========================================================================
initGround();
setupXRControllers();
applyLightingPreset('overcast');
setOnModelResetCallback(syncInscriptionUI);
setOnInscriptionUISyncCallback(syncInscriptionUI);
initInscription();
setPartsFromGeometries([{
  name: 'Gesamtmodell',
  geometry: new THREE.BoxGeometry(30, 30, 30)
}]);
initPages();
onLayoutChange(() => {
  refreshPages();
  handleResize();
  initXRButton();
});
initLayout();
syncThemeButtons();
syncDesktopSkyButton();
syncSlopeUI();
updateCustomerHeader();
updateUndoButton();
loadLibraries();
enableOfflineUse();

window.__viewerStarted = true;

// ==========================================================================
// 14. Render-Loop (dt geklemmt gegen Sprünge nach Tab-/Dialogwechsel)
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
    updateArPanel(renderer.xr.getCamera());
  }

  handleXRGamepads(dt);
  renderer.render(scene, camera);
});