import * as THREE from 'three';
import {
  HOLD_RESET_MS,
  DBLCLICK_WINDOW_MS,
  BUTTON_HOLD_MS,
  MAX_UNDO_STEPS,
  finishKeys,
  clamp01,
  withTimeout
} from './config.js';
import { state, dom, getPrimaryPart } from './state.js';
import { hudChanged, partsChanged } from './events.js';
import {
  scene,
  renderer,
  modelGroup,
  applyDesktopBackground,
  getHeadPose,
  updateSunLightPosition,
  handleResize,
  releaseModelGrab,
  setModelUpright,
  isModelOnlyView
} from './scene.js';
import {
  isClippingActiveNow,
  groundClipPlane,
  getGroundHeightAt,
  updateModelGroundPosition,
  updateSlopeVisuals,
  recordSlopePoint
} from './ground.js';
import {
  toggleArLegend,
  repositionArPanel,
  beginArPanel,
  endArPanel,
  arPanelGroup,
  getPanelTargets,
  setPanelHandleState,
  moveArPanel,
  rememberPanelPlacement
} from './hud.js';
import { arMenuMesh, findMenuButton, pressMenuButton, setMenuHover } from './menu-panel.js';
import { setPlumbLock } from './models.js';
import { setDimFrameVisible } from './dimensions.js';
import { refreshPartEmissive, flashSelectedParts } from './highlight.js';
import { selectNextPart } from './selection.js';
import { isTouchLayout } from './layout.js';
import { setTileSizeMeters, rotateUVGrain, applyFinish, applyLibraryPreset } from './materials.js';
import { pushUndoSnapshot } from './undo.js';
import { undoLastAction } from './undo-restore.js';
import { selectNextVariant } from './variants.js';
import { handleInscriptionClick } from './inscription-editor.js';

const controllers = [];
const grips = [];
const lasers = [];
const tipDots = [];
const triggerStates = [
  { held: false, startTime: 0, holdFired: false, lastShortClickTime: 0 },
  { held: false, startTime: 0, holdFired: false, lastShortClickTime: 0 }
];
const grabStartCtrlPos = new THREE.Vector3();
const grabStartModelPos = new THREE.Vector3();
let grabStartCtrlYaw = 0;
let grabStartModelYaw = 0;

const xrRaycaster = new THREE.Raycaster();
const xrTempMatrix = new THREE.Matrix4();

// Gegriffene Menü-Tafel: { index, button, distance, localPoint }
const PANEL_MIN_DISTANCE_M = 0.6;
const PANEL_MAX_DISTANCE_M = 5;
let panelGrab = null;

// Mit dem Trigger gedrückter Menüknopf: { index, id, nextRepeat }
const MENU_REPEAT_DELAY_MS = 450;
const MENU_REPEAT_INTERVAL_MS = 90;
let menuPress = null;

const RESET_HOLD_LABEL = 'Halten für Reset (1,2 m vor dir)...';
const LOCKED_HOLD_LABEL = 'Position ist GESPERRT';

// Tasten mit Doppelbelegung: kurz drücken / 0,6 s halten
const holdButtons = {
  leftY: { pressed: false, startTime: 0, fired: false, label: '' },
  rightB: { pressed: false, startTime: 0, fired: false, label: '' }
};

let prevRightA = false;
let prevRightStickClick = false;
let prevLeftStickClick = false;
let prevLeftX = false;

export function setVrKeyColorHex(hex) {
  state.vrKeyColor = new THREE.Color(hex);
  const isBlack = state.vrKeyColor.getHex() === 0x000000;
  dom.bgBlack.classList.toggle('active', isBlack);
  dom.bgGreen.classList.toggle('active', !isBlack);
  if (renderer.xr.isPresenting && state.xrMode === 'immersive-vr') {
    scene.background = state.vrKeyColor;
  }
}

