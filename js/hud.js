import * as THREE from 'three';
import { FINISH_PRESETS, MAX_UNDO_STEPS, drawRoundedRect } from './config.js';
import { state, dom, getPrimaryPart } from './state.js';
import { scene, renderer, getActiveLightingLabel } from './scene.js';
import { getSlopeSummaryText } from './ground.js';
import { getDimensionSummaryCm, setDimFrameVisible } from './models.js';

const hudCanvas = document.createElement('canvas');
hudCanvas.width = 1080;
hudCanvas.height = 320;
const hudCtx = hudCanvas.getContext('2d');

const hudTexture = new THREE.CanvasTexture(hudCanvas);
hudTexture.colorSpace = THREE.SRGBColorSpace;

const hudMaterial = new THREE.MeshBasicMaterial({
  map: hudTexture,
  transparent: true,
  depthWrite: false,
  side: THREE.DoubleSide
});

export const arHudMesh = new THREE.Mesh(new THREE.PlaneGeometry(1.117, 0.331), hudMaterial);
arHudMesh.position.set(0, -0.51, 0);
arHudMesh.renderOrder = 999;

const legendCanvas = document.createElement('canvas');
legendCanvas.width = 1160;
legendCanvas.height = 840;
const legendCtx = legendCanvas.getContext('2d');

const legendTexture = new THREE.CanvasTexture(legendCanvas);
legendTexture.colorSpace = THREE.SRGBColorSpace;

const legendMaterial = new THREE.MeshBasicMaterial({
  map: legendTexture,
  transparent: true,
  depthWrite: false,
  side: THREE.DoubleSide
});

export const arLegendMesh = new THREE.Mesh(new THREE.PlaneGeometry(1.20, 0.869), legendMaterial);
arLegendMesh.position.set(0, 0.12, 0);
arLegendMesh.renderOrder = 1000;
arLegendMesh.visible = state.arLegendVisible;

// Legende und Infoleiste stehen als gemeinsame, greifbare Tafel fest im Raum: anfangs links neben der Blickrichtung,
// damit sie weder zu nah am Auge ist noch vor dem Modell hängt.
const PANEL_MAX_SIDE_ANGLE = THREE.MathUtils.degToRad(60);
const UP_AXIS = new THREE.Vector3(0, 1, 0);

// Platz relativ zum Nutzer; nach dem Verschieben gilt der zuletzt gewählte Platz
const panelPlacement = { distance: 1.7, sideAngle: THREE.MathUtils.degToRad(30), height: -0.1 };
let panelMovedByUser = false;

const PANEL_HANDLE_STYLES = {
  idle: { color: 0xffffff, opacity: 0.45 },
  hover: { color: 0x7bed9f, opacity: 0.9 },
  grabbed: { color: 0xffa502, opacity: 1.0 }
};
const arPanelHandle = new THREE.Mesh(
  new THREE.CapsuleGeometry(0.014, 0.36, 4, 12),
  new THREE.MeshBasicMaterial({ transparent: true, ...PANEL_HANDLE_STYLES.idle })
);
arPanelHandle.rotation.z = Math.PI / 2;
arPanelHandle.position.set(0, -0.72, 0);

