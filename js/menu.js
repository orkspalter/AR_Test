import * as THREE from 'three';
import {
  FINISH_PRESETS,
  LIGHTING_PRESETS,
  MAX_UNDO_STEPS,
  drawRoundedRect,
  finishKeys
} from './config.js';
import { state, dom, getPrimaryPart } from './state.js';
import { applyLightingPreset, setSunAzimuth } from './scene.js';
import { getSlopeSummaryText, setSinkDepthMeters } from './ground.js';
import { selectNextPart, setDimFrameVisible } from './models.js';
import { applyFinish, applyLibraryPreset, rotateUVGrain, setTileSizeMeters } from './materials.js';
import { pushUndoSnapshot, undoLastAction } from './project.js';
import { performTriggerReset, setPositionLocked, togglePlacementMode } from './xr.js';
import { toggleArLegend } from './hud.js';

// ==========================================================================
// 1. Tafel, Farben & Logo
// ==========================================================================
export const PANEL_COLORS = {
  brand: '#04378b',
  brandSoft: '#dbe6f8',
  background: '#f3f5f8',
  surface: '#ffffff',
  border: '#c3ccd9',
  text: '#1c2430',
  muted: '#5b6675',
  disabled: '#a3acb8',
  warning: '#b3261e'
};

const MENU_WIDTH = 1200;
const MENU_HEIGHT = 900;
const METERS_PER_PIXEL = 0.001;
const REDRAW_INTERVAL_MS = 60;
const TILE_STEP_M = 0.01;
const SINK_STEP_M = 0.005;
const SINK_MAX_M = 0.6;
const SUN_STEP_DEG = 5;

const menuCanvas = document.createElement('canvas');
menuCanvas.width = MENU_WIDTH;
menuCanvas.height = MENU_HEIGHT;
const ctx = menuCanvas.getContext('2d');

// toneMapped: false hält Weiß und das Logo-Blau unabhängig von der Außenlicht-Belichtung farbtreu
export function createPanelMaterial(canvas) {
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  return new THREE.MeshBasicMaterial({
    map, transparent: true, depthWrite: false, toneMapped: false, side: THREE.DoubleSide
  });
}

export const arMenuMesh = new THREE.Mesh(
  new THREE.PlaneGeometry(MENU_WIDTH * METERS_PER_PIXEL, MENU_HEIGHT * METERS_PER_PIXEL),
  createPanelMaterial(menuCanvas)
);
arMenuMesh.position.set(0, 0.12, 0);
arMenuMesh.renderOrder = 1000;

const logo = new Image();
logo.addEventListener('load', invalidateArMenu);
logo.src = './assets/logo.png';

// ==========================================================================
// 2. Zustand
// ==========================================================================
let currentPage = 'stone';
let buttons = [];
let hoveredIds = [];
let needsRedraw = true;
let lastDrawTime = 0;

export function invalidateArMenu() {
  needsRedraw = true;
}

// Pro XR-Frame aufgerufen; begrenzt die Textur-Uploads, z. B. während der Stick die Kachelgröße ändert
export function refreshArMenu() {
  if (!needsRedraw || !getPrimaryPart()) return;
  const now = performance.now();
  if (now - lastDrawTime < REDRAW_INTERVAL_MS) return;
  lastDrawTime = now;
  needsRedraw = false;
  drawMenu();
}

// uv = Trefferpunkt des Lasers auf der Tafel
export function findMenuButton(uv) {
  const x = uv.x * MENU_WIDTH;
  const y = (1 - uv.y) * MENU_HEIGHT;
  return buttons.find(b => b.enabled && x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) ?? null;
}

export function setMenuHover(ids) {
  if (ids.length === hoveredIds.length && ids.every(id => hoveredIds.includes(id))) return;
  hoveredIds = ids;
  invalidateArMenu();
}

// isRepeat: Wiederholung bei gehaltenem Trigger (nur Plus-/Minus-Knöpfe)
export function pressMenuButton(id, isRepeat = false) {
  const button = buttons.find(b => b.id === id && b.enabled);
  if (!button || (isRepeat && !button.repeat)) return;
  button.onPress(isRepeat);
  invalidateArMenu();
}

// ==========================================================================
// 3. Zeichen-Bausteine
// ==========================================================================
function drawText(text, x, y, { font = '26px sans-serif', color = PANEL_COLORS.text, align = 'left', maxWidth } = {}) {
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  let shown = text;
  while (maxWidth && shown.length > 1 && ctx.measureText(shown).width > maxWidth) {
    shown = `${shown.replace(/…$/, '').slice(0, -1)}…`;
  }
  ctx.fillText(shown, x, y);
}

