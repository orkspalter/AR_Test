import { state, dom } from './state.js';
import { getKeyHelp } from './keys.js';
import { isTouchLayout } from './layout.js';

// ==========================================================================
// Reiter des PC-Menüs
// ==========================================================================
const tabs = [...dom.pageTabs.querySelectorAll('[role="tab"]')];
let currentPage = 'project';
const listeners = [];

export const getCurrentPage = () => currentPage;

export function onPageChange(callback) {
  listeners.push(callback);
}

const isAvailable = tab => !(state.customerMode && tab.classList.contains('expert-only'))
  && !(isTouchLayout() && tab.classList.contains('desktop-only'));

export function showPage(key) {
  const requested = tabs.find(tab => tab.dataset.page === key);
  // Im Kundenmodus und in der Touch-Ansicht gibt es nicht alle Seiten
  const active = isAvailable(requested) ? requested : tabs.find(tab => tab.dataset.page === 'stone');
  currentPage = active.dataset.page;
  if (currentPage === 'keys') renderKeysPage();
  tabs.forEach(tab => {
    const selected = tab === active;
    tab.classList.toggle('active', selected);
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    document.getElementById(tab.getAttribute('aria-controls')).hidden = !selected;
  });
  // Touch: Reiter liegen in einer wischbaren Zeile
  if (isTouchLayout()) active.scrollIntoView({ block: 'nearest', inline: 'center' });
  listeners.forEach(callback => callback());
}

// Nach dem Wechsel von Kundenmodus oder Ansicht prüfen, ob die offene Seite noch erlaubt ist
export function refreshPages() {
  showPage(currentPage);
}

function renderKeysPage() {
  const help = getKeyHelp();
  const sections = [
    ['Linker Controller', help.left],
    ['Rechter Controller', help.right],
    ['Beide Controller', help.both],
    ['PC', help.pc]
  ];
  dom.keysPage.replaceChildren(...sections.map(([title, rows]) => {
    const section = document.createElement('div');
    section.className = 'key-section';
    const heading = document.createElement('h2');
    heading.textContent = title;
    const list = document.createElement('dl');
    rows.forEach(([key, text]) => {
      const term = document.createElement('dt');
      term.textContent = key;
      const description = document.createElement('dd');
      description.textContent = text;
      list.append(term, description);
    });
    section.append(heading, list);
    return section;
  }));
}

export function initPages() {
  tabs.forEach(tab => tab.addEventListener('click', () => showPage(tab.dataset.page)));
  dom.pageTabs.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const available = tabs.filter(isAvailable);
    const index = available.findIndex(tab => tab.dataset.page === currentPage);
    const next = available[(index + step + available.length) % available.length];
    showPage(next.dataset.page);
    next.focus();
  });
  refreshPages();
}
