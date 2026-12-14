import type { AudioStatus } from '../game/GameDef';

const ICON_ON =
  '<svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true">' +
  '<path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor"/>' +
  '<path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>' +
  '</svg>';

const ICON_OFF =
  '<svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true">' +
  '<path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor"/>' +
  '<path d="M16 9l5 6M21 9l-5 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>' +
  '</svg>';

/** Aggiorna il pulsante audio dell'HUD (icona chiara su touch, icona + M su tastiera). */
export function renderAudioButton(el: HTMLElement, status: AudioStatus): void {
  el.dataset.status = status;
  if (status === 'locked') {
    el.setAttribute('aria-label', "Attiva l'audio");
    el.title = "Attiva l'audio";
    el.innerHTML =
      `${ICON_OFF}<span class="hud-audio-text">` +
      '<span class="kbd-only">premi un tasto per l’audio</span>' +
      '<span class="touch-only">Audio</span></span>';
    return;
  }
  const on = status === 'on';
  el.setAttribute('aria-label', on ? 'Disattiva audio' : 'Attiva audio');
  el.title = on ? 'Audio attivo (M)' : 'Audio muto (M)';
  el.innerHTML = `${on ? ICON_ON : ICON_OFF}<kbd class="kbd-only">M</kbd>`;
}
