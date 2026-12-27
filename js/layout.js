// ==========================================================================
// PC- oder Mobilansicht: automatisch nach Eingabeart, auf der Seite „Licht“ umstellbar
// Der erste Wert wird schon in index.html gesetzt, damit die Ansicht beim Laden nicht springt.
// ==========================================================================
const LAYOUT_STORAGE_KEY = 'arLayout'; // wird schon in index.html gelesen
const root = document.documentElement;
const ui = document.getElementById('ui');
const collapseBtn = document.getElementById('collapseBtn');
const header = ui.querySelector('.panel-header');
const footer = ui.querySelector('.panel-footer');
const xrButton = document.getElementById('xrButton');

const coarsePointer = window.matchMedia('(pointer: coarse)');
const portrait = window.matchMedia('(orientation: portrait)');
const DRAG_START_PX = 8;
const MIN_CONTENT_PX = 130; // Reiter und eine Zeile Inhalt

let preference = root.dataset.layoutPreference ?? 'auto';
const listeners = [];

export const isTouchLayout = () => root.dataset.layout === 'touch';

// Mobilansicht im Hochformat: Das Menü liegt unten statt links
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

// Hochformat: Menü an der Kopfzeile auf jede Höhe ziehen, von zugeklappt bis zum ganzen Bildschirm
function initSheetDrag() {
  let drag = null;
  let suppressClick = false;

  header.addEventListener('pointerdown', (e) => {
    suppressClick = false;
    drag = e.isPrimary && isBottomSheet() ? { startY: e.clientY, active: false } : null;
  });

  // Am Fenster, weil der Zeiger die Kopfzeile beim Ziehen verlässt
  window.addEventListener('pointermove', (e) => {
    if (!drag || !e.isPrimary) return;
    const moved = drag.startY - e.clientY;
    if (!drag.active) {
      if (Math.abs(moved) < DRAG_START_PX) return;
      drag.active = true;
      drag.wasCollapsed = ui.classList.contains('collapsed');
      drag.startHeight = ui.offsetHeight;
      drag.previousHeight = ui.style.getPropertyValue('--sheet-height');
      setCollapsed(false);
    }
    const minHeight = header.offsetHeight + footer.offsetHeight;
    const height = Math.min(window.innerHeight, Math.max(minHeight, drag.startHeight + moved));
    ui.style.setProperty('--sheet-height', `${(height / window.innerHeight * 100).toFixed(2)}dvh`);
  });

  const endDrag = () => {
    if (drag?.active) {
      suppressClick = true;
      const contentHeight = ui.offsetHeight - header.offsetHeight - footer.offsetHeight;
      if (contentHeight < MIN_CONTENT_PX) {
        // Zu niedrig für Inhalt: zuklappen, nach kurzem Hochwischen auf die vorige Höhe öffnen
        ui.style.setProperty('--sheet-height', drag.previousHeight);
        setCollapsed(!drag.wasCollapsed);
      }
    }
    drag = null;
  };
  window.addEventListener('pointerup', (e) => { if (e.isPrimary) endDrag(); });
  window.addEventListener('pointercancel', endDrag);

  // Ein Ziehen, das auf einem Knopf beginnt, soll ihn nicht auslösen
  header.addEventListener('click', (e) => {
    if (!suppressClick) return;
    suppressClick = false;
    e.stopPropagation();
    e.preventDefault();
  }, true);
}

// Logo und Startknopf ausblenden, sobald das Menü bis zu ihnen hinaufreicht
function updateCoveredTop() {
  const covered = isBottomSheet() && ui.getBoundingClientRect().top < xrButton.getBoundingClientRect().bottom;
  root.classList.toggle('sheet-covers-top', covered);
}

export function initLayout() {
  document.querySelectorAll('.layoutBtn').forEach(btn => {
    btn.addEventListener('click', () => setPreference(btn.dataset.layoutKey));
  });
  collapseBtn.addEventListener('click', () => setCollapsed(!ui.classList.contains('collapsed')));
  coarsePointer.addEventListener('change', applyLayout);
  portrait.addEventListener('change', () => listeners.forEach(callback => callback()));
  initSheetDrag();
  new ResizeObserver(updateCoveredTop).observe(ui);
  onLayoutChange(updateCoveredTop);
  window.addEventListener('resize', updateCoveredTop);
  applyLayout();
}
