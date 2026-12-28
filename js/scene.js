import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { LIGHTING_PRESETS, clamp01, smoothstep } from './config.js';
import { state, dom } from './state.js';
import { hudChanged } from './events.js';
import { isBottomSheet, isTouchLayout } from './layout.js';

const DESKTOP_FOV = 70;
const MIN_FREE_VIEW_PX = 220;
const MAX_TOUCH_PIXEL_RATIO = 2; // Handys melden 3 und mehr: kostet Akku, ohne sichtbar schärfer zu sein

export const scene = new THREE.Scene();
export const camera = new THREE.PerspectiveCamera(DESKTOP_FOV, window.innerWidth / window.innerHeight, 0.01, 100);
camera.position.set(0, 1.2, 1.5);

export const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.95;
renderer.shadowMap.enabled = true;
// PCFShadowMap statt PCFSoftShadowMap: nur hier wirkt shadow.radius (Schattenweichheit je Preset)
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.localClippingEnabled = true;
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
if (renderer.xr.setFramebufferScaleFactor) {
  renderer.xr.setFramebufferScaleFactor(1.25);
}
document.body.appendChild(renderer.domElement);

export const MAX_GPU_TEX = Math.min(4096, renderer.capabilities.maxTextureSize || 4096);
// Normal- und Roughness-Maps: 2048 px reichen auch aus der Nähe und sparen drei Viertel des Grafikspeichers
export const MAX_DATA_TEX = Math.min(2048, MAX_GPU_TEX);
export const MAX_ANISO = renderer.capabilities.getMaxAnisotropy();

export const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 0.3, -1.2);
controls.update();

const pmremGenerator = new THREE.PMREMGenerator(renderer);
pmremGenerator.compileEquirectangularShader();
const hdrLoader = new HDRLoader();
hdrLoader.setDataType(THREE.HalfFloatType);

let currentEnvRenderTarget = null;
let currentSkyPreviewTex = null;

export const hemiLight = new THREE.HemisphereLight(0xdbe6f2, 0x6b675f, 0.95);
scene.add(hemiLight);

export const keyLight = new THREE.DirectionalLight(0xfff8ee, 0.85);
keyLight.position.set(1.8, 4.2, 2.2);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(2048, 2048);
keyLight.shadow.camera.near = 0.5;
keyLight.shadow.camera.far = 14.0;
keyLight.shadow.camera.left = -2.4;
keyLight.shadow.camera.right = 2.4;
keyLight.shadow.camera.top = 2.4;
keyLight.shadow.camera.bottom = -2.4;
keyLight.shadow.bias = -0.0004;
keyLight.shadow.radius = 8.0;
scene.add(keyLight);
scene.add(keyLight.target);

export const shadowMat = new THREE.ShadowMaterial({ opacity: 0.28 });
export const shadowPlane = new THREE.Mesh(new THREE.PlaneGeometry(5.0, 5.0), shadowMat);
shadowPlane.rotation.x = -Math.PI / 2;
shadowPlane.position.set(0, 0.001, -1.2);
shadowPlane.receiveShadow = true;
scene.add(shadowPlane);

export const modelGroup = new THREE.Group();
modelGroup.position.set(0, 0, -1.2);
scene.add(modelGroup);

export const pivotGroup = new THREE.Group();
modelGroup.add(pivotGroup);

export const dimFrameGroup = new THREE.Group();
modelGroup.add(dimFrameGroup);

// Beim freien Greifen hängt modelGroup am Controller – position/rotation sind dann nur lokal gültig.
const modelWorldPos = new THREE.Vector3();

export function getModelWorldPosition() {
  return modelGroup.getWorldPosition(modelWorldPos);
}

// Kopf in der Brille. Die Kamera von Three.js sitzt am linken Auge, die Mitte zwischen den Augen ist hier genauer.
export function getHeadPose() {
  const { position, quaternion, cameras } = renderer.xr.getCamera();
  const head = { position: position.clone(), quaternion: quaternion.clone() };
  if (cameras.length === 2) head.position.lerpVectors(cameras[0].position, cameras[1].position, 0.5);
  return head;
}

