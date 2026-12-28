import * as THREE from 'three';
import { getKeySummary } from './keys.js';
import { FINISH_PRESETS, MAX_UNDO_STEPS, drawRoundedRect } from './config.js';
import { state, getPrimaryPart } from './state.js';
import { scene, renderer, getActiveLightingLabel, requestRender } from './scene.js';
import { getSlopeSummaryText } from './ground.js';
import { setInscriptionPlaceMode, syncInscriptionFrame } from './inscription-editor.js';
import { getDimensionSummaryCm, setDimFrameVisible } from './models.js';
import { panelColors, arMenuMesh, createPanelMaterial, invalidateArMenu, refreshArMenu } from './menu.js';

const hudCanvas = document.createElement('canvas');
hudCanvas.width = 1080;
hudCanvas.height = 320;
const hudCtx = hudCanvas.getContext('2d');

const hudMaterial = createPanelMaterial(hudCanvas);

export const arHudMesh = new THREE.Mesh(new THREE.PlaneGeometry(1.117, 0.331), hudMaterial);
arHudMesh.position.set(0, -0.51, 0);
arHudMesh.renderOrder = 999;

// Menü und Infoleiste stehen als gemeinsame, greifbare Tafel fest im Raum: anfangs links neben der Blickrichtung,
// damit sie weder zu nah am Auge ist noch vor dem Modell hängt.
const PANEL_MAX_SIDE_ANGLE = THREE.MathUtils.degToRad(60);
const UP_AXIS = new THREE.Vector3(0, 1, 0);

// Platz relativ zum Nutzer; nach dem Verschieben gilt der zuletzt gewählte Platz
const panelPlacement = { distance: 1.7, sideAngle: THREE.MathUtils.degToRad(30), height: -0.1 };
let panelMovedByUser = false;

const PANEL_HANDLE_STYLES = {
  idle: { color: 0xffffff, opacity: 0.45 },
  hover: { color: 0x2f7bff, opacity: 0.95 },
  grabbed: { color: 0xffa502, opacity: 1.0 }
};
const arPanelHandle = new THREE.Mesh(
  new THREE.CapsuleGeometry(0.014, 0.36, 4, 12),
  new THREE.MeshBasicMaterial({ transparent: true, ...PANEL_HANDLE_STYLES.idle })
);
arPanelHandle.rotation.z = Math.PI / 2;
arPanelHandle.position.set(0, -0.72, 0);

export const arPanelGroup = new THREE.Group();
arPanelGroup.add(arHudMesh, arPanelHandle);
arPanelGroup.visible = false;
let dimFrameHiddenByLegend = false;

export function setPanelHandleState(key) {
  const style = PANEL_HANDLE_STYLES[key];
  arPanelHandle.material.color.setHex(style.color);
  arPanelHandle.material.opacity = style.opacity;
}

export function getPanelTargets() {
  return arPanelGroup.visible ? arPanelGroup.children.filter(mesh => mesh.visible) : [];
}

function getFlatViewDirection(xrCam) {
  const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(xrCam.quaternion);
  dir.y = 0;
  if (dir.lengthSq() < 1e-5) dir.set(0, 0, -1);
  return dir.normalize();
}

function placeArPanel(xrCam) {
  const dir = getFlatViewDirection(xrCam).applyAxisAngle(UP_AXIS, panelPlacement.sideAngle);
  arPanelGroup.position.copy(xrCam.position).addScaledVector(dir, panelPlacement.distance);
  arPanelGroup.position.y += panelPlacement.height;
  arPanelGroup.lookAt(xrCam.position);
  arPanelGroup.updateMatrixWorld(true);
}

// Hält den gegriffenen Punkt der Tafel am Laser und dreht sie dabei zum Nutzer
export function moveArPanel(xrCam, targetPoint, localGrabPoint) {
  arPanelGroup.lookAt(xrCam.position);
  arPanelGroup.position.copy(localGrabPoint).applyQuaternion(arPanelGroup.quaternion).negate().add(targetPoint);
  arPanelGroup.updateMatrixWorld(true);
}

