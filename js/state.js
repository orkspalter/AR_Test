// ==========================================================================
// 1. Imports
// ==========================================================================
import * as THREE from 'three';

// ==========================================================================
// 2. DOM-Referenzen (unveränderlich + Diagnose fehlender IDs)
// ==========================================================================
export const dom = Object.freeze({
  ui: document.getElementById('ui'),
  pageTabs: document.getElementById('pageTabs'),
  keysPage: document.getElementById('page-keys'),
  customerProjectTitle: document.getElementById('customerProjectTitle'),
  customerProjectNote: document.getElementById('customerProjectNote'),
  customerModeBtn: document.getElementById('customerModeBtn'),
  exitCustomerBtn: document.getElementById('exitCustomerBtn'),
  projectNameInput: document.getElementById('projectNameInput'),
  projectNoteInput: document.getElementById('projectNoteInput'),
  saveProjectBtn: document.getElementById('saveProjectBtn'),
  saveDialog: document.getElementById('saveDialog'),
  saveDialogFile: document.getElementById('saveDialogFile'),
  newProjectBtn: document.getElementById('newProjectBtn'),
  newProjectDialog: document.getElementById('newProjectDialog'),
  newProjectDialogHint: document.getElementById('newProjectDialogHint'),
  loadProjectInput: document.getElementById('loadProjectInput'),
  undoBtn: document.getElementById('undoBtn'),
  posFreeBtn: document.getElementById('posFreeBtn'),
  posLockedBtn: document.getElementById('posLockedBtn'),
  projectNotice: document.getElementById('projectNotice'),
  projectNoticeText: document.getElementById('projectNoticeText'),
  closeNoticeBtn: document.getElementById('closeNoticeBtn'),
  modelInput: document.getElementById('modelInput'),
  modelFileNameLabel: document.getElementById('modelFileNameLabel'),
  errBox: document.getElementById('errBox'),
  partsButtons: document.getElementById('partsButtons'),
  libraryContent: document.getElementById('libraryContent'),
  modelLibrary: document.getElementById('modelLibrary'),
  exportStoneBtn: document.getElementById('exportStoneBtn'),
  exportModelBtn: document.getElementById('exportModelBtn'),
  saveLibraryBtn: document.getElementById('saveLibraryBtn'),
  clearLibraryBtn: document.getElementById('clearLibraryBtn'),
  libraryOfflineInfo: document.getElementById('libraryOfflineInfo'),
  texInput: document.getElementById('texInput'),
  normalInput: document.getElementById('normalInput'),
  roughnessInput: document.getElementById('roughnessInput'),
  finishMapsLabel: document.getElementById('finishMapsLabel'),
  clearFinishMapsBtn: document.getElementById('clearFinishMapsBtn'),
  tileSizeSlider: document.getElementById('tileSizeSlider'),
  tileSizeVal: document.getElementById('tileSizeVal'),
  uvRotBtn: document.getElementById('uvRotBtn'),
  sunAzimuthSlider: document.getElementById('sunAzimuthSlider'),
  sunAzimuthVal: document.getElementById('sunAzimuthVal'),
  desktopSkyBtn: document.getElementById('desktopSkyBtn'),
  hdrInput: document.getElementById('hdrInput'),
  hdrStatus: document.getElementById('hdrStatus'),
  sinkDepthSlider: document.getElementById('sinkDepthSlider'),
  sinkDepthVal: document.getElementById('sinkDepthVal'),
  sinkResetBtn: document.getElementById('sinkResetBtn'),
  slopeCalibBtn: document.getElementById('slopeCalibBtn'),
  slopeResetBtn: document.getElementById('slopeResetBtn'),
  groundClipBtn: document.getElementById('groundClipBtn'),
  slopeInfo: document.getElementById('slopeInfo'),
  wrapRepeat: document.getElementById('wrapRepeat'),
  wrapMirror: document.getElementById('wrapMirror'),
  modePlumbBtn: document.getElementById('modePlumbBtn'),
  modeFreeBtn: document.getElementById('modeFreeBtn'),
  dimFrameBtn: document.getElementById('dimFrameBtn'),
  variantButtons: document.getElementById('variantButtons'),
  offlineInfo: document.getElementById('offlineInfo'),
  bgGreen: document.getElementById('bgGreen'),
  bgBlack: document.getElementById('bgBlack'),
  statusLine: document.getElementById('statusLine'),
  dims: document.getElementById('dims'),
  xrButton: document.getElementById('xrButton'),
  inscriptionTextInput: document.getElementById('inscriptionTextInput'),
  inscriptionStyleSelect: document.getElementById('inscriptionStyleSelect'),
  inscriptionFontSelect: document.getElementById('inscriptionFontSelect'),
  inscriptionEngravedBtn: document.getElementById('inscriptionEngravedBtn'),
  inscriptionImgInput: document.getElementById('inscriptionImgInput'),
  inscriptionClearImgBtn: document.getElementById('inscriptionClearImgBtn'),
  inscriptionImgLabel: document.getElementById('inscriptionImgLabel'),
  inscriptionWidthSlider: document.getElementById('inscriptionWidthSlider'),
  inscriptionHeightSlider: document.getElementById('inscriptionHeightSlider'),
  inscriptionRollSlider: document.getElementById('inscriptionRollSlider'),
  inscriptionWidthVal: document.getElementById('inscriptionWidthVal'),
  inscriptionHeightVal: document.getElementById('inscriptionHeightVal'),
  inscriptionRollVal: document.getElementById('inscriptionRollVal'),
  inscriptionPlaceBtn: document.getElementById('inscriptionPlaceBtn'),
  inscriptionDeleteBtn: document.getElementById('inscriptionDeleteBtn'),
  autosaveInfo: document.getElementById('autosaveInfo'),
  restoreNotice: document.getElementById('restoreNotice'),
  restoreText: document.getElementById('restoreText'),
  restoreBtn: document.getElementById('restoreBtn'),
  discardRestoreBtn: document.getElementById('discardRestoreBtn'),
  inscriptionList: document.getElementById('inscriptionList'),
  inscriptionNewBtn: document.getElementById('inscriptionNewBtn'),
  inscriptionFontInput: document.getElementById('inscriptionFontInput'),
  inscriptionFontRemoveBtn: document.getElementById('inscriptionFontRemoveBtn'),
  inscriptionClearAllBtn: document.getElementById('inscriptionClearAllBtn'),
  photoImage: document.getElementById('photoImage'),
  photoCorners: document.getElementById('photoCorners'),
  photoOutline: document.getElementById('photoOutline'),
  photoSolvedOutline: document.getElementById('photoSolvedOutline'),
  photoLoupe: document.getElementById('photoLoupe'),
  photoInput: document.getElementById('photoInput'),
  photoRemoveBtn: document.getElementById('photoRemoveBtn'),
  photoToggleBtn: document.getElementById('photoToggleBtn'),
  photoSetup: document.getElementById('photoSetup'),
  graveWidthInput: document.getElementById('graveWidthInput'),
  graveLengthInput: document.getElementById('graveLengthInput'),
  photoRestartBtn: document.getElementById('photoRestartBtn'),
  photoAdjustBtn: document.getElementById('photoAdjustBtn'),
  photoYawSlider: document.getElementById('photoYawSlider'),
  photoYawVal: document.getElementById('photoYawVal'),
  photoPlaceBtn: document.getElementById('photoPlaceBtn'),
  photoSaveBtn: document.getElementById('photoSaveBtn'),
  photoInfo: document.getElementById('photoInfo')
});

