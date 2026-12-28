import * as THREE from 'three';
import { slugify } from './config.js';
import { state, dom } from './state.js';
import { downloadBlob } from './archive.js';
import {
  camera,
  controls,
  dimFrameGroup,
  handleResize,
  modelGroup,
  renderer,
  scene,
  setPhotoView,
  updateDesktopView,
  updateSunLightPosition
} from './scene.js';
import { resetSlope, slopeGridMesh, slopeMarkersGroup, updateModelGroundPosition } from './ground.js';
import { computeModelBox } from './models.js';
import { getCurrentPage, onPageChange } from './pages.js';
import { orderCorners, solvePhotoCamera } from './photo-camera.js';
import { pushUndoSnapshot, showProjectNotice } from './project.js';

// ==========================================================================
// Fotomontage: der Stein maßstäblich in einem Foto der Grabstelle, ohne Brille
//
// Das Foto liegt als Bild hinter der durchsichtigen Zeichenfläche. Aus den vier Ecken der Grabstelle und ihren
// Maßen berechnet photo-camera.js die Kamera. Weltursprung ist dann die Mitte der Grabstelle, +z zeigt nach vorn.
//
// state.photo = { file, corners, widthCm, lengthCm, focal35, visible, autoPlace } oder null
// corners: bis zu vier Punkte { x, y } als Anteil des Fotos, werden der Reihe nach angetippt.
// autoPlace: Der Stein steht noch am Kopfende und wandert bei geänderten Maßen mit.
// ==========================================================================
const MAX_PHOTO_PX = 3000;
const PHOTO_QUALITY = 0.9;
const RESULT_QUALITY = 0.93;
const VIEW_MARGIN_PX = 14;
const MIN_VIEW_PX = 60;
const MAX_CORNER_ERROR = 0.008; // Anteil der Bilddiagonale
const MAX_DISTANCE_M = 25;
const LOUPE_ZOOM = 3;
const LOUPE_PX = 130;
const CORNER_NAMES = ['vorn links', 'vorn rechts', 'hinten rechts', 'hinten links'];
const SIZE_RANGE_CM = [20, 1000];
const DEFAULT_SIZE_CM = { widthCm: 80, lengthCm: 180 };

let solution = null; // Kamera zum Foto, siehe solvePhotoCamera
let viewRect = null; // Lage des Fotos im Fenster
let adjusting = false;
let photoToken = 0;
let shownFile = null; // Datei, die dom.photoImage gerade zeigt
let draggedCorner = -1;
let cornerKeySaved = false; // Pfeiltasten: ein Rückgängig-Schritt, solange die Ecke den Fokus behält
let orbitView = null; // Blick vor dem Foto, für die Rückkehr zur freien Ansicht

const isPhotoVisible = () => Boolean(state.photo?.visible);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const formatMeters = meters => meters.toFixed(1).replace('.', ',');

// ==========================================================================
// Foto lesen
// ==========================================================================
// Kleinbild-Brennweite aus den EXIF-Daten eines JPEG, sonst 0
async function readFocal35(file, width, height) {
  const view = new DataView(await file.slice(0, 256 * 1024).arrayBuffer());
  try {
    if (view.getUint16(0) !== 0xffd8) return 0;
    let offset = 2;
    while (view.getUint16(offset) !== 0xffe1 || view.getUint32(offset + 4) !== 0x45786966) {
      if (view.getUint8(offset) !== 0xff) return 0;
      offset += 2 + view.getUint16(offset + 2);
    }
    const tiff = offset + 10;
    const little = view.getUint16(tiff) === 0x4949;
    const readDirectory = start => {
      const count = view.getUint16(tiff + start, little);
      return new Map(Array.from({ length: count }, (_, i) => {
        const entry = tiff + start + 2 + i * 12;
        const isShort = view.getUint16(entry + 2, little) === 3;
        return [view.getUint16(entry, little), isShort ? view.getUint16(entry + 8, little) : view.getUint32(entry + 8, little)];
      }));
    };
    const exif = readDirectory(readDirectory(view.getUint32(tiff + 4, little)).get(0x8769));
    const focal = exif.get(0xa405) ?? 0;
    // Nach einem Zuschnitt gilt die Brennweite nicht mehr
    const [originalWidth, originalHeight] = [exif.get(0xa002), exif.get(0xa003)];
    const ratio = (a, b) => Math.max(a, b) / Math.min(a, b);
    const isCropped = originalWidth && originalHeight
      && Math.abs(ratio(originalWidth, originalHeight) / ratio(width, height) - 1) > 0.02;
    return focal >= 8 && focal <= 300 && !isCropped ? focal : 0;
  } catch {
    return 0; // unvollständige oder fremde EXIF-Daten
  }
}

