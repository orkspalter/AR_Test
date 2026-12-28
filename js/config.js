// ==========================================================================
// AR-Viewer für Grabmale
// Copyright © Steinmetz Schele. Alle Rechte vorbehalten.
// Ausgenommen ist lib/three (Three.js, MIT-Lizenz, siehe lib/three/LICENSE).
// ==========================================================================
// ==========================================================================
// 1. Imports & Grundkonstanten
// ==========================================================================
import * as THREE from 'three';

// Urhebervermerk der laufenden Seite, in der Browser-Konsole: window[Symbol.for('ar-viewer.urheber')]
Object.defineProperty(globalThis, Symbol.for('ar-viewer.urheber'), {
  value: 'Copyright © Steinmetz Schele. Alle Rechte vorbehalten.'
});

export const CM_TO_METERS = 0.01;
export const WORLD_Z_AXIS = Object.freeze(new THREE.Vector3(0, 0, 1));
export const HOLD_RESET_MS = 600;
export const DBLCLICK_WINDOW_MS = 380;
export const BUTTON_HOLD_MS = 600;
export const MAX_UNDO_STEPS = 20;
export const MAX_SEPARATE_PARTS = 10;

// ==========================================================================
// 2. Außenlicht-Presets
// ==========================================================================
export const LIGHTING_PRESETS = {
  overcast: {
    label: 'Bewölkt',
    zenithColor: [188, 204, 224],
    horizonColor: [228, 232, 236],
    cloudColor: [248, 250, 252],
    cloudThreshold: 0.42,
    cloudAmount: 0.72,
    foliageColor: [74, 86, 76],
    foliageOpacity: 0.78,
    groundColor: [108, 106, 98],
    sunColorRGB: [255, 250, 240],
    sunElevationDeg: 58,
    sunGlowPower: 5,
    sunGlowStrength: 0.25,
    sunCorePower: 18,
    sunCoreStrength: 0.14,
    hemiSky: 0xdbe6f2,
    hemiGround: 0x6b675f,
    hemiIntensity: 0.95,
    sunHex: 0xfff8ee,
    sunIntensity: 0.85,
    shadowRadius: 8.0,
    shadowOpacity: 0.28,
    envIntensity: 0.82,
    exposure: 0.96
  },
  sunny: {
    label: 'Sonne',
    zenithColor: [58, 120, 210],
    horizonColor: [198, 222, 245],
    cloudColor: [252, 253, 255],
    cloudThreshold: 0.64,
    cloudAmount: 0.48,
    foliageColor: [62, 82, 58],
    foliageOpacity: 0.86,
    groundColor: [128, 118, 100],
    sunColorRGB: [255, 244, 214],
    sunElevationDeg: 52,
    sunGlowPower: 18,
    sunGlowStrength: 0.52,
    sunCorePower: 380,
    sunCoreStrength: 1.00,
    hemiSky: 0xc2dfff,
    hemiGround: 0x7d7262,
    hemiIntensity: 0.65,
    sunHex: 0xfff2d6,
    sunIntensity: 2.15,
    shadowRadius: 2.5,
    shadowOpacity: 0.48,
    envIntensity: 0.68,
    exposure: 0.92
  },
  evening: {
    label: 'Abendlicht',
    zenithColor: [54, 78, 128],
    horizonColor: [242, 184, 134],
    cloudColor: [255, 206, 166],
    cloudThreshold: 0.52,
    cloudAmount: 0.58,
    foliageColor: [44, 52, 48],
    foliageOpacity: 0.90,
    groundColor: [88, 72, 60],
    sunColorRGB: [255, 192, 120],
    sunElevationDeg: 18,
    sunGlowPower: 10,
    sunGlowStrength: 0.65,
    sunCorePower: 220,
    sunCoreStrength: 0.95,
    hemiSky: 0x9bb2d4,
    hemiGround: 0x5c4a3c,
    hemiIntensity: 0.58,
    sunHex: 0xffb36b,
    sunIntensity: 1.75,
    shadowRadius: 4.0,
    shadowOpacity: 0.44,
    envIntensity: 0.64,
    exposure: 1.02
  },
  shade: {
    label: 'Schatten',
    zenithColor: [130, 162, 196],
    horizonColor: [184, 202, 214],
    cloudColor: [222, 232, 240],
    cloudThreshold: 0.48,
    cloudAmount: 0.55,
    foliageColor: [42, 62, 44],
    foliageOpacity: 0.94,
    groundColor: [74, 80, 70],
    sunColorRGB: [232, 242, 255],
    sunElevationDeg: 62,
    sunGlowPower: 6,
    sunGlowStrength: 0.16,
    sunCorePower: 28,
    sunCoreStrength: 0.08,
    hemiSky: 0xaec4d8,
    hemiGround: 0x454a42,
    hemiIntensity: 0.88,
    sunHex: 0xe6f0ff,
    sunIntensity: 0.55,
    shadowRadius: 9.0,
    shadowOpacity: 0.22,
    envIntensity: 0.74,
    exposure: 1.05
  }
};

