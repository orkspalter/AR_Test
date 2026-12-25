import * as THREE from 'three';
import { FINISH_PRESETS, MAX_UNDO_STEPS, drawRoundedRect } from './config.js';
import { state, dom, getPrimaryPart } from './state.js';
import { scene, getActiveLightingLabel } from './scene.js';
import { getSlopeSummaryText } from './ground.js';
import { getDimensionSummaryCm } from './models.js';

const hudCanvas = document.createElement('canvas');
hudCanvas.width = 1080;
hudCanvas.height = 320;
const hudCtx = hudCanvas.getContext('2d');

const hudTexture = new THREE.CanvasTexture(hudCanvas);
hudTexture.colorSpace = THREE.SRGBColorSpace;

const hudMaterial = new THREE.MeshBasicMaterial({
  map: hudTexture,
  transparent: true,
  depthTest: false,
  depthWrite: false,
  side: THREE.DoubleSide
});

export const arHudMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.50, 0.148), hudMaterial);
arHudMesh.position.set(0, -0.215, -0.65);
arHudMesh.rotation.x = -0.22;
arHudMesh.renderOrder = 999;
arHudMesh.frustumCulled = false;

const legendCanvas = document.createElement('canvas');
legendCanvas.width = 1160;
legendCanvas.height = 840;
const legendCtx = legendCanvas.getContext('2d');

const legendTexture = new THREE.CanvasTexture(legendCanvas);
legendTexture.colorSpace = THREE.SRGBColorSpace;

const legendMaterial = new THREE.MeshBasicMaterial({
  map: legendTexture,
  transparent: true,
  depthTest: false,
  depthWrite: false,
  side: THREE.DoubleSide
});

export const arLegendMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.56, 0.405), legendMaterial);
arLegendMesh.position.set(0, 0.055, -0.66);
arLegendMesh.rotation.x = -0.04;
arLegendMesh.renderOrder = 1000;
arLegendMesh.frustumCulled = false;
arLegendMesh.visible = state.arLegendVisible;

let hudAttachedToCamera = null;

export function attachHudToCamera(xrCam) {
  if (hudAttachedToCamera === xrCam) return;
  detachHudFromCamera();
  scene.add(xrCam);
  xrCam.add(arHudMesh);
  xrCam.add(arLegendMesh);
  hudAttachedToCamera = xrCam;
  updateArHud();
  if (state.arLegendVisible) updateArLegend();
}

export function detachHudFromCamera() {
  if (!hudAttachedToCamera) return;
  hudAttachedToCamera.remove(arHudMesh);
  hudAttachedToCamera.remove(arLegendMesh);
  scene.remove(hudAttachedToCamera);
  hudAttachedToCamera = null;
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
    ['L-Klick (Stick drücken)', 'Diese Steuerungs-Legende AN / AUS schalten'],
    ['Steuerkreuz unten', 'Blauen 3D-Maßrahmen (B × H × T) AN / AUS'],
    ['Steuerkreuz oben / seitlich', 'Kurz: Nächstes Material | 0,6 s halten: Rückgängig (Undo)']
  ], nextY);

  nextY = drawSection('RECHTER CONTROLLER', '#ffa502', [
    ['Laserstrahl + Trigger kurz', 'Anvisiertes Bauteil direkt auswählen'],
    ['R-Stick (Links / Rechts)', 'Modell drehen (gesperrt, wenn Position GESPERRT)'],
    ['R-Stick (Hoch / Runter)', 'Modell neigen (nur bei Lotrecht: AUS & Position: FREI)'],
    ['R-Klick (Stick drücken)', 'Aktives Bauteil der Reihe nach wechseln'],
    ['Taste A', 'Maserung (UV-Ausrichtung) um +45° drehen'],
    ['Taste B (auch X / Y)', 'Bearbeitung: Poliert → Satiniert → Spaltrau → PBR 1:1']
  ], nextY);

  const gripText = state.positionLocked
    ? 'GESPERRT (Position: GESPERRT im Menü lösen)'
    : (state.plumbLockEnabled
      ? 'Modell lotrecht über Boden verschieben & drehen'
      : 'Modell frei im 3D-Raum greifen & neigen');

  drawSection('BEIDE CONTROLLER', '#7bed9f', [
    ['Grip (Seitentaste halten)', gripText],
    ['Trigger (0,6 s / Doppelklick)', 'Modell 1,2 m vor dir absetzen (Schutz gegen Fehlklick)'],
    ['3-Punkt-Gefälle (Menü)', '3 Bodenpunkte mit Controller-Spitze + Trigger antippen']
  ], nextY);

  legendTexture.needsUpdate = true;
  arLegendMesh.visible = state.arLegendVisible;
}

export function toggleArLegend() {
  state.arLegendVisible = !state.arLegendVisible;
  dom.legendBtn.classList.toggle('active', state.arLegendVisible);
  dom.legendBtn.textContent = `AR-Legende: ${state.arLegendVisible ? 'AN' : 'AUS'}`;
  arLegendMesh.visible = state.arLegendVisible;
  if (state.arLegendVisible) updateArLegend();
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
  ctx.fillText(`Pos: ${state.positionLocked ? 'GESPERRT' : 'FREI'}`, 30, 198);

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
      : `L-Klick: Legende (${state.arLegendVisible ? 'AN' : 'AUS'})`;
    ctx.fillText(laserInfo, 30, 250);

    ctx.fillStyle = '#a4b0be';
    ctx.fillText('|  Trigger: Klick=Teil / 0,6s=Reset  |  Kreuz oben (0,6s): Undo  |  A: Maserung  |  B: Politur', 300, 250);
  }

  hudTexture.needsUpdate = true;
}