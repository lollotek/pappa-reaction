import * as THREE from 'three';
import type { PlayerSlot } from '../../config/controls';
import { keyLabel } from '../../config/keyLabel';
import type { KeyPair } from '../../config/settings';
import type { AudioStatus } from '../../game/GameDef';
import type { NetInfo } from '../../net/NetPlay';
import type { PixelLayout } from '../../render/pixelLayout';
import { renderAudioButton } from '../../ui/audioButton';
import { finalActionsHtml } from '../../ui/finalActions';
import { showPlayerName } from '../../ui/playerName';
import type { ScacciaEvent, ScacciaMatch, Side } from './core/ScacciaMatch';
import type { ScacciaScene } from './render/ScacciaScene';

const SIDE_LABEL: Record<Side, string> = { 0: 'Basso', 1: 'DX', 2: 'Alto', 3: 'SX' };
/** Quanto restano le nuvolette "+1" e "−1" (ms). */
const BUBBLE_MS = 1300;
/** "VIA!" resta un attimo dopo la partenza. */
const GO_MS = 900;

function restartAnimation(el: HTMLElement, cls: string): void {
  el.classList.remove(cls);
  void el.offsetWidth; // forza il reflow
  el.classList.add(cls);
}

const formatClock = (ms: number) => {
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** HUD di Scaccia la palla: punti ancorati ai 4 lati/cucce, "+1"/"−1" sui gatti, tempo, classifica. */
export class ScacciaHud {
  private readonly root: HTMLElement;
  private readonly panels: HTMLElement[] = [];
  private readonly scores: HTMLElement[] = [];
  private readonly targets: HTMLElement[] = [];
  private readonly bubbles: { el: HTMLElement; until: number }[] = [];
  private readonly banner: HTMLElement;
  private readonly roundLabel: HTMLElement;
  private readonly finalPanel: HTMLElement;
  private readonly audioLabel: HTMLElement;
  private readonly introTags: (string | null)[] = [];
  private readonly sides: readonly Side[];
  private bannerUntil = Infinity;
  private readonly tmp = new THREE.Vector3();

  constructor(
    container: HTMLElement,
    private readonly slots: readonly PlayerSlot[],
    sides: readonly Side[],
    cpuLabels: readonly (string | null)[],
    keys: readonly KeyPair[],
    touch = false,
    private readonly net?: NetInfo,
  ) {
    this.sides = sides;
    this.root = document.createElement('div');
    this.root.className = 'hud';
    container.appendChild(this.root);

    const humans = slots.flatMap((_, i) => (cpuLabels[i] ? [] : [i]));
    this.introTags = slots.map((slot, i) => {
      if (cpuLabels[i]) return null;
      if (net) return i === net.me ? `TU · ${slot.name}` : (net.names[i] ?? slot.name);
      if (humans.length === 1) return `TU · ${slot.name}`;
      return touch
        ? `${slot.name} · ${humans[0] === i ? 'SX' : 'DX'}`
        : `${slot.name} · ${SIDE_LABEL[sides[i]]}`;
    });

    slots.forEach((slot, i) => {
      const isCpu = Boolean(cpuLabels[i]);
      const panel = document.createElement('div');
      panel.className = `hud-panel scaccia-side side-${sides[i]} ${isCpu ? 'is-cpu' : 'is-human'}`;
      panel.style.setProperty('--badge', slot.badgeColor);
      if (slot.lightBadge) panel.dataset.lightBadge = '';
      const k = keys[i];
      // Ai lati: "sinistra" sale e "destra" scende (lo dicono le frecce).
      const vertical = sides[i] === 1 || sides[i] === 3;
      const [l, r] = vertical ? ['▲', '▼'] : ['◀', '▶'];
      panel.innerHTML = `
        <span class="hud-badge">${isCpu ? 'CPU' : `P${i + 1}`}</span>
        <span class="hud-name">${slot.name}</span>
        <span class="scaccia-score-wrap"><span class="hud-score">0</span><span class="scaccia-target"></span></span>
        <span class="hud-key">${
          cpuLabels[i]
            ? `<span class="hud-cpu">${cpuLabels[i]}</span>`
            : `<span class="kbd-only">${l}<kbd>${keyLabel(k.left) || '–'}</kbd>
               ${r}<kbd>${keyLabel(k.right) || '–'}</kbd>
               smash <kbd>${keyLabel(k.dash)}</kbd></span>`
        }</span>`;
      if (net && !isCpu && i !== net.me)
        showPlayerName(panel.querySelector('.hud-key')!, net.names[i], i);
      this.root.appendChild(panel);
      this.panels.push(panel);
      this.scores.push(panel.querySelector('.hud-score')!);
      this.targets.push(panel.querySelector('.scaccia-target')!);

      const bubble = document.createElement('div');
      bubble.className = 'hud-bubble';
      bubble.style.setProperty('--badge', slot.badgeColor);
      if (slot.lightBadge) bubble.dataset.lightBadge = '';
      bubble.hidden = true;
      this.root.appendChild(bubble);
      this.bubbles.push({ el: bubble, until: 0 });
    });

    this.banner = this.el('hud-banner');
    this.roundLabel = this.el('hud-round');
    this.finalPanel = this.el('hud-final');
    this.audioLabel = this.el('hud-audio');
    this.audioLabel.dataset.audioToggle = '';
    this.finalPanel.hidden = true;
  }

  setAudioStatus(status: AudioStatus): void {
    renderAudioButton(this.audioLabel, status);
  }

  dispose(): void {
    this.root.remove();
  }

  reset(): void {
    this.scores.forEach((s) => (s.textContent = '0'));
    this.panels.forEach((p) => {
      p.classList.remove('match-point');
      p.hidden = false;
    });
    this.finalPanel.hidden = true;
    this.bubbles.forEach((b) => (b.el.hidden = true));
  }

  /** Entrati a partita già avanti: punti come stanno adesso. */
  catchUp(m: ScacciaMatch): void {
    m.scores.forEach((s, i) => {
      this.scores[i].textContent = String(s);
      this.panels[i].classList.toggle('match-point', s === m.config.target - 1);
    });
  }

  onEvent(e: ScacciaEvent, m: ScacciaMatch): void {
    switch (e.type) {
      case 'phase':
        if (e.phase === 'intro') {
          this.showBanner('Pronti…');
          this.introTags.forEach((tag, i) => {
            if (tag) this.setIntroBubble(i, tag);
          });
        } else if (e.phase === 'play') {
          this.showBanner('VIA!', e.t + GO_MS);
          this.bubbles.forEach((b) => {
            if (b.el.dataset.kind === 'intro') b.until = e.t + GO_MS;
          });
        } else if (e.phase === 'final') this.showFinal(m);
        break;
      case 'goal':
        if (e.scorer !== null) this.setBubble(e.scorer, '+1', true, e.t);
        this.setBubble(e.conceder, '−1', false, e.t);
        m.scores.forEach((s, i) => {
          const text = String(s);
          if (this.scores[i].textContent !== text) restartAnimation(this.scores[i], 'pop');
          this.scores[i].textContent = text;
          this.panels[i].classList.toggle('match-point', s === m.config.target - 1);
        });
        break;
      case 'suddenDeath':
        this.showBanner('SPAREGGIO! Vince chi va in testa', e.t + 2500);
        break;
      default:
        break;
    }
  }

  /** Pannelli ancorati ai 4 lati/cucce, nuvolette sopra i gatti, tempo, banner; ogni frame. */
  update(now: number, m: ScacciaMatch, scene: ScacciaScene, layout: PixelLayout): void {
    if (now > this.bannerUntil) this.showBanner('');
    const left = m.timeLeft(now);
    this.roundLabel.textContent =
      m.phase === 'final'
        ? ''
        : m.suddenDeath
          ? 'Spareggio'
          : left !== null
            ? `${formatClock(left)} · primo a ${m.config.target}`
            : `Primo a ${m.config.target} punti`;
    this.roundLabel.classList.toggle('hurry', left !== null && left < 10_000 && m.phase === 'play');

    const targetSuffix = `/${m.config.target}`;
    const showPanels = m.phase !== 'final';
    this.panels.forEach((panel, i) => {
      panel.hidden = !showPanels;
      if (!showPanels) return;
      if (this.targets[i].textContent !== targetSuffix) this.targets[i].textContent = targetSuffix;
      scene.bedScorePosition(i, this.tmp).project(scene.camera);
      const rawX = ((this.tmp.x + 1) / 2) * layout.cssWidth;
      const rawY = ((1 - this.tmp.y) / 2) * layout.cssHeight;
      const side = this.sides[i];
      // Ancoraggio verso l'esterno della cuccia e margini sicuri dentro la finestra.
      const padX = Math.min(72, layout.cssWidth * 0.12);
      const padTop = 12;
      const padBottom = 12;
      const x = Math.max(padX, Math.min(layout.cssWidth - padX, rawX));
      const y = Math.max(padTop, Math.min(layout.cssHeight - padBottom, rawY));
      const anchor =
        side === 0
          ? 'translate(-50%, -100%)'
          : side === 2
            ? 'translate(-50%, 0%)'
            : side === 3
              ? 'translate(-100%, -50%)'
              : 'translate(0%, -50%)';
      panel.style.transform = `translate(${x}px, ${y}px) ${anchor}`;
    });

    this.bubbles.forEach((b, i) => {
      if (!b.el.hidden && now > b.until) b.el.hidden = true;
      if (b.el.hidden) return;
      scene.headPosition(i, this.tmp).project(scene.camera);
      const x = ((this.tmp.x + 1) / 2) * layout.cssWidth;
      const y = ((1 - this.tmp.y) / 2) * layout.cssHeight;
      b.el.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`;
    });
  }

  private showFinal(m: ScacciaMatch): void {
    const standings = m.standings ?? [];
    this.showBanner('');
    this.bubbles.forEach((b) => (b.el.hidden = true));
    const rows = standings
      .map((p, rank) => {
        const slot = this.slots[p];
        return `<li style="--badge:${slot.badgeColor}">
          <span class="pos">${rank + 1}°</span>
          <span class="name">${slot.name}</span>
          <span class="pts">${m.scores[p]}</span></li>`;
      })
      .join('');
    this.finalPanel.innerHTML = `
      <h2>${this.slots[standings[0]].name} vince la partita!</h2>
      <ol>${rows}</ol>
      ${finalActionsHtml(this.net?.role)}`;
    this.finalPanel.hidden = false;
  }

  private setIntroBubble(player: number, text: string): void {
    const b = this.bubbles[player];
    if (!b) return;
    b.el.textContent = text;
    b.el.classList.remove('win');
    b.el.dataset.kind = 'intro';
    b.el.hidden = false;
    b.until = Infinity;
    restartAnimation(b.el, 'pop');
  }

  private setBubble(player: number, text: string, win: boolean, now: number): void {
    const b = this.bubbles[player];
    if (!b) return;
    b.el.textContent = text;
    b.el.classList.toggle('win', win);
    if (win) delete b.el.dataset.kind;
    else b.el.dataset.kind = 'poop';
    b.el.hidden = false;
    b.until = now + BUBBLE_MS;
    restartAnimation(b.el, 'pop');
  }

  private showBanner(text: string, until = Infinity): void {
    this.banner.textContent = text;
    this.banner.hidden = text === '';
    this.bannerUntil = until;
    if (text) restartAnimation(this.banner, 'pop');
  }

  private el(className: string): HTMLElement {
    const div = document.createElement('div');
    div.className = className;
    this.root.appendChild(div);
    return div;
  }
}
