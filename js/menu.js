import * as THREE from 'three';
import { FINISH_PRESETS, LIGHTING_PRESETS, MAX_UNDO_STEPS, drawRoundedRect, finishKeys } from './config.js';
import { state, dom, getPrimaryPart } from './state.js';
import { menuChanged } from './events.js';
import { setSunAzimuth } from './scene.js';
import { setSinkDepthMeters } from './ground.js';
import { setDimFrameVisible } from './dimensions.js';
import { selectNextPart } from './selection.js';
import { applyFinish, applyLibraryPreset, rotateUVGrain, setTileSizeMeters } from './materials.js';
import { pushUndoSnapshot } from './undo.js';
import { undoLastAction } from './undo-restore.js';
import {
  MAX_VARIANTS,
  addVariant,
  canAddVariant,
  deleteActiveVariant,
  getVariantSummary,
  isDeleteConfirmPending,
  selectVariant
} from './variants.js';
import { performTriggerReset, setPositionLocked, togglePlacementMode } from './xr.js';
import { toggleArLegend } from './hud.js';
import { getLibraryNotice, getModelTile, showLibraryModel } from './library.js';
import { getControllerHelp } from './keys.js';
import { drawInscriptionPage, drawKeyboardPage } from './menu-inscription.js';
import {
  GAP,
  MENU_HEIGHT,
  MENU_WIDTH,
  PAGE_TOP,
  addButton,
  arMenuMesh,
  clearButtons,
  ctx,
  currentPage,
  currentTheme,
  drawButtonRow,
  drawStepper,
  drawText,
  getMenuTab,
  openMenuPage,
  panelColors,
  rowY,
  setTheme
} from './menu-panel.js';

// ==========================================================================
// Inhalt des Brillenmenüs. Tafel, Knöpfe und Zeichen-Bausteine: menu-panel.js
// ==========================================================================
const REDRAW_INTERVAL_MS = 60;
const TILE_STEP_M = 0.01;
const SINK_STEP_M = 0.005;
const SINK_MAX_M = 0.6;
const SUN_STEP_DEG = 5;

function loadImage(src) {
  const img = new Image();
  img.addEventListener('load', menuChanged);
  img.src = src;
  return img;
}

// Dunkle Fassung: weiße Schrift auf transparentem Grund, Bildzeichen im Original-Blau
const LOGOS = {
  light: loadImage('./assets/logo.png'),
  dark: loadImage('./assets/logo-dark.png')
};

// ==========================================================================
// 1. Neuzeichnen
// ==========================================================================
let needsRedraw = true;
let lastDrawTime = 0;

menuChanged.listen(() => { needsRedraw = true; });

// Pro XR-Frame aufgerufen; begrenzt die Textur-Uploads, z. B. während der Stick die Kachelgröße ändert
export function refreshArMenu() {
  if (!needsRedraw || !arMenuMesh.visible || !getPrimaryPart()) return;
  const now = performance.now();
  if (now - lastDrawTime < REDRAW_INTERVAL_MS) return;
  lastDrawTime = now;
  needsRedraw = false;
  drawMenu();
}

// ==========================================================================
// 2. Seiten
// ==========================================================================
// Ohne Titel: Unterseite ohne eigenen Reiter
const PAGES = {
  models: { title: 'Modelle', draw: drawModelsPage },
  stone: { title: 'Material', draw: drawStonePage },
  stones: { draw: drawStonesPage },
  variants: { title: 'Varianten', draw: drawVariantsPage },
  placement: { title: 'Positionierung', draw: drawPlacementPage },
  light: { title: 'Licht', draw: drawLightPage },
  inscription: { title: 'Inschrift', draw: drawInscriptionPage },
  keyboard: { draw: drawKeyboardPage },
  keys: { title: 'Tasten', draw: drawKeysPage }
};

