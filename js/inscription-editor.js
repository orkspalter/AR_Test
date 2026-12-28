import * as THREE from 'three';
import { state, dom } from './state.js';
import { isModelOnlyView, renderer } from './scene.js';
import { inscriptionsChanged, menuChanged, menuTabLeft, modelReset } from './events.js';
import { getMenuTab } from './menu-panel.js';
import { cancelSlopeCalibration } from './ground.js';
import { pushUndoSnapshot } from './undo.js';
import { getCurrentPage, onPageChange } from './pages.js';
import { importFont, isImportedFont, isMissingFont, removeFont } from './fonts.js';
import {
  INSCRIPTION_STYLES,
  MAX_INSCRIPTIONS,
  MAX_TEXT_LENGTH,
  computeLocalAnchorFromHit,
  findInscriptionAt,
  loadInscriptionImageAsset,
  pruneUnusedAssets,
  rebuildAllInscriptions,
  refreshInscription,
  setInscriptionRoll,
  showInscriptionFrame
} from './inscription.js';

// ==========================================================================
// Seite „Inschrift“: neue Inschriften platzieren, vorhandene auswählen und ändern
//
// Ohne Auswahl gelten die Felder für die nächste neue Inschrift, mit Auswahl wirken sie sofort auf dem Stein.
// ==========================================================================
const MAX_IMG_WARN_BYTES = 1.5 * 1024 * 1024;
const REDRAW_DELAY_MS = 30;
const XR_RESIZE_DELAY_MS = 250;
const XR_DEFAULT_TEXT = 'Neue Inschrift';
const GEOMETRY_FIELDS = new Set(['widthCm', 'heightCm', 'rollDeg']);
const HIT_TOLERANCE_M = 0.003; // Inschrift und Steinfläche liegen fast aufeinander
const DEFAULT_FONT = 'Georgia, serif';

let imageLoadToken = 0;
let draft = null; // Felder der neuen Inschrift, solange eine vorhandene bearbeitet wird
let shownId = null; // Inschrift, deren Werte in den Feldern stehen
let editedField = null; // Zusammenhängende Eingabe in einem Feld ist ein Rückgängig-Schritt
let redrawTimer = 0;
let redrawGeometry = false;

const readSlider = (slider, fallback) => {
  const value = parseFloat(slider.value);
  return Number.isFinite(value) ? value : fallback;
};

export const getEditedInscription = () => state.inscriptions.find(item => item.id === state.editingInscriptionId) ?? null;

export const getInscriptionLabel = item => (item.type === 'image'
  ? 'Ornament'
  : `„${item.text.trim().split(/\s*\n\s*/)[0].slice(0, 24)}“`);

// ==========================================================================
// Felder lesen und füllen
// ==========================================================================
function readFields() {
  return {
    text: dom.inscriptionTextInput.value,
    styleKey: dom.inscriptionStyleSelect.value,
    fontFamily: dom.inscriptionFontSelect.value,
    engraved: state.inscriptionEngraved,
    widthCm: readSlider(dom.inscriptionWidthSlider, 32),
    heightCm: readSlider(dom.inscriptionHeightSlider, 18),
    rollDeg: readSlider(dom.inscriptionRollSlider, 0)
  };
}

function fillFields(values) {
  dom.inscriptionTextInput.value = values.text;
  dom.inscriptionStyleSelect.value = values.styleKey;
  dom.inscriptionFontSelect.value = values.fontFamily;
  state.inscriptionEngraved = values.engraved;
  dom.inscriptionWidthSlider.value = String(values.widthCm);
  dom.inscriptionHeightSlider.value = String(values.heightCm);
  dom.inscriptionRollSlider.value = String(values.rollDeg);
}

