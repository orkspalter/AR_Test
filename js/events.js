// Meldungen zwischen den Modulen: Wer Daten ändert, meldet das hier und muss die Anzeige nicht kennen.
// So hängen die Module nur in eine Richtung voneinander ab (geprüft in tests/dateien.spec.js).
//
// Melden: partsChanged()   Zuhören: partsChanged.listen(() => { … })   Zuhörer laufen sofort.
function createEvent() {
  const listeners = [];
  const emit = (...args) => listeners.forEach(listener => listener(...args));
  emit.listen = listener => { listeners.push(listener); };
  return emit;
}

export const partsChanged = createEvent(); // Auswahl, Material oder Bearbeitung der Bauteile
export const modelReset = createEvent(); // neue Bauteile aufgebaut
export const modelLoaded = createEvent(); // Modelldatei übernommen
export const inscriptionsChanged = createEvent(); // Inschriften ersetzt, z. B. durch Rückgängig
export const clippingChanged = createEvent(); // Bodenschnitt
export const hudChanged = createEvent(); // Angaben in der Infoleiste, zeichnet auch das Brillenmenü neu
export const menuChanged = createEvent(); // nur das Brillenmenü
export const menuTabLeft = createEvent(); // Reiter im Brillenmenü verlassen (Name des Reiters)
