import { state, dom } from './state.js';
import { MAX_INSCRIPTIONS, MAX_TEXT_LENGTH, INSCRIPTION_STYLES } from './inscription.js';
import {
  changeInscription,
  deleteInscription,
  getEditedInscription,
  getInscriptionLabel,
  selectInscription,
  setInscriptionPlaceMode
} from './inscription-editor.js';
import {
  GAP,
  ROW_H,
  ROW_W,
  ROW_X,
  addButton,
  drawButtonRow,
  drawRowLabel,
  drawStepper,
  drawText,
  openMenuPage,
  panelColors,
  rowY
} from './menu-panel.js';

// ==========================================================================
// Brillenmenü, Seite „Inschrift“
// ==========================================================================
const ROLL_REPEAT_DEG = 5;

const wrap = (index, count) => (index + count) % count;

// Vor der ersten Auswahl führt „weiter“ zur ersten und „zurück“ zur letzten Inschrift
function stepSelection(step) {
  const list = state.inscriptions;
  const index = list.indexOf(getEditedInscription());
  selectInscription(list[index < 0 ? (step > 0 ? 0 : list.length - 1) : wrap(index + step, list.length)]);
}

function startNewInscription() {
  selectInscription(null);
  setInscriptionPlaceMode(true);
}

// Zwei Stepper in einer Zeile, die Bezeichnung steht beim Wert
function drawHalfStepper(index, half, text, id, onStep, { symbols = ['−', '+'], enabled = true, repeat = true } = {}) {
  const width = (ROW_W - GAP) / 2;
  const side = 90;
  const x = ROW_X + half * (width + GAP);
  const y = rowY(index);
  addButton(`${id}-minus`, symbols[0], x, y, side, ROW_H, isRepeat => onStep(-1, isRepeat), { enabled, repeat, big: true });
  addButton(`${id}-plus`, symbols[1], x + width - side, y, side, ROW_H, isRepeat => onStep(1, isRepeat), { enabled, repeat, big: true });
  drawText(text, x + width / 2, y + ROW_H / 2, {
    font: 'bold 27px sans-serif',
    color: enabled ? panelColors.text : panelColors.muted,
    align: 'center',
    maxWidth: width - 2 * side - 16
  });
}

function getSelectionText(item) {
  if (state.inscriptionPlaceMode) return 'Stelle anvisieren, Trigger';
  if (item) return `${getInscriptionLabel(item)} (${state.inscriptions.indexOf(item) + 1}/${state.inscriptions.length})`;
  return state.inscriptions.length > 0 ? 'Bitte auswählen' : 'Noch keine vorhanden';
}

