import { dom } from './state.js';

export function showProjectNotice(message) {
  dom.projectNoticeText.textContent = message;
  dom.projectNotice.classList.add('visible');
}

export function hideProjectNotice() {
  dom.projectNotice.classList.remove('visible');
  dom.projectNoticeText.textContent = '';
}
