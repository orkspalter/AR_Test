import * as THREE from 'three';
import { WORLD_Z_AXIS, clamp01 } from './config.js';
import { state, dom } from './state.js';
import { scene, shadowPlane, dimFrameGroup, modelGroup, getModelWorldPosition, isModelOnlyView } from './scene.js';
import { updateArHud } from './hud.js';
import { pushUndoSnapshot } from './project.js';
import { syncInscriptionClipping } from './inscription.js';

export const groundClipPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

function createSlopeGridTexture() {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 512, 512);
  ctx.fillStyle = 'rgba(0, 180, 220, 0.14)';
  ctx.fillRect(0, 0, 512, 512);
  ctx.strokeStyle = 'rgba(0, 220, 255, 0.50)';
  ctx.lineWidth = 2;
  const step = 64;
  for (let i = 0; i <= 512; i += step) {
    ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, 512); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(512, i); ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(0, 235, 255, 0.90)';
  ctx.lineWidth = 6;
  ctx.strokeRect(3, 3, 506, 506);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export const slopeGridMesh = new THREE.Mesh(
  new THREE.PlaneGeometry(2.2, 2.2),
  new THREE.MeshBasicMaterial({
    map: createSlopeGridTexture(),
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
    side: THREE.DoubleSide
  })
);
slopeGridMesh.visible = false;

export const slopeMarkersGroup = new THREE.Group();

export function initGround() {
  if (slopeGridMesh.parent !== scene) scene.add(slopeGridMesh);
  if (slopeMarkersGroup.parent !== scene) scene.add(slopeMarkersGroup);
}

export function getGroundHeightAt(x, z) {
  if (!state.slopeActive || Math.abs(state.groundNormal.y) < 0.05) return 0;
  return (
    state.groundNormal.dot(state.groundAnchor)
    - state.groundNormal.x * x
    - state.groundNormal.z * z
  ) / state.groundNormal.y;
}

export function isClippingActiveNow() {
  return state.groundClipEnabled && (state.slopeActive || state.sinkDepthMeters > 0.0005);
}

export function applyClippingStateToMaterials(forceUpdate = false) {
  const active = isClippingActiveNow();
  groundClipPlane.setFromNormalAndCoplanarPoint(state.groundNormal, state.groundAnchor);
  if (forceUpdate || active !== state.lastClippingActive) {
    state.lastClippingActive = active;
    state.modelParts.forEach(p => {
      p.material.clippingPlanes = active ? [groundClipPlane] : [];
      p.material.clipShadows = active;
      p.material.needsUpdate = true;
    });
  }
  syncInscriptionClipping();
}

export function updateModelGroundPosition() {
  const groundY = getGroundHeightAt(modelGroup.position.x, modelGroup.position.z);
  modelGroup.position.y = groundY - state.sinkDepthMeters;
}

export function setSinkDepthMeters(meters) {
  state.sinkDepthMeters = meters;
  if (state.plumbLockEnabled) updateModelGroundPosition();
  syncSlopeUI();
}

export function clearSlopeMarkers() {
  while (slopeMarkersGroup.children.length > 0) {
    const ch = slopeMarkersGroup.children[0];
    if (ch.geometry) ch.geometry.dispose();
    if (ch.material) ch.material.dispose();
    slopeMarkersGroup.remove(ch);
  }
}

