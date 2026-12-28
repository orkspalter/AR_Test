// Läuft als erstes Skript, vor den Modulen und vor dem ersten Zeichnen (eigene Datei wegen der Content-Security-Policy)

// Vor dem ersten Zeichnen, damit der Dunkelmodus nicht hell aufblitzt (Umschalten: setTheme in js/menu-panel.js)
try {
  if (localStorage.getItem('arMenuTheme') === 'dark') document.documentElement.dataset.theme = 'dark';
} catch { /* Speicher gesperrt: heller Modus */ }

// Ansicht für PC oder Touch (Umschalten: js/layout.js)
{
  const root = document.documentElement;
  let preference = 'auto';
  try {
    const saved = localStorage.getItem('arLayout');
    if (saved === 'touch' || saved === 'desktop') preference = saved;
  } catch { /* Speicher gesperrt: automatisch */ }
  const touch = preference === 'touch' || (preference === 'auto' && matchMedia('(pointer: coarse)').matches);
  root.dataset.layoutPreference = preference;
  root.dataset.layout = touch ? 'touch' : 'desktop';
}

// Meldet, wenn die Seite nicht startet. main.js setzt __viewerStarted am Ende auf true.
window.__viewerStarted = false;

window.addEventListener('error', (event) => {
  if (window.__viewerStarted) return;
  const errBox = document.getElementById('errBox');
  if (!errBox || errBox.textContent) return;

  if (event.message) {
    errBox.textContent = 'Startfehler: ' + event.message;
  } else if (event.target && event.target.tagName === 'SCRIPT') {
    errBox.textContent = 'Startfehler: Skript konnte nicht geladen werden (' + (event.target.src || 'unbekannt') + ').';
  }
}, true);

window.addEventListener('unhandledrejection', (event) => {
  if (window.__viewerStarted) return;
  const errBox = document.getElementById('errBox');
  if (!errBox || errBox.textContent) return;

  const reason = event.reason && event.reason.message
    ? event.reason.message
    : String(event.reason || 'Unbekannter Fehler');
  errBox.textContent = 'Startfehler: ' + reason;
});

setTimeout(() => {
  if (window.__viewerStarted) return;
  const btn = document.getElementById('xrButton');
  const errBox = document.getElementById('errBox');
  const lib = document.getElementById('libraryContent');

  if (btn && btn.textContent.trim() === 'Prüfe WebXR...') {
    btn.textContent = 'Skript lädt nicht – Tab schließen & neu öffnen';
  }
  if (lib && lib.textContent.trim() === 'Lade Materialien…') {
    lib.textContent = 'Materialien nicht geladen';
  }
  if (errBox && !errBox.textContent) {
    errBox.textContent = 'Hinweis: main.js oder Three.js wurde nach 10 s nicht initialisiert (Netzwerk oder Browser-Konsole prüfen).';
  }
}, 10000);
