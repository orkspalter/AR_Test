# Stein- und Modellbibliothek

Die Bibliothek besteht aus zwei Listen und zwei Ordnern im Repository:

- `steine.json` und Ordner `steine/`
- `modelle.json` und Ordner `modelle/`

## Neuen Eintrag anlegen

1. Viewer am PC in Chrome oder Edge öffnen (Werkstattmodus).
2. Stein: unter „Material“ bei „Eigene Farbe“ die Farbtextur laden, Kachelgröße und Bearbeitung einstellen, dann „Material für die Bibliothek exportieren“.
   Modell: unter „Projekt“ das Modell laden, dann unter „Modelle“ auf „Modell für die Bibliothek exportieren“.
3. Das heruntergeladene ZIP entpacken.
4. Auf GitHub im richtigen Branch „Add file“ → „Upload files“ wählen, den **Inhalt** des entpackten Ordners hineinziehen und speichern.
5. Nach ein bis zwei Minuten die Seite neu laden.

Mehrere Einträge lassen sich nacheinander exportieren und gemeinsam hochladen. Es zählt dann die JSON-Datei aus dem **letzten** ZIP. Vor dem Schließen oder Neuladen der Seite bitte hochladen, sonst fehlen die noch nicht hochgeladenen Einträge im nächsten Export.

Ein Export mit gleichem Namen ersetzt den vorhandenen Eintrag.

## Aufbau der Listen

`steine.json`

```json
{
  "steine": [
    {
      "id": "impala",
      "name": "Impala",
      "color": "./steine/impala/farbe.webp",
      "preview": "./steine/impala/vorschau.webp",
      "tileCm": 65,
      "finish": "polished",
      "maps": {
        "flamed": {
          "normal": "./steine/impala/geflammt-normal.webp",
          "roughness": "./steine/impala/geflammt-roughness.webp"
        }
      }
    }
  ]
}
```

`preview`, `tileCm`, `finish` und `maps` sind optional. `finish` ist die Bearbeitung, mit der das Material zuerst erscheint:

- `polished`: Poliert
- `honed`: Geschliffen
- `flamed`: Geflammt
- `brushed`: Gebürstet

Die Farbtextur genügt für alle vier Bearbeitungen, der Viewer bringt die Oberflächenstrukturen mit. Unter `maps` kann ein Material für einzelne Bearbeitungen eigene Normal- und Roughness-Maps haben, sie ersetzen dann die mitgelieferte Struktur.

Ältere Einträge mit `normal` und `roughness` direkt am Material gelten weiter, die Maps gehören dann zur eingetragenen Bearbeitung. `rough` wird als Geflammt gelesen, `pbr` als Poliert (ohne Roughness-Map als Geschliffen).

`modelle.json`

```json
{
  "modelle": [
    {
      "id": "stele-rund",
      "name": "Stele rund",
      "file": "./modelle/stele-rund.glb",
      "preview": "./modelle/stele-rund.webp"
    }
  ]
}
```

Modelle: GLB in Metern (ohne Draco-Komprimierung) oder STL/OBJ in Zentimetern.

Zum Entfernen den Eintrag aus der Liste löschen und die zugehörigen Dateien im Ordner löschen. Die `id` eines Steins nicht ändern, gespeicherte Projekte finden ihn darüber wieder.

## Grenzen von GitHub

- Veröffentlichte Seite: höchstens 1 GB
- Einzelne Datei: höchstens 100 MB, beim Hochladen im Browser 25 MB

Der Export speichert Texturen als WebP mit höchstens 2048 Pixeln. Farbtexturen ab 100 cm Kachelgröße behalten bis zu 4096 Pixel, damit große Platten auch aus der Nähe scharf bleiben. Deshalb die Kachelgröße vor dem Export einstellen. Kleinere Bilder werden nicht vergrößert, Modelle unverändert übernommen.

Alles in diesem Repository ist öffentlich. Kundenbezogene Modelle gehören in die Projektdatei, nicht in die Bibliothek.
