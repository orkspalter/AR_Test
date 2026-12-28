import { MAX_UNDO_STEPS } from './config.js';
import { state, dom } from './state.js';

// ==========================================================================
// Verlauf für „Rückgängig“. Aufnehmen und Wiederherstellen eines Schritts: undo-restore.js
// ==========================================================================
let captureSnapshot = null;
let releaseVariants = null;

export function setUndoHandlers(handlers) {
  ({ captureSnapshot, releaseVariants } = handlers);
}

export function updateUndoButton() {
  const count = state.undoStack.length;
  dom.undoBtn.disabled = count === 0;
  dom.undoBtn.textContent = `Rückgängig (${count}/${MAX_UNDO_STEPS})`;
  if (count > 0) {
    const last = state.undoStack[count - 1];
    dom.undoBtn.title = `Rückgängig: ${last.label} (Strg+Z oder Steuerkreuz oben 0,6 s halten)`;
  } else {
    dom.undoBtn.title = 'Keine Aktion zum Rückgängigmachen';
  }
}

export function pushUndoSnapshot(label) {
  if (state.undoInProgress || state.modelParts.length === 0) return;
  state.undoStack.push(captureSnapshot(label));
  if (state.undoStack.length > MAX_UNDO_STEPS) releaseVariants(state.undoStack.shift().variants);
  updateUndoButton();
}

export function clearUndoHistory() {
  const variants = state.undoStack.flatMap(snap => snap.variants);
  state.undoStack = [];
  releaseVariants(variants);
  updateUndoButton();
}