async function showImage(blob) {
  const previousUrl = dom.photoImage.src;
  const url = URL.createObjectURL(blob);
  shownFile = blob;
  dom.photoImage.src = url;
  if (previousUrl) URL.revokeObjectURL(previousUrl);
  await dom.photoImage.decode();
  dom.photoLoupe.style.backgroundImage = `url("${url}")`;
}

// Verkleinert und neu gespeichert: spart Platz im Projekt und entfernt Aufnahmeort und andere Metadaten
async function preparePhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const { naturalWidth, naturalHeight } = image;
    const scale = Math.min(1, MAX_PHOTO_PX / Math.max(naturalWidth, naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(naturalWidth * scale);
    canvas.height = Math.round(naturalHeight * scale);
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    return {
      file: await canvasToFile(canvas, 'grabstelle.jpg', PHOTO_QUALITY),
      focal35: await readFocal35(file, naturalWidth, naturalHeight)
    };
  } catch {
    throw new Error('Das Foto kann nicht gelesen werden. Bitte als JPEG, PNG oder WebP speichern.');
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function canvasToFile(canvas, name, quality) {
  const blob = await new Promise(resolve => { canvas.toBlob(resolve, 'image/jpeg', quality); });
  if (!blob) throw new Error('Das Bild konnte nicht erzeugt werden.');
  return new File([blob], name, { type: 'image/jpeg' });
}

export async function loadPhoto(file) {
  if (state.undoInProgress) return;
  const token = ++photoToken;
  dom.errBox.textContent = '';
  dom.statusLine.textContent = `Lade Foto (${file.name})...`;
  try {
    const { file: photoFile, focal35 } = await preparePhoto(file);
    if (token !== photoToken) return;
    await showImage(photoFile);
    if (token !== photoToken) return;
    pushUndoSnapshot('Foto geladen');
    const { widthCm, lengthCm } = state.photo ?? DEFAULT_SIZE_CM;
    state.photo = { file: photoFile, corners: [], widthCm, lengthCm, focal35, visible: true, autoPlace: true };
    // Ein in der Brille gemessenes Gefälle gehört zu einem anderen Koordinatensystem
    if (state.slopeActive) resetSlope(false);
    updateSolution();
    showPhotoView();
    setAdjusting(true);
    showCornerStep();
  } catch (err) {
    if (token === photoToken) dom.errBox.textContent = err.message;
  }
}

export function deletePhoto() {
  if (!state.photo || state.undoInProgress) return;
  pushUndoSnapshot('Foto entfernt');
  removePhoto();
  dom.statusLine.textContent = 'Foto entfernt. „Rückgängig“ holt es mit Ecken und Maßen zurück.';
}

function removePhoto() {
  photoToken += 1;
  if (!state.photo) return;
  setAdjusting(false);
  setPhotoVisible(false);
  state.photo = null;
  solution = null;
  URL.revokeObjectURL(dom.photoImage.src);
  dom.photoImage.removeAttribute('src');
  shownFile = null;
  dom.photoLoupe.style.backgroundImage = '';
  syncPhotoUI();
}

// Rückgängig: saved = damaliges state.photo. „Foto: AN/AUS“ ist kein eigener Schritt und bleibt, wie es ist.
export async function restorePhotoState(saved) {
  draggedCorner = -1;
  cornerKeySaved = false;
  dom.photoLoupe.hidden = true;
  if (!saved) {
    removePhoto();
    return;
  }
  photoToken += 1;
  if (shownFile !== saved.file) await showImage(saved.file);
  const visible = state.photo?.visible ?? saved.visible;
  state.photo = { ...saved, visible, autoPlace: false }; // die Lage stellt undoLastAction her
  updateSolution();
  state.photo.autoPlace = saved.autoPlace;
  if (visible) showPhotoView();
}

// ==========================================================================
// Ansicht
// ==========================================================================
export function setPhotoVisible(visible) {
  if (!state.photo) return;
  state.photo.visible = visible;
  if (visible) {
    showPhotoView();
  } else {
    setAdjusting(false);
    document.documentElement.classList.remove('photo-mode');
    renderer.domElement.style.clipPath = '';
    renderer.domElement.style.opacity = '';
    setPhotoView(null);
    if (orbitView) {
      camera.position.copy(orbitView.position);
      controls.target.copy(orbitView.target);
      controls.update();
      orbitView = null;
    }
  }
  syncPhotoUI();
}

function showPhotoView() {
  orbitView ??= { position: camera.position.clone(), target: controls.target.clone() };
  document.documentElement.classList.add('photo-mode');
  setPhotoView(applyPhotoView);
  syncPhotoUI();
}

// Von updateDesktopView aufgerufen; area = freier Bereich neben oder über dem Menü
function applyPhotoView(area) {
  const { naturalWidth, naturalHeight } = dom.photoImage;
  const freeWidth = area.width - 2 * VIEW_MARGIN_PX;
  const freeHeight = area.height - 2 * VIEW_MARGIN_PX;
  if (!naturalWidth) return;
  // Menü ganz aufgezogen: Lage beibehalten, das Foto ist ohnehin verdeckt
  if (!viewRect || Math.min(freeWidth, freeHeight) >= MIN_VIEW_PX) {
    const scale = Math.max(MIN_VIEW_PX, Math.min(freeWidth / naturalWidth, freeHeight / naturalHeight) * naturalWidth) / naturalWidth;
    const width = naturalWidth * scale;
    const height = naturalHeight * scale;
    viewRect = { left: area.left + (area.width - width) / 2, top: area.top + (area.height - height) / 2, width, height };
  }

  const { left, top, width, height } = viewRect;
  [dom.photoImage, dom.photoCorners].forEach(({ style }) => {
    style.left = `${left}px`;
    style.top = `${top}px`;
    style.width = `${width}px`;
    style.height = `${height}px`;
  });
  renderer.domElement.style.clipPath = `inset(${top}px ${window.innerWidth - left - width}px ${window.innerHeight - top - height}px ${left}px)`;
  renderer.domElement.style.opacity = solution ? (adjusting ? '0.5' : '') : '0';
  applyPhotoCamera();
  camera.setViewOffset(width, height, -left, -top, window.innerWidth, window.innerHeight);
}

function applyPhotoCamera() {
  if (!solution) return;
  const [right, up, back] = [solution.right, solution.up, solution.back].map(v => new THREE.Vector3(...v));
  camera.position.set(...solution.position);
  camera.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, up, back));
  camera.fov = solution.fovDeg;
  camera.updateMatrixWorld();
}