export function getModelWorldTransform() {
  if (modelGroup.parent === scene) {
    return { position: modelGroup.position.clone(), rotation: modelGroup.rotation.clone() };
  }
  const position = modelGroup.getWorldPosition(new THREE.Vector3());
  const quaternion = modelGroup.getWorldQuaternion(new THREE.Quaternion());
  return { position, rotation: new THREE.Euler().setFromQuaternion(quaternion) };
}

export function releaseModelGrab() {
  if (modelGroup.parent !== scene) scene.attach(modelGroup);
  state.grabbedBy = null;
}

// Richtet das Modell lotrecht aus und behält die Blickrichtung. Nur rotation.x/z zu nullen genügt nicht:
// Ab 90° Drehung liefert die Euler-Zerlegung (180°, 180° − y, 180°).
export function setModelUpright() {
  const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(modelGroup.quaternion);
  const yaw = Math.hypot(fwd.x, fwd.z) > 1e-4 ? Math.atan2(fwd.x, fwd.z) : modelGroup.rotation.y;
  modelGroup.rotation.set(0, yaw, 0);
}

// Menü in AR/VR ausgeblendet: nur das Modell zeigen, keine Hilfslinien
export function isModelOnlyView() {
  return renderer.xr.isPresenting && !state.arLegendVisible && !state.slopeCalibrationActive;
}

export function createProceduralSkyCanvas(preset, width = 512, height = 256) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const imgData = ctx.createImageData(width, height);
  const data = imgData.data;

  const elRad = THREE.MathUtils.degToRad(preset.sunElevationDeg);
  const sx = 0;
  const sy = Math.sin(elRad);
  const sz = Math.cos(elRad);

  for (let py = 0; py < height; py++) {
    const v = 1.0 - (py + 0.5) / height;
    const lat = (v - 0.5) * Math.PI;
    const cosLat = Math.cos(lat);
    const dy = Math.sin(lat);

    for (let px = 0; px < width; px++) {
      const u = (px + 0.5) / width;
      const lon = (u - 0.5) * Math.PI * 2.0;
      const dx = cosLat * Math.cos(lon);
      const dz = cosLat * Math.sin(lon);

      let r, g, b;

      if (dy >= 0) {
        const skyT = Math.pow(clamp01(dy), 0.55);
        r = preset.horizonColor[0] + (preset.zenithColor[0] - preset.horizonColor[0]) * skyT;
        g = preset.horizonColor[1] + (preset.zenithColor[1] - preset.horizonColor[1]) * skyT;
        b = preset.horizonColor[2] + (preset.zenithColor[2] - preset.horizonColor[2]) * skyT;

        const c1 = Math.sin(lon * 2.0 + 0.5) * Math.cos(dy * 8.5 - 0.6);
        const c2 = Math.sin(lon * 5.0 - 1.3 + dy * 4.0) * 0.5;
        const c3 = Math.cos(lon * 9.0 + 0.8 - dy * 7.0) * 0.25;
        const cloudRaw = (c1 + c2 + c3) * 0.5 + 0.5;
        const cloudMask = smoothstep(preset.cloudThreshold, 0.96, cloudRaw)
          * smoothstep(0.05, 0.24, dy)
          * preset.cloudAmount;

        r = r + (preset.cloudColor[0] - r) * cloudMask;
        g = g + (preset.cloudColor[1] - g) * cloudMask;
        b = b + (preset.cloudColor[2] - b) * cloudMask;

        const sunDot = Math.max(0, dx * sx + dy * sy + dz * sz);
        const glow = Math.pow(sunDot, preset.sunGlowPower) * preset.sunGlowStrength;
        const core = Math.pow(sunDot, preset.sunCorePower) * preset.sunCoreStrength;
        const sunMix = glow + core;

        r += preset.sunColorRGB[0] * sunMix;
        g += preset.sunColorRGB[1] * sunMix;
        b += preset.sunColorRGB[2] * sunMix;

        const treeH = 0.045
          + 0.024 * Math.sin(lon * 5.0 + 0.3)
          + 0.015 * Math.cos(lon * 11.0 - 0.9)
          + 0.009 * Math.sin(lon * 21.0 + 1.7);
        const treeFade = (1.0 - smoothstep(treeH * 0.60, treeH + 0.014, dy)) * preset.foliageOpacity;
        const leafVar = 0.86 + 0.14 * Math.sin(lon * 17.0 + dy * 40.0);

        r = r + (preset.foliageColor[0] * leafVar - r) * treeFade;
        g = g + (preset.foliageColor[1] * leafVar - g) * treeFade;
        b = b + (preset.foliageColor[2] * leafVar - b) * treeFade;
      } else {
        const groundT = Math.pow(clamp01(-dy), 0.45);
        const edgeBlend = 0.55;
        const edgeR = preset.foliageColor[0] * edgeBlend + preset.horizonColor[0] * (1 - edgeBlend);
        const edgeG = preset.foliageColor[1] * edgeBlend + preset.horizonColor[1] * (1 - edgeBlend);
        const edgeB = preset.foliageColor[2] * edgeBlend + preset.horizonColor[2] * (1 - edgeBlend);

        r = edgeR + (preset.groundColor[0] - edgeR) * groundT;
        g = edgeG + (preset.groundColor[1] - edgeG) * groundT;
        b = edgeB + (preset.groundColor[2] - edgeB) * groundT;
      }

      const idx = (py * width + px) * 4;
      data[idx] = Math.min(255, Math.max(0, Math.round(r)));
      data[idx + 1] = Math.min(255, Math.max(0, Math.round(g)));
      data[idx + 2] = Math.min(255, Math.max(0, Math.round(b)));
      data[idx + 3] = 255;
    }
  }

  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