function renderList(edited) {
  const focusedIdx = [...dom.inscriptionList.children].indexOf(document.activeElement);
  dom.inscriptionList.replaceChildren(...state.inscriptions.map(item => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = item === edited ? 'active' : '';
    btn.setAttribute('aria-pressed', String(item === edited));
    btn.textContent = getInscriptionLabel(item);
    btn.addEventListener('click', () => selectInscription(item === getEditedInscription() ? null : item));
    return btn;
  }));
  if (focusedIdx >= 0) dom.inscriptionList.children[focusedIdx]?.focus({ preventScroll: true });
}

// Gleicht Felder, Knöpfe und Rahmen mit dem Zustand ab, auch nach Rückgängig, Projekt- oder Modellwechsel
function syncInscriptionUI() {
  editedField = null;
  const item = getEditedInscription();
  if (item) {
    if (shownId === null) draft = readFields();
    fillFields(item);
  } else {
    if (shownId !== null && draft) fillFields(draft);
    draft = null;
    state.editingInscriptionId = null;
  }
  shownId = item?.id ?? null;
  syncInscriptionFrame();
  renderList(item);
  syncControls(item);
}

// In der Brille verschwindet der Rahmen zusammen mit dem Menü
export function syncInscriptionFrame() {
  showInscriptionFrame(isModelOnlyView() ? null : getEditedInscription());
}

function syncControls(item) {
  menuChanged();
  const placing = state.inscriptionPlaceMode;
  dom.inscriptionPlaceBtn.classList.toggle('active', placing);
  dom.inscriptionPlaceBtn.setAttribute('aria-pressed', String(placing));
  if (placing) dom.inscriptionPlaceBtn.textContent = 'Fläche anklicken… (Abbruch)';
  else dom.inscriptionPlaceBtn.textContent = item ? 'Verschieben' : 'Auf Stein platzieren';

  const engraved = state.inscriptionEngraved;
  dom.inscriptionEngravedBtn.classList.toggle('active', engraved);
  dom.inscriptionEngravedBtn.setAttribute('aria-pressed', String(engraved));
  dom.inscriptionEngravedBtn.textContent = `V-Schnitt: ${engraved ? 'AN' : 'AUS'}`;

  // Text bleibt Text und Bild bleibt Bild
  const isImage = item?.type === 'image';
  const hasPendingImage = Boolean(state.pendingInscriptionAssetId);
  dom.inscriptionTextInput.disabled = isImage;
  dom.inscriptionFontSelect.disabled = isImage;
  dom.inscriptionEngravedBtn.disabled = isImage;
  dom.inscriptionImgInput.disabled = item?.type === 'text';
  dom.inscriptionClearImgBtn.disabled = Boolean(item) || !hasPendingImage;
  if (item) dom.inscriptionImgLabel.textContent = isImage ? 'Neue Datei ersetzt das Bild' : 'Aktiv: Text';
  else dom.inscriptionImgLabel.textContent = hasPendingImage ? `Aktiv: Bild (${state.pendingInscriptionFileName})` : 'Aktiv: Text';
  dom.inscriptionFontRemoveBtn.hidden = !isImportedFont(dom.inscriptionFontSelect.value);

  dom.inscriptionNewBtn.hidden = !item;
  dom.inscriptionDeleteBtn.disabled = state.inscriptions.length === 0;
  dom.inscriptionDeleteBtn.textContent = item ? 'Diese löschen' : 'Letzte löschen';
  dom.inscriptionClearAllBtn.disabled = state.inscriptions.length === 0;

  dom.inscriptionWidthVal.textContent = `${Math.round(readSlider(dom.inscriptionWidthSlider, 32))} cm`;
  dom.inscriptionHeightVal.textContent = `${Math.round(readSlider(dom.inscriptionHeightSlider, 18))} cm`;
  dom.inscriptionRollVal.textContent = `${Math.round(readSlider(dom.inscriptionRollSlider, 0))}°`;
}

// ==========================================================================
// Auswählen und ändern
// ==========================================================================
export function selectInscription(item) {
  state.editingInscriptionId = item?.id ?? null;
  state.inscriptionPlaceMode = false;
  editedField = null;
  syncInscriptionUI();
  if (!item) return;
  dom.statusLine.textContent = isMissingFont(item.fontFamily)
    ? 'Die Schrift dieser Inschrift fehlt auf diesem Gerät. Bitte importieren oder eine andere wählen.'
    : `Inschrift ${getInscriptionLabel(item)} ausgewählt – Änderungen wirken sofort.`;
}