// Kacheln mit Vorschaubild, bei vielen Einträgen auf mehrere Blätter verteilt
const TILE_COLUMNS = 3;
const TILE_ROWS = 4;
const TILES_PER_SHEET = TILE_COLUMNS * TILE_ROWS;
const TILE_H = 126;
const PAGER_Y = PAGE_TOP + TILE_ROWS * (TILE_H + GAP);
const sheets = { models: 0, stones: 0 };
const previews = new Map(); // Pfad -> Image

function getPreview(src) {
  if (!src) return null;
  if (!previews.has(src)) previews.set(src, loadImage(src));
  const img = previews.get(src);
  return img.complete && img.naturalWidth > 0 ? img : null;
}

// Bricht einen zu langen Text an Wortgrenzen auf zwei um y zentrierte Zeilen um
function drawLines(text, x, y, maxWidth, options) {
  ctx.font = options.font;
  const words = text.split(' ');
  let count = words.length;
  while (count > 1 && ctx.measureText(words.slice(0, count).join(' ')).width > maxWidth) count -= 1;
  const lines = [words.slice(0, count).join(' '), words.slice(count).join(' ')].filter(Boolean);
  lines.forEach((line, i) => drawText(line, x, y + (i - (lines.length - 1) / 2) * 32, { ...options, maxWidth }));
}

// getTile liefert { label, active }
function drawTiles(key, items, getTile, onPress, emptyText) {
  if (items.length === 0) {
    drawText(emptyText, 40, rowY(0) + 26, { color: panelColors.muted });
    return;
  }
  const sheetCount = Math.ceil(items.length / TILES_PER_SHEET);
  const sheet = Math.min(sheets[key], sheetCount - 1);
  const first = sheet * TILES_PER_SHEET;
  const w = (MENU_WIDTH - 80 - GAP * (TILE_COLUMNS - 1)) / TILE_COLUMNS;

  items.slice(first, first + TILES_PER_SHEET).forEach((item, i) => {
    const x = 40 + (i % TILE_COLUMNS) * (w + GAP);
    const y = PAGE_TOP + Math.floor(i / TILE_COLUMNS) * (TILE_H + GAP);
    const { label, active } = getTile(item);
    const preview = getPreview(item.preview);
    const imageW = preview ? TILE_H - 20 : 0;
    addButton(`${key}-${first + i}`, '', x, y, w, TILE_H, () => onPress(item, first + i), { active });
    if (preview) ctx.drawImage(preview, x + 10, y + 10, imageW, imageW);
    drawLines(label, x + imageW + (w - imageW) / 2, y + TILE_H / 2, w - imageW - 36, {
      font: 'bold 25px sans-serif',
      color: active ? panelColors.onBrand : panelColors.accent,
      align: 'center'
    });
  });

  if (sheetCount > 1) {
    const turn = step => { sheets[key] = (sheet + step + sheetCount) % sheetCount; };
    addButton(`${key}-prev`, '‹', 40, PAGER_Y, 110, 72, () => turn(-1), { big: true });
    addButton(`${key}-next`, '›', 170, PAGER_Y, 110, 72, () => turn(1), { big: true });
    drawText(`Blatt ${sheet + 1} von ${sheetCount}`, 310, PAGER_Y + 37, { font: 'bold 25px sans-serif' });
  }
  const notice = getLibraryNotice();
  if (notice) drawLines(notice, 500, PAGER_Y + 37, 660, { color: panelColors.warning, font: '22px sans-serif' });
}

function drawModelsPage() {
  drawTiles('models', state.modelLibrary, getModelTile, showLibraryModel, 'Noch keine Modelle hinterlegt.');
}

function drawStonesPage() {
  const { libraryIndex } = getPrimaryPart();
  drawTiles('stones', state.stoneLibrary,
    item => ({ label: item.name, active: item === state.stoneLibrary[libraryIndex] }),
    (item, idx) => applyLibraryPreset(idx).finally(menuChanged),
    'Noch keine Materialien hinterlegt.');
}