export const arPanelGroup = new THREE.Group();
arPanelGroup.add(arLegendMesh, arHudMesh, arPanelHandle);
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
// bleibt die Infoleiste auch ohne Legende sichtbar, sonst fehlt die Anleitung.
export function updateArPanel(xrCam) {
  if (arPanelGroup.parent !== scene) scene.add(arPanelGroup);
  const show = state.arLegendVisible || state.slopeCalibrationActive;
  if (show && !arPanelGroup.visible) {
    placeArPanel(xrCam);
    updateArHud();
  }
  arPanelGroup.visible = show;
  arLegendMesh.visible = state.arLegendVisible;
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

// Sitzungsstart ohne Legende: gleich nur das Modell zeigen
export function beginArPanel() {
  if (!state.arLegendVisible) hideDimFrame();
}

export function endArPanel() {
  arPanelGroup.visible = false;
  restoreDimFrame();
}

export function updateArLegend() {
  const ctx = legendCtx;
  const w = legendCanvas.width;
  const h = legendCanvas.height;

  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = 'rgba(11, 14, 21, 0.94)';
  ctx.strokeStyle = 'rgba(0, 210, 255, 0.70)';
  ctx.lineWidth = 4;
  drawRoundedRect(ctx, 8, 8, w - 16, h - 16, 26);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = 'rgba(30, 144, 255, 0.26)';
  drawRoundedRect(ctx, 12, 12, w - 24, 72, 20);
  ctx.fill();

  ctx.font = 'bold 30px sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('STEUERUNGS-LEGENDE (STEAM FRAME AR / VR)', 36, 48);

  ctx.font = 'bold 23px sans-serif';
  ctx.fillStyle = '#7bed9f';
  ctx.textAlign = 'right';
  ctx.fillText('[L-Klick] Ausblenden', w - 36, 48);

  const drawSection = (title, accentColor, items, startY) => {
    ctx.textAlign = 'left';
    ctx.font = 'bold 24px sans-serif';
    ctx.fillStyle = accentColor;
    ctx.fillText(title, 36, startY);

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(36, startY + 17);
    ctx.lineTo(w - 36, startY + 17);
    ctx.stroke();

    let y = startY + 44;
    for (const [keyLabel, desc] of items) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
      drawRoundedRect(ctx, 36, y - 17, 330, 34, 8);
      ctx.fill();

      ctx.font = 'bold 21px sans-serif';
      ctx.fillStyle = '#f1f2f6';
      ctx.fillText(keyLabel, 48, y);

      ctx.font = '21px sans-serif';
      ctx.fillStyle = '#dfe4ea';
      ctx.fillText(desc, 384, y);
      y += 41;
    }
    return y + 12;
  };

  let nextY = 112;
  nextY = drawSection('LINKER CONTROLLER', '#70a1ff', [
    ['L-Stick (Hoch / Runter)', 'Kachelgröße 1:1 stufenlos anpassen (10 – 200 cm)'],
    ['L-Klick (Stick drücken)', 'Alles ausblenden (nur Modell) / wieder einblenden'],
    ['Steuerkreuz unten', 'Blauen 3D-Maßrahmen (B × H × T) AN / AUS'],
    ['Steuerkreuz oben / seitlich', 'Kurz: Nächstes Material | 0,6 s halten: Rückgängig (Undo)']
  ], nextY);

  nextY = drawSection('RECHTER CONTROLLER', '#ffa502', [
    ['Laserstrahl + Trigger kurz', 'Anvisiertes Bauteil auswählen (nur bei sichtbarer Legende)'],
    ['R-Stick (Links / Rechts)', 'Modell drehen (gesperrt, wenn Position GESPERRT)'],
    ['R-Stick (Hoch / Runter)', 'Modell neigen (nur im Modus „Frei im Raum“)'],
    ['R-Klick (Stick drücken)', 'Aktives Bauteil der Reihe nach wechseln'],
    ['Taste A (kurz / 0,6 s)', 'Kurz: Maserung +45° | 0,6 s halten: Lotrecht ↔ Frei im Raum'],
    ['Taste B (auch X / Y)', 'Bearbeitung: Poliert → Satiniert → Spaltrau → PBR 1:1']
  ], nextY);

  const gripText = state.positionLocked
    ? 'GESPERRT (Position: GESPERRT im Menü lösen)'
    : (state.plumbLockEnabled
      ? 'Modus Lotrecht: auf dem Boden verschieben & drehen'
      : 'Modus Frei im Raum: beliebig heben, drehen & neigen');

  drawSection('BEIDE CONTROLLER', '#7bed9f', [
    ['Grip (Seitentaste halten)', gripText],
    ['Trigger (0,6 s / Doppelklick)', 'Modell 1,2 m vor dir absetzen (Schutz gegen Fehlklick)'],
    ['Diese Tafel verschieben', 'Anvisieren, Grip oder Trigger halten | Stick hoch / runter: Abstand'],
    ['3-Punkt-Gefälle (Menü)', '3 Bodenpunkte mit Controller-Spitze + Trigger antippen']
  ], nextY);

  legendTexture.needsUpdate = true;
  arLegendMesh.visible = state.arLegendVisible;
}