export function stopInscriptionEditing() {
  if (state.editingInscriptionId) selectInscription(null);
}

function leaveInscriptionPage() {
  if (state.inscriptionPlaceMode) setInscriptionPlaceMode(false);
  stopInscriptionEditing();
}

// Der Rahmen folgt sofort. In der Brille wird erst nach dem Loslassen neu projiziert, sonst ruckelt das Bild.
function scheduleRedraw(geometryChanged) {
  redrawGeometry ||= geometryChanged;
  if (geometryChanged) syncInscriptionFrame();
  const waits = redrawGeometry && renderer.xr.isPresenting;
  if (redrawTimer && !waits) return;
  clearTimeout(redrawTimer);
  redrawTimer = setTimeout(() => {
    redrawTimer = 0;
    const item = getEditedInscription();
    if (item) refreshInscription(item, redrawGeometry);
    redrawGeometry = false;
  }, waits ? XR_RESIZE_DELAY_MS : REDRAW_DELAY_MS);
}

// Übernimmt ein Feld in die ausgewählte Inschrift; ohne Auswahl bleibt es beim Entwurf
function changeField(field, apply, geometryChanged = false) {
  const item = getEditedInscription();
  if (item && !state.undoInProgress) {
    const key = `${item.id}:${field}`;
    if (editedField !== key) {
      pushUndoSnapshot('Inschrift geändert');
      editedField = key;
    }
    apply(item);
    scheduleRedraw(geometryChanged);
  }
  syncControls(item);
}

const endFieldEdit = () => { editedField = null; };

// Änderung aus dem Brillenmenü; continues = gehört noch zum vorigen Rückgängig-Schritt
export function changeInscription(field, value, continues = false) {
  const edited = getEditedInscription();
  if (!edited || edited[field] === value) return;
  if (!continues) endFieldEdit();
  changeField(field, item => {
    if (field === 'rollDeg') setInscriptionRoll(item, value);
    else item[field] = value;
    fillFields(item);
    if (field === 'text') renderList(item);
  }, GEOMETRY_FIELDS.has(field));
}

function bindField(input, field, apply, geometryChanged) {
  input.addEventListener('input', () => changeField(field, apply, geometryChanged));
  input.addEventListener('change', endFieldEdit);
  input.addEventListener('blur', endFieldEdit);
}

export function setInscriptionPlaceMode(enabled) {
  state.inscriptionPlaceMode = Boolean(enabled);
  if (state.inscriptionPlaceMode && state.slopeCalibrationActive) cancelSlopeCalibration();
  syncControls(getEditedInscription());
}

// ==========================================================================
// Klick auf den Stein
// ==========================================================================
const normalMatrix = new THREE.Matrix3();

function getAnchor(raycaster, hit, rollDeg) {
  hit.object.updateWorldMatrix(true, false);
  normalMatrix.getNormalMatrix(hit.object.matrixWorld);
  const normal = hit.face.normal.clone().applyMatrix3(normalMatrix).normalize();
  // Doppelseitige / umgedreht gewickelte STL-Flächen zur Kamera ausrichten
  if (normal.dot(raycaster.ray.direction) > 0) normal.negate();
  return computeLocalAnchorFromHit(hit.object, hit.point, normal, rollDeg);
}

function moveInscription(item, raycaster, hit, partIndex) {
  pushUndoSnapshot('Inschrift verschoben');
  const part = state.modelParts[partIndex];
  Object.assign(item, getAnchor(raycaster, hit, item.rollDeg), { partIndex, partName: part.name || '' });
  refreshInscription(item, true);
  setInscriptionPlaceMode(false);
  syncInscriptionFrame();
  dom.statusLine.textContent = `Inschrift ${getInscriptionLabel(item)} verschoben.`;
}

