# Automatische Tests

Die Tests öffnen die Seite in einem unsichtbaren Chromium und bedienen sie wie ein Nutzer.
GitHub führt sie bei jedem Hochladen aus, das Ergebnis steht auf der Seite „Actions“.

## Auf dem eigenen PC

Einmalig [Node.js](https://nodejs.org) installieren, dann im Ordner `tests`:

```
npm install
npx playwright install chromium
npm test
```

Nur ein Bereich: `npm test -- rueckgaengig`

## Was geprüft wird

| Datei | Inhalt |
|---|---|
| `brille.spec.js` | AR-Sitzung mit simulierter Brille: Start, Zeichnen, Greifen, Brillenmenü, Ende |
| `dateien.spec.js` | Offline-Liste in `sw.js`, Module ohne Ringabhängigkeit, `steine.json`, `modelle.json` |
| `module.spec.js` | ZIP-Archiv, Kamera aus dem Foto |
| `export.spec.js` | Auflösung der Texturen beim Export für die Bibliothek |
| `modelle.spec.js` | Maße, Maßwarnung, Rückfrage beim Modellwechsel |
| `projekt.spec.js` | Speichern, Laden, ältere Projektdateien, automatisches Sichern |
| `rueckgaengig.spec.js` | Jeder Schritt stellt den Stand genau wieder her |
| `start.spec.js` | Kundenlink, AR/VR-Knopf, sparsames Zeichnen, Content-Security-Policy, Start ohne Internet |

Nicht geprüft werden echte Brillen und Handys, Safari, Firefox und das Aussehen.

`beispiele/` enthält Projektdateien, die mit früheren Fassungen gespeichert wurden. Ändert sich das
Dateiformat, dort eine Datei der bisherigen Fassung ergänzen, damit alte Projekte lesbar bleiben.