export function updateEnvironmentRotation() {
  const azRad = THREE.MathUtils.degToRad(state.sunAzimuthDeg);
  if (scene.environmentRotation) scene.environmentRotation.set(0, azRad, 0);
  if (scene.backgroundRotation) scene.backgroundRotation.set(0, azRad, 0);
}

export function setSunAzimuth(deg) {
  state.sunAzimuthDeg = deg;
  dom.sunAzimuthSlider.value = String(Math.round(deg));
  dom.sunAzimuthVal.textContent = `${Math.round(deg)}°`;
  updateEnvironmentRotation();
  updateSunLightPosition();
}

export function updateSunLightPosition() {
  const preset = LIGHTING_PRESETS[basePresetKey];
  const azRad = THREE.MathUtils.degToRad(state.sunAzimuthDeg);
  const elRad = THREE.MathUtils.degToRad(preset.sunElevationDeg);
  const dist = 5.5;
  const horiz = Math.cos(elRad) * dist;
  const center = getModelWorldPosition();

  keyLight.position.set(
    center.x + Math.sin(azRad) * horiz,
    Math.max(0.6, Math.sin(elRad) * dist) + center.y,
    center.z + Math.cos(azRad) * horiz
  );
  keyLight.target.position.copy(center);
  keyLight.target.updateMatrixWorld();
}

export function applyDesktopBackground() {
  requestRender();
  if (renderer.xr.isPresenting) return;
  if (!photoView && state.desktopSkyVisible && currentSkyPreviewTex && state.currentLightingKey !== 'custom_hdr') {
    scene.background = currentSkyPreviewTex;
    renderer.setClearAlpha(1);
  } else {
    scene.background = null;
    renderer.setClearAlpha(0);
  }
}

export function getActiveLightingLabel() {
  if (state.currentLightingKey === 'custom_hdr') return 'Eigenes HDRI';
  const preset = LIGHTING_PRESETS[state.currentLightingKey];
  return preset ? preset.label : 'Bewölkt';
}