function placeInscription(raycaster, hit, partIndex) {
  const part = state.modelParts[partIndex];
  const isImage = Boolean(state.pendingInscriptionAssetId);
  const fields = readFields();
  let text = fields.text.slice(0, MAX_TEXT_LENGTH);
  // In der Brille wird erst platziert und dann geschrieben; ein am PC vorbereiteter Text wird übernommen
  if (renderer.xr.isPresenting && (!text.trim() || state.inscriptions.some(item => item.text === text))) text = XR_DEFAULT_TEXT;
  if (state.inscriptions.length >= MAX_INSCRIPTIONS || (!isImage && !text.trim())) {
    setInscriptionPlaceMode(false);
    dom.statusLine.textContent = 'Kein Text eingegeben oder Limit erreicht – Platzierung abgebrochen.';
    return;
  }

  const styleKey = !isImage && fields.styleKey === 'original' ? 'gold' : fields.styleKey;
  pushUndoSnapshot(isImage ? 'Bild-Inschrift platziert' : 'Text-Inschrift platziert');
  state.inscriptions.push({
    ...fields,
    ...getAnchor(raycaster, hit, fields.rollDeg),
    id: `ins_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`,
    type: isImage ? 'image' : 'text',
    partIndex,
    partName: part.name || '',
    depthCm: 6,
    text: isImage ? '' : text,
    fontFamily: fields.fontFamily || DEFAULT_FONT,
    align: 'center',
    styleKey: INSCRIPTION_STYLES[styleKey] ? styleKey : 'gold',
    assetId: isImage ? state.pendingInscriptionAssetId : null
  });

  rebuildAllInscriptions();
  state.inscriptionPlaceMode = false;
  if (renderer.xr.isPresenting) state.editingInscriptionId = state.inscriptions.at(-1).id;
  syncInscriptionUI();
  dom.statusLine.textContent = `${isImage ? 'Ornament' : 'Inschrift'} auf „${part.name || 'Bauteil'}“ platziert (${state.inscriptions.length}/${MAX_INSCRIPTIONS}).`;
}

// Liefert true, wenn der Klick der Inschrift galt und kein Bauteil gewählt werden soll
export function handleInscriptionClick(raycaster, hit, partIndex) {
  const inXR = renderer.xr.isPresenting;
  const pageOpen = inXR ? getMenuTab() === 'inscription' : !state.customerMode && getCurrentPage() === 'inscription';
  if (!pageOpen || state.undoInProgress) return false;
  const edited = getEditedInscription();
  if (state.inscriptionPlaceMode) {
    if (edited) moveInscription(edited, raycaster, hit, partIndex);
    else placeInscription(raycaster, hit, partIndex);
    return true;
  }
  const item = findInscriptionAt(raycaster, hit.distance + HIT_TOLERANCE_M);
  if (item || !inXR) selectInscription(item); // in der Brille trifft der Laser leichter daneben
  return item !== null;
}

// ==========================================================================
// Bilder und Schriften laden
// ==========================================================================
async function loadImage(file) {
  const token = ++imageLoadToken;
  const editedId = state.editingInscriptionId;
  dom.statusLine.textContent = `Lade Ornament „${file.name}“…`;
  try {
    const assetId = await loadInscriptionImageAsset(file);
    if (token !== imageLoadToken || editedId !== state.editingInscriptionId) {
      pruneUnusedAssets();
      return;
    }
    const asset = state.inscriptionAssets.get(assetId);
    // Höhe passend zum Seitenverhältnis des Bildes, sonst wird es verzerrt
    const fitHeight = widthCm => Math.max(4, Math.min(120, Math.round(widthCm * (asset.height / asset.width))));
    const item = getEditedInscription();
    if (item) {
      pushUndoSnapshot('Ornament ersetzt');
      item.assetId = assetId;
      item.heightCm = fitHeight(item.widthCm);
      refreshInscription(item, true);
      dom.statusLine.textContent = `Ornament durch „${file.name}“ ersetzt.`;
    } else {
      state.pendingInscriptionAssetId = assetId;
      state.pendingInscriptionFileName = file.name;
      dom.inscriptionHeightSlider.value = String(fitHeight(readSlider(dom.inscriptionWidthSlider, 32)));
      dom.statusLine.textContent = file.size > MAX_IMG_WARN_BYTES
        ? `Ornament „${file.name}“ geladen (skaliert – große Quelldatei beachten).`
        : `Ornament „${file.name}“ bereit – auf „Auf Stein platzieren“ klicken.`;
    }
    syncInscriptionUI();
  } catch (err) {
    if (token !== imageLoadToken) return;
    dom.errBox.textContent = `Fehler: ${err?.message || 'Ornament konnte nicht geladen werden.'}`;
    dom.statusLine.textContent = 'Ornament-Upload fehlgeschlagen.';
  }
}

