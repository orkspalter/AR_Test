import * as THREE from 'three';
import { drawRoundedRect } from './config.js';
import { state, dom } from './state.js';
import { hudChanged } from './events.js';
import { dimFrameGroup, pivotGroup } from './scene.js';

// ==========================================================================
// Maße des Modells: Berechnung, Anzeige und Maßrahmen
// ==========================================================================
// Bounding-Box im Lokalraum von modelGroup – unabhängig davon, wo das Modell steht oder ob es gegriffen ist
export function computeModelBox() {
  const box = new THREE.Box3();
  const partBox = new THREE.Box3();
  const matrix = new THREE.Matrix4();
  pivotGroup.updateMatrix();
  state.modelParts.forEach(({ mesh }) => {
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    mesh.updateMatrix();
    matrix.multiplyMatrices(pivotGroup.matrix, mesh.matrix);
    box.union(partBox.copy(mesh.geometry.boundingBox).applyMatrix4(matrix));
  });
  return box;
}

export function getOrientedDimensionsCm() {
  const box = computeModelBox();
  if (box.isEmpty()) return state.rawSizeCm.clone();
  const sizeMeters = new THREE.Vector3();
  box.getSize(sizeMeters);
  return sizeMeters.multiplyScalar(100);
}

export function getDimensionSummaryCm() {
  const dims = getOrientedDimensionsCm();
  const sx = dims.x.toFixed(1).replace('.', ',');
  const sy = dims.y.toFixed(1).replace('.', ',');
  const sz = dims.z.toFixed(1).replace('.', ',');
  return `${sx} × ${sy} × ${sz} cm`;
}

export function refreshDimensionReadout() {
  const partCount = state.modelParts.length;
  const partInfo = !state.customerMode && partCount > 1 ? ` | Bauteile: ${partCount}` : '';
  dom.dims.textContent = `Maße (B×H×T): ${getDimensionSummaryCm()}${partInfo}`;
}

function createMeasureSprite(text) {
  const c = document.createElement('canvas');
  c.width = 360;
  c.height = 76;
  const ctx = c.getContext('2d');

  ctx.fillStyle = 'rgba(10, 14, 22, 0.86)';
  ctx.strokeStyle = '#00d2ff';
  ctx.lineWidth = 3;
  drawRoundedRect(ctx, 4, 4, c.width - 8, c.height - 8, 14);
  ctx.fill();
  ctx.stroke();

  ctx.font = 'bold 30px sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, c.width / 2, c.height / 2 + 2);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, depthTest: false });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(0.24, 0.05, 1);
  sprite.renderOrder = 998;
  return sprite;
}

export function updateDimensionFrame() {
  while (dimFrameGroup.children.length > 0) {
    const child = dimFrameGroup.children[0];
    if (child.geometry) child.geometry.dispose();
    if (child.material) {
      if (child.material.map) child.material.map.dispose();
      child.material.dispose();
    }
    dimFrameGroup.remove(child);
  }

  dimFrameGroup.visible = state.dimFrameVisible;
  if (!state.dimFrameVisible) return;

  const box = computeModelBox();

  if (box.isEmpty()) return;

  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  const edges = new THREE.EdgesGeometry(new THREE.BoxGeometry(size.x, size.y, size.z));
  const line = new THREE.LineSegments(
    edges,
    new THREE.LineBasicMaterial({ color: 0x00d2ff, transparent: true, opacity: 0.85 })
  );
  line.position.copy(center);
  dimFrameGroup.add(line);

  const wCm = (size.x * 100).toFixed(1).replace('.', ',');
  const hCm = (size.y * 100).toFixed(1).replace('.', ',');
  const dCm = (size.z * 100).toFixed(1).replace('.', ',');

  const wLabel = createMeasureSprite(`B: ${wCm} cm`);
  wLabel.position.set(center.x, box.min.y + 0.03, box.max.z + 0.05);
  dimFrameGroup.add(wLabel);

  const hLabel = createMeasureSprite(`H: ${hCm} cm`);
  hLabel.position.set(box.max.x + 0.13, center.y, box.max.z);
  dimFrameGroup.add(hLabel);

  const dLabel = createMeasureSprite(`T: ${dCm} cm`);
  dLabel.position.set(box.max.x + 0.13, box.min.y + 0.03, center.z);
  dimFrameGroup.add(dLabel);
}

export function setDimFrameVisible(visible) {
  state.dimFrameVisible = Boolean(visible);
  dom.dimFrameBtn.classList.toggle('active', state.dimFrameVisible);
  dom.dimFrameBtn.textContent = `Maßrahmen: ${state.dimFrameVisible ? 'AN' : 'AUS'}`;
  updateDimensionFrame();
  if (state.modelParts.length > 0) hudChanged();
}
