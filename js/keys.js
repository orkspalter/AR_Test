import { state } from './state.js';

// ==========================================================================
// Tastenbelegung: gemeinsame Quelle für Brillenmenü, Infoleiste und PC-Menü
// ==========================================================================
export function getKeyHelp() {
  const gripText = state.positionLocked
    ? 'Gesperrt (Seite „Aufstellung“)'
    : (state.plumbLockEnabled ? 'Modell auf dem Boden schieben, drehen' : 'Modell frei heben, drehen, neigen');
  return {
    left: [
      ['Stick', 'Kachelgröße ändern'],
      ['Stick drücken', 'Menü zeigen / nur Modell'],
      ['Kreuz unten', 'Maßrahmen an / aus'],
      ['Kreuz oben, seitlich', state.variants.length > 1 ? 'Nächste Variante' : 'Nächstes Material'],
      ['… 0,6 s halten', 'Rückgängig']
    ],
    right: [
      ['Stick', 'Drehen, frei auch neigen'],
      ['Stick drücken', 'Nächstes Bauteil'],
      ['A', 'Maserung +45°'],
      ['Y (auch X / B)', 'Nächste Bearbeitung'],
      ['… 0,6 s halten', 'Lotrecht ↔ Frei im Raum']
    ],
    both: [
      ['Grip halten', gripText],
      ['Trigger auf Menüknopf', 'Knopf drücken, + / − gehalten läuft weiter'],
      ['Trigger auf Bauteil', 'Bauteil auswählen, auf der Seite „Inschrift“ auch Inschriften (rechts)'],
      ['Trigger 0,6 s / 2×', 'Modell 1,2 m vor dir absetzen'],
      ['Menü verschieben', 'Freie Fläche anvisieren, Trigger oder Grip halten | Stick: Abstand'],
      ['Gefälle messen', '3 Bodenpunkte mit dem Controller berühren, je Trigger drücken']
    ],
    pc: [
      ['V', 'Nächste Variante'],
      ['K', 'Kundenmodus / Werkstattmodus'],
      ['Strg+Z', 'Rückgängig'],
      ['Esc', 'Inschrift: Platzieren abbrechen oder Bearbeiten beenden'],
      ['Klick auf den Stein', 'Bauteil auswählen, auf der Seite „Inschrift“ auch Inschriften']
    ]
  };
}

// Kurzfassung für die Infoleiste über dem Brillenmenü (zwei Zeilen)
export function getKeySummary() {
  const next = state.variants.length > 1 ? 'Variante' : 'Material';
  return [
    'Trigger: Bauteil wählen, 0,6 s = vor mir absetzen  |  A: Maserung',
    `Kreuz oben: ${next}, 0,6 s = Rückgängig  |  Y: Bearbeitung, 0,6 s = Lotrecht / Frei im Raum`
  ];
}
