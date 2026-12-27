# Stein- und Modellbibliothek

Die Bibliothek besteht aus zwei Listen und zwei Ordnern im Repository:

- `steine.json` und Ordner `steine/`
- `modelle.json` und Ordner `modelle/`

## Neuen Eintrag anlegen

1. Viewer am PC in Chrome oder Edge öffnen (Werkstattmodus).
2. Stein: unter „Material“ eigene Texturen laden, Kachelgröße und Bearbeitung einstellen, dann „Material für die Bibliothek exportieren“.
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
      "normal": "./steine/impala/normal.webp",
      "roughness": "./steine/impala/roughness.webp",
      "preview": "./steine/impala/vorschau.webp",
      "tileCm": 65,
      "finish": "polished"
    }
  ]
}
```

`normal`, `roughness`, `preview`, `tileCm` und `finish` sind optional. Mögliche Bearbeitungen: `polished`, `honed`, `rough`, `pbr`.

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

Der Export verkleinert Texturen auf 2048 Pixel und speichert sie als WebP. Modelle werden unverändert übernommen.

Alles in diesem Repository ist öffentlich. Kundenbezogene Modelle gehören in die Projektdatei, nicht in die Bibliothek.