export function setPositionLocked(locked) {
  state.positionLocked = Boolean(locked);
  dom.posLockedBtn.classList.toggle('active', state.positionLocked);
  dom.posFreeBtn.classList.toggle('active', !state.positionLocked);
  if (state.positionLocked && state.grabbedBy !== null) {
    releaseModelGrab();
  }
  if (state.modelParts.length > 0) hudChanged();
  dom.statusLine.textContent = state.positionLocked
    ? 'Position gesperrt – Material & Bearbeitung bleiben änderbar.'
    : 'Position wieder freigegeben.';
}

// Wechselt zwischen „Lotrecht“ (steht senkrecht auf dem Boden) und „Frei im Raum“ (beliebige Höhe und Neigung).
// Wird das Modell gerade gehalten, läuft das Greifen im neuen Modus weiter.
export function togglePlacementMode() {
  if (state.positionLocked) {
    dom.statusLine.textContent = 'Position ist GESPERRT – Moduswechsel blockiert.';
    hudChanged();
    return;
  }
  const grabbedBy = state.grabbedBy;
  pushUndoSnapshot('Modus Lotrecht / Frei im Raum gewechselt');
  releaseModelGrab();
  setPlumbLock(!state.plumbLockEnabled);
  if (grabbedBy !== null) startModelGrab(grabbedBy);
  dom.statusLine.textContent = state.plumbLockEnabled
    ? 'Modus Lotrecht: Modell steht senkrecht auf dem Boden.'
    : 'Modus Frei im Raum: Modell mit Grip beliebig heben und neigen.';
}

function startModelGrab(i) {
  const grip = grips[i];
  state.grabbedBy = i;
  if (state.plumbLockEnabled) {
    setModelUpright();
    updateModelGroundPosition();
    grip.getWorldPosition(grabStartCtrlPos);
    grabStartModelPos.copy(modelGroup.position);
    grabStartCtrlYaw = getControllerYaw(grip);
    grabStartModelYaw = modelGroup.rotation.y;
  } else {
    grip.attach(modelGroup);
  }
}

// true / false = Antwort des Browsers, null = keine Antwort (z. B. weil die Brillen-Software noch startet)
function isModeSupported(mode) {
  return withTimeout(navigator.xr.isSessionSupported(mode).catch(() => false), 2500).catch(() => null);
}

async function updateXRButton() {
  const arOk = await isModeSupported('immersive-ar');
  const vrOk = arOk ? null : await isModeSupported('immersive-vr');
  const isMissing = arOk === false && vrOk === false;
  state.xrMode = arOk ? 'immersive-ar' : 'immersive-vr';
  dom.xrButton.disabled = isMissing;
  dom.xrButton.title = isMissing && !isTouchLayout() ? 'Brille verbinden, dann die Seite neu laden' : '';
  if (isMissing) dom.xrButton.textContent = isTouchLayout() ? 'Kein AR auf diesem Gerät' : 'Keine AR/VR-Brille gefunden';
  else dom.xrButton.textContent = arOk ? 'AR starten' : 'VR starten';
}

export async function initXRButton() {
  if (!('xr' in navigator)) {
    dom.xrButton.textContent = window.isSecureContext
      ? 'Kein AR auf diesem Gerät'
      : 'WebXR nicht verfügbar (HTTPS prüfen)';
    return;
  }
  // Brille während der Nutzung verbunden oder getrennt
  navigator.xr.addEventListener?.('devicechange', () => { if (!renderer.xr.isPresenting) updateXRButton(); });
  await updateXRButton();
}

// AR am Handy oder Tablet: Bildschirm statt Brille
function isHandheldSession(session) {
  if (session.interactionMode) return session.interactionMode === 'screen-space';
  return state.xrMode === 'immersive-ar' && isTouchLayout();
}

// Eine halb gestartete Sitzung würde die Brille blockieren
async function endFailedSession(session) {
  const ended = new Promise(resolve => { session.addEventListener('end', resolve, { once: true }); });
  session.end().catch(() => { /* schon beendet */ });
  await withTimeout(ended, 1000).catch(() => { /* keine Rückmeldung der Brille */ });
}