// ==========================================================================
// 3. Oberflächenbearbeitungs-Presets
//
// Jede Bearbeitung funktioniert allein mit der Farbtextur. relief = mitgelieferte Struktur für alle Steine,
// eigene Maps eines Steins (part.finishMaps) ersetzen sie.
// ==========================================================================
export const FINISH_PRESETS = {
  polished: { label: 'Poliert',     roughness: 0.18, clearcoat: 0.45, brightness: 1.00 },
  honed:    { label: 'Geschliffen', roughness: 0.55, clearcoat: 0.00, brightness: 1.10 },
  flamed:   {
    label: 'Geflammt', roughness: 0.92, clearcoat: 0.00, brightness: 1.20,
    relief: { normalMap: './assets/bearbeitung/geflammt-normal.webp' }
  },
  brushed:  {
    label: 'Gebürstet', roughness: 0.45, clearcoat: 0.00, brightness: 1.08,
    relief: {
      normalMap: './assets/bearbeitung/gebuerstet-normal.webp',
      roughnessMap: './assets/bearbeitung/gebuerstet-roughness.webp'
    }
  }
};
export const RELIEF_TILE_METERS = 0.40; // Kantenlänge der mitgelieferten Strukturen, unabhängig von der Kachelgröße

// Frühere Bearbeitungen in Projektdateien und steine.json. „pbr“ zeigte eigene Maps unverändert.
export function readFinishKey(key, hasOwnRoughness = false) {
  if (key === 'rough') return 'flamed';
  if (key === 'pbr') return hasOwnRoughness ? 'polished' : 'honed';
  return Object.hasOwn(FINISH_PRESETS, key) ? key : null;
}

export const finishKeys = Object.keys(FINISH_PRESETS);

// ==========================================================================
// 4. Abgesicherte Hilfsfunktionen
// ==========================================================================
export function clamp01(x) {
  if (!Number.isFinite(x)) return Number.isNaN(x) ? 0 : (x > 0 ? 1 : 0);
  return x < 0 ? 0 : (x > 1 ? 1 : x);
}

export function smoothstep(edge0, edge1, x) {
  if (!Number.isFinite(edge0) || !Number.isFinite(edge1) || !Number.isFinite(x)) return 0;
  if (edge0 === edge1) return x >= edge0 ? 1 : 0;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

export function drawRoundedRect(ctx, x, y, w, h, r) {
  if (!ctx || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h)) return;
  const x0 = w < 0 ? x + w : x;
  const y0 = h < 0 ? y + h : y;
  const rw = Math.abs(w);
  const rh = Math.abs(h);
  const rad = Number.isFinite(r) ? Math.max(0, Math.min(r, rw / 2, rh / 2)) : 0;

  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x0, y0, rw, rh, rad);
  } else {
    ctx.moveTo(x0 + rad, y0);
    ctx.arcTo(x0 + rw, y0, x0 + rw, y0 + rh, rad);
    ctx.arcTo(x0 + rw, y0 + rh, x0, y0 + rh, rad);
    ctx.arcTo(x0, y0 + rh, x0, y0, rad);
    ctx.arcTo(x0, y0, x0 + rw, y0, rad);
    ctx.closePath();
  }
}

export function round4(n) {
  if (!Number.isFinite(n)) return 0;
  const res = Math.round(n * 10000) / 10000;
  return res === 0 ? 0 : res;
}

export function slugify(name, fallback) {
  const cleaned = String(name ?? '')
    .trim()
    .normalize('NFC')
    .toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
  return cleaned || fallback;
}

export function withTimeout(promise, ms) {
  const delay = Number.isFinite(ms) && ms > 0 ? ms : 0;
  let timerId;
  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => reject(new Error('Timeout')), delay);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    clearTimeout(timerId);
  });
}