function addButton(id, label, x, y, w, h, onPress, { active = false, enabled = true, repeat = false, big = false } = {}) {
  const hovered = enabled && hoveredIds.includes(id);
  ctx.fillStyle = active ? PANEL_COLORS.brand : (hovered ? PANEL_COLORS.brandSoft : PANEL_COLORS.surface);
  ctx.strokeStyle = hovered || active ? PANEL_COLORS.brand : PANEL_COLORS.border;
  ctx.lineWidth = hovered ? 5 : 2;
  drawRoundedRect(ctx, x, y, w, h, 14);
  ctx.fill();
  ctx.stroke();
  if (hovered && active) {
    ctx.strokeStyle = PANEL_COLORS.surface;
    ctx.lineWidth = 3;
    drawRoundedRect(ctx, x + 6, y + 6, w - 12, h - 12, 10);
    ctx.stroke();
  }
  drawText(label, x + w / 2, y + h / 2 + 1, {
    font: `bold ${big ? 44 : 25}px sans-serif`,
    color: active ? PANEL_COLORS.surface : (enabled ? PANEL_COLORS.brand : PANEL_COLORS.disabled),
    align: 'center',
    maxWidth: w - 20
  });
  buttons.push({ id, x, y, w, h, enabled, repeat, onPress });
}

const ROW_X = 300;
const ROW_W = 860;
const ROW_H = 84;
const GAP = 14;
const PAGE_TOP = 250;
const ROW_PITCH = 124;

function rowY(index) {
  return PAGE_TOP + index * ROW_PITCH;
}

function drawRowLabel(index, label) {
  drawText(label, 40, rowY(index) + ROW_H / 2, { font: 'bold 27px sans-serif' });
}

// Nebeneinander liegende Knöpfe gleicher Breite: [id, Text, Aktion, Optionen]
function drawButtonRow(index, label, items) {
  drawRowLabel(index, label);
  const w = (ROW_W - GAP * (items.length - 1)) / items.length;
  items.forEach(([id, text, onPress, options], i) => {
    addButton(id, text, ROW_X + i * (w + GAP), rowY(index), w, ROW_H, onPress, options);
  });
}

function drawStepper(index, label, value, id, onStep, { symbols = ['−', '+'], enabled = true, repeat = true, extra = null } = {}) {
  drawRowLabel(index, label);
  const y = rowY(index);
  const side = 110;
  const width = extra ? ROW_W - 200 - GAP : ROW_W;
  addButton(`${id}-minus`, symbols[0], ROW_X, y, side, ROW_H, isRepeat => onStep(-1, isRepeat), { enabled, repeat, big: true });
  addButton(`${id}-plus`, symbols[1], ROW_X + width - side, y, side, ROW_H, isRepeat => onStep(1, isRepeat), { enabled, repeat, big: true });
  drawText(value, ROW_X + width / 2, y + ROW_H / 2, {
    font: 'bold 29px sans-serif',
    color: enabled ? PANEL_COLORS.text : PANEL_COLORS.muted,
    align: 'center',
    maxWidth: width - 2 * side - 30
  });
  if (extra) addButton(`${id}-extra`, extra.label, ROW_X + width + GAP, y, 200, ROW_H, extra.onPress, { enabled: extra.enabled });
}

// ==========================================================================
// 4. Seiten
// ==========================================================================
const PAGES = {
  stone: { title: 'Stein', draw: drawStonePage },
  placement: { title: 'Aufstellen', draw: drawPlacementPage },
  light: { title: 'Licht', draw: drawLightPage },
  keys: { title: 'Tasten', draw: drawKeysPage }
};

