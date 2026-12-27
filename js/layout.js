// ==========================================================================
// PC- oder Touch-Ansicht: automatisch nach Eingabeart, auf der Seite „Licht“ umstellbar
// Der erste Wert wird schon in index.html gesetzt, damit die Ansicht beim Laden nicht springt.
// ==========================================================================
const LAYOUT_STORAGE_KEY = 'arLayout'; // wird schon in index.html gelesen
const root = document.documentElement;
const ui = document.getElementById('ui');
const collapseBtn = document.getElementById('collapseBtn');
const header = ui.querySelector('.panel-header');

const coarsePointer = window.matchMedia('(pointer: coarse)');
const portrait = window.matchMedia('(orientation: portrait)');
const SWIPE_PX = 30;

let preference = root.dataset.layoutPreference ?? 'auto';
const listeners = [];

export const isTouchLayout = () => root.dataset.layout === 'touch';

// Touch-Ansicht im Hochformat: Das Menü liegt unten statt links
export const isBottomSheet = () => isTouchLayout() && portrait.matches;

export function onLayoutChange(callback) {
  listeners.push(callback);
}

function applyLayout() {
  const touch = preference === 'touch' || (preference === 'auto' && coarsePointer.matches);
  root.dataset.layout = touch ? 'touch' : 'desktop';
  if (!touch) setCollapsed(false);
  document.querySelectorAll('.layoutBtn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.layoutKey === preference);
  });
  listeners.forEach(callback => callback());
}

function setPreference(key) {
  preference = key;
  try {
    localStorage.setItem(LAYOUT_STORAGE_KEY, key);
  } catch { /* Speicher gesperrt: Wahl gilt nur bis zum Neuladen */ }
  applyLayout();
}

function setCollapsed(collapsed) {
  ui.classList.toggle('collapsed', collapsed);
  collapseBtn.setAttribute('aria-expanded', String(!collapsed));
  collapseBtn.textContent = collapsed ? 'Menü ▴' : 'Menü ▾';
}

// Kopfzeile nach unten wischen = zuklappen, nach oben = aufklappen
function initSwipe() {
  let startY = null;
  let swiped = false;
  header.addEventListener('pointerdown', (e) => {
    swiped = false;
    startY = e.isPrimary && isBottomSheet() ? e.clientY : null;
  });
  // Am Fenster, weil der Finger die Kopfzeile beim Wischen verlässt
  window.addEventListener('pointerup', (e) => {
    if (startY === null || !e.isPrimary) return;
    const distance = e.clientY - startY;
    startY = null;
    if (Math.abs(distance) < SWIPE_PX) return;
    swiped = true;
    setCollapsed(distance > 0);
  });
  window.addEventListener('pointercancel', () => { startY = null; });
  // Ein Wischen, das auf einem Knopf beginnt, soll ihn nicht auslösen
  header.addEventListener('click', (e) => {
    if (!swiped) return;
    swiped = false;
    e.stopPropagation();
    e.preventDefault();
  }, true);
}

export function initLayout() {
  document.querySelectorAll('.layoutBtn').forEach(btn => {
    btn.addEventListener('click', () => setPreference(btn.dataset.layoutKey));
  });
  collapseBtn.addEventListener('click', () => setCollapsed(!ui.classList.contains('collapsed')));
  coarsePointer.addEventListener('change', applyLayout);
  portrait.addEventListener('change', () => listeners.forEach(callback => callback()));
  initSwipe();
  applyLayout();
}
