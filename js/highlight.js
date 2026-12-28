import { state, getTargetParts } from './state.js';
import { requestRender } from './scene.js';

// ==========================================================================
// Bauteile kurz aufleuchten lassen oder unter dem Laser hervorheben
// ==========================================================================
export function refreshPartEmissive() {
  if (state.highlightTimeout) return;
  requestRender();
  state.modelParts.forEach((p, idx) => {
    if (idx === state.hoveredPartIndex) p.material.emissive.setHex(0x0c3d59);
    else p.material.emissive.setHex(0x000000);
  });
}

export function flashSelectedParts() {
  requestRender();
  if (state.highlightTimeout) clearTimeout(state.highlightTimeout);
  state.modelParts.forEach(p => p.material.emissive.setHex(0x000000));

  getTargetParts().forEach(p => p.material.emissive.setHex(0x1e5799));

  state.highlightTimeout = setTimeout(() => {
    state.highlightTimeout = null;
    refreshPartEmissive();
  }, 360);
}