function drawStonePage() {
  const primary = getPrimaryPart();
  const partCount = state.modelParts.length;
  const partName = state.selectedPartIndex === -1
    ? `Alle Bauteile (${partCount})`
    : `${primary.name} (${state.selectedPartIndex + 1}/${partCount})`;
  drawStepper(0, 'Bauteil', partName, 'part', step => selectNextPart(step), {
    symbols: ['‹', '›'], enabled: partCount > 1, repeat: false
  });

  drawStepper(1, 'Material', primary.materialLabel, 'material', step => {
    // Vor der ersten Auswahl (-1) führt „zurück“ zum letzten Stein
    applyLibraryPreset((step < 0 ? Math.max(0, state.currentLibIndex) : state.currentLibIndex) + step);
  }, {
    symbols: ['‹', '›'], enabled: state.stoneLibrary.length > 0, repeat: false
  });

  drawButtonRow(2, 'Bearbeitung', finishKeys.map(key => [
    `finish-${key}`, FINISH_PRESETS[key].label, () => applyFinish(key), { active: primary.finishKey === key }
  ]));

  drawStepper(3, 'Kachelgröße', `${Math.round(primary.tileSizeMeters * 100)} cm`, 'tile', (step, isRepeat) => {
    if (!isRepeat) pushUndoSnapshot('Kachelgröße geändert');
    setTileSizeMeters(getPrimaryPart().tileSizeMeters + step * TILE_STEP_M);
  });

  drawButtonRow(4, 'Maserung', [['grain', `${primary.uvRotationDeg}°  –  um 45° drehen`, () => rotateUVGrain(45)]]);
}

function drawPlacementPage() {
  const locked = state.positionLocked;
  const plumb = state.plumbLockEnabled;
  drawButtonRow(0, 'Modus', [
    ['mode-plumb', 'Lotrecht', () => { if (!state.plumbLockEnabled) togglePlacementMode(); }, { active: plumb, enabled: !locked }],
    ['mode-free', 'Frei im Raum', () => { if (state.plumbLockEnabled) togglePlacementMode(); }, { active: !plumb, enabled: !locked }]
  ]);

  drawButtonRow(1, 'Position', [
    ['lock-off', 'Beweglich', () => setPositionLocked(false), { active: !locked }],
    ['lock-on', 'Gesperrt', () => setPositionLocked(true), { active: locked }]
  ]);

  const sinkCm = (state.sinkDepthMeters * 100).toFixed(1).replace('.', ',');
  drawStepper(2, 'Einbautiefe', plumb ? `${sinkCm} cm` : 'nur bei „Lotrecht“', 'sink', (step, isRepeat) => {
    const next = THREE.MathUtils.clamp(state.sinkDepthMeters + step * SINK_STEP_M, 0, SINK_MAX_M);
    if (next === state.sinkDepthMeters) return;
    if (!isRepeat) pushUndoSnapshot('Einbautiefe geändert');
    setSinkDepthMeters(next);
  }, {
    enabled: plumb,
    extra: { label: '0 cm', enabled: plumb && state.sinkDepthMeters > 0, onPress: () => dom.sinkResetBtn.click() }
  });

  const measuring = state.slopeCalibrationActive;
  drawButtonRow(3, 'Gefälle', [
    ['slope-measure', measuring ? `Abbrechen (${state.slopePoints.length}/3)` : 'Messen (3 Punkte)', () => dom.slopeCalibBtn.click(), { active: measuring }],
    ['slope-reset', state.slopeActive ? `${getSlopeSummaryText()} löschen` : 'Boden: eben', () => dom.slopeResetBtn.click(), { enabled: state.slopeActive && !measuring }]
  ]);

  drawButtonRow(4, 'Anzeige', [
    ['dims', `Maßrahmen: ${state.dimFrameVisible ? 'AN' : 'AUS'}`, () => setDimFrameVisible(!state.dimFrameVisible), { active: state.dimFrameVisible }],
    ['reset', 'Vor mir absetzen', performTriggerReset, { enabled: !locked }]
  ]);
}

function drawLightPage() {
  drawButtonRow(0, 'Wetter', Object.entries(LIGHTING_PRESETS).map(([key, preset]) => [
    `light-${key}`, preset.label, () => applyLightingPreset(key), { active: state.currentLightingKey === key }
  ]));
  drawStepper(1, 'Sonnenrichtung', `${Math.round(state.sunAzimuthDeg)}°`, 'sun', step => {
    setSunAzimuth((state.sunAzimuthDeg + step * SUN_STEP_DEG + 360) % 360);
  });
  drawText('Tipp: Sonnenrichtung so drehen, dass der Schatten des Modells', 40, rowY(2) + 26, { color: PANEL_COLORS.muted });
  drawText('in dieselbe Richtung fällt wie die echten Schatten vor Ort.', 40, rowY(2) + 64, { color: PANEL_COLORS.muted });
}