export async function startXRSession() {
  let session = null;
  try {
    session = await navigator.xr.requestSession(state.xrMode, {
      optionalFeatures: ['local-floor', 'bounded-floor']
    });
    if (state.xrMode === 'immersive-ar') {
      scene.background = null;
      renderer.setClearAlpha(0);
    } else {
      scene.background = state.vrKeyColor;
      renderer.setClearAlpha(1);
    }
    await renderer.xr.setSession(session);
    beginArPanel(isHandheldSession(session));
    session.addEventListener('end', () => {
      applyDesktopBackground();
      handleResize();
      state.hoveredPartIndex = -1;
      refreshPartEmissive();
      state.hudHoldProgress = 0;
      state.hudHoldLabel = '';
      state.lastRenderedHudHoldStep = -1;
      Object.values(holdButtons).forEach(btn => { btn.pressed = false; btn.fired = false; btn.label = ''; });
      triggerStates.forEach(st => { st.held = false; st.holdFired = false; });
      menuPress = null;
      endPanelGrab();
      endArPanel();
      if (state.grabbedBy !== null) {
        releaseModelGrab();
      }
    });
  } catch (err) {
    console.warn('AR/VR-Start fehlgeschlagen:', err);
    if (session) await endFailedSession(session);
    endArPanel();
    applyDesktopBackground();
    handleResize();
    // Zuletzt, weil Three.js beim Aufräumen eine eigene Fehlermeldung auslösen kann
    dom.errBox.textContent = `AR/VR konnte nicht gestartet werden. Bitte Brille prüfen und erneut versuchen. (${err.message})`;
  }
}

function getControllerYaw(obj) {
  const quat = new THREE.Quaternion();
  obj.getWorldQuaternion(quat);
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(quat);
  return Math.atan2(-fwd.x, -fwd.z);
}

function getRightControllerIndex() {
  return controllers.findIndex(c => c.userData.handedness === 'right');
}

// Trigger-Anzeige („Reset…“ oder „Position ist GESPERRT“) im Unterschied zu den Anzeigen der Tasten mit Doppelbelegung
function isTriggerHoldLabel() {
  return state.hudHoldLabel === RESET_HOLD_LABEL || state.hudHoldLabel === LOCKED_HOLD_LABEL;
}

export function performTriggerReset() {
  if (state.positionLocked) {
    dom.statusLine.textContent = 'Position ist GESPERRT – Reset blockiert.';
    hudChanged();
    return;
  }
  if (state.grabbedBy !== null) {
    releaseModelGrab();
  }
  pushUndoSnapshot('Position vor dir abgesetzt');
  const head = getHeadPose();
  const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(head.quaternion);
  dir.y = 0;
  if (dir.lengthSq() < 1e-5) dir.set(0, 0, -1);
  dir.normalize();

  const tx = head.position.x + dir.x * 1.2;
  const tz = head.position.z + dir.z * 1.2;
  modelGroup.position.x = tx;
  modelGroup.position.z = tz;
  modelGroup.position.y = getGroundHeightAt(tx, tz) - state.sinkDepthMeters;

  const yaw = Math.atan2(head.position.x - tx, head.position.z - tz);
  modelGroup.rotation.set(0, yaw, 0);
  updateSlopeVisuals();
  updateSunLightPosition();
  repositionArPanel(head);
  dom.statusLine.textContent = 'Modell 1,2 m vor dir auf dem Boden abgesetzt.';
  hudChanged();
}

function aimRayFromController(i) {
  const ctrl = controllers[i];
  ctrl.updateWorldMatrix(true, false);
  xrTempMatrix.identity().extractRotation(ctrl.matrixWorld);
  xrRaycaster.ray.origin.setFromMatrixPosition(ctrl.matrixWorld);
  xrRaycaster.ray.direction.set(0, 0, -1).applyMatrix4(xrTempMatrix);
}