export function rebuildSlopeMarkers() {
  clearSlopeMarkers();
  const colors = [0x2ed573, 0xffa502, 0x00d2ff];
  state.slopePoints.forEach((pt, idx) => {
    const marker = new THREE.Mesh(
      new THREE.SphereGeometry(0.022, 16, 16),
      new THREE.MeshBasicMaterial({ color: colors[idx % colors.length], depthTest: false })
    );
    marker.position.copy(pt);
    marker.renderOrder = 990;
    slopeMarkersGroup.add(marker);
  });

  if (state.slopePoints.length === 3) {
    const verts = new Float32Array([
      state.slopePoints[0].x, state.slopePoints[0].y + 0.002, state.slopePoints[0].z,
      state.slopePoints[1].x, state.slopePoints[1].y + 0.002, state.slopePoints[1].z,
      state.slopePoints[2].x, state.slopePoints[2].y + 0.002, state.slopePoints[2].z
    ]);
    const triGeom = new THREE.BufferGeometry();
    triGeom.setAttribute('position', new THREE.BufferAttribute(verts, 3));
    const triMesh = new THREE.Mesh(
      triGeom,
      new THREE.MeshBasicMaterial({
        color: 0x00d2ff, transparent: true, opacity: 0.22,
        side: THREE.DoubleSide, depthWrite: false
      })
    );
    slopeMarkersGroup.add(triMesh);
  }
}

export function updateSlopeVisuals() {
  const { x: gx, z: gz } = getModelWorldPosition();
  const gy = getGroundHeightAt(gx, gz);

  shadowPlane.position.set(gx, gy, gz).addScaledVector(state.groundNormal, 0.0015);
  shadowPlane.quaternion.setFromUnitVectors(WORLD_Z_AXIS, state.groundNormal);

  const hideHelpers = isModelOnlyView();
  slopeMarkersGroup.visible = !hideHelpers;
  const showRefPlane = !hideHelpers && (state.slopeActive || state.sinkDepthMeters > 0.001);
  slopeGridMesh.visible = showRefPlane;
  if (showRefPlane) {
    slopeGridMesh.position.set(gx, gy, gz).addScaledVector(state.groundNormal, 0.002);
    slopeGridMesh.quaternion.setFromUnitVectors(WORLD_Z_AXIS, state.groundNormal);
  }
}

export function getSlopeSummaryText() {
  if (state.slopeCalibrationActive) {
    return `Punkt ${state.slopePoints.length + 1}/3 antippen`;
  }
  if (!state.slopeActive) return 'eben';
  return `${state.slopeAngleDeg.toFixed(1).replace('.', ',')}° (${state.slopeGradePct.toFixed(1).replace('.', ',')}%)`;
}

export function syncSlopeUI() {
  const sinkCm = state.sinkDepthMeters * 100;
  dom.sinkDepthSlider.value = sinkCm.toFixed(1);
  dom.sinkDepthVal.textContent = `${sinkCm.toFixed(1).replace('.', ',')} cm`;

  dom.groundClipBtn.classList.toggle('active', state.groundClipEnabled);
  dom.groundClipBtn.textContent = `Bodenschnitt: ${state.groundClipEnabled ? 'AN' : 'AUS'}`;

  dom.slopeCalibBtn.classList.toggle('active', state.slopeCalibrationActive);
  dom.slopeCalibBtn.textContent = state.slopeCalibrationActive
    ? `Abbrechen (${state.slopePoints.length}/3)`
    : 'Messen (3 Punkte)';

  if (state.slopeCalibrationActive) {
    dom.slopeInfo.textContent = `Messung läuft: Bodenpunkt ${state.slopePoints.length + 1}/3 mit Controller-Spitze + Trigger antippen`;
  } else if (state.slopeActive) {
    dom.slopeInfo.textContent = `Gefälle: ${state.slopeAngleDeg.toFixed(1).replace('.', ',')}° (${state.slopeGradePct.toFixed(1).replace('.', ',')} %)`;
  } else {
    dom.slopeInfo.textContent = 'Boden: eben';
  }

  applyClippingStateToMaterials();
  updateSlopeVisuals();
  if (state.modelParts.length > 0) updateArHud();
}

// Bricht eine laufende Messung ab; ein zuvor übernommenes Gefälle behält seine Messpunkte
export function cancelSlopeCalibration() {
  state.slopeCalibrationActive = false;
  state.slopePoints = state.activeSlopePoints.map(p => p.clone());
  rebuildSlopeMarkers();
  syncSlopeUI();
}

