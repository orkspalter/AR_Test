import * as THREE from 'three';
import { drawRoundedRect } from './config.js';
import { hudChanged, menuChanged, menuTabLeft } from './events.js';

// ==========================================================================
// Tafel des Brillenmenüs: Farben, Knöpfe, Zeichen-Bausteine und offene Seite. Inhalt der Seiten: menu.js
// ==========================================================================
const COLOR_NAMES = [
  'brand', 'accent', 'hover', 'background', 'header', 'surface', 'onBrand',
  'border', 'text', 'muted', 'disabled', 'warning', 'progress'
];
const THEME_STORAGE_KEY = 'arMenuTheme'; // wird schon in js/boot.js gelesen
const root = document.documentElement;

function readPanelColors() {
  const style = getComputedStyle(root);
  return Object.fromEntries(COLOR_NAMES.map(name => [name, style.getPropertyValue(`--${name}`).trim()]));
}

export let currentTheme = root.dataset.theme === 'dark' ? 'dark' : 'light';
export let panelColors = readPanelColors();

export function syncThemeButtons() {
  document.querySelectorAll('.themeBtn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.themeKey === currentTheme);
  });
}

export function setTheme(key) {
  currentTheme = key;
  root.dataset.theme = key;
  panelColors = readPanelColors();
  try {
    localStorage.setItem(THEME_STORAGE_KEY, key);
  } catch { /* Speicher gesperrt: Wahl gilt nur bis zum Neuladen */ }
  syncThemeButtons();
  hudChanged();
}

export const MENU_WIDTH = 1200;
export const MENU_HEIGHT = 900;
const METERS_PER_PIXEL = 0.001;

const menuCanvas = document.createElement('canvas');
menuCanvas.width = MENU_WIDTH;
menuCanvas.height = MENU_HEIGHT;
export const ctx = menuCanvas.getContext('2d');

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

// ==========================================================================
// Offene Seite
// ==========================================================================
const PARENT_TABS = { stones: 'stone', keyboard: 'inscription' }; // Unterseiten ohne eigenen Reiter
export let currentPage = 'stone';

export const getMenuTab = () => PARENT_TABS[currentPage] ?? currentPage;

export function openMenuPage(key) {
  const previousTab = getMenuTab();
  currentPage = key;
  if (getMenuTab() !== previousTab) menuTabLeft(previousTab);
  menuChanged();
}

// ==========================================================================
// Knöpfe
// ==========================================================================
let buttons = [];
let hoveredIds = [];

// Vor dem Neuzeichnen der Tafel
export function clearButtons() {
  buttons = [];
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
  menuChanged();
}

// isRepeat: Wiederholung bei gehaltenem Trigger (nur Plus-/Minus-Knöpfe)
export function pressMenuButton(id, isRepeat = false) {
  const button = buttons.find(b => b.id === id && b.enabled);
  if (!button || (isRepeat && !button.repeat)) return;
  button.onPress(isRepeat);
  menuChanged();
}

// ==========================================================================
// Zeichen-Bausteine
// ==========================================================================
export function drawText(text, x, y, { font = '26px sans-serif', color = panelColors.text, align = 'left', maxWidth } = {}) {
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

export function addButton(id, label, x, y, w, h, onPress, { active = false, enabled = true, repeat = false, big = false, fontSize = big ? 44 : 25 } = {}) {
  const hovered = enabled && hoveredIds.includes(id);
  ctx.fillStyle = active ? panelColors.brand : (hovered ? panelColors.hover : panelColors.surface);
  ctx.strokeStyle = hovered || active ? panelColors.accent : panelColors.border;
  ctx.lineWidth = hovered ? 5 : 2;
  drawRoundedRect(ctx, x, y, w, h, 14);
  ctx.fill();
  ctx.stroke();
  if (hovered && active) {
    ctx.strokeStyle = panelColors.onBrand;
    ctx.lineWidth = 3;
    drawRoundedRect(ctx, x + 6, y + 6, w - 12, h - 12, 10);
    ctx.stroke();
  }
  drawText(label, x + w / 2, y + h / 2 + 1, {
    font: `bold ${fontSize}px sans-serif`,
    color: active ? panelColors.onBrand : (enabled ? panelColors.accent : panelColors.disabled),
    align: 'center',
    maxWidth: w - 20
  });
  buttons.push({ id, x, y, w, h, enabled, repeat, onPress });
}

export const ROW_X = 300;
export const ROW_W = 860;
export const ROW_H = 84;
export const GAP = 14;
export const PAGE_TOP = 250;
const ROW_PITCH = 124;

export function rowY(index) {
  return PAGE_TOP + index * ROW_PITCH;
}

export function drawRowLabel(index, label) {
  drawText(label, 40, rowY(index) + ROW_H / 2, { font: 'bold 27px sans-serif' });
}

// Nebeneinander liegende Knöpfe gleicher Breite: [id, Text, Aktion, Optionen]
export function drawButtonRow(index, label, items) {
  drawRowLabel(index, label);
  const w = (ROW_W - GAP * (items.length - 1)) / items.length;
  items.forEach(([id, text, onPress, options], i) => {
    addButton(id, text, ROW_X + i * (w + GAP), rowY(index), w, ROW_H, onPress, options);
  });
}

export function drawStepper(index, label, value, id, onStep, { symbols = ['−', '+'], enabled = true, repeat = true, extra = null } = {}) {
  drawRowLabel(index, label);
  const y = rowY(index);
  const side = 110;
  const width = extra ? ROW_W - 200 - GAP : ROW_W;
  addButton(`${id}-minus`, symbols[0], ROW_X, y, side, ROW_H, isRepeat => onStep(-1, isRepeat), { enabled, repeat, big: true });
  addButton(`${id}-plus`, symbols[1], ROW_X + width - side, y, side, ROW_H, isRepeat => onStep(1, isRepeat), { enabled, repeat, big: true });
  drawText(value, ROW_X + width / 2, y + ROW_H / 2, {
    font: 'bold 29px sans-serif',
    color: enabled ? panelColors.text : panelColors.muted,
    align: 'center',
    maxWidth: width - 2 * side - 30
  });
  if (extra) addButton(`${id}-extra`, extra.label, ROW_X + width + GAP, y, 200, ROW_H, extra.onPress, { enabled: extra.enabled });
}