function findModelHit() {
  const hits = xrRaycaster.intersectObjects(state.modelParts.map(p => p.mesh), false);
  const clipActive = isClippingActiveNow();
  return hits.find(h => !clipActive || groundClipPlane.distanceToPoint(h.point) >= -0.002) ?? null;
}

// Treffer auf der Menü-Tafel, sofern das Modell nicht davor steht
function findPanelHit() {
  const targets = getPanelTargets();
  if (targets.length === 0) return null;
  const hit = xrRaycaster.intersectObjects(targets, false)[0];
  if (!hit) return null;
  const modelHit = findModelHit();
  return modelHit && modelHit.distance < hit.distance ? null : hit;
}

// Menüknopf unter dem Laser; außerhalb der Knöpfe lässt sich die Tafel greifen
function getButtonAtHit(hit) {
  return hit?.object === arMenuMesh ? findMenuButton(hit.uv) : null;
}

function tryPressMenuButton(i) {
  aimRayFromController(i);
  const button = getButtonAtHit(findPanelHit());
  if (!button) return false;
  menuPress = { index: i, id: button.id, nextRepeat: performance.now() + MENU_REPEAT_DELAY_MS };
  pressMenuButton(button.id);
  pulseController(controllers[i].userData.gamepad);
  return true;
}

const getPartIndex = hit => state.modelParts.findIndex(p => p.mesh === hit.object);

// Neue oder verschobene Inschrift auf die anvisierte Stelle setzen; daneben gezielt bleibt der Modus aktiv
function tryPlaceInscription(i) {
  if (!state.inscriptionPlaceMode) return false;
  aimRayFromController(i);
  const hit = findModelHit();
  if (hit && handleInscriptionClick(xrRaycaster, hit, getPartIndex(hit))) pulseController(controllers[i].userData.gamepad);
  return true;
}

// Plus / Minus läuft weiter, solange der Trigger gehalten wird und der Laser auf dem Knopf bleibt
function updateMenuPress(hoveredId) {
  const now = performance.now();
  if (hoveredId !== menuPress.id || now < menuPress.nextRepeat) return;
  menuPress.nextRepeat = now + MENU_REPEAT_INTERVAL_MS;
  pressMenuButton(menuPress.id, true);
}

// Liefert true, wenn der Controller auf die Tafel zeigt (dann nicht das Modell greifen oder absetzen)
function tryStartPanelGrab(i, button) {
  aimRayFromController(i);
  const hit = findPanelHit();
  if (!hit) return false;
  if (!panelGrab) {
    panelGrab = {
      index: i,
      button,
      distance: hit.distance,
      localPoint: arPanelGroup.worldToLocal(hit.point.clone())
    };
  }
  return true;
}

function endPanelGrab() {
  if (!panelGrab) return;
  panelGrab = null;
  if (arPanelGroup.visible) rememberPanelPlacement(getHeadPose());
}

function updatePanelGrab() {
  if (!panelGrab) return;
  if (!arPanelGroup.visible) {
    panelGrab = null;
    return;
  }
  aimRayFromController(panelGrab.index);
  const target = xrRaycaster.ray.at(panelGrab.distance, new THREE.Vector3());
  moveArPanel(getHeadPose(), target, panelGrab.localPoint);
}

