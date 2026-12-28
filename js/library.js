import { state, dom, getPrimaryPart } from './state.js';
import { FINISH_PRESETS, readFinishKey } from './config.js';
import { menuChanged, modelLoaded, partsChanged } from './events.js';
import {
  applyFinishToParts,
  applyLibraryPreset,
  applyLibraryPresetToParts,
  getStoneFiles
} from './materials.js';
import { loadModelFile } from './models.js';

// ==========================================================================
// Stein- und Modellbibliothek (steine.json, modelle.json – Anleitung: BIBLIOTHEK.md)
// ==========================================================================
const PARALLEL_DOWNLOADS = 4;
const CONFIRM_MS = 4000;
const CONFIRM_TEXT = 'Varianten und Inschriften gehen beim Modellwechsel verloren. Zum Laden noch einmal drücken.';

// Originaleinträge der JSON-Dateien für den Export; null = Datei war nicht lesbar
export const rawLibrary = { steine: null, modelle: null };

function normalizeStone(raw, idx) {
  const color = raw.color || raw.colorMap;
  const name = raw.name || raw.titel;
  const finish = readFinishKey(raw.finish || raw.bearbeitung, Boolean(raw.roughness || raw.roughnessMap));
  return {
    id: raw.id || color || name || `idx_${idx}`,
    name: name || `Material ${idx + 1}`,
    color,
    maps: normalizeMaps(raw, finish),
    preview: raw.preview,
    tileCm: raw.tileCm || raw.kachelCm,
    finish,
    wrap: raw.wrap
  };
}

// Ergebnis: { polished: { normalMap, roughnessMap }, … }. Ältere Einträge kennen nur einen Satz Maps,
// er gehört zur eingetragenen Bearbeitung.
function normalizeMaps(raw, finish) {
  const legacy = { normal: raw.normal || raw.normalMap, roughness: raw.roughness || raw.roughnessMap };
  const list = raw.maps && typeof raw.maps === 'object' ? raw.maps : { [finish ?? 'polished']: legacy };
  const maps = {};
  Object.entries(list).forEach(([key, own]) => {
    if (!FINISH_PRESETS[key] || !(own?.normal || own?.roughness)) return;
    maps[key] = {
      ...(own.normal && { normalMap: own.normal }),
      ...(own.roughness && { roughnessMap: own.roughness })
    };
  });
  return maps;
}

function normalizeModel(raw, idx) {
  return {
    id: raw.id || raw.file,
    name: raw.name || `Modell ${idx + 1}`,
    file: raw.file,
    preview: raw.preview
  };
}

async function readLibraryFile(key) {
  const res = await fetch(`./${key}.json`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`${key}.json fehlt (HTTP ${res.status})`);
  const text = (await res.text()).trim();
  let data = [];
  try {
    if (text) data = JSON.parse(text);
  } catch (err) {
    throw new Error(`${key}.json ist fehlerhaft: ${err.message}`);
  }
  const list = Array.isArray(data) ? data : data?.[key];
  rawLibrary[key] = (Array.isArray(list) ? list : []).filter(item => item && typeof item === 'object');
  return rawLibrary[key];
}

async function loadLibrary(key, container, emptyText, normalize, makeTile) {
  try {
    const items = (await readLibraryFile(key)).map(normalize);
    if (items.length === 0) container.textContent = emptyText;
    else container.replaceChildren(...items.map(makeTile));
    return items;
  } catch (err) {
    container.textContent = err.message;
    return [];
  }
}

export async function loadLibraries() {
  [state.stoneLibrary, state.modelLibrary] = await Promise.all([
    loadLibrary('steine', dom.libraryContent, 'Noch keine Materialien hinterlegt', normalizeStone,
      (item, idx) => createTile(item, 'libBtn', () => applyLibraryPreset(idx))),
    loadLibrary('modelle', dom.modelLibrary, 'Noch keine Modelle hinterlegt', normalizeModel,
      item => createTile(item, 'modelBtn', () => showLibraryModel(item)))
  ]);
  partsChanged();
  syncModelLibrary();
  await refreshOfflineStatus();
}

// ==========================================================================
// Kacheln im PC-Menü
// ==========================================================================
const tiles = new Map(); // Bibliothekseintrag -> Knopf

function createTile(item, className, onPress) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `tile ${className}`;
  btn.title = item.name;
  if (item.preview) {
    const img = document.createElement('img');
    img.src = item.preview;
    img.alt = '';
    img.loading = 'lazy';
    btn.append(img);
  }
  const label = document.createElement('span');
  label.textContent = item.name;
  btn.append(label);
  btn.addEventListener('click', async () => {
    await onPress();
    await refreshOfflineStatus();
  });
  tiles.set(item, btn);
  return btn;
}

// ==========================================================================
// Modell aus der Bibliothek zeigen
// ==========================================================================
let modelRequest = 0;
let loadingModel = null;
let confirmModel = null;
let confirmTimer = 0;
let shownModel = { item: null, file: null };

const isShown = item => shownModel.item === item && state.currentModelFile === shownModel.file;

export function getModelTile(item) {
  if (item === loadingModel) return { label: 'Lädt …', active: false };
  if (item === confirmModel) return { label: 'Wirklich laden?', active: true };
  return { label: item.name, active: isShown(item) };
}

// Hinweis oder Fehler für das Brillenmenü, dort ist die Statuszeile des PC-Menüs nicht zu sehen
export const getLibraryNotice = () => (confirmModel ? CONFIRM_TEXT : dom.errBox.textContent);