export function drawInscriptionPage() {
  const item = getEditedInscription();
  const placing = state.inscriptionPlaceMode;
  const editable = item !== null && !placing;
  const isText = editable && item.type === 'text';

  drawStepper(0, 'Bearbeiten', getSelectionText(item), 'ins-select', stepSelection, {
    symbols: ['‹', '›'],
    enabled: state.inscriptions.length > 0 && !placing,
    repeat: false,
    extra: placing
      ? { label: 'Abbrechen', enabled: true, onPress: () => setInscriptionPlaceMode(false) }
      : { label: 'Neu', enabled: state.inscriptions.length < MAX_INSCRIPTIONS, onPress: startNewInscription }
  });

  drawButtonRow(1, 'Ändern', [
    ['ins-text', 'Text ändern', () => openKeyboard(item), { enabled: isText }],
    ['ins-move', 'Verschieben', () => setInscriptionPlaceMode(true), { enabled: editable }],
    ['ins-delete', 'Diese löschen', deleteInscription, { enabled: editable }]
  ]);

  const resize = (field, slider) => (step, isRepeat) => {
    const value = Math.round(item[field]) + step;
    changeInscription(field, Math.min(Number(slider.max), Math.max(Number(slider.min), value)), isRepeat);
  };
  drawRowLabel(2, 'Größe');
  drawHalfStepper(2, 0, item ? `Breite ${Math.round(item.widthCm)} cm` : 'Breite', 'ins-width',
    resize('widthCm', dom.inscriptionWidthSlider), { enabled: editable });
  drawHalfStepper(2, 1, item ? `Höhe ${Math.round(item.heightCm)} cm` : 'Höhe', 'ins-height',
    resize('heightCm', dom.inscriptionHeightSlider), { enabled: editable });

  // Gleiche Auswahl wie im PC-Menü, samt importierter Schriften
  const fonts = [...dom.inscriptionFontSelect.options];
  const fontIndex = item ? fonts.findIndex(option => option.value === item.fontFamily) : -1;
  let fontText = '–';
  if (item?.type === 'text') fontText = fonts[fontIndex]?.text ?? 'Schrift fehlt auf diesem Gerät';
  drawStepper(3, 'Schrift', fontText, 'ins-font', step => {
    const next = fontIndex < 0 ? 0 : wrap(fontIndex + step, fonts.length);
    changeInscription('fontFamily', fonts[next].value);
  }, {
    symbols: ['‹', '›'],
    enabled: isText,
    repeat: false,
    extra: {
      label: `V-Schnitt: ${item?.engraved ? 'AN' : 'AUS'}`,
      enabled: isText,
      onPress: () => changeInscription('engraved', !item.engraved)
    }
  });

  // „Original“ gibt es nur für Bilder
  const styles = Object.keys(INSCRIPTION_STYLES).filter(key => key !== 'original' || item?.type === 'image');
  drawRowLabel(4, 'Stil, Drehung');
  drawHalfStepper(4, 0, item ? INSCRIPTION_STYLES[item.styleKey].label : 'Stil', 'ins-style', step => {
    changeInscription('styleKey', styles[wrap(styles.indexOf(item.styleKey) + step, styles.length)]);
  }, { symbols: ['‹', '›'], enabled: editable, repeat: false });
  drawHalfStepper(4, 1, item ? `Drehung ${Math.round(item.rollDeg)}°` : 'Drehung', 'ins-roll', (step, isRepeat) => {
    const delta = step * (isRepeat ? ROLL_REPEAT_DEG : 1);
    changeInscription('rollDeg', wrap(Math.round(item.rollDeg) + delta, 360), isRepeat);
  }, { enabled: editable });
}

// ==========================================================================
// Unterseite mit Tastatur
// ==========================================================================
const KEY_ROWS = [
  [...'1234567890ß', '⌫'],
  [...'qwertzuiopü*'],
  [...'asdfghjklöä†'],
  ['⇧', ...'yxcvbnm,.–', '↵']
];
// Als Wörter, weil die Symbole nicht in jeder Schrift enthalten sind
const KEY_LABELS = { '⌫': 'Entf', '⇧': 'Groß', '↵': 'Enter' };
const KEYS_TOP = 384;
const KEY_PITCH = 96;
const KEY_H = 84;
const KEY_GAP = 10;
const PREVIEW_LINES = 3;

// text = Eingabe mit Cursor, appliedText = Stand auf dem Stein
const keyboard = { id: null, text: '', appliedText: '', openedText: '', cursor: 0, shift: 'off', typed: false };

const isLineStart = () => keyboard.cursor === 0 || keyboard.text[keyboard.cursor - 1] === '\n';

function resetShift() {
  if (keyboard.shift !== 'lock') keyboard.shift = isLineStart() ? 'once' : 'off';
}

function loadKeyboard(item) {
  Object.assign(keyboard, {
    id: item.id, text: item.text, appliedText: item.text, openedText: item.text, cursor: item.text.length, shift: 'off', typed: false
  });
  resetShift();
}

function openKeyboard(item) {
  loadKeyboard(item);
  openMenuPage('keyboard');
}

// Die ganze Eingabe bis „Fertig“ ist ein Rückgängig-Schritt
function applyText(text) {
  keyboard.appliedText = text;
  changeInscription('text', text, keyboard.typed);
  keyboard.typed = true;
}