function useFont(value) {
  dom.inscriptionFontSelect.value = value;
  changeField('font', item => { item.fontFamily = value; });
  endFieldEdit();
}

async function loadFonts(files) {
  dom.errBox.textContent = '';
  const loaded = [];
  const errors = [];
  for (const file of files) {
    try {
      loaded.push(await importFont(file));
    } catch (err) {
      errors.push(err.message);
    }
  }
  dom.errBox.textContent = errors.join(' ');
  if (loaded.length === 0) return;
  // Kann die Schrift einer Inschrift sein, die bisher auf diesem Gerät fehlte
  rebuildAllInscriptions();
  if (getEditedInscription()?.type !== 'image') useFont(loaded.at(-1).value);
  const names = loaded.map(({ label }) => `„${label}“`).join(', ');
  dom.statusLine.textContent = loaded.every(({ stored }) => stored)
    ? `Schrift ${names} importiert.`
    : `Schrift ${names} importiert, gilt aber nur bis zum Schließen der Seite (Speicher nicht verfügbar).`;
}

// ==========================================================================
// Bedienelemente verbinden
// ==========================================================================
function togglePlacing() {
  if (state.inscriptionPlaceMode) {
    setInscriptionPlaceMode(false);
    dom.statusLine.textContent = 'Inschriften-Platzierung abgebrochen.';
    return;
  }
  if (getEditedInscription()) {
    setInscriptionPlaceMode(true);
    dom.statusLine.textContent = 'Neue Stelle am 3D-Modell anklicken.';
    return;
  }
  if (state.inscriptions.length >= MAX_INSCRIPTIONS) {
    dom.statusLine.textContent = `Limit erreicht (max. ${MAX_INSCRIPTIONS} Inschriften). Erst eine löschen.`;
    return;
  }
  if (!state.pendingInscriptionAssetId && !dom.inscriptionTextInput.value.trim()) {
    dom.statusLine.textContent = 'Bitte zuerst Text eingeben oder eine PNG/WebP-Datei wählen.';
    dom.inscriptionTextInput.focus();
    return;
  }
  setInscriptionPlaceMode(true);
  dom.statusLine.textContent = 'Gewünschte Fläche am 3D-Modell anklicken, um die Inschrift zu platzieren.';
}

function removeInscriptions(undoLabel, remaining, message) {
  if (state.inscriptions.length === 0 || state.undoInProgress) return;
  pushUndoSnapshot(undoLabel);
  state.inscriptions = remaining;
  state.editingInscriptionId = null;
  state.inscriptionPlaceMode = false;
  rebuildAllInscriptions();
  pruneUnusedAssets();
  syncInscriptionUI();
  dom.statusLine.textContent = message;
}

// Ausgewählte Inschrift, ohne Auswahl die zuletzt platzierte
export function deleteInscription() {
  const target = getEditedInscription() ?? state.inscriptions.at(-1);
  removeInscriptions('Inschrift gelöscht', state.inscriptions.filter(item => item !== target), 'Inschrift entfernt.');
}