let lightingToken = 0; // neueste Anforderung, ein noch ladendes HDRI darf sie nicht überschreiben
let basePresetKey = 'overcast'; // liefert auch bei eigenem HDRI Sonne und Schatten

export function applyLightingPreset(key) {
  const preset = LIGHTING_PRESETS[key];
  if (!preset) return;

  lightingToken += 1;
  basePresetKey = key;
  state.currentLightingKey = key;
  state.customHdrFileName = '';
  state.customHdrFile = null;
  dom.hdrStatus.textContent = '';

  const skyCanvas = createProceduralSkyCanvas(preset, 512, 256);
  const newSkyTex = new THREE.CanvasTexture(skyCanvas);
  newSkyTex.mapping = THREE.EquirectangularReflectionMapping;
  newSkyTex.colorSpace = THREE.SRGBColorSpace;
  newSkyTex.needsUpdate = true;

  const newEnvRT = pmremGenerator.fromEquirectangular(newSkyTex);
  if (currentEnvRenderTarget) currentEnvRenderTarget.dispose();
  if (currentSkyPreviewTex) currentSkyPreviewTex.dispose();
  currentEnvRenderTarget = newEnvRT;
  currentSkyPreviewTex = newSkyTex;

  scene.environment = newEnvRT.texture;
  scene.environmentIntensity = preset.envIntensity;

  hemiLight.color.setHex(preset.hemiSky);
  hemiLight.groundColor.setHex(preset.hemiGround);
  hemiLight.intensity = preset.hemiIntensity;

  keyLight.color.setHex(preset.sunHex);
  keyLight.intensity = preset.sunIntensity;
  keyLight.shadow.radius = preset.shadowRadius;
  shadowMat.opacity = preset.shadowOpacity;

  renderer.toneMappingExposure = preset.exposure;

  document.querySelectorAll('.lightBtn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.light === key);
  });

  updateEnvironmentRotation();
  updateSunLightPosition();
  applyDesktopBackground();
  if (state.modelParts.length > 0) hudChanged();
}

// Selbst zusammengesetzt statt mit loadAsync: Dort löst eine defekte Datei einen Fehler aus, der sich nicht abfangen lässt
function createHdrTexture(buffer) {
  const { data, width, height, type } = hdrLoader.parse(buffer);
  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, type);
  tex.colorSpace = THREE.LinearSRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.flipY = true;
  tex.needsUpdate = true;
  return tex;
}

// beforeApply läuft erst, wenn die Datei gelesen ist
export async function loadCustomHdri(file, beforeApply) {
  const token = ++lightingToken;
  dom.errBox.textContent = '';
  dom.hdrStatus.textContent = `Lade ${file.name}...`;

  let hdrTex = null;
  try {
    hdrTex = createHdrTexture(await file.arrayBuffer());
    if (token !== lightingToken) return;
    beforeApply?.();
    hdrTex.mapping = THREE.EquirectangularReflectionMapping;
    const newEnvRT = pmremGenerator.fromEquirectangular(hdrTex);

    if (currentEnvRenderTarget) currentEnvRenderTarget.dispose();
    currentEnvRenderTarget = newEnvRT;
    state.currentLightingKey = 'custom_hdr';
    state.customHdrFileName = file.name;
    state.customHdrFile = file;

    scene.environment = newEnvRT.texture;
    scene.environmentIntensity = 0.85;
    document.querySelectorAll('.lightBtn').forEach(btn => btn.classList.remove('active'));
    dom.hdrStatus.textContent = `Aktiv: ${file.name}`;
    updateEnvironmentRotation();
    applyDesktopBackground();
    hudChanged();
  } catch (err) {
    if (token !== lightingToken) return;
    dom.hdrStatus.textContent = state.customHdrFileName ? `Aktiv: ${state.customHdrFileName}` : '';
    console.warn('HDRI nicht lesbar:', err);
    dom.errBox.textContent = `HDRI „${file.name}“ kann nicht gelesen werden. Bitte eine unbeschädigte Radiance-Datei (.hdr) wählen.`;
  } finally {
    hdrTex?.dispose();
  }
}