// ==========================================================================
// Grabstelle: Ecken und Maße
// ==========================================================================
function updateSolution() {
  const { corners, widthCm, lengthCm, focal35 } = state.photo;
  const ordered = corners.length === 4 ? orderCorners(corners) : null;
  solution = ordered && solvePhotoCamera({
    corners: ordered,
    width: dom.photoImage.naturalWidth,
    height: dom.photoImage.naturalHeight,
    widthMeters: widthCm / 100,
    lengthMeters: lengthCm / 100,
    focal35
  });
  if (solution && state.photo.autoPlace) placeAtHead();
  if (isPhotoVisible()) updateDesktopView();
  drawCorners();
  syncPhotoUI();
}

export function setGraveSize(key, value) {
  if (!state.photo || !Number.isFinite(value)) return;
  state.photo[key] = clamp(value, ...SIZE_RANGE_CM);
  updateSolution();
}

const getNextCornerText = count => `Ecke ${count + 1} von 4 antippen: ${CORNER_NAMES[count]}`;

// Auf dem Handy ist bei zugeklapptem Menü nur die Statuszeile zu sehen
function showCornerStep() {
  const count = state.photo.corners.length;
  dom.statusLine.textContent = count < 4 ? getNextCornerText(count) : 'Ecken gesetzt – Maße prüfen, dann „Ecken fertig“.';
}

