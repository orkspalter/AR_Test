import { state } from './state.js';

// ==========================================================================
// Tastenbelegung je Gerät: Controller fürs Brillenmenü, Maus/Tastatur oder Finger fürs Menü der Webseite
// ==========================================================================
export function getControllerHelp() {
  const gripText = state.positionLocked
    ? 'Gesperrt (Seite „Positionierung“)'
    : (state.plumbLockEnabled ? 'Modell auf dem Boden schieben, drehen' : 'Modell frei heben, drehen, neigen');
  return {
    left: [
      ['Stick', 'Kachelgröße ändern'],
      ['Stick drücken', 'Menü zeigen / nur Modell'],
      ['Kreuz unten', 'Maßrahmen an / aus'],
      ['Kreuz oben, seitlich', state.variants.length > 1 ? 'Nächste Variante' : 'Nächstes Material'],
      ['Kreuz oben 0,6 s halten', 'Rückgängig']
    ],
    right: [
      ['Stick', 'Drehen, frei auch neigen'],
      ['Stick drücken', 'Nächstes Bauteil'],
      ['A', 'Maserung +45°'],
      ['Y (auch X / B)', 'Nächste Bearbeitung'],
      ['Y 0,6 s halten', 'Lotrecht ↔ Frei im Raum']
    ],
    both: [
      ['Grip halten', gripText],
      ['Trigger auf Menüknopf', 'Knopf drücken, + / − gehalten läuft weiter'],
      ['Trigger auf Bauteil', 'Bauteil auswählen, auf der Seite „Inschrift“ auch Inschriften (rechts)'],
      ['Trigger 0,6 s / 2×', 'Modell 1,2 m vor dir absetzen'],
      ['Menü verschieben', 'Freie Fläche anvisieren, Trigger oder Grip halten | Stick: Abstand'],
      ['Gefälle messen', '3 Bodenpunkte mit dem Controller berühren, je Trigger drücken']
    ]
  };
}

export const DESKTOP_HELP = [
  ['Tastatur', [
    ['V', 'Nächste Variante'],
    ['K', 'Kundenmodus / Werkstattmodus'],
    ['Strg+Z', 'Rückgängig'],
    ['Esc', 'Inschrift: Platzieren abbrechen oder Bearbeiten beenden']
  ]],
  ['Maus', [
    ['Klick auf den Stein', 'Bauteil auswählen, auf der Seite „Inschrift“ auch Inschriften'],
    ['Linke Taste ziehen', 'Ansicht drehen'],
    ['Rechte Taste ziehen', 'Ansicht verschieben'],
    ['Mausrad', 'Vergrößern / verkleinern'],
    ['Im Foto ziehen', 'Stein auf dem Boden verschieben']
  ]]
];

export const TOUCH_HELP = [
  ['Finger', [
    ['Auf den Stein tippen', 'Bauteil auswählen, auf der Seite „Inschrift“ auch Inschriften'],
    ['Ein Finger ziehen', 'Ansicht drehen'],
    ['Zwei Finger ziehen', 'Ansicht verschieben'],
    ['Zwei Finger spreizen', 'Vergrößern / verkleinern'],
    ['Im Foto ziehen', 'Stein auf dem Boden verschieben']
  ]]
];

// Kurzfassung für die Infoleiste über dem Brillenmenü (zwei Zeilen)
export function getKeySummary() {
  const next = state.variants.length > 1 ? 'Variante' : 'Material';
  return [
    'Trigger: Bauteil wählen, 0,6 s = vor mir absetzen  |  A: Maserung',
    `Kreuz oben: ${next}, 0,6 s = Rückgängig  |  Y: Bearbeitung, 0,6 s = Lotrecht / Frei im Raum`
  ];
}