export function setupXRControllers() {
  if (controllers.length > 0) return;

  for (let i = 0; i < 2; i++) {
    const controller = renderer.xr.getController(i);
    const grip = renderer.xr.getControllerGrip(i);
    controllers.push(controller);
    grips.push(grip);

    // Feiner Laserstrahl + Trefferpunkt (wird am rechten Controller angezeigt)
    const lineGeom = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0, -3.5)
    ]);
    const lineMat = new THREE.LineBasicMaterial({ color: 0x00d2ff, transparent: true, opacity: 0.45 });
    const laserLine = new THREE.Line(lineGeom, lineMat);
    laserLine.visible = false;
    controller.add(laserLine);

    const dotMesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.012, 12, 12),
      new THREE.MeshBasicMaterial({ color: 0x00d2ff, depthTest: false })
    );
    dotMesh.renderOrder = 1001; // vor der Menü-Tafel (1000)
    dotMesh.visible = false;
    controller.add(dotMesh);
    lasers.push({ line: laserLine, dot: dotMesh, lineMat });

    // Kleiner Spitze-Indikator für 3-Punkt-Gefälle
    const tipDot = new THREE.Mesh(
      new THREE.SphereGeometry(0.014, 12, 12),
      new THREE.MeshBasicMaterial({ color: 0xffa502, depthTest: false })
    );
    tipDot.renderOrder = 996;
    tipDot.visible = false;
    grip.add(tipDot);
    tipDots.push(tipDot);

    controller.addEventListener('connected', (ev) => {
      controller.userData.handedness = ev.data ? ev.data.handedness : '';
      controller.userData.gamepad = ev.data?.gamepad ?? null;
    });

    controller.addEventListener('disconnected', () => {
      controller.userData.handedness = '';
      controller.userData.gamepad = null;
      if (menuPress?.index === i) menuPress = null;
      if (panelGrab?.index === i) endPanelGrab();
      triggerStates[i].held = false;
      triggerStates[i].holdFired = false;
      lasers[i].line.visible = false;
      lasers[i].dot.visible = false;
    });

    grip.addEventListener('squeezestart', () => {
      if (tryStartPanelGrab(i, 'squeeze')) return;
      if (state.positionLocked) {
        dom.statusLine.textContent = 'Position ist GESPERRT – Greifen blockiert.';
        hudChanged();
        return;
      }
      pushUndoSnapshot('Modell verschoben / gedreht');
      startModelGrab(i);
    });

    grip.addEventListener('squeezeend', () => {
      if (panelGrab?.index === i && panelGrab.button === 'squeeze') endPanelGrab();
      if (state.grabbedBy === i) {
        releaseModelGrab();
      }
    });

    controller.addEventListener('selectstart', () => {
      const st = triggerStates[i];
      st.held = true;
      st.startTime = performance.now();
      st.holdFired = false;

      if (tryPressMenuButton(i)) {
        st.holdFired = true;
      } else if (state.slopeCalibrationActive) {
        st.holdFired = true;
        const tipPos = new THREE.Vector3();
        grip.getWorldPosition(tipPos);
        recordSlopePoint(tipPos);
      } else if (tryStartPanelGrab(i, 'select') || tryPlaceInscription(i)) {
        st.holdFired = true;
      }
    });

    controller.addEventListener('selectend', () => {
      if (menuPress?.index === i) menuPress = null;
      if (panelGrab?.index === i && panelGrab.button === 'select') endPanelGrab();
      const st = triggerStates[i];
      if (!st.held) return;
      const wasHandled = st.holdFired;
      const now = performance.now();
      st.held = false;
      st.holdFired = false;

      if (isTriggerHoldLabel()) {
        state.hudHoldProgress = 0;
        state.hudHoldLabel = '';
        state.lastRenderedHudHoldStep = -1;
        hudChanged();
      }

      if (wasHandled) return;

      // Doppelklick -> Reset
      if (now - st.lastShortClickTime <= DBLCLICK_WINDOW_MS) {
        st.lastShortClickTime = 0;
        performTriggerReset();
        return;
      }

      st.lastShortClickTime = now;

      // Kurzer Klick am rechten Controller -> anvisiertes Bauteil wählen
      const rightIdx = getRightControllerIndex();
      const isLaserCtrl = (i === rightIdx || (rightIdx === -1 && i === 1));
      if (isLaserCtrl && state.hoveredPartIndex >= 0 && state.hoveredPartIndex < state.modelParts.length) {
        aimRayFromController(i);
        const hit = findModelHit();
        if (hit && handleInscriptionClick(xrRaycaster, hit, getPartIndex(hit))) return;
        state.selectedPartIndex = state.hoveredPartIndex;
        partsChanged();
        flashSelectedParts();
      }
    });

    scene.add(controller);
    scene.add(grip);
  }
}