function getPhotoInfo() {
  if (!state.photo) return 'Foto schräg von vorn aufnehmen, sodass alle vier Ecken der Grabstelle zu sehen sind. Das Foto bleibt auf diesem Gerät und in der Projektdatei.';
  const count = state.photo.corners.length;
  if (count < 4) {
    return `${getNextCornerText(count)}. „Vorn“ ist das Fußende, der Stein steht hinten. Gedrückt halten zeigt die Lupe.`;
  }
  if (!solution) return 'Die vier Ecken ergeben keine Grabstelle. Bitte prüfen, ob jede Ecke am richtigen Platz sitzt.';
  if (solution.error > MAX_CORNER_ERROR) return 'Ecken und Maße passen nicht gut zusammen (gelbe Linie). Bitte beides prüfen, sonst stimmt die Größe des Steins nicht.';
  const [x, y, z] = solution.position;
  const source = state.photo.focal35 ? 'aus dem Foto gelesen' : 'geschätzt';
  return `Berechnet: Kamera ${formatMeters(y)} m hoch, ${formatMeters(Math.hypot(x, z))} m von der Grabmitte entfernt, Brennweite ${source}.`;
}

const cornerButtons = CORNER_NAMES.map((name, idx) => {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `photo-corner${idx >= 2 ? ' back' : ''}`;
  btn.setAttribute('aria-label', `Ecke ${name}, mit den Pfeiltasten verschieben`);
  const label = document.createElement('span');
  label.textContent = name;
  btn.append(label);
  btn.addEventListener('keydown', (e) => {
    const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!direction) return;
    e.preventDefault();
    if (state.undoInProgress) return;
    if (!cornerKeySaved) pushUndoSnapshot(`Ecke ${name} verschoben`);
    cornerKeySaved = true;
    const { x, y } = state.photo.corners[idx];
    const pixels = e.shiftKey ? 10 : 1;
    moveCorner(idx, x + direction[0] * pixels / viewRect.width, y + direction[1] * pixels / viewRect.height);
  });
  btn.addEventListener('blur', () => { cornerKeySaved = false; });
  return btn;
});

// idx = Zahl der Ecken fügt eine neue hinzu
function moveCorner(idx, x, y) {
  const corners = [...state.photo.corners];
  corners[idx] = { x: clamp(x, 0, 1), y: clamp(y, 0, 1) };
  state.photo.corners = corners;
  updateSolution();
}

const toPoints = corners => corners.map(({ x, y }) => `${x * 100},${y * 100}`).join(' ');

// Weiß: gesetzte Ecken. Gelb: was die berechnete Kamera daraus macht, nur bei deutlicher Abweichung sichtbar.
function drawCorners() {
  if (!state.photo) return;
  const { corners, widthCm, lengthCm } = state.photo;
  cornerButtons.forEach((btn, idx) => {
    const corner = corners[idx];
    btn.hidden = !corner;
    if (!corner) return;
    btn.style.left = `${corner.x * 100}%`;
    btn.style.top = `${corner.y * 100}%`;
  });
  dom.photoOutline.setAttribute('points', toPoints(corners));
  const w = widthCm / 200;
  const l = lengthCm / 200;
  const isOff = solution?.error > MAX_CORNER_ERROR;
  dom.photoSolvedOutline.setAttribute('points', isOff
    ? toPoints([solution.project(-w, 0, l), solution.project(w, 0, l), solution.project(w, 0, -l), solution.project(-w, 0, -l)])
    : '');
}