// Licht für „Rückgängig“
export const getLighting = () => ({
  key: state.currentLightingKey,
  basePresetKey,
  hdrFile: state.customHdrFile,
  sunAzimuthDeg: state.sunAzimuthDeg
});

export async function restoreLighting(saved) {
  const isSame = saved.key === state.currentLightingKey && saved.basePresetKey === basePresetKey
    && saved.hdrFile === state.customHdrFile;
  if (!isSame) {
    applyLightingPreset(saved.basePresetKey);
    if (saved.hdrFile) await loadCustomHdri(saved.hdrFile);
  }
  setSunAzimuth(saved.sunAzimuthDeg);
}

// ==========================================================================
// Zeichnen nur bei Bedarf (schont Akku und Lüfter). In der Brille wird immer gezeichnet, siehe main.js.
//
// Nach jeder Bedienung und jedem requestRender() läuft das Zeichnen kurz weiter. Im Ruhezustand genügt ein
// Bild pro Sekunde, so bleibt auch eine Änderung ohne requestRender() nicht unbemerkt.
// ==========================================================================
const RENDER_TAIL_MS = 500;
const IDLE_RENDER_MS = 1000;
let renderUntil = 0;
let lastRender = -Infinity;

export function requestRender() {
  renderUntil = performance.now() + RENDER_TAIL_MS;
}

export function isRenderDue() {
  const now = performance.now();
  if (now > renderUntil && now - lastRender < IDLE_RENDER_MS) return false;
  lastRender = now;
  return true;
}

['pointerdown', 'pointerup', 'click', 'wheel', 'keydown', 'input', 'change']
  .forEach(type => window.addEventListener(type, requestRender, { capture: true, passive: true }));
window.addEventListener('pointermove', (e) => { if (e.buttons) requestRender(); }, { capture: true, passive: true });

// Freier Bereich neben oder über dem Bedienfeld
function getFreeArea() {
  const area = { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
  const panel = dom.ui?.getBoundingClientRect();
  if (panel && isBottomSheet()) {
    area.height = panel.top;
  } else if (panel && !dom.ui.classList.contains('collapsed') && area.width - panel.right >= MIN_FREE_VIEW_PX) {
    area.left = panel.right;
    area.width -= panel.right;
  }
  return area;
}

// Fotomontage (photo.js): apply(freier Bereich) stellt die Kamera passend zum Foto ein, null = freie Ansicht
let photoView = null;

export function setPhotoView(apply) {
  photoView = apply;
  controls.enabled = !apply;
  applyDesktopBackground();
  updateDesktopView();
}

// Verschiebt den Bildmittelpunkt in den freien Bereich
export function updateDesktopView() {
  requestRender();
  if (renderer.xr.isPresenting) return;
  const area = getFreeArea();
  if (photoView) {
    photoView(area);
    return;
  }
  const w = window.innerWidth;
  const h = window.innerHeight;
  const shiftX = Math.round(area.left / 2);
  const shiftY = Math.round((h - area.height) / 2);

  camera.fov = DESKTOP_FOV; // WebXR überschreibt fov während der Sitzung
  if (shiftX > 0 || shiftY > 0) {
    camera.setViewOffset(w, h, -shiftX, shiftY, w, h);
  } else {
    camera.aspect = w / h;
    camera.clearViewOffset();
  }
  camera.updateProjectionMatrix();
}

export function handleResize() {
  if (renderer.xr.isPresenting) return;
  renderer.setPixelRatio(isTouchLayout() ? Math.min(window.devicePixelRatio, MAX_TOUCH_PIXEL_RATIO) : window.devicePixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight);
  updateDesktopView();
}
