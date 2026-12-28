import { state, dom, getPrimaryPart } from './state.js';
import { FINISH_PRESETS } from './config.js';
import { groundClipPlane, isClippingActiveNow } from './ground.js';
import { TEXTURE_SLOTS, pruneTextureCache, shareTexture, updateMetricUVsForPart } from './materials.js';
import { invalidateArMenu } from './menu.js';
import { refreshPartEmissive, syncUIWithSelectedPart } from './models.js';
import { pushUndoSnapshot } from './project.js';

// ==========================================================================
// Varianten: bis zu drei Materialausführungen desselben Modells
//
// Gezeichnet wird immer nur die aktive Variante (state.modelParts). Die übrigen behalten ihre eigenen
// Three.js-Materialien, damit Texturen und Shader auf der Grafikkarte bleiben und der Wechsel nicht ruckelt.
// Gleiche Bilder teilen sich den Speicher (siehe shareTexture).
// ==========================================================================
const VARIANT_NAMES = ['A', 'B', 'C'];
export const MAX_VARIANTS = VARIANT_NAMES.length;
const DELETE_CONFIRM_MS = 3000;

const PART_KEYS = [
  'material', 'colorSource', 'finishMaps', 'tileSizeMeters', 'uvRotationDeg', 'finishKey', 'wrapMode',
  'libraryIndex', 'libraryKey', 'hasManualColor', 'baseLabel'
];

let deleteConfirmUntil = 0;

const pickPart = part => Object.fromEntries(PART_KEYS.map(key => [key, part[key]]));

export function getVariantParts(variant) {
  return variant === state.activeVariant ? state.modelParts : variant.parts;
}

export function canAddVariant() {
  return state.variants.length < MAX_VARIANTS;
}

export function isDeleteConfirmPending() {
  return performance.now() < deleteConfirmUntil;
}

export function getVariantSummary(variant) {
  const parts = getVariantParts(variant);
  const idx = Math.max(0, state.modelParts.indexOf(getPrimaryPart()));
  const part = parts[idx];
  return part ? `${part.baseLabel}, ${FINISH_PRESETS[part.finishKey].label}` : '';
}

function clonePart(part) {
  const material = part.material.clone();
  // Material.clone() kopiert auch die Schnittebene; gebraucht wird die gemeinsame
  material.clippingPlanes = [...part.material.clippingPlanes];
  material.emissive.setHex(0x000000);
  TEXTURE_SLOTS.forEach(slot => {
    const tex = material[slot];
    if (tex) material[slot] = shareTexture(tex, tex.wrapS);
  });
  return { ...pickPart(part), material };
}

function disposeParts(parts) {
  parts.forEach(({ material }) => {
    TEXTURE_SLOTS.forEach(slot => material[slot]?.dispose());
    material.dispose();
  });
}

function showParts(parts) {
  const clipping = isClippingActiveNow();
  state.modelParts.forEach((part, idx) => {
    const { tileSizeMeters, uvRotationDeg } = part;
    Object.assign(part, parts[idx]);
    part.mesh.material = part.material;
    if (part.material.clipShadows !== clipping) {
      part.material.clippingPlanes = clipping ? [groundClipPlane] : [];
      part.material.clipShadows = clipping;
      part.material.needsUpdate = true;
    }
    if (part.tileSizeMeters !== tileSizeMeters || part.uvRotationDeg !== uvRotationDeg) updateMetricUVsForPart(part);
  });
}

function syncVariants() {
  deleteConfirmUntil = 0;
  state.currentLibIndex = getPrimaryPart()?.libraryIndex ?? -1;
  refreshPartEmissive();
  syncUIWithSelectedPart();
}

export function activateVariant(variant) {
  if (variant === state.activeVariant || !state.variants.includes(variant)) return;
  state.materialLoadToken += 1; // laufende Texturen gehören zur bisherigen Variante
  state.activeVariant.parts = state.modelParts.map(pickPart);
  showParts(variant.parts);
  variant.parts = null;
  state.activeVariant = variant;
  syncVariants();
}

export function selectVariant(variant) {
  if (state.undoInProgress) return;
  activateVariant(variant);
  dom.statusLine.textContent = `Variante ${variant.name}: ${getVariantSummary(variant)}`;
}

export function selectNextVariant() {
  const next = (state.variants.indexOf(state.activeVariant) + 1) % state.variants.length;
  selectVariant(state.variants[next]);
}