export function setAdjusting(enabled) {
  adjusting = Boolean(enabled && isPhotoVisible());
  dom.photoCorners.hidden = !adjusting;
  dom.photoLoupe.hidden = true;
  if (isPhotoVisible()) {
    drawCorners();
    updateDesktopView();
  }
  syncPhotoUI();
}

export const isAdjustingPhoto = () => adjusting;

export function restartCorners() {
  if (!isPhotoVisible() || state.undoInProgress) return;
  pushUndoSnapshot('Ecken neu gesetzt');
  state.photo.corners = [];
  updateSolution();
  setAdjusting(true);
  showCornerStep();
}

// Die ersten vier Druckpunkte setzen die Ecken der Reihe nach, danach bewegt jeder die nächstgelegene.
// Bis zum Loslassen lässt sich nachziehen, die Lupe zeigt die Stelle unter dem Finger.
function initCornerDrag() {
  const move = (e) => {
    const x = clamp((e.clientX - viewRect.left) / viewRect.width, 0, 1);
    const y = clamp((e.clientY - viewRect.top) / viewRect.height, 0, 1);
    moveCorner(draggedCorner, x, y);

    const { style } = dom.photoLoupe;
    const px = x * viewRect.width;
    const py = y * viewRect.height;
    const above = viewRect.top + py > LOUPE_PX + 50;
    style.left = `${clamp(viewRect.left + px, LOUPE_PX / 2, window.innerWidth - LOUPE_PX / 2) - viewRect.left}px`;
    style.top = `${py + (above ? -LOUPE_PX / 2 - 40 : LOUPE_PX / 2 + 40)}px`;
    style.backgroundSize = `${viewRect.width * LOUPE_ZOOM}px ${viewRect.height * LOUPE_ZOOM}px`;
    style.backgroundPosition = `${LOUPE_PX / 2 - px * LOUPE_ZOOM}px ${LOUPE_PX / 2 - py * LOUPE_ZOOM}px`;
    dom.photoLoupe.hidden = false;
  };
  const end = () => {
    if (draggedCorner < 0) return;
    showCornerStep();
    draggedCorner = -1;
    dom.photoLoupe.hidden = true;
  };

  dom.photoCorners.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || e.button !== 0 || state.undoInProgress) return;
    const { corners } = state.photo;
    const distances = corners.map(({ x, y }) => Math.hypot(
      viewRect.left + x * viewRect.width - e.clientX,
      viewRect.top + y * viewRect.height - e.clientY
    ));
    const isNew = corners.length < 4;
    draggedCorner = isNew ? corners.length : distances.indexOf(Math.min(...distances));
    pushUndoSnapshot(`Ecke ${CORNER_NAMES[draggedCorner]} ${isNew ? 'gesetzt' : 'verschoben'}`);
    dom.photoCorners.setPointerCapture(e.pointerId);
    move(e);
  });
  dom.photoCorners.addEventListener('pointermove', (e) => { if (e.isPrimary && draggedCorner >= 0) move(e); });
  dom.photoCorners.addEventListener('pointerup', end);
  dom.photoCorners.addEventListener('pointercancel', end);
}

// ==========================================================================
// Stein auf der Grabstelle bewegen
// ==========================================================================
// Kleine Modelle bündig ans Kopfende, ganze Grabanlagen in die Mitte
function placeAtHead() {
  if (state.positionLocked || state.modelParts.length === 0) return;
  const box = computeModelBox();
  if (box.isEmpty()) return;
  const length = state.photo.lengthCm / 100;
  const isWholeGrave = box.max.z - box.min.z > length * 0.6;
  modelGroup.rotation.set(0, 0, 0);
  modelGroup.position.set(
    -(box.min.x + box.max.x) / 2,
    0,
    isWholeGrave ? -(box.min.z + box.max.z) / 2 : -length / 2 - box.min.z
  );
  updateModelGroundPosition();
  updateSunLightPosition();
  syncPhotoUI();
}

