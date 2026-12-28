import * as THREE from 'three';
import { FINISH_PRESETS } from './config.js';
import { state, dom, getPrimaryPart } from './state.js';
import { hudChanged, partsChanged } from './events.js';
import { refreshDimensionReadout } from './dimensions.js';
import { flashSelectedParts } from './highlight.js';
import { syncPhotoUI } from './photo.js';
import { renderVariantButtons } from './variants.js';

// ==========================================================================
// Bauteil auswählen und das Bedienfeld an die Auswahl anpassen
// ==========================================================================
function renderPartButtons() {
  // Neuaufbau würde den Tastaturfokus verlieren
  const focusedIdx = [...dom.partsButtons.children].indexOf(document.activeElement);
  dom.partsButtons.innerHTML = '';

  state.modelParts.forEach((part, idx) => {
    const btn = document.createElement('button');
    btn.className = 'partBtn' + (state.selectedPartIndex === idx ? ' active' : '');
    btn.textContent = part.name;
    btn.addEventListener('click', () => {
      state.selectedPartIndex = idx;
      partsChanged();
      flashSelectedParts();
    });
    dom.partsButtons.appendChild(btn);
  });

  if (state.modelParts.length > 1) {
    const allBtn = document.createElement('button');
    allBtn.className = 'partBtn' + (state.selectedPartIndex === -1 ? ' active' : '');
    allBtn.textContent = 'Alle Bauteile';
    allBtn.addEventListener('click', () => {
      state.selectedPartIndex = -1;
      partsChanged();
      flashSelectedParts();
    });
    dom.partsButtons.appendChild(allBtn);
  }

  if (focusedIdx >= 0) dom.partsButtons.children[focusedIdx]?.focus({ preventScroll: true });
}

function syncSelection() {
  renderPartButtons();
  const primary = getPrimaryPart();
  if (!primary) return;

  dom.tileSizeSlider.value = primary.tileSizeMeters.toFixed(2);
  const cm = Math.round(primary.tileSizeMeters * 100);
  dom.tileSizeVal.textContent = `${cm} cm`;

  dom.uvRotBtn.textContent = `${primary.uvRotationDeg}°  –  um 45° drehen`;

  document.querySelectorAll('.finishBtn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.finish === primary.finishKey);
  });

  const ownMaps = primary.finishMaps[primary.finishKey];
  dom.finishMapsLabel.textContent = `Eigene Maps für „${FINISH_PRESETS[primary.finishKey].label}“`;
  dom.normalInput.parentElement.classList.toggle('active', Boolean(ownMaps?.normalMap));
  dom.roughnessInput.parentElement.classList.toggle('active', Boolean(ownMaps?.roughnessMap));
  dom.clearFinishMapsBtn.disabled = !ownMaps;

  document.querySelectorAll('.libBtn').forEach((btn, i) => {
    btn.classList.toggle('active', primary.libraryIndex === i);
  });

  dom.wrapRepeat.classList.toggle('active', primary.wrapMode === THREE.RepeatWrapping);
  dom.wrapMirror.classList.toggle('active', primary.wrapMode === THREE.MirroredRepeatWrapping);

  const scopeName = state.selectedPartIndex === -1 ? 'Alle Bauteile' : primary.name;
  const materialText = primary.baseLabel === 'Standard-Oberfläche' ? 'noch kein Material gewählt' : primary.baseLabel;
  dom.statusLine.textContent = `Ausgewählt: ${scopeName} – ${materialText}`;

  renderVariantButtons();
  syncPhotoUI();
  refreshDimensionReadout();
  hudChanged();
}

partsChanged.listen(syncSelection);

// Reihenfolge: Bauteil 1 … n, dann „Alle Bauteile“ (-1)
export function selectNextPart(step = 1) {
  const count = state.modelParts.length;
  if (count <= 1) return;
  state.selectedPartIndex = (state.selectedPartIndex + 1 + step + count + 1) % (count + 1) - 1;
  partsChanged();
  flashSelectedParts();
}