function syncModelLibrary() {
  state.modelLibrary.forEach(item => {
    const btn = tiles.get(item);
    if (!btn) return;
    const { label, active } = getModelTile(item);
    btn.querySelector('span').textContent = label;
    btn.classList.toggle('active', active);
  });
  menuChanged();
}

modelLoaded.listen(syncModelLibrary);

function setConfirmModel(item) {
  clearTimeout(confirmTimer);
  confirmModel = item;
  if (item) confirmTimer = setTimeout(() => setConfirmModel(null), CONFIRM_MS);
  syncModelLibrary();
}

// Übernimmt Stein und Bearbeitung des bisherigen Modells, damit Formen im selben Material vergleichbar sind
async function keepStone(previous) {
  if (!previous || previous.libraryIndex < 0) return;
  const token = ++state.materialLoadToken;
  await applyLibraryPresetToParts(previous.libraryIndex, state.modelParts, token);
  if (token !== state.materialLoadToken) return;
  await applyFinishToParts(previous.finishKey, state.modelParts);
  if (token !== state.materialLoadToken) return;
  state.currentLibIndex = previous.libraryIndex;
  partsChanged();
}

export async function showLibraryModel(item) {
  if (state.undoInProgress || item === loadingModel) return;
  // Varianten und Inschriften gehören zum bisherigen Modell und gehen verloren
  const losesWork = state.variants.length > 1 || state.inscriptions.length > 0;
  if (losesWork && item !== confirmModel) {
    setConfirmModel(item);
    dom.statusLine.textContent = CONFIRM_TEXT;
    return;
  }

  const request = ++modelRequest;
  loadingModel = item;
  setConfirmModel(null);
  dom.errBox.textContent = '';
  dom.statusLine.textContent = `Lade Modell „${item.name}“ …`;
  try {
    const res = await fetch(item.file);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const file = new File([await res.blob()], decodeURIComponent(item.file.split('/').pop()));
    if (request !== modelRequest) return;
    const previous = getPrimaryPart();
    if (!await loadModelFile(file)) return;
    shownModel = { item, file };
    await keepStone(previous);
  } catch (err) {
    if (request === modelRequest) {
      dom.errBox.textContent = `Modell „${item.name}“ konnte nicht geladen werden (${err.message}).`;
    }
  } finally {
    if (request === modelRequest) loadingModel = null;
    syncModelLibrary();
  }
}

// ==========================================================================
// Offline-Speicher: sw.js behält jede einmal benutzte Datei, hier lässt sich alles auf einmal laden
// ==========================================================================
let savingOffline = false;

const getItemFiles = item => [...(item.maps ? getStoneFiles(item) : []), item.file, item.preview]
  .filter(path => typeof path === 'string' && path)
  .map(path => new URL(path, document.baseURI).href)
  .filter(url => url.startsWith(location.origin));

const getLibraryItems = () => [...state.stoneLibrary, ...state.modelLibrary];

async function openLibraryCache() {
  const registration = await navigator.serviceWorker?.getRegistration();
  return registration?.active ? caches.open(`ar-viewer:${registration.scope}:library`) : null;
}

export async function refreshOfflineStatus() {
  const cache = await openLibraryCache();
  const cached = new Set(cache ? (await cache.keys()).map(request => request.url) : []);
  const files = new Set(getLibraryItems().flatMap(getItemFiles));
  const saved = [...files].filter(url => cached.has(url)).length;

  getLibraryItems().forEach(item => {
    tiles.get(item)?.classList.toggle('offline', getItemFiles(item).every(url => cached.has(url)));
  });
  dom.saveLibraryBtn.disabled = !cache || savingOffline || saved === files.size;
  dom.clearLibraryBtn.disabled = savingOffline || cached.size === 0;
  if (savingOffline) return;

  if (!cache) dom.libraryOfflineInfo.textContent = 'Offline-Speicher ist in diesem Browser noch nicht bereit.';
  else if (files.size === 0) dom.libraryOfflineInfo.textContent = 'Die Bibliothek ist noch leer.';
  else {
    const usage = (await navigator.storage?.estimate?.())?.usage ?? 0;
    const usedMb = Math.round(usage / 1024 / 1024);
    dom.libraryOfflineInfo.textContent = `${saved} von ${files.size} Dateien auf diesem Gerät (belegt: ${usedMb} MB). Benutzte Materialien und Modelle bleiben automatisch gespeichert.`;
  }
}

export async function saveLibraryOffline() {
  const cache = await openLibraryCache();
  if (!cache || savingOffline) return;
  savingOffline = true;
  dom.errBox.textContent = '';
  await refreshOfflineStatus();

  const files = [...new Set(getLibraryItems().flatMap(getItemFiles))];
  let next = 0;
  let failed = 0;
  const download = async () => {
    while (next < files.length) {
      const url = files[next];
      next += 1;
      dom.libraryOfflineInfo.textContent = `Speichere Datei ${next} von ${files.length} …`;
      if (await cache.match(url)) continue;
      // Gespeichert wird beim Durchlaufen des Service Workers
      await fetch(url).then(res => res.arrayBuffer()).catch(() => { /* zählt unten als fehlend */ });
      if (!await cache.match(url)) failed += 1;
    }
  };
  await Promise.all(Array.from({ length: PARALLEL_DOWNLOADS }, download));

  savingOffline = false;
  await refreshOfflineStatus();
  if (failed > 0) {
    dom.errBox.textContent = `${failed} Datei(en) der Bibliothek konnten nicht gespeichert werden (Internet, Pfade und freien Speicher prüfen).`;
  }
}

export async function clearLibraryOffline() {
  const cache = await openLibraryCache();
  if (!cache || savingOffline) return;
  await Promise.all((await cache.keys()).map(request => cache.delete(request)));
  await refreshOfflineStatus();
}