function openStonesPage() {
  sheets.stones = Math.floor(Math.max(0, getPrimaryPart().libraryIndex) / TILES_PER_SHEET);
  openMenuPage('stones');
}

function drawStonePage() {
  const primary = getPrimaryPart();
  const partCount = state.modelParts.length;
  const partName = state.selectedPartIndex === -1
    ? `Alle Bauteile (${partCount})`
    : `${primary.name} (${state.selectedPartIndex + 1}/${partCount})`;
  drawStepper(0, 'Bauteil', partName, 'part', step => selectNextPart(step), {
    symbols: ['‹', '›'], enabled: partCount > 1, repeat: false
  });

  drawStepper(1, 'Material', primary.baseLabel, 'material', step => {
    // Vor der ersten Auswahl (-1) führt „zurück“ zum letzten Stein
    applyLibraryPreset((step < 0 ? Math.max(0, state.currentLibIndex) : state.currentLibIndex) + step);
  }, {
    symbols: ['‹', '›'],
    enabled: state.stoneLibrary.length > 0,
    repeat: false,
    extra: { label: 'Auswahl', enabled: state.stoneLibrary.length > 0, onPress: openStonesPage }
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

function drawVariantsPage() {
  state.variants.forEach((variant, i) => {
    drawButtonRow(i, `Variante ${variant.name}`, [
      [`variant-${variant.name}`, getVariantSummary(variant), () => selectVariant(variant), { active: variant === state.activeVariant }]
    ]);
  });
  if (canAddVariant()) {
    drawButtonRow(state.variants.length, '', [['variant-add', '+  Aktuelle Variante kopieren', addVariant]]);
  }
  if (state.variants.length > 1) {
    const confirming = isDeleteConfirmPending();
    const label = confirming ? 'Wirklich löschen?' : `Variante ${state.activeVariant.name} löschen`;
    drawButtonRow(MAX_VARIANTS, '', [['variant-delete', label, deleteActiveVariant, { active: confirming }]]);
  }
  const tipY = rowY(MAX_VARIANTS + 1);
  drawText('Material und Bearbeitung ändern immer die blau markierte Variante.', 40, tipY + 26, { color: panelColors.muted });
  drawText('Schnell umschalten: linkes Steuerkreuz oben oder seitlich kurz drücken.', 40, tipY + 64, { color: panelColors.muted });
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
    ['slope-reset', 'Zurücksetzen', () => dom.slopeResetBtn.click(), { enabled: state.slopeActive && !measuring }]
  ]);

  drawButtonRow(4, 'Anzeige', [
    ['dims', `Maßrahmen: ${state.dimFrameVisible ? 'AN' : 'AUS'}`, () => setDimFrameVisible(!state.dimFrameVisible), { active: state.dimFrameVisible }],
    ['legend', `Brillenmenü: ${state.arLegendVisible ? 'AN' : 'AUS'}`, toggleArLegend, { active: state.arLegendVisible }],
    ['reset', 'Vor mir absetzen', performTriggerReset, { enabled: !locked }]
  ]);
}

function drawLightPage() {
  drawButtonRow(0, 'Wetter', Object.entries(LIGHTING_PRESETS).map(([key, preset]) => [
    `light-${key}`, preset.label, () => document.querySelector(`.lightBtn[data-light="${key}"]`).click(), { active: state.currentLightingKey === key }
  ]));
  drawStepper(1, 'Sonnenrichtung', `${Math.round(state.sunAzimuthDeg)}°`, 'sun', (step, isRepeat) => {
    if (!isRepeat) pushUndoSnapshot('Sonnenrichtung geändert');
    setSunAzimuth((state.sunAzimuthDeg + step * SUN_STEP_DEG + 360) % 360);
  });
  drawButtonRow(2, 'Menüfarbe', [
    ['theme-light', 'Hell', () => setTheme('light'), { active: currentTheme === 'light' }],
    ['theme-dark', 'Dunkel', () => setTheme('dark'), { active: currentTheme === 'dark' }]
  ]);
  drawText('Tipp: Sonnenrichtung so drehen, dass der Schatten des Modells', 40, rowY(3) + 26, { color: panelColors.muted });
  drawText('in dieselbe Richtung fällt wie die echten Schatten vor Ort.', 40, rowY(3) + 64, { color: panelColors.muted });
}

function drawKeysPage() {
  const help = getControllerHelp();
  const columns = [['Linker Controller', help.left], ['Rechter Controller', help.right]];
  columns.forEach(([title, rows], column) => {
    const x = 40 + column * 575;
    drawText(title, x, 262, { font: 'bold 27px sans-serif', color: panelColors.accent });
    rows.forEach(([key, text], i) => {
      drawText(key, x, 312 + i * 44, { font: 'bold 21px sans-serif' });
      drawText(text, x + 262, 312 + i * 44, { font: '21px sans-serif', maxWidth: 293 });
    });
  });

  drawText('Beide Controller', 40, 562, { font: 'bold 27px sans-serif', color: panelColors.accent });
  help.both.forEach(([key, text], i) => {
    drawText(key, 40, 612 + i * 44, { font: 'bold 21px sans-serif' });
    drawText(text, 330, 612 + i * 44, { font: '21px sans-serif', maxWidth: 830 });
  });
}

// ==========================================================================
// 3. Gesamte Tafel zeichnen
// ==========================================================================
function drawMenu() {
  clearButtons();
  ctx.clearRect(0, 0, MENU_WIDTH, MENU_HEIGHT);

  ctx.save();
  drawRoundedRect(ctx, 4, 4, MENU_WIDTH - 8, MENU_HEIGHT - 8, 28);
  ctx.clip();
  ctx.fillStyle = panelColors.background;
  ctx.fillRect(0, 0, MENU_WIDTH, MENU_HEIGHT);
  ctx.fillStyle = panelColors.header;
  ctx.fillRect(0, 0, MENU_WIDTH, 134);
  ctx.restore();
  ctx.strokeStyle = panelColors.border;
  ctx.lineWidth = 3;
  drawRoundedRect(ctx, 4, 4, MENU_WIDTH - 8, MENU_HEIGHT - 8, 28);
  ctx.stroke();

  const logo = LOGOS[currentTheme];
  if (logo.complete && logo.naturalWidth > 0) {
    const logoHeight = 104;
    ctx.drawImage(logo, 30, 18, logoHeight * logo.naturalWidth / logo.naturalHeight, logoHeight);
  }
  const undoCount = state.undoStack.length;
  addButton('undo', `Rückgängig (${undoCount}/${MAX_UNDO_STEPS})`, 620, 30, 290, 78, undoLastAction, { enabled: undoCount > 0 });
  addButton('hide', 'Nur Modell', 924, 30, 236, 78, toggleArLegend);

  const tabs = Object.entries(PAGES).filter(([, page]) => page.title);
  const currentTab = getMenuTab();
  // Breite nach Textlänge, der übrige Platz wird gleichmäßig verteilt
  ctx.font = 'bold 23px sans-serif';
  const textWidths = tabs.map(([, page]) => ctx.measureText(page.title).width);
  const padding = (MENU_WIDTH - 80 - GAP * (tabs.length - 1) - textWidths.reduce((sum, w) => sum + w, 0)) / tabs.length;
  let tabX = 40;
  tabs.forEach(([key, page], i) => {
    const tabWidth = textWidths[i] + padding;
    addButton(`page-${key}`, page.title, tabX, 148, tabWidth, 72, () => openMenuPage(key), { active: currentTab === key, fontSize: 23 });
    tabX += tabWidth + GAP;
  });

  PAGES[currentPage].draw();
  arMenuMesh.material.map.needsUpdate = true;
}