function editText(start, end, inserted) {
  const text = keyboard.text.slice(0, start) + inserted + keyboard.text.slice(end);
  if (text.length > MAX_TEXT_LENGTH) return;
  keyboard.text = text;
  keyboard.cursor = start + inserted.length;
  resetShift();
  if (text.trim()) applyText(text); // leer: der alte Text bleibt stehen, bis ein neuer kommt
}

function pressKey(key) {
  const { cursor } = keyboard;
  if (key === '⌫') {
    if (cursor > 0) editText(cursor - 1, cursor, '');
  } else if (key === '⇧') {
    keyboard.shift = { off: 'once', once: 'lock', lock: 'off' }[keyboard.shift];
  } else {
    editText(cursor, cursor, key === '↵' ? '\n' : key);
  }
}

function moveCursor(step) {
  keyboard.cursor = Math.min(keyboard.text.length, Math.max(0, keyboard.cursor + step));
  resetShift();
}

function closeKeyboard() {
  if (!keyboard.text.trim() && keyboard.appliedText !== keyboard.openedText) applyText(keyboard.openedText);
  openMenuPage('inscription');
}

function drawPreview() {
  const lines = `${keyboard.text.slice(0, keyboard.cursor)}|${keyboard.text.slice(keyboard.cursor)}`.split('\n');
  const cursorLine = keyboard.text.slice(0, keyboard.cursor).split('\n').length - 1;
  const first = Math.max(0, Math.min(cursorLine - 1, lines.length - PREVIEW_LINES));
  lines.slice(first, first + PREVIEW_LINES).forEach((line, i) => {
    // Bei langen Zeilen den Teil um den Cursor zeigen
    const at = line.indexOf('|');
    const start = first + i === cursorLine ? Math.max(0, at - 45) : 0;
    drawText(`${start > 0 ? '…' : ''}${line.slice(start)}`, 56, 262 + i * 42, { font: '32px sans-serif', maxWidth: 1080 });
  });
}

export function drawKeyboardPage() {
  const item = getEditedInscription();
  if (item?.type !== 'text') {
    openMenuPage('inscription');
    drawInscriptionPage();
    return;
  }
  // Nach Rückgängig oder einer Änderung am PC gilt der Text auf dem Stein
  if (item.id !== keyboard.id || item.text !== keyboard.appliedText) loadKeyboard(item);

  drawPreview();
  const upper = keyboard.shift !== 'off';
  KEY_ROWS.forEach((row, rowIndex) => {
    const w = (1120 - KEY_GAP * (row.length - 1)) / row.length;
    row.forEach((key, i) => {
      const char = upper && key !== 'ß' ? key.toUpperCase() : key;
      const isShift = key === '⇧';
      addButton(`key-${rowIndex}-${i}`, isShift && keyboard.shift === 'lock' ? 'Fest' : KEY_LABELS[key] ?? char,
        40 + i * (w + KEY_GAP), KEYS_TOP + rowIndex * KEY_PITCH, w, KEY_H, () => pressKey(char),
        { fontSize: KEY_LABELS[key] ? 22 : 44, repeat: key === '⌫', active: isShift && upper });
    });
  });

  const y = KEYS_TOP + KEY_ROWS.length * KEY_PITCH;
  addButton('key-hyphen', '-', 40, y, 84, KEY_H, () => pressKey('-'), { big: true });
  addButton('key-and', '&', 134, y, 84, KEY_H, () => pressKey('&'), { big: true });
  addButton('key-space', 'Leertaste', 228, y, 500, KEY_H, () => pressKey(' '), { repeat: true });
  addButton('key-left', '‹', 738, y, 84, KEY_H, () => moveCursor(-1), { big: true, repeat: true });
  addButton('key-right', '›', 832, y, 84, KEY_H, () => moveCursor(1), { big: true, repeat: true });
  addButton('key-done', 'Fertig', 926, y, 234, KEY_H, closeKeyboard, { active: true });
}
