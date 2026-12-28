// ==========================================================================
// Offline-Betrieb: hält eine vollständige, in sich stimmige Kopie der Seite vor
//
// Beim Öffnen wird kurz nach einer neuen Fassung gesucht. Ist das Netz weg oder zu langsam, startet
// sofort die gespeicherte Kopie. Eine neue Fassung gilt erst, wenn alle Dateien geladen sind.
// Neue Dateien der Seite müssen in FILES eingetragen werden.
//
// Steine und Modelle der Bibliothek liegen getrennt davon in LIBRARY_CACHE und werden erst gespeichert,
// wenn sie benutzt oder in js/library.js gesammelt geladen werden.
// ==========================================================================
const FILES = [
  './',
  'styles.css',
  'steine.json',
  'modelle.json',
  'manifest.webmanifest',
  'assets/apple-touch-icon.png',
  'assets/icon-192.png',
  'assets/icon-512.png',
  'assets/icon-maskable-512.png',
  'assets/logo.png',
  'assets/logo-dark.png',
  'assets/bearbeitung/geflammt-normal.webp',
  'assets/bearbeitung/gebuerstet-normal.webp',
  'assets/bearbeitung/gebuerstet-roughness.webp',
  'js/archive.js',
  'js/autosave.js',
  'js/boot.js',
  'js/config.js',
  'js/dimensions.js',
  'js/events.js',
  'js/fonts.js',
  'js/ground.js',
  'js/highlight.js',
  'js/hud.js',
  'js/inscription-editor.js',
  'js/inscription.js',
  'js/keys.js',
  'js/layout.js',
  'js/library-export.js',
  'js/library.js',
  'js/main.js',
  'js/materials.js',
  'js/menu-inscription.js',
  'js/menu-panel.js',
  'js/menu.js',
  'js/models.js',
  'js/notice.js',
  'js/pages.js',
  'js/photo-camera.js',
  'js/photo.js',
  'js/project.js',
  'js/scene.js',
  'js/selection.js',
  'js/state.js',
  'js/storage.js',
  'js/undo-restore.js',
  'js/undo.js',
  'js/variants.js',
  'js/xr.js',
  'lib/three/build/three.module.min.js',
  'lib/three/addons/controls/OrbitControls.js',
  'lib/three/addons/geometries/DecalGeometry.js',
  'lib/three/addons/loaders/GLTFLoader.js',
  'lib/three/addons/loaders/HDRLoader.js',
  'lib/three/addons/loaders/OBJLoader.js',
  'lib/three/addons/loaders/STLLoader.js',
  'lib/three/addons/utils/BufferGeometryUtils.js',
  'lib/three/addons/utils/SkeletonUtils.js'
];
const UPDATE_WAIT_MS = 2500;

const SCOPE = self.registration.scope;
// Der Cache-Speicher gilt für die ganze Domain, der Name trennt daher die Ordner
const PREFIX = `ar-viewer:${SCOPE}:`;
const META_CACHE = `${PREFIX}meta`;
const LIBRARY_CACHE = `${PREFIX}library`; // Name auch in js/library.js
const LIBRARY_LISTS = ['steine.json', 'modelle.json'];
const LIBRARY_FILE = /\.(webp|png|jpe?g|glb|gltf|stl|obj)$/i;
const META_URL = `${SCOPE}__offline-meta`;

async function readMeta() {
  const res = await (await caches.open(META_CACHE)).match(META_URL);
  return res ? res.json() : { current: null, pending: null };
}

async function writeMeta(meta) {
  await (await caches.open(META_CACHE)).put(META_URL, new Response(JSON.stringify(meta)));
}

async function fetchFresh(url) {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res;
}

// Alle Bild- und Modellpfade aus den Listen; null, wenn eine Liste nicht lesbar ist
async function readLibraryFiles(cacheName) {
  const urls = new Set();
  for (const list of LIBRARY_LISTS) {
    const res = await caches.match(new URL(list, SCOPE).href, { cacheName });
    const text = res ? (await res.text()).trim() : '';
    if (!text) continue;
    try {
      JSON.parse(text, (key, value) => {
        if (typeof value === 'string' && LIBRARY_FILE.test(value)) urls.add(new URL(value, SCOPE).href);
        return value;
      });
    } catch {
      return null; // die Seite meldet den Fehler selbst
    }
  }
  return urls;
}

