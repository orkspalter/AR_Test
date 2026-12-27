import { crc32 } from './archive.js';
import { state, dom } from './state.js';
import { STORES, requestResult, transact } from './storage.js';

// ==========================================================================
// Eigene Schriften für Inschriften
//
// Importierte Schriften bleiben auf diesem Gerät gespeichert. Benutzte Schriften wandern zusätzlich in die
// Projektdatei, damit die Inschrift auf PC und Brille gleich aussieht.
// ==========================================================================
const FONT_FILE = /\.(ttf|otf|woff2?)$/i;
const MAX_FONT_BYTES = 20 * 1024 * 1024;
const FAMILY_IN_VALUE = /^"(Schrift-[0-9a-z-]+)"/;

const fonts = new Map(); // family -> { family, label, file, face }

const toFontValue = family => `"${family}", serif`;
const getFamily = value => FAMILY_IN_VALUE.exec(value ?? '')?.[1] ?? null;

export const isImportedFont = value => fonts.has(getFamily(value));
export const isMissingFont = value => getFamily(value) !== null && !isImportedFont(value);

function renderFontOptions() {
  const select = dom.inscriptionFontSelect;
  const selected = select.value;
  select.querySelector('optgroup')?.remove();
  if (fonts.size > 0) {
    const group = document.createElement('optgroup');
    group.label = 'Eigene Schriften';
    [...fonts.values()].sort((a, b) => a.label.localeCompare(b.label, 'de'))
      .forEach(({ family, label }) => group.append(new Option(label, toFontValue(family))));
    select.append(group);
  }
  select.value = selected;
  if (select.selectedIndex < 0) select.selectedIndex = 0;
}

// Der Name entsteht aus dem Inhalt: Dieselbe Schrift wird überall wiedererkannt und nur einmal geführt
async function registerFont(file, label) {
  if (file.size > MAX_FONT_BYTES) throw new Error(`Schrift „${label}“ ist größer als 20 MB.`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const family = `Schrift-${crc32(bytes).toString(16)}-${bytes.length.toString(36)}`;
  if (!fonts.has(family)) {
    // Voller Bereich, sonst verdickt der Browser Schriften ohne eigenen fetten Schnitt künstlich
    const face = new FontFace(family, bytes, { weight: '1 1000' });
    try {
      await face.load();
    } catch {
      throw new Error(`„${file.name}“ ist keine lesbare Schriftdatei.`);
    }
    document.fonts.add(face);
    // Kopie im Arbeitsspeicher: gilt auch, wenn die Datei auf dem PC verschoben wird
    fonts.set(family, { family, label, file: new File([bytes], file.name), face });
    renderFontOptions();
  }
  return fonts.get(family);
}

// Liefert den Wert für die Schriftauswahl
export async function importFont(file) {
  if (!FONT_FILE.test(file.name)) throw new Error('Nur Schriftdateien (TTF, OTF, WOFF, WOFF2) erlaubt.');
  const { family, label, file: copy } = await registerFont(file, file.name.replace(FONT_FILE, '').slice(0, 60));
  let stored = true;
  try {
    await transact([STORES.fonts], 'readwrite', async tx => {
      await requestResult(tx.objectStore(STORES.fonts).put({ label, file: copy }, family));
    });
  } catch {
    stored = false; // gilt dann nur bis zum Schließen der Seite
  }
  return { value: toFontValue(family), label, stored };
}

export async function loadStoredFonts() {
  try {
    const saved = await transact([STORES.fonts], 'readonly',
      tx => requestResult(tx.objectStore(STORES.fonts).getAll()));
    await Promise.allSettled(saved.map(({ file, label }) => registerFont(file, label)));
  } catch (err) {
    console.warn('Gespeicherte Schriften nicht lesbar:', err);
  }
}

const usesFont = (inscriptions, family) => inscriptions
  .some(item => item.type === 'text' && getFamily(item.fontFamily) === family);

export async function removeFont(value) {
  const font = fonts.get(getFamily(value));
  if (!font) return;
  const inUse = usesFont(state.inscriptions, font.family)
    || state.undoStack.some(snap => usesFont(snap.inscriptions, font.family));
  if (inUse) throw new Error(`Schrift „${font.label}“ wird im aktuellen Projekt noch verwendet.`);
  await transact([STORES.fonts], 'readwrite',
    tx => requestResult(tx.objectStore(STORES.fonts).delete(font.family)));
  document.fonts.delete(font.face);
  fonts.delete(font.family);
  renderFontOptions();
}

// ==========================================================================
// Projektdatei
// ==========================================================================
export function serializeUsedFonts(addFile) {
  return [...fonts.values()]
    .filter(({ family }) => usesFont(state.inscriptions, family))
    .map(({ label, file }) => ({ label, file: addFile('schriften', file) }));
}

export async function loadProjectFonts(saved, openFile, warnings) {
  if (!Array.isArray(saved)) return;
  for (const entry of saved) {
    const label = typeof entry?.label === 'string' ? entry.label.slice(0, 60) : 'unbekannt';
    try {
      const file = await openFile(entry?.file);
      if (!file) throw new Error(`Schrift „${label}“ fehlt in der Projektdatei.`);
      await registerFont(file, label);
    } catch (err) {
      warnings.push(err.message);
    }
  }
}