export function updateGrabTransform() {
  if (state.grabbedBy === null || !state.plumbLockEnabled || state.positionLocked || !grips[state.grabbedBy]) return;
  const currCtrlPos = new THREE.Vector3();
  grips[state.grabbedBy].getWorldPosition(currCtrlPos);
  modelGroup.position.x = grabStartModelPos.x + (currCtrlPos.x - grabStartCtrlPos.x);
  modelGroup.position.z = grabStartModelPos.z + (currCtrlPos.z - grabStartCtrlPos.z);
  updateModelGroundPosition();

  const currYaw = getControllerYaw(grips[state.grabbedBy]);
  modelGroup.rotation.set(0, grabStartModelYaw + (currYaw - grabStartCtrlYaw), 0);
}

export function updateLaserAndHover() {
  const presenting = renderer.xr.isPresenting;
  const rightIdx = getRightControllerIndex();
  const activeLaserIdx = rightIdx >= 0 ? rightIdx : (presenting ? 1 : -1);

  tipDots.forEach(dot => { dot.visible = presenting && state.slopeCalibrationActive; });

  updatePanelGrab();
  const modelLaserActive = presenting && !state.slopeCalibrationActive && state.modelParts.length > 0 && !isModelOnlyView();
  let nextHover = -1;
  let panelHovered = false;
  const hoveredButtonIds = [];

  for (let i = 0; i < 2; i++) {
    const l = lasers[i];
    let panelDistance = null;
    let modelHit = null;
    if (presenting) {
      aimRayFromController(i);
      if (panelGrab?.index === i) panelDistance = panelGrab.distance;
      else {
        const panelHit = findPanelHit();
        const buttonId = getButtonAtHit(panelHit)?.id ?? null;
        panelDistance = panelHit?.distance ?? null;
        if (buttonId) hoveredButtonIds.push(buttonId);
        else if (panelHit) panelHovered = true;
        if (menuPress?.index === i) updateMenuPress(buttonId);
      }
    }
    const showsModelLaser = modelLaserActive && (i === activeLaserIdx || state.inscriptionPlaceMode);
    if (panelDistance === null && showsModelLaser) modelHit = findModelHit();

    l.line.visible = panelDistance !== null || showsModelLaser;
    l.dot.visible = panelDistance !== null || modelHit !== null;
    if (!l.line.visible) continue;

    const hasTarget = l.dot.visible;
    const dist = hasTarget ? Math.max(0.05, panelDistance ?? modelHit.distance) : 3.0;
    const posAttr = l.line.geometry.attributes.position;
    posAttr.setXYZ(1, 0, 0, -dist);
    posAttr.needsUpdate = true;
    l.dot.position.set(0, 0, -dist);
    l.lineMat.opacity = hasTarget ? 0.92 : 0.30;
    l.dot.material.color.setHex(panelDistance !== null ? 0xff7a00 : 0x00d2ff);
    l.lineMat.color.setHex(panelDistance !== null ? 0x2f7bff : (hasTarget ? 0x00d2ff : 0x74b9ff));
    if (modelHit) nextHover = getPartIndex(modelHit);
  }
  setMenuHover(hoveredButtonIds);
  setPanelHandleState(panelGrab ? 'grabbed' : (panelHovered ? 'hover' : 'idle'));

  if (nextHover !== state.hoveredPartIndex) {
    state.hoveredPartIndex = nextHover;
    refreshPartEmissive();
    if (presenting) hudChanged();
  }
}