// Aus der Bibliothek gelöschte Dateien auch vom Gerät entfernen
async function pruneLibrary(cacheName) {
  const files = await readLibraryFiles(cacheName);
  if (!files) return;
  const cache = await caches.open(LIBRARY_CACHE);
  const unused = (await cache.keys()).filter(request => !files.has(request.url));
  await Promise.all(unused.map(request => cache.delete(request)));
}

async function signature(res) {
  const etag = res.headers.get('etag');
  if (etag) return etag.replace(/^W\//, '');
  const hash = await crypto.subtle.digest('SHA-1', await res.clone().arrayBuffer());
  return String(new Uint8Array(hash));
}

async function matchesCache(entries, cacheName) {
  if (!cacheName) return false;
  const cache = await caches.open(cacheName);
  if ((await cache.keys()).length !== entries.length) return false;
  for (const [url, res] of entries) {
    const cached = await cache.match(url);
    if (!cached || await signature(cached) !== await signature(res)) return false;
  }
  return true;
}

async function buildSnapshot() {
  const entries = await Promise.all(FILES.map(async file => {
    const url = new URL(file, SCOPE).href;
    return [url, await fetchFresh(url)];
  }));

  const meta = await readMeta();
  if (await matchesCache(entries, meta.pending ?? meta.current)) return;
  const name = `${PREFIX}${Date.now()}`;
  const cache = await caches.open(name);
  await Promise.all(entries.map(([url, res]) => cache.put(url, res)));
  await writeMeta({ ...meta, pending: name });
}

let running = null;
function checkForUpdate() {
  running ??= buildSnapshot().finally(() => { running = null; });
  return running;
}

// Umgeschaltet wird nur beim Öffnen der Seite, damit nie alte und neue Dateien gemischt werden
async function activatePending() {
  const meta = await readMeta();
  if (!meta.pending) return meta.current;
  await writeMeta({ current: meta.pending, pending: null });
  const outdated = (await caches.keys())
    .filter(key => key.startsWith(PREFIX) && ![META_CACHE, LIBRARY_CACHE, meta.pending].includes(key));
  await Promise.all(outdated.map(key => caches.delete(key)));
  await pruneLibrary(meta.pending);
  return meta.pending;
}

self.addEventListener('install', event => {
  event.waitUntil(checkForUpdate().then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

async function respondToPage(event) {
  const update = checkForUpdate().catch(() => { /* offline: gespeicherte Fassung verwenden */ });
  event.waitUntil(update);
  await Promise.race([update, new Promise(resolve => { setTimeout(resolve, UPDATE_WAIT_MS); })]);
  const current = await activatePending();
  return (current && await caches.match(SCOPE, { cacheName: current })) || fetch(event.request);
}

async function respondToAsset(event) {
  const { request } = event;
  const { current, pending } = await readMeta();
  const cacheName = current ?? pending;
  const cached = cacheName && await caches.match(request.url, { cacheName, ignoreSearch: true });
  if (cached) return cached;
  const libraryFiles = cacheName && await readLibraryFiles(cacheName);
  return libraryFiles?.has(request.url) ? respondToLibraryFile(event) : fetch(request);
}

// Gespeicherte Fassung sofort liefern, im Hintergrund prüfen, ob sie noch aktuell ist
async function respondToLibraryFile(event) {
  const { url } = event.request;
  const cache = await caches.open(LIBRARY_CACHE);
  const cached = await cache.match(url);
  if (cached) {
    const etag = cached.headers.get('etag');
    event.waitUntil(fetch(url, etag ? { headers: { 'If-None-Match': etag } } : { cache: 'no-cache' })
      .then(res => (res.ok ? cache.put(url, res) : undefined))
      .catch(() => { /* offline oder Speicher voll: gespeicherte Fassung bleibt */ }));
    return cached;
  }
  const res = await fetch(url);
  if (res.ok) await cache.put(url, res.clone()).catch(() => { /* Speicher voll */ });
  return res;
}

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || !request.url.startsWith(SCOPE)) return;
  if (request.mode === 'navigate') {
    const page = request.url.slice(SCOPE.length).split(/[?#]/)[0];
    if (page === '' || page === 'index.html') event.respondWith(respondToPage(event));
    return;
  }
  event.respondWith(respondToAsset(event));
});
