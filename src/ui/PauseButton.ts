import { capture } from './TouchButtons';

const PAUSE_ICON =
  '<svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true">' +
  '<rect x="6" y="4" width="4.5" height="16" rx="1.5" fill="currentColor"/>' +
  '<rect x="13.5" y="4" width="4.5" height="16" rx="1.5" fill="currentColor"/>' +
  '</svg>';

/**
 * Pulsante pausa per il touch: tap singolo immediato in alto a destra,
 * compatto e lontano dai pulsanti di gioco.
 */
export class PauseButton {
  private readonly el: HTMLButtonElement;
  private activePointer: number | null = null;

  constructor(
    container: HTMLElement,
    private readonly onPause: () => void,
  ) {
    this.el = document.createElement('button');
    this.el.type = 'button';
    this.el.className = 'touch-pause';
    this.el.setAttribute('aria-label', 'Pausa');
    this.el.title = 'Pausa';
    this.el.innerHTML = PAUSE_ICON;
    this.el.hidden = true;
    container.appendChild(this.el);

    this.el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      capture(this.el, e.pointerId);
      this.activePointer = e.pointerId;
      this.el.classList.add('pressed');
    });
    this.el.addEventListener('pointerup', (e) => {
      if (this.activePointer !== e.pointerId) return;
      const r = this.el.getBoundingClientRect();
      const inside =
        e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      this.cancel();
      if (inside) this.onPause();
    });
    for (const type of ['pointercancel', 'lostpointercapture'] as const) {
      this.el.addEventListener(type, () => this.cancel());
    }
    this.el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  show(): void {
    this.el.hidden = false;
  }

  hide(): void {
    this.cancel();
    this.el.hidden = true;
  }

  private cancel(): void {
    this.activePointer = null;
    this.el.classList.remove('pressed');
  }
}