export function updateTriggerHoldProgress() {
  if (!renderer.xr.isPresenting) return;
  const now = performance.now();
  let anyHoldingReset = false;

  for (let i = 0; i < 2; i++) {
    const st = triggerStates[i];
    if (st.held && !st.holdFired) {
      const elapsed = now - st.startTime;
      if (elapsed >= HOLD_RESET_MS) {
        st.holdFired = true;
        state.hudHoldProgress = 0;
        state.hudHoldLabel = '';
        state.lastRenderedHudHoldStep = -1;
        performTriggerReset();
      } else if (elapsed > 140) {
        anyHoldingReset = true;
        state.hudHoldProgress = clamp01(elapsed / HOLD_RESET_MS);
        state.hudHoldLabel = state.positionLocked
          ? LOCKED_HOLD_LABEL
          : RESET_HOLD_LABEL;
        const step = Math.floor(state.hudHoldProgress * 20);
        if (step !== state.lastRenderedHudHoldStep) {
          state.lastRenderedHudHoldStep = step;
          hudChanged();
        }
      }
    }
  }

  if (!anyHoldingReset && isTriggerHoldLabel()) {
    state.hudHoldProgress = 0;
    state.hudHoldLabel = '';
    state.lastRenderedHudHoldStep = -1;
    hudChanged();
  }
}

function setHoldDisplay(progress, label) {
  state.hudHoldProgress = progress;
  state.hudHoldLabel = label;
  const step = label ? Math.floor(progress * 20) : -1;
  if (step !== state.lastRenderedHudHoldStep) {
    state.lastRenderedHudHoldStep = step;
    hudChanged();
  }
}

function updateHoldButton(btn, pressed, holdLabel, onShort, onHold) {
  const now = performance.now();
  const clearDisplay = () => {
    if (btn.label && state.hudHoldLabel === btn.label) setHoldDisplay(0, '');
    btn.label = '';
  };
  if (pressed && !btn.pressed) {
    btn.startTime = now;
    btn.fired = false;
  } else if (pressed && !btn.fired) {
    const elapsed = now - btn.startTime;
    if (elapsed >= BUTTON_HOLD_MS) {
      btn.fired = true;
      clearDisplay();
      onHold();
    } else if (elapsed > 140) {
      btn.label = holdLabel;
      setHoldDisplay(clamp01(elapsed / BUTTON_HOLD_MS), holdLabel);
    }
  } else if (!pressed && btn.pressed) {
    clearDisplay();
    if (!btn.fired) onShort();
  }
  btn.pressed = pressed;
}

function selectNextFinish() {
  const primary = getPrimaryPart();
  if (!primary) return;
  applyFinish(finishKeys[(finishKeys.indexOf(primary.finishKey) + 1) % finishKeys.length]);
}

// Kurze Vibration als Rückmeldung, auch wenn Menü und Infoleiste ausgeblendet sind
function pulseController(gamepad) {
  gamepad?.hapticActuators?.[0]?.pulse?.(0.6, 80)?.catch?.(() => {});
}