export function initInscriptionEditor() {
  inscriptionsChanged.listen(syncInscriptionUI);
  modelReset.listen(syncInscriptionUI);

  dom.inscriptionTextInput.addEventListener('input', () => {
    // Ein geleertes Feld löscht die Inschrift nicht: Bis ein neuer Text kommt, bleibt der alte stehen
    const text = dom.inscriptionTextInput.value.slice(0, MAX_TEXT_LENGTH);
    if (text.trim()) changeField('text', item => { item.text = text; });
  });
  dom.inscriptionTextInput.addEventListener('blur', endFieldEdit);
  dom.inscriptionTextInput.addEventListener('change', () => { if (getEditedInscription()) syncInscriptionUI(); });
  bindField(dom.inscriptionWidthSlider, 'width', item => { item.widthCm = readSlider(dom.inscriptionWidthSlider, 32); }, true);
  bindField(dom.inscriptionHeightSlider, 'height', item => { item.heightCm = readSlider(dom.inscriptionHeightSlider, 18); }, true);
  bindField(dom.inscriptionRollSlider, 'roll', item => setInscriptionRoll(item, readSlider(dom.inscriptionRollSlider, 0)), true);
  bindField(dom.inscriptionFontSelect, 'font', item => { item.fontFamily = dom.inscriptionFontSelect.value; });
  bindField(dom.inscriptionStyleSelect, 'style', item => {
    // „Original“ gibt es nur für Bilder
    if (item.type === 'text' && dom.inscriptionStyleSelect.value === 'original') dom.inscriptionStyleSelect.value = item.styleKey;
    item.styleKey = dom.inscriptionStyleSelect.value;
  });
  dom.inscriptionEngravedBtn.addEventListener('click', () => {
    state.inscriptionEngraved = !state.inscriptionEngraved;
    changeField('engraved', item => { item.engraved = state.inscriptionEngraved; });
    endFieldEdit();
  });

  dom.inscriptionImgInput.addEventListener('change', () => {
    const file = dom.inscriptionImgInput.files?.[0];
    if (file) loadImage(file);
    dom.inscriptionImgInput.value = '';
  });
  dom.inscriptionClearImgBtn.addEventListener('click', () => {
    imageLoadToken += 1;
    state.pendingInscriptionAssetId = null;
    state.pendingInscriptionFileName = '';
    pruneUnusedAssets();
    syncInscriptionUI();
    dom.statusLine.textContent = 'Zurück auf Text-Inschrift gewechselt.';
  });

  dom.inscriptionFontInput.addEventListener('change', () => {
    const files = [...dom.inscriptionFontInput.files];
    dom.inscriptionFontInput.value = '';
    if (files.length > 0) loadFonts(files);
  });
  dom.inscriptionFontRemoveBtn.addEventListener('click', async () => {
    dom.errBox.textContent = '';
    try {
      await removeFont(dom.inscriptionFontSelect.value);
      syncControls(getEditedInscription());
      dom.statusLine.textContent = 'Schrift von diesem Gerät gelöscht.';
    } catch (err) {
      dom.errBox.textContent = err.message;
    }
  });

  dom.inscriptionPlaceBtn.addEventListener('click', togglePlacing);
  dom.inscriptionNewBtn.addEventListener('click', stopInscriptionEditing);
  dom.inscriptionDeleteBtn.addEventListener('click', deleteInscription);
  dom.inscriptionClearAllBtn.addEventListener('click', () => {
    removeInscriptions('Alle Inschriften gelöscht', [], 'Alle Inschriften entfernt.');
  });

  // Auswahl und Rahmen gehören zur Seite „Inschrift“ und sollen beim Kunden nicht zu sehen sein
  onPageChange(() => {
    if (getCurrentPage() !== 'inscription' && !renderer.xr.isPresenting) leaveInscriptionPage();
  });
  menuTabLeft.listen(tab => { if (tab === 'inscription') leaveInscriptionPage(); });
  renderer.xr.addEventListener('sessionstart', leaveInscriptionPage);
  renderer.xr.addEventListener('sessionend', leaveInscriptionPage);
}