function getMissingDomKeys(domMap) {
  return Object.entries(domMap)
    .filter(([, el]) => el === null)
    .map(([key]) => key);
}

const missingDomKeys = getMissingDomKeys(dom);
if (missingDomKeys.length > 0) {
  console.warn('[state.js] Fehlende DOM-Elemente:', missingDomKeys.join(', '));
}

// ==========================================================================
// 3. Globaler Viewer-Zustand
// ==========================================================================
export const state = {
  rawSizeCm: new THREE.Vector3(30, 30, 30),
  modelParts: [],
  selectedPartIndex: 0, // -1 = Alle Bauteile gleichzeitig
  hoveredPartIndex: -1,
  highlightTimeout: null,
  loadedModelRaw: null,
  currentModelFileName: '',
  currentModelFile: null, // Originaldatei, wandert mit in die Projektdatei
  variants: [], // { name, parts }; parts = null bei der aktiven Variante (siehe variants.js)
  activeVariant: null,
  dimFrameVisible: true,
  arLegendVisible: true,
  plumbLockEnabled: true,
  positionLocked: false,
  customerMode: false,
  desktopSkyVisible: false,
  currentLightingKey: 'overcast',
  sunAzimuthDeg: 35,
  customHdrFileName: '',
  customHdrFile: null,
  vrKeyColor: new THREE.Color(0x00ff00),
  stoneLibrary: [], // siehe library.js
  modelLibrary: [],
  currentLibIndex: -1,
  photo: null, // Fotomontage, siehe photo.js
  materialLoadToken: 0,
  xrMode: 'immersive-vr',

  // Gefälle & Einbautiefe
  sinkDepthMeters: 0,
  groundClipEnabled: true,
  slopeCalibrationActive: false,
  slopePoints: [],
  activeSlopePoints: [], // Messpunkte des übernommenen Gefälles (slopePoints = laufende Messung)
  slopeActive: false,
  groundNormal: new THREE.Vector3(0, 1, 0),
  groundAnchor: new THREE.Vector3(0, 0, 0),
  slopeAngleDeg: 0,
  slopeGradePct: 0,
  lastClippingActive: false,

  // Undo-Historie
  undoStack: [],
  undoInProgress: false,
  tileDragSnapshotSaved: false,
  sinkDragSnapshotSaved: false,
  photoYawSnapshotSaved: false,
  graveSizeSnapshotSaved: false,
  sunSnapshotSaved: false,
  leftStickUndoSaved: false,
  rightStickUndoSaved: false,

  // HUD Hold-Fortschritt (Trigger / Y)
  hudHoldProgress: 0,
  hudHoldLabel: '',
  lastRenderedHudHoldStep: -1,

  // Aktiver XR-Grip
  grabbedBy: null,

  //Inscriptions
  inscriptions: [],
  inscriptionAssets: new Map(),
  inscriptionPlaceMode: false,
  inscriptionEngraved: true,
  pendingInscriptionAssetId: null,
  pendingInscriptionFileName: '',
  editingInscriptionId: null, // siehe inscription-editor.js
};

// ==========================================================================
// 4. Abgesicherte Bauteil-Helfer
// ==========================================================================
function isValidPartIndex(idx) {
  return Number.isInteger(idx) && idx >= 0 && idx < state.modelParts.length;
}

export function getTargetParts() {
  const parts = state.modelParts;
  if (!Array.isArray(parts) || parts.length === 0) return [];
  if (state.selectedPartIndex === -1 || parts.length === 1) {
    return parts.filter(Boolean);
  }
  if (!isValidPartIndex(state.selectedPartIndex)) return [];
  const part = parts[state.selectedPartIndex];
  return part ? [part] : [];
}

export function getPrimaryPart() {
  const parts = state.modelParts;
  if (!Array.isArray(parts) || parts.length === 0) return null;
  if (state.selectedPartIndex === -1) return parts[0] ?? null;
  if (!isValidPartIndex(state.selectedPartIndex)) return null;
  return parts[state.selectedPartIndex] ?? null;
}