export function rememberPanelPlacement(xrCam) {
  const rel = arPanelGroup.position.clone().sub(xrCam.position);
  const view = getFlatViewDirection(xrCam);
  const angle = Math.atan2(rel.x * view.z - rel.z * view.x, rel.x * view.x + rel.z * view.z);
  panelPlacement.sideAngle = THREE.MathUtils.clamp(angle, -PANEL_MAX_SIDE_ANGLE, PANEL_MAX_SIDE_ANGLE);
  panelPlacement.distance = Math.max(0.5, Math.hypot(rel.x, rel.z));
  panelPlacement.height = rel.y;
  panelMovedByUser = true;
}

// Pro XR-Frame: Tafel beim Einblenden vor dem Nutzer platzieren. Während der Gefällemessung
// bleibt die Infoleiste auch ohne Menü sichtbar, sonst fehlt die Anleitung.
export function updateArPanel(xrCam) {
  if (arPanelGroup.parent !== scene) {
    arPanelGroup.add(arMenuMesh);
    scene.add(arPanelGroup);
  }
  const show = state.arLegendVisible || state.slopeCalibrationActive;
  if (show && !arPanelGroup.visible) {
    placeArPanel(xrCam);
    updateArHud();
  }
  arPanelGroup.visible = show;
  arMenuMesh.visible = state.arLegendVisible;
  if (arMenuMesh.visible) refreshArMenu();
}

// Beim Absetzen des Modells mitnehmen, außer der Nutzer hat die Tafel selbst platziert
export function repositionArPanel(xrCam) {
  if (arPanelGroup.visible && !panelMovedByUser) placeArPanel(xrCam);
}

function restoreDimFrame() {
  if (dimFrameHiddenByLegend && !state.dimFrameVisible) setDimFrameVisible(true);
  dimFrameHiddenByLegend = false;
}

function hideDimFrame() {
  if (!state.dimFrameVisible) return;
  dimFrameHiddenByLegend = true;
  setDimFrameVisible(false);
}

let menuVisibleBeforeHandheld = null;

// Ohne Controller (AR am Handy) ist das Menü nicht bedienbar und bleibt aus. In der Brille gilt die letzte Wahl.
export function beginArPanel(isHandheld) {
  if (isHandheld) {
    menuVisibleBeforeHandheld = state.arLegendVisible;
    state.arLegendVisible = false;
  }
  if (!state.arLegendVisible) hideDimFrame();
}

export function endArPanel() {
  arPanelGroup.visible = false;
  if (menuVisibleBeforeHandheld !== null) {
    state.arLegendVisible = menuVisibleBeforeHandheld;
    menuVisibleBeforeHandheld = null;
  }
  restoreDimFrame();
}

export function toggleArLegend() {
  state.arLegendVisible = !state.arLegendVisible;
  if (state.arLegendVisible) {
    restoreDimFrame();
  } else if (renderer.xr.isPresenting) {
    hideDimFrame();
    if (state.inscriptionPlaceMode) setInscriptionPlaceMode(false);
  }
  syncInscriptionFrame();
  updateArHud();
}

