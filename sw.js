// ==========================================================================
// Offline-Betrieb: hält eine vollständige, in sich stimmige Kopie der Seite vor
//
// Beim Öffnen wird kurz nach einer neuen Fassung gesucht. Ist das Netz weg oder zu langsam, startet
// sofort die gespeicherte Kopie. Eine neue Fassung gilt erst, wenn alle Dateien geladen sind.
// Neue Dateien der Seite müssen in FILES eingetragen werden.
// ==========================================================================
const FILES = [
  './',
  'styles.css',
  'steine.json',
  'assets/logo.png',
  'assets/logo-dark.png',
  'js/archive.js',
  'js/config.js',
  'js/ground.js',
  'js/hud.js',
  'js/inscription.js',
  'js/keys.js',
  'js/main.js',
  'js/materials.js',
  'js/menu.js',
  'js/models.js',
  'js/pages.js',
  'js/project.js',
  'js/scene.js',
  'js/state.js',
  'js/variants.js',
  'js/xr.js',
  'lib/three/build/three.module.min.js',
  'lib/three/addons/controls/OrbitControls.js',
  'lib/three/addons/geometries/DecalGeometry.js',
  'lib/three/addons/loaders/GLTFLoader.js',
  'lib/three/addons/loaders/OBJLoader.js',
  'lib/three/addons/loaders/RGBELoader.js',
  'lib/three/addons/loaders/STLLoader.js',
  'lib/three/addons/utils/BufferGeometryUtils.js'
];
const UPDATE_WAIT_MS = 2500;

const SCOPE = self.registration.scope;
// Der Cache-Speicher gilt für die ganze Domain, der Name trennt daher die Ordner
const PREFIX = `ar-viewer:${SCOPE}:`;
const META_CACHE = `${PREFIX}meta`;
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

// Texturen aus steine.json gehören zur Offline-Kopie; einzelne fehlende verhindern sie nicht
async function fetchLibraryTextures(libraryResponse) {
  let list = [];
  try {
    const data = JSON.parse(await libraryResponse.clone().text());
    list = Array.isArray(data) ? data : data.steine ?? [];
  } catch { /* leer oder fehlerhaft: die Seite meldet das selbst */ }
  const urls = new Set(list.filter(Boolean)
    .flatMap(s => [s.color ?? s.colorMap, s.normal ?? s.normalMap, s.roughness ?? s.roughnessMap])
    .filter(path => typeof path === 'string' && path)
    .map(path => new URL(path, SCOPE).href)
    .filter(url => url.startsWith(self.location.origin)));
  const results = await Promise.allSettled([...urls].map(async url => [url, await fetchFresh(url)]));
  return results.filter(r => r.status === 'fulfilled').map(r => r.value);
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
  const library = entries.find(([url]) => url.endsWith('/steine.json'))[1];
  entries.push(...await fetchLibraryTextures(library));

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
    .filter(key => key.startsWith(PREFIX) && key !== META_CACHE && key !== meta.pending);
  await Promise.all(outdated.map(key => caches.delete(key)));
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

async function respondToAsset(request) {
  const { current, pending } = await readMeta();
  const cacheName = current ?? pending;
  const cached = cacheName && await caches.match(request.url, { cacheName, ignoreSearch: true });
  return cached || fetch(request);
}

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || !request.url.startsWith(SCOPE)) return;
  if (request.mode === 'navigate') {
    const page = request.url.slice(SCOPE.length).split(/[?#]/)[0];
    if (page === '' || page === 'index.html') event.respondWith(respondToPage(event));
    return;
  }
  event.respondWith(respondToAsset(request));
});