const rejectIfLocked = () => {
  if (state.positionLocked) dom.statusLine.textContent = 'Position ist gesperrt (Seite „Positionierung“).';
  return state.positionLocked;
};

export function resetPhotoPlacement() {
  if (!state.photo || rejectIfLocked()) return;
  pushUndoSnapshot('Stein ans Kopfende gestellt');
  state.photo.autoPlace = true;
  placeAtHead();
}

export function placeNewModelInPhoto() {
  if (state.photo?.autoPlace) placeAtHead();
}

function getYawDeg() {
  const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(modelGroup.quaternion);
  return THREE.MathUtils.radToDeg(Math.atan2(forward.x, forward.z));
}

export function setPhotoYaw(deg) {
  if (!state.photo || rejectIfLocked()) return;
  state.photo.autoPlace = false;
  modelGroup.rotateOnWorldAxis(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(deg - getYawDeg()));
  if (state.plumbLockEnabled) modelGroup.rotation.set(0, THREE.MathUtils.degToRad(deg), 0);
  syncPhotoUI();
}

// Der Fußpunkt des Steins folgt dem Zeiger. So klappt es auch, wenn man ihn oberhalb des Horizonts anfasst.
function initModelDrag() {
  const raycaster = new THREE.Raycaster();
  const ground = new THREE.Plane();
  const target = new THREE.Vector3();
  let drag = null;

  renderer.domElement.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary) { drag = null; return; }
    if (e.button !== 0 || !isPhotoVisible() || !solution || renderer.xr.isPresenting || state.inscriptionPlaceMode) return;
    const foot = modelGroup.position.clone().project(camera);
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, foot, active: false };
    ground.setFromNormalAndCoplanarPoint(state.groundNormal, modelGroup.position);
    renderer.domElement.setPointerCapture(e.pointerId);
  });

  renderer.domElement.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (!drag.active) {
      // Gleiche Schwelle wie beim Anklicken von Bauteilen (main.js)
      if (Math.hypot(dx, dy) <= (e.pointerType === 'touch' ? 12 : 5)) return;
      if (rejectIfLocked()) { drag = null; return; }
      pushUndoSnapshot('Stein im Foto verschoben');
      state.photo.autoPlace = false;
      drag.active = true;
    }
    raycaster.setFromCamera(new THREE.Vector2(
      drag.foot.x + dx / window.innerWidth * 2,
      drag.foot.y - dy / window.innerHeight * 2
    ), camera);
    if (!raycaster.ray.intersectPlane(ground, target) || target.distanceTo(camera.position) > MAX_DISTANCE_M) return;
    modelGroup.position.copy(target);
    if (state.plumbLockEnabled) updateModelGroundPosition();
  });

  const end = (e) => { if (drag?.id === e.pointerId) drag = null; };
  renderer.domElement.addEventListener('pointerup', end);
  renderer.domElement.addEventListener('pointercancel', end);
}

// ==========================================================================
// Fertiges Bild
// ==========================================================================
function renderPhotoMontage() {
  const { naturalWidth: width, naturalHeight: height } = dom.photoImage;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(dom.photoImage, 0, 0);

  const hidden = [dimFrameGroup, slopeGridMesh, slopeMarkersGroup].filter(object => object.visible);
  hidden.forEach(object => { object.visible = false; });
  try {
    renderer.setPixelRatio(1);
    renderer.setSize(width, height, false);
    applyPhotoCamera();
    camera.aspect = width / height;
    camera.clearViewOffset();
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
    ctx.drawImage(renderer.domElement, 0, 0, width, height);
  } finally {
    hidden.forEach(object => { object.visible = true; });
    handleResize();
    renderer.render(scene, camera);
  }
  return canvas;
}