// Zeichnet die Infoleiste neu und merkt das Menü zum Neuzeichnen vor
export function updateArHud() {
  requestRender();
  invalidateArMenu();
  const ctx = hudCtx;
  const w = hudCanvas.width;
  const h = hudCanvas.height;
  const primary = getPrimaryPart();
  if (!primary) return;

  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = panelColors.background;
  ctx.strokeStyle = state.positionLocked ? panelColors.warning : panelColors.border;
  ctx.lineWidth = 3;
  drawRoundedRect(ctx, 6, 6, w - 12, h - 12, 22);
  ctx.fill();
  ctx.stroke();

  const partLabel = state.selectedPartIndex === -1
    ? `Alle Bauteile (${state.modelParts.length})`
    : `${primary.name} (${state.selectedPartIndex + 1}/${state.modelParts.length})`;

  const tileCm = Math.round(primary.tileSizeMeters * 100);
  const finishStr = FINISH_PRESETS[primary.finishKey].label;
  const dimsStr = getDimensionSummaryCm();
  const lightStr = getActiveLightingLabel();
  const sinkCmStr = (state.sinkDepthMeters * 100).toFixed(1).replace('.', ',');

  ctx.font = 'bold 29px sans-serif';
  ctx.fillStyle = panelColors.accent;
  ctx.fillText(`Bauteil: ${partLabel}`, 30, 50, 450);

  ctx.fillText(`Kachel: ${tileCm} cm`, 495, 50);

  ctx.fillText(`Bearbeitung: ${finishStr}`, 735, 50);

  ctx.font = '24px sans-serif';
  ctx.fillStyle = panelColors.text;
  ctx.fillText(`B×H×T: ${dimsStr}`, 30, 100);

  ctx.fillText(`Maserung: ${primary.uvRotationDeg}°`, 495, 100);

  ctx.fillText(`Licht: ${lightStr}`, 735, 100);

  ctx.font = '23px sans-serif';
  const shortMat = primary.baseLabel.length > 56 ? primary.baseLabel.slice(0, 53) + '...' : primary.baseLabel;
  ctx.fillText(`Material: ${shortMat}`, 30, 148);
  if (state.variants.length > 1) ctx.fillText(`Variante: ${state.activeVariant.name}`, 865, 148);

  ctx.font = '22px sans-serif';
  ctx.fillStyle = state.positionLocked ? panelColors.warning : panelColors.text;
  const posText = state.positionLocked ? 'GESPERRT' : (state.plumbLockEnabled ? 'Lotrecht' : 'Frei im Raum');
  ctx.fillText(`Pos: ${posText}`, 30, 198);

  ctx.fillStyle = panelColors.text;
  ctx.fillText(`Einbautiefe: ${sinkCmStr} cm`, 255, 198);

  ctx.fillStyle = state.slopeCalibrationActive ? panelColors.warning : panelColors.text;
  ctx.fillText(`Gefälle: ${getSlopeSummaryText()}`, 495, 198);

  ctx.fillStyle = panelColors.text;
  ctx.fillText(`Rückgängig: ${state.undoStack.length}/${MAX_UNDO_STEPS}`, 865, 198);

  if (state.hudHoldProgress > 0.05) {
    ctx.fillStyle = panelColors.hover;
    drawRoundedRect(ctx, 30, 232, w - 60, 24, 10);
    ctx.fill();
    ctx.fillStyle = panelColors.progress;
    drawRoundedRect(ctx, 30, 232, Math.max(24, (w - 60) * state.hudHoldProgress), 24, 10);
    ctx.fill();
    ctx.font = 'bold 18px sans-serif';
    ctx.fillStyle = panelColors.text;
    ctx.fillText(state.hudHoldLabel, 48, 250);
  } else {
    ctx.font = '19px sans-serif';
    ctx.fillStyle = panelColors.accent;
    const laserInfo = (state.hoveredPartIndex >= 0 && state.modelParts[state.hoveredPartIndex])
      ? `Laser: ${state.modelParts[state.hoveredPartIndex].name}`
      : `L-Klick: ${state.arLegendVisible ? 'Nur Modell zeigen' : 'Menü zeigen'}`;
    ctx.fillText(laserInfo, 30, 250);

    ctx.fillStyle = panelColors.muted;
    const [firstLine, secondLine] = getKeySummary();
    ctx.fillText(firstLine, 330, 250);
    ctx.fillText(secondLine, 30, 284);
  }

  hudMaterial.map.needsUpdate = true;
}