const getFreeName = () => VARIANT_NAMES.find(n => !state.variants.some(v => v.name === n));

// Neue Variante beginnt als Kopie der aktuellen
export function createVariant() {
  if (!canAddVariant() || state.undoInProgress || state.modelParts.length === 0) return;
  const name = getFreeName();
  const variant = { name, parts: state.modelParts.map(clonePart) };
  state.variants.push(variant);
  state.variants.sort((a, b) => a.name.localeCompare(b.name));
  activateVariant(variant);
  dom.statusLine.textContent = `Variante ${name} angelegt – Material und Bearbeitung können jetzt abweichen.`;
}

export function addVariant() {
  if (!canAddVariant()) return;
  pushUndoSnapshot(`Variante ${getFreeName()} angelegt`);
  createVariant();
}

// Löscht erst beim zweiten Druck innerhalb von drei Sekunden
export function deleteActiveVariant() {
  if (state.variants.length < 2 || state.undoInProgress) return;
  if (!isDeleteConfirmPending()) {
    deleteConfirmUntil = performance.now() + DELETE_CONFIRM_MS;
    renderVariantButtons();
    setTimeout(renderVariantButtons, DELETE_CONFIRM_MS + 50);
    return;
  }
  const removed = state.activeVariant;
  pushUndoSnapshot(`Variante ${removed.name} gelöscht`); // hält die Variante bereit, siehe releaseVariants
  const idx = state.variants.indexOf(removed);
  activateVariant(state.variants[idx === 0 ? 1 : idx - 1]);
  state.variants.splice(idx, 1);
  pruneTextureCache();
  syncVariants();
  dom.statusLine.textContent = `Variante ${removed.name} gelöscht.`;
}

// Rückgängig: genau die damaligen Varianten, die damals aktive wird gezeigt
export function restoreVariants(variants, active) {
  const added = state.variants.filter(v => !variants.includes(v));
  state.variants = [...variants, ...added];
  activateVariant(active);
  state.variants = [...variants];
  releaseVariants(added);
}

// Gibt Varianten frei, die weder angezeigt werden noch über „Rückgängig“ erreichbar sind
export function releaseVariants(variants) {
  const inUse = new Set([...state.variants, ...state.undoStack.flatMap(snap => snap.variants)]);
  new Set(variants).forEach(variant => {
    if (inUse.has(variant) || !variant.parts) return;
    disposeParts(variant.parts);
    variant.parts = null;
  });
}

// Bei neuem Modell oder Projekt: nur Variante A bleibt übrig
export function resetVariants() {
  state.variants.forEach(v => { if (v !== state.activeVariant) disposeParts(v.parts); });
  state.variants = [{ name: VARIANT_NAMES[0], parts: null }];
  state.activeVariant = state.variants[0];
  renderVariantButtons();
}

export function renderVariantButtons() {
  invalidateArMenu();
  const focusedId = dom.variantButtons.contains(document.activeElement) ? document.activeElement.id : '';

  const makeRow = (label, id, text, onClick, { active = false, expertOnly = false } = {}) => {
    const row = document.createElement('div');
    row.className = `row${expertOnly ? ' expert-only' : ''}`;
    if (label) {
      const title = document.createElement('span');
      title.className = 'label';
      title.textContent = label;
      row.append(title);
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = id;
    btn.className = active ? 'active' : '';
    btn.textContent = text;
    if (label) {
      btn.setAttribute('aria-label', `${label}: ${text}`);
      btn.setAttribute('aria-pressed', String(active));
    }
    btn.addEventListener('click', onClick);
    row.append(btn);
    return row;
  };

  const rows = state.variants.map(v => makeRow(
    `Variante ${v.name}`, `variantBtn${v.name}`, getVariantSummary(v), () => selectVariant(v),
    { active: v === state.activeVariant }
  ));
  if (canAddVariant()) {
    rows.push(makeRow('', 'variantAddBtn', '+  Aktuelle Variante kopieren', addVariant, { expertOnly: true }));
  }
  if (state.variants.length > 1) {
    const confirming = isDeleteConfirmPending();
    const text = confirming ? 'Wirklich löschen?' : `Variante ${state.activeVariant.name} löschen`;
    rows.push(makeRow('', 'variantDeleteBtn', text, deleteActiveVariant, { active: confirming, expertOnly: true }));
  }
  dom.variantButtons.replaceChildren(...rows);
  if (focusedId) document.getElementById(focusedId)?.focus({ preventScroll: true });
}