export function resetSlope(saveUndo = true) {
  if (saveUndo) pushUndoSnapshot('Gefälle zurückgesetzt');
  state.slopeCalibrationActive = false;
  state.slopeActive = false;
  state.slopePoints = [];
  state.activeSlopePoints = [];
  state.groundNormal.set(0, 1, 0);
  state.groundAnchor.set(0, 0, 0);
  state.slopeAngleDeg = 0;
  state.slopeGradePct = 0;
  clearSlopeMarkers();
  if (state.plumbLockEnabled) updateModelGroundPosition();
  syncSlopeUI();
  dom.statusLine.textContent = 'Bodenebene zurückgesetzt (eben, Y = 0)';
}

export function recordSlopePoint(worldPos) {
  if (state.slopePoints.length > 0) {
    const last = state.slopePoints[state.slopePoints.length - 1];
    if (last.distanceTo(worldPos) < 0.08) {
      dom.statusLine.textContent = 'Punkt zu nah am vorherigen – bitte weiter versetzt auf dem Boden antippen.';
      updateArHud();
      return;
    }
  }

  state.slopePoints.push(worldPos.clone());
  rebuildSlopeMarkers();

  if (state.slopePoints.length < 3) {
    syncSlopeUI();
    dom.statusLine.textContent = `Bodenpunkt ${state.slopePoints.length}/3 erfasst – noch ${3 - state.slopePoints.length} Punkt(e) auf dem Boden antippen.`;
    return;
  }

  const v1 = new THREE.Vector3().subVectors(state.slopePoints[1], state.slopePoints[0]);
  const v2 = new THREE.Vector3().subVectors(state.slopePoints[2], state.slopePoints[0]);
  const n = new THREE.Vector3().crossVectors(v1, v2);

  if (n.length() < 0.0005) {
    state.slopePoints.pop();
    rebuildSlopeMarkers();
    syncSlopeUI();
    dom.statusLine.textContent = 'Punkte liegen fast auf einer Linie – bitte 3. Punkt seitlich versetzt antippen.';
    return;
  }

  n.normalize();
  if (n.y < 0) n.negate();

  const angleRad = Math.acos(clamp01(n.y));
  const angleDeg = THREE.MathUtils.radToDeg(angleRad);
  if (angleDeg > 45) {
    cancelSlopeCalibration();
    dom.statusLine.textContent = `Steigung (${angleDeg.toFixed(0)}°) zu extrem – bitte nur flache Bodenpunkte erfassen.`;
    return;
  }

  pushUndoSnapshot('3-Punkt-Gefälle gesetzt');
  state.groundNormal.copy(n);
  state.groundAnchor.copy(state.slopePoints[0]).add(state.slopePoints[1]).add(state.slopePoints[2]).divideScalar(3);
  state.slopeAngleDeg = angleDeg;
  state.slopeGradePct = Math.tan(angleRad) * 100;
  state.slopeActive = true;
  state.activeSlopePoints = state.slopePoints.map(p => p.clone());
  state.slopeCalibrationActive = false;

  if (state.plumbLockEnabled) updateModelGroundPosition();
  syncSlopeUI();
  dom.statusLine.textContent = `Gefälle übernommen: ${state.slopeAngleDeg.toFixed(1).replace('.', ',')}° (${state.slopeGradePct.toFixed(1).replace('.', ',')} %)`;
}

// Bild für die Ausgabe zeichnen, ohne Maßrahmen und Gefälle-Hilfen
export function renderWithoutGuides(render) {
  const hidden = [dimFrameGroup, slopeGridMesh, slopeMarkersGroup].filter(object => object.visible);
  hidden.forEach(object => { object.visible = false; });
  try {
    render();
  } finally {
    hidden.forEach(object => { object.visible = true; });
  }
}
