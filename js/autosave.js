import { state, dom } from './state.js';
import { STORES, requestResult, transact } from './storage.js';
import { applyProject, collectProject, isProjectLoading } from './project.js';

// ==========================================================================
// Automatisches Sichern auf diesem Gerät
//
// „current“ ist die laufende Sitzung, „previous“ die vorige, die beim Start angeboten wird. Modelle, Texturen
// und Schriften liegen getrennt und werden nur einmal geschrieben, danach nur noch die Einstellungen.
// ==========================================================================
const SAVE_INTERVAL_MS = 4000;
const OTHER_TAB_HINT_MS = 1500;
const LOCK_NAME = `ar-viewer-autosave:${new URL('./', window.location.href).pathname}`;
const BOTH_STORES = [STORES.sessions, STORES.files];

const fileKeys = new WeakMap(); // Datei -> Schlüssel im Speicher
let active = false;
let saving = false;
let currentExists = false;
let lastSignature = '';

function getFileKey(file) {
  if (!fileKeys.has(file)) fileKeys.set(file, `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);
  return fileKeys.get(file);
}

const formatTime = (date, options) => date.toLocaleString('de-DE', options);

function hasContent(data) {
  return Boolean(data.modelInfo.file || data.photo || data.projectName || data.customerNote || data.inscriptions.items.length > 0
    || data.variants.length > 1
    || data.variants.some(v => v.parts.some(part => Object.values(part.textures).some(Boolean))));
}

// Gibt es etwas, das ein neues oder geladenes Projekt ersetzen würde?
export const hasProjectWork = () => hasContent(collectProject().data) || state.undoStack.length > 0;

// Bilddaten der Ornamente sind über ihre assetId eindeutig und bleiben beim Vergleich außen vor
function getSignature(data, files) {
  return JSON.stringify([data, files.map(({ name, key }) => [name, key])],
    (key, value) => (key === 'savedAt' || key === 'dataUrl' ? undefined : value));
}

async function deleteUnusedFiles(tx) {
  const sessions = await requestResult(tx.objectStore(STORES.sessions).getAll());
  const used = new Set(sessions.flatMap(session => session.files.map(({ key }) => key)));
  const store = tx.objectStore(STORES.files);
  const keys = await requestResult(store.getAllKeys());
  await Promise.all(keys.filter(key => !used.has(key)).map(key => requestResult(store.delete(key))));
}

async function save() {
  if (!active || saving || isProjectLoading() || state.undoInProgress || state.modelParts.length === 0) return;
  saving = true;
  try {
    const { data, files: projectFiles } = collectProject();
    const files = [...projectFiles].map(([file, name]) => ({ file, name, key: getFileKey(file) }));
    const signature = getSignature(data, files);
    if (signature === lastSignature || (!currentExists && !hasContent(data))) return;

    await transact(BOTH_STORES, 'readwrite', async tx => {
      const store = tx.objectStore(STORES.files);
      const existing = new Set(await requestResult(store.getAllKeys()));
      await Promise.all(files.filter(({ key }) => !existing.has(key)).map(({ file, key }) => requestResult(store.put(file, key))));
      await requestResult(tx.objectStore(STORES.sessions)
        .put({ data, files: files.map(({ name, key }) => ({ name, key })) }, 'current'));
      await deleteUnusedFiles(tx);
    });
    lastSignature = signature;
    currentExists = true;
    dom.autosaveInfo.textContent = `Automatisch gesichert um ${formatTime(new Date(), { timeStyle: 'short' })} Uhr, nur auf diesem Gerät.`;
  } catch (err) {
    console.warn('Automatisches Sichern fehlgeschlagen:', err);
    dom.autosaveInfo.textContent = err?.name === 'QuotaExceededError'
      ? 'Automatisches Sichern nicht möglich: Der Speicher ist voll. Bitte Projekt speichern.'
      : 'Automatisches Sichern nicht möglich. Bitte Projekt von Hand speichern.';
  } finally {
    saving = false;
  }
}

// ==========================================================================
// Vorige Sitzung anbieten
// ==========================================================================
// Die letzte Sitzung zur Seite legen, damit neue Arbeit sie nicht überschreibt
function takePreviousSession() {
  return transact(BOTH_STORES, 'readwrite', async tx => {
    const store = tx.objectStore(STORES.sessions);
    const last = await requestResult(store.get('current'));
    if (last) {
      await requestResult(store.put(last, 'previous'));
      await requestResult(store.delete('current'));
      await deleteUnusedFiles(tx);
    }
    return last ?? requestResult(store.get('previous'));
  });
}

function dropPreviousSession() {
  return transact(BOTH_STORES, 'readwrite', async tx => {
    await requestResult(tx.objectStore(STORES.sessions).delete('previous'));
    await deleteUnusedFiles(tx);
  });
}

function readFiles(session) {
  return transact([STORES.files], 'readonly', async tx => {
    const store = tx.objectStore(STORES.files);
    return new Map(await Promise.all(session.files
      .map(async ({ name, key }) => [name, await requestResult(store.get(key))])));
  });
}

function offerPreviousSession(session, librariesReady) {
  const { data } = session;
  const name = data.projectName || data.modelInfo.fileName || 'ohne Namen';
  const time = formatTime(new Date(data.savedAt), { dateStyle: 'short', timeStyle: 'short' });
  dom.restoreText.textContent = `Letzter Stand vom ${time} Uhr: „${name}“`;
  dom.restoreNotice.hidden = false;
  const setBusy = busy => { dom.restoreBtn.disabled = busy; dom.discardRestoreBtn.disabled = busy; };

  dom.restoreBtn.addEventListener('click', async () => {
    if (currentExists && !window.confirm('Der letzte Stand ersetzt, was gerade geöffnet ist. Fortfahren?')) return;
    setBusy(true);
    try {
      await librariesReady; // Steine werden über die Bibliothek zugeordnet
      if (!await applyProject(data, await readFiles(session), 'Letzter Stand')) return;
      dom.restoreNotice.hidden = true;
      await save();
      if (currentExists) await dropPreviousSession();
    } catch (err) {
      dom.errBox.textContent = `Letzter Stand konnte nicht wiederhergestellt werden: ${err?.message || String(err)}`;
    } finally {
      setBusy(false);
    }
  });

  dom.discardRestoreBtn.addEventListener('click', async () => {
    setBusy(true);
    try {
      await dropPreviousSession();
      dom.restoreNotice.hidden = true;
    } catch (err) {
      dom.errBox.textContent = `Letzter Stand konnte nicht gelöscht werden: ${err?.message || String(err)}`;
    } finally {
      setBusy(false);
    }
  });
}

// ==========================================================================
// Neues Projekt
// ==========================================================================
// Sichert den aktuellen Stand sofort; true = er wird nach dem Neuladen zum Wiederherstellen angeboten
async function secureCurrentState() {
  while (saving) await new Promise(resolve => { setTimeout(resolve, 50); });
  await save();
  const { data, files } = collectProject();
  return currentExists && lastSignature === getSignature(data, [...files].map(([file, name]) => ({ name, key: getFileKey(file) })));
}

export async function askForNewProject() {
  if (dom.newProjectDialog.open) return;
  if (isProjectLoading() || state.undoInProgress) {
    dom.statusLine.textContent = 'Bitte warten, bis das Laden abgeschlossen ist.';
    return;
  }
  if (!hasProjectWork()) {
    window.location.reload();
    return;
  }
  dom.newProjectBtn.disabled = true;
  const secured = await secureCurrentState();
  dom.newProjectBtn.disabled = false;
  dom.newProjectDialogHint.textContent = secured
    ? 'Der jetzige Stand lässt sich danach über „Wiederherstellen“ zurückholen. Dauerhaft behalten Sie ihn nur, wenn Sie das Projekt speichern.'
    : 'Der jetzige Stand geht dabei verloren. Bitte vorher das Projekt speichern, wenn Sie ihn noch brauchen.';
  dom.newProjectDialog.returnValue = '';
  dom.newProjectDialog.showModal();
}

// Neu laden setzt wirklich alles zurück; der gesicherte Stand wird beim Start angeboten
export function initNewProjectDialog() {
  dom.newProjectDialog.addEventListener('close', () => {
    if (dom.newProjectDialog.returnValue === 'new') window.location.reload();
  });
}

// ==========================================================================
// Start
// ==========================================================================
// Nur ein Tab sichert, sonst überschreiben sich zwei Tabs gegenseitig. Ein zweiter übernimmt, sobald der erste zu ist.
function acquireTabLock() {
  if (!navigator.locks) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const hint = setTimeout(() => {
      dom.autosaveInfo.textContent = 'Der Viewer ist schon in einem anderen Tab offen. Automatisch gesichert wird nur dort.';
    }, OTHER_TAB_HINT_MS);
    navigator.locks.request(LOCK_NAME, () => {
      clearTimeout(hint);
      resolve();
      return new Promise(() => { /* gilt bis zum Schließen des Tabs */ });
    }).catch(reject);
  });
}

export async function initAutosave(librariesReady) {
  try {
    await acquireTabLock();
    const previous = await takePreviousSession();
    if (previous) offerPreviousSession(previous, librariesReady);
    dom.autosaveInfo.textContent = 'Änderungen werden automatisch auf diesem Gerät gesichert.';
  } catch (err) {
    console.warn('Automatisches Sichern nicht verfügbar:', err);
    dom.autosaveInfo.textContent = 'Automatisches Sichern ist in diesem Browser nicht verfügbar.';
    return;
  }
  active = true;
  setInterval(save, SAVE_INTERVAL_MS);
  document.addEventListener('visibilitychange', () => { if (document.hidden) save(); });
  window.addEventListener('pagehide', save);
}