function drawKeysPage() {
  const gripText = state.positionLocked
    ? 'Gesperrt (Seite „Aufstellen“)'
    : (state.plumbLockEnabled ? 'Modell auf dem Boden schieben, drehen' : 'Modell frei heben, drehen, neigen');
  const columns = [
    ['Linker Controller', [
      ['Stick', 'Kachelgröße ändern'],
      ['Stick drücken', 'Menü zeigen / nur Modell'],
      ['Kreuz unten', 'Maßrahmen an / aus'],
      ['Kreuz oben, seitlich', 'Nächstes Material'],
      ['… 0,6 s halten', 'Rückgängig']
    ]],
    ['Rechter Controller', [
      ['Stick', 'Drehen, frei auch neigen'],
      ['Stick drücken', 'Nächstes Bauteil'],
      ['A', 'Maserung +45°'],
      ['Y (auch X / B)', 'Nächste Bearbeitung'],
      ['… 0,6 s halten', 'Lotrecht ↔ Frei im Raum']
    ]]
  ];
  columns.forEach(([title, rows], column) => {
    const x = 40 + column * 575;
    drawText(title, x, 262, { font: 'bold 27px sans-serif', color: PANEL_COLORS.brand });
    rows.forEach(([key, text], i) => {
      drawText(key, x, 312 + i * 44, { font: 'bold 21px sans-serif' });
      drawText(text, x + 225, 312 + i * 44, { font: '21px sans-serif', maxWidth: 325 });
    });
  });

  drawText('Beide Controller', 40, 562, { font: 'bold 27px sans-serif', color: PANEL_COLORS.brand });
  [
    ['Grip halten', gripText],
    ['Trigger auf Menüknopf', 'Knopf drücken, + / − gehalten läuft weiter'],
    ['Trigger auf Bauteil', 'Bauteil auswählen (rechts, nur bei sichtbarem Menü)'],
    ['Trigger 0,6 s / 2×', 'Modell 1,2 m vor dir absetzen'],
    ['Menü verschieben', 'Freie Fläche anvisieren, Trigger oder Grip halten | Stick: Abstand'],
    ['Gefälle messen', '3 Bodenpunkte mit dem Controller berühren, je Trigger drücken']
  ].forEach(([key, text], i) => {
    drawText(key, 40, 612 + i * 44, { font: 'bold 21px sans-serif' });
    drawText(text, 330, 612 + i * 44, { font: '21px sans-serif', maxWidth: 830 });
  });
}

// ==========================================================================
// 5. Gesamte Tafel zeichnen
// ==========================================================================
function drawMenu() {
  buttons = [];
  ctx.clearRect(0, 0, MENU_WIDTH, MENU_HEIGHT);

  ctx.save();
  drawRoundedRect(ctx, 4, 4, MENU_WIDTH - 8, MENU_HEIGHT - 8, 28);
  ctx.clip();
  ctx.fillStyle = PANEL_COLORS.background;
  ctx.fillRect(0, 0, MENU_WIDTH, MENU_HEIGHT);
  ctx.fillStyle = PANEL_COLORS.surface;
  ctx.fillRect(0, 0, MENU_WIDTH, 134);
  ctx.restore();
  ctx.strokeStyle = PANEL_COLORS.border;
  ctx.lineWidth = 3;
  drawRoundedRect(ctx, 4, 4, MENU_WIDTH - 8, MENU_HEIGHT - 8, 28);
  ctx.stroke();

  if (logo.complete && logo.naturalWidth > 0) {
    const logoHeight = 104;
    ctx.drawImage(logo, 30, 18, logoHeight * logo.naturalWidth / logo.naturalHeight, logoHeight);
  }
  const undoCount = state.undoStack.length;
  addButton('undo', `Rückgängig (${undoCount}/${MAX_UNDO_STEPS})`, 620, 30, 290, 78, undoLastAction, { enabled: undoCount > 0 });
  addButton('hide', 'Nur Modell', 924, 30, 236, 78, toggleArLegend);

  const tabs = Object.entries(PAGES);
  const tabWidth = (MENU_WIDTH - 80 - GAP * (tabs.length - 1)) / tabs.length;
  tabs.forEach(([key, page], i) => {
    addButton(`page-${key}`, page.title, 40 + i * (tabWidth + GAP), 148, tabWidth, 72, () => { currentPage = key; }, { active: currentPage === key });
  });

  PAGES[currentPage].draw();
  arMenuMesh.material.map.needsUpdate = true;
}