export async function savePhotoMontage() {
  dom.errBox.textContent = '';
  try {
    if (!isPhotoVisible() || !solution) throw new Error('Bitte zuerst ein Foto laden und die Ecken setzen.');
    if (renderer.xr.isPresenting) throw new Error('Bitte zuerst die AR/VR-Sitzung beenden.');
    const variant = state.variants.length > 1 ? `-variante-${state.activeVariant.name.toLowerCase()}` : '';
    const name = `${slugify(dom.projectNameInput.value, 'fotomontage')}${variant}.jpg`;
    downloadBlob(await canvasToFile(renderPhotoMontage(), name, RESULT_QUALITY), name);
    showProjectNotice(`Bild gespeichert: ${name}`);
  } catch (err) {
    dom.errBox.textContent = `Bild konnte nicht gespeichert werden: ${err.message}`;
  }
}

// ==========================================================================
// Projektdatei
// ==========================================================================
export function serializePhoto(addFile) {
  if (!state.photo) return null;
  const { file, ...settings } = state.photo;
  return { ...settings, file: addFile('foto', file) };
}

export async function restorePhoto(saved, openFile, warnings) {
  removePhoto();
  const token = photoToken;
  const file = await openFile(saved?.file);
  if (!file) return;
  const isValid = Array.isArray(saved.corners) && saved.corners.length <= 4
    && saved.corners.every(c => Number.isFinite(c?.x) && Number.isFinite(c?.y))
    && [saved.widthCm, saved.lengthCm].every(Number.isFinite);
  try {
    if (!isValid) throw new Error('unvollständige Angaben');
    await showImage(file);
    if (token !== photoToken) return;
    state.photo = {
      file,
      corners: saved.corners.map(({ x, y }) => ({ x: clamp(x, 0, 1), y: clamp(y, 0, 1) })),
      widthCm: clamp(saved.widthCm, ...SIZE_RANGE_CM),
      lengthCm: clamp(saved.lengthCm, ...SIZE_RANGE_CM),
      focal35: Number.isFinite(saved.focal35) ? saved.focal35 : 0,
      visible: saved.visible !== false,
      autoPlace: false // die Lage steht schon im Projekt
    };
    updateSolution();
    state.photo.autoPlace = Boolean(saved.autoPlace);
    if (state.photo.visible) showPhotoView();
  } catch (err) {
    warnings.push(`Foto der Grabstelle konnte nicht geladen werden (${err.message}).`);
  }
}

// ==========================================================================
// Bedienfeld
// ==========================================================================
export function syncPhotoUI() {
  const { photo } = state;
  dom.photoSetup.hidden = !photo;
  dom.photoRemoveBtn.disabled = !photo;
  dom.photoToggleBtn.disabled = !photo;
  dom.photoToggleBtn.textContent = `Foto: ${photo?.visible ? 'AN' : 'AUS'}`;
  dom.photoToggleBtn.classList.toggle('active', isPhotoVisible());
  dom.photoInfo.textContent = getPhotoInfo();
  if (!photo) return;
  [[dom.graveWidthInput, photo.widthCm], [dom.graveLengthInput, photo.lengthCm]].forEach(([input, value]) => {
    if (document.activeElement !== input) input.value = String(value);
  });
  dom.photoAdjustBtn.textContent = adjusting ? 'Ecken fertig' : 'Ecken anpassen';
  dom.photoAdjustBtn.classList.toggle('active', adjusting);
  dom.photoAdjustBtn.disabled = !photo.visible;
  dom.photoRestartBtn.disabled = !photo.visible || photo.corners.length === 0;
  dom.photoSaveBtn.disabled = !photo.visible || !solution;
  const yaw = Math.round(getYawDeg());
  dom.photoYawSlider.value = String(yaw);
  dom.photoYawVal.textContent = `${yaw}°`;
}

export function initPhoto() {
  dom.photoCorners.append(...cornerButtons);
  initCornerDrag();
  initModelDrag();
  onPageChange(() => {
    if (getCurrentPage() === 'photo') syncPhotoUI();
    else if (adjusting) setAdjusting(false);
  });
  syncPhotoUI();
}