// Tastennummern nach Oculus-Touch-Profil: links 4 = X, 5 = Y; rechts 4 = A, 5 = B.
// Die Steam Frame meldet sich laut Valve als Touch-Controller. Dort liegt links X auf Steuerkreuz unten
// und Y auf Steuerkreuz oben/links/rechts; rechts lösen X, Y und B alle Taste 5 aus.
export function handleXRGamepads(dt) {
  const session = renderer.xr.getSession();
  if (!session) return;

  let rightA = false, rightB = false, rightStickClick = false;
  let leftStickClick = false, leftX = false, leftY = false;
  let leftStickMoving = false;
  let rightGamepad = null;
  let rightStickMoving = false;

  for (const source of session.inputSources) {
    const gp = source.gamepad;
    if (!gp) continue;

    const axX = gp.axes.length >= 4 ? gp.axes[2] : (gp.axes[0] || 0);
    const axY = gp.axes.length >= 4 ? gp.axes[3] : (gp.axes[1] || 0);
    const deadzone = 0.15;

    // Stick des haltenden Controllers steuert den Abstand der Tafel statt Kachelgröße / Drehung
    const holdsPanel = panelGrab !== null && controllers[panelGrab.index].userData.handedness === source.handedness;
    if (holdsPanel && Math.abs(axY) > deadzone) {
      panelGrab.distance = Math.min(PANEL_MAX_DISTANCE_M,
        Math.max(PANEL_MIN_DISTANCE_M, panelGrab.distance * (1 - axY * 1.2 * dt)));
    }

    if (source.handedness === 'left') {
      if ((gp.buttons[3] && gp.buttons[3].pressed) || (gp.buttons[2] && gp.buttons[2].pressed)) {
        leftStickClick = true;
      }
      const dominantAxis = Math.abs(axY) >= Math.abs(axX) ? -axY : axX;
      if (!holdsPanel && !leftStickClick && Math.abs(dominantAxis) > deadzone) {
        leftStickMoving = true;
        if (!state.leftStickUndoSaved) {
          pushUndoSnapshot('Kachelgröße geändert');
          state.leftStickUndoSaved = true;
        }
        const primary = getPrimaryPart();
        if (primary) setTileSizeMeters(primary.tileSizeMeters + dominantAxis * 0.45 * dt);
      }
      if (gp.buttons[4] && gp.buttons[4].pressed) leftX = true;
      if (gp.buttons[5] && gp.buttons[5].pressed) leftY = true;
    } else if (source.handedness === 'right') {
      rightGamepad = gp;
      if (!holdsPanel && state.grabbedBy === null && !state.positionLocked) {
        if (Math.abs(axX) > deadzone || (!state.plumbLockEnabled && Math.abs(axY) > deadzone)) {
          rightStickMoving = true;
          if (!state.rightStickUndoSaved) {
            pushUndoSnapshot('Modell gedreht');
            state.rightStickUndoSaved = true;
          }
        }
        if (Math.abs(axX) > deadzone) modelGroup.rotateY(-axX * 1.8 * dt);
        if (!state.plumbLockEnabled && Math.abs(axY) > deadzone) {
          modelGroup.rotateX(axY * 1.8 * dt);
        }
      }
      if ((gp.buttons[3] && gp.buttons[3].pressed) || (gp.buttons[2] && gp.buttons[2].pressed)) {
        rightStickClick = true;
      }
      if (gp.buttons[4] && gp.buttons[4].pressed) rightA = true;
      if (gp.buttons[5] && gp.buttons[5].pressed) rightB = true;
    }
  }

  if (!leftStickMoving) state.leftStickUndoSaved = false;
  if (!rightStickMoving) state.rightStickUndoSaved = false;

  if (leftStickClick && !prevLeftStickClick) toggleArLegend();
  if (rightStickClick && !prevRightStickClick) selectNextPart();
  if (rightA && !prevRightA) rotateUVGrain(45);
  if (leftX && !prevLeftX) setDimFrameVisible(!state.dimFrameVisible);

  // Taste Y (Steam Frame: Steuerkreuz oben / links / rechts): kurz = nächste Variante, bei nur einer nächstes Material | 0,6 s halten = Rückgängig (Undo)
  updateHoldButton(holdButtons.leftY, leftY, `Halten für Rückgängig (${state.undoStack.length}/${MAX_UNDO_STEPS})...`, () => {
    if (state.variants.length > 1) selectNextVariant();
    else if (state.stoneLibrary.length > 0) applyLibraryPreset(state.currentLibIndex + 1);
  }, undoLastAction);

  // Taste B (Steam Frame: auch X und Y): kurz = nächste Bearbeitung | 0,6 s halten = Lotrecht / Frei im Raum
  updateHoldButton(holdButtons.rightB, rightB, `Halten für „${state.plumbLockEnabled ? 'Frei im Raum' : 'Lotrecht'}“...`, selectNextFinish, () => {
    const wasPlumb = state.plumbLockEnabled;
    togglePlacementMode();
    if (state.plumbLockEnabled !== wasPlumb) pulseController(rightGamepad);
  });

  prevLeftStickClick = leftStickClick;
  prevRightA = rightA;
  prevRightStickClick = rightStickClick;
  prevLeftX = leftX;
}