export function toggleArLegend() {
  state.arLegendVisible = !state.arLegendVisible;
  dom.legendBtn.classList.toggle('active', state.arLegendVisible);
  dom.legendBtn.textContent = `AR-Legende: ${state.arLegendVisible ? 'AN' : 'AUS'}`;
  if (state.arLegendVisible) {
    restoreDimFrame();
    updateArLegend();
  } else if (renderer.xr.isPresenting) {
    hideDimFrame();
  }
  updateArHud();
}

export function updateArHud() {
  const ctx = hudCtx;
  const w = hudCanvas.width;
  const h = hudCanvas.height;
  const primary = getPrimaryPart();
  if (!primary) return;

  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = 'rgba(14, 17, 23, 0.88)';
  ctx.strokeStyle = state.positionLocked ? 'rgba(255, 107, 129, 0.65)' : 'rgba(255, 255, 255, 0.25)';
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
  ctx.fillStyle = '#ffa502';
  ctx.fillText(`Teil: ${partLabel}`, 30, 50);

  ctx.fillStyle = '#7bed9f';
  ctx.fillText(`Kachel: ${tileCm} cm`, 495, 50);

  ctx.fillStyle = '#70a1ff';
  ctx.fillText(`Politur: ${finishStr}`, 765, 50);

  ctx.font = '24px sans-serif';
  ctx.fillStyle = '#f1f2f6';
  ctx.fillText(`B×H×T: ${dimsStr}`, 30, 100);

  ctx.fillStyle = '#eccc68';
  ctx.fillText(`Maserung: ${primary.uvRotationDeg}°`, 495, 100);

  ctx.fillStyle = '#74b9ff';
  ctx.fillText(`Licht: ${lightStr}`, 765, 100);

  ctx.font = '23px sans-serif';
  ctx.fillStyle = '#7bed9f';
  const shortMat = primary.materialLabel.length > 56 ? primary.materialLabel.slice(0, 53) + '...' : primary.materialLabel;
  ctx.fillText(`Material: ${shortMat}`, 30, 148);

  ctx.font = '22px sans-serif';
  ctx.fillStyle = state.positionLocked ? '#ff6b81' : '#7bed9f';
  const posText = state.positionLocked ? 'GESPERRT' : (state.plumbLockEnabled ? 'Lotrecht' : 'Frei im Raum');
  ctx.fillText(`Pos: ${posText}`, 30, 198);

  ctx.fillStyle = '#dfe4ea';
  ctx.fillText(`Absenk: ${sinkCmStr} cm`, 255, 198);

  ctx.fillStyle = state.slopeCalibrationActive ? '#ffa502' : '#74b9ff';
  ctx.fillText(`Gefälle: ${getSlopeSummaryText()}`, 495, 198);

  ctx.fillStyle = '#ffeaa7';
  ctx.fillText(`Undo: ${state.undoStack.length}/${MAX_UNDO_STEPS}`, 865, 198);

  if (state.hudHoldProgress > 0.05) {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
    drawRoundedRect(ctx, 30, 232, w - 60, 24, 10);
    ctx.fill();
    ctx.fillStyle = state.hudHoldLabel.includes('Undo') ? '#eccc68' : '#00d2ff';
    drawRoundedRect(ctx, 30, 232, Math.max(24, (w - 60) * state.hudHoldProgress), 24, 10);
    ctx.fill();
    ctx.font = 'bold 18px sans-serif';
    ctx.fillStyle = '#0e1117';
    ctx.fillText(state.hudHoldLabel, 48, 250);
  } else {
    ctx.font = '19px sans-serif';
    ctx.fillStyle = '#00d2ff';
    const laserInfo = (state.hoveredPartIndex >= 0 && state.modelParts[state.hoveredPartIndex])
      ? `Laser: ${state.modelParts[state.hoveredPartIndex].name}`
      : `L-Klick: ${state.arLegendVisible ? 'Alles ausblenden' : 'Legende zeigen'}`;
    ctx.fillText(laserInfo, 30, 250);

    ctx.fillStyle = '#a4b0be';
    ctx.fillText('|  Trigger: Klick=Teil / 0,6s=Reset  |  Kreuz oben (0,6s): Undo  |  A: Maserung  |  B: Politur', 300, 250);
  }

  hudTexture.needsUpdate = true;
}