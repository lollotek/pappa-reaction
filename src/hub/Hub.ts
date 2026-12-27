import { playerSlots } from '../config/controls';
import { GAMES } from '../games/registry';
import { AudioEngine } from '../audio/AudioEngine';
import { SEASON_PARAM } from '../config/season';
import { loadSettings, type KeyValueStore, type Settings } from '../config/settings';
import { Device } from '../platform/Device';
import { MobileShell } from '../platform/MobileShell';
import { resolveTouchMode } from '../platform/touchMode';
import { Gamepads } from '../input/Gamepads';
import { openGame } from '../platform/navigation';
import { gamePath } from '../platform/routes';
import type { GameId } from '../games/registry';
import type { PixelRenderer } from '../render/PixelRenderer';
import { onTap } from '../ui/tap';
import { HubScene } from './HubScene';
import { NET_PARAM, type BridgeWindow, type NetBridge } from '../net/bridge';
import type { LobbyPanel } from './LobbyPanel';

/** Tempo dell'animazione di apertura prima di passare alla pagina del gioco. */
const OPEN_DELAY_MS = 480;
/** `?rete`: mostra "Gioca in Wi-Fi" anche su iPhone e iPad, per ora non supportati. */
const LAN_PARAM = 'rete';

/**
 * Hub di Priamo Stadium: un oggetto 3D per minigioco. Frecce o tocco per
 * scegliere, "Avvia" (o INVIO) per giocare.
 */
export class Hub {
  private readonly scene3d = new HubScene(GAMES, playerSlots);
  private readonly logo: HTMLElement;
  private readonly info: HTMLElement;
  private readonly dots: HTMLElement;
  private readonly fade: HTMLElement;
  private readonly shell: MobileShell;
  private frame: HTMLIFrameElement | null = null;
  private gameId: GameId | null = null;
  /** Schermate "Gioca in Wi-Fi" aperte sopra l'hub. */
  private lobby: LobbyPanel | null = null;
  private openingLobby = false;
  /** Pulsante "Gioca in Wi-Fi", se il dispositivo lo supporta. */
  private wifi: HTMLButtonElement | null = null;
  private readonly device = new Device(() => {});
  private opening = false;
  private message = '';
  private sawTouch = false;
  private readonly gamepads = new Gamepads();
  private readonly audio = new AudioEngine();
  private readonly settings: Settings;
  private readonly coarse = window.matchMedia?.('(pointer: coarse)');

  constructor(
    private readonly root: HTMLElement,
    private readonly pixel: PixelRenderer,
    private readonly base: string,
    private readonly debug: { el: HTMLElement; visible: () => boolean } | null,
    private readonly store: KeyValueStore | null = null,
  ) {
    document.body.classList.add('hub');
    this.settings = loadSettings(store, playerSlots);
    pixel.attachCamera(this.scene3d.camera);
    window.addEventListener('resize', () => this.scene3d.fit());

    this.logo = el(
      'div',
      'hub-logo',
      '<h1>Priamo Stadium</h1><p><span class="hub-xmas">Buone feste! · </span>Scegli un gioco</p>',
    );
    // A sinistra la vetrina 3D con le frecce, a destra nome, descrizione e Avvia.
    const nav = el(
      'div',
      'hub-nav',
      '<button type="button" class="hub-arrow" data-tap="prev" aria-label="Gioco precedente">‹</button>' +
        '<button type="button" class="hub-arrow" data-tap="next" aria-label="Gioco successivo">›</button>',
    );
    const panel = el('div', 'hub-panel');
    this.info = el('div', 'hub-info');
    this.dots = el('div', 'hub-dots');
    const play = el('div', 'hub-play');
    play.innerHTML = '<button type="button" data-tap="play">Avvia</button>';
    panel.append(this.info, play);
    if (!this.device.isIos || new URLSearchParams(location.search).has(LAN_PARAM)) {
      const wifi = el(
        'div',
        'hub-wifi',
        '<button type="button" data-tap="wifi">Gioca in Wi-Fi</button>',
      );
      onTap(wifi, () => void this.openLobby());
      panel.append(wifi);
      this.wifi = wifi.querySelector('button');
    }
    panel.append(this.dots);
    this.fade = el('div', 'hub-fade');
    root.append(this.logo, nav, panel, this.fade);
    // Come nei giochi: avviso di rotazione, schermo intero al primo tocco, pulsante per forzarlo.
    this.shell = new MobileShell(root, this.device, {
      touch: () => this.touchMode(),
      auto: () => this.settings.fullscreen,
    });
    this.updateTouchMode();
    this.coarse?.addEventListener?.('change', () => this.updateTouchMode());
    window.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' || this.sawTouch) return;
      this.sawTouch = true;
      this.updateTouchMode();
    });
    const [prev, next] = Array.from(nav.querySelectorAll<HTMLElement>('.hub-arrow'));
    onTap(prev, () => this.step(-1));
    onTap(next, () => this.step(1));
    onTap(play, () => this.activate());

    window.addEventListener('keydown', (e) => this.onKey(e));
    const canvas = pixel.renderer.domElement;
    // Il tocco (o il clic) sceglie soltanto: per giocare c'è "Avvia".
    canvas.addEventListener('pointerup', (e) => {
      if (e.pointerType !== 'mouse') {
        this.sawTouch = true;
        this.renderInfo();
      }
    });
    root.addEventListener('contextmenu', (e) => e.preventDefault());
    // Tornati all'hub con l'Indietro: la pagina può riprendere da dove era (cache del browser).
    // Il gioco (in iframe) chiede di tornare all'hub; Indietro/Avanti del browser aprono e chiudono il gioco.
    window.addEventListener('message', (e) => {
      if (e.origin !== location.origin || !this.frame || e.source !== this.frame.contentWindow) return;
      if (e.data?.priamo === 'close') this.closeGame(Number(e.data.extra) || 0);
      // Il gioco vuole una voce di cronologia per l'Indietro (pausa, menu precedente…).
      else if (e.data?.priamo === 'arm' && this.gameId) {
        history.pushState({ priamoGame: this.gameId, armed: true }, '', location.href);
      }
    });
    window.addEventListener('popstate', (e) => {
      // Indietro con la lobby aperta: prima si esce dalla stanza, poi dalla lobby.
      const landed = (e.state as { priamoLobby?: boolean } | null)?.priamoLobby === true;
      if (this.lobby && !this.frame) {
        // Tornati sulla voce della lobby perché si è chiusa una partita: si resta lì.
        if (landed) return;
        if (this.lobby.back()) history.pushState({ priamoLobby: true }, '', location.href);
        else this.disposeLobby();
        return;
      }
      const id = (e.state as { priamoGame?: GameId } | null)?.priamoGame;
      if (this.frame && !id) {
        this.closeGame(0, true);
        this.lobby?.quitMatch();
      }
      // Tornati sulla voce base del gioco: l'Indietro è del gioco.
      else if (this.frame) this.frame.contentWindow?.postMessage({ priamo: 'back' }, location.origin);
      else if (id) {
        this.opening = true;
        this.fade.classList.add('on');
        this.launch(id, false);
      }
    });
    window.addEventListener('pageshow', (e) => {
      if (e.persisted) this.reset();
    });
  }

  start(): void {
    this.scene3d.fit();
    this.renderInfo();
    const loop = (now: number) => {
      // Con un gioco aperto sopra l'hub non si disegna né si legge nulla.
      if (this.frame) {
        requestAnimationFrame(loop);
        return;
      }
      this.onPad(now);
      this.scene3d.update(now);
      this.pixel.render(this.scene3d.scene, this.scene3d.camera);
      if (this.debug?.visible()) {
        const l = this.pixel.layout;
        this.debug.el.textContent = `hub · ${l.width}×${l.height} ×${l.scale} · gioco ${this.scene3d.selected}`;
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  private onKey(e: KeyboardEvent): void {
    if (this.lobby) return this.lobby.key(e);
    if (this.opening || this.frame || e.repeat) return;
    const n = GAMES.length;
    switch (e.code) {
      case 'ArrowLeft':
      case 'KeyA':
        this.step(-1);
        break;
      case 'ArrowRight':
      case 'KeyD':
        this.step(1);
        break;
      case 'ArrowDown':
      case 'KeyS':
        this.wifi?.focus();
        break;
      case 'ArrowUp':
      case 'KeyW':
        this.wifi?.blur();
        break;
      case 'Enter':
      case 'NumpadEnter':
      case 'Space':
        this.confirm();
        break;
      default: {
        const digit = /^Digit([1-9])$/.exec(e.code);
        if (!digit || Number(digit[1]) > n) return;
        this.select(Number(digit[1]) - 1);
        this.activate();
      }
    }
    e.preventDefault();
  }

  /** INVIO o A: il gioco scelto, o "Gioca in Wi-Fi" se ci si è scesi sopra. */
  private confirm(): void {
    if (this.wifi && document.activeElement === this.wifi) void this.openLobby();
    else this.activate();
  }

  /** Controller: levetta o croce per scegliere (giù per il Wi-Fi), A o START per giocare. */
  private onPad(now: number): void {
    const pad = this.gamepads.poll(now);
    if (this.opening) return;
    if (this.lobby) {
      for (const key of pad.menu) this.lobby?.pad(key);
      return;
    }
    for (const key of pad.menu) {
      if (key === 'left') this.step(-1);
      else if (key === 'right') this.step(1);
      else if (key === 'down') this.wifi?.focus();
      else if (key === 'up') this.wifi?.blur();
      else if (key === 'enter') this.confirm();
    }
    if (pad.start) this.activate();
  }

  /** Apre "Gioca in Wi-Fi" (codice scaricato solo quando serve). */
  private async openLobby(): Promise<void> {
    if (this.opening || this.lobby || this.openingLobby) return;
    this.openingLobby = true;
    this.audio.sfx('confirm');
    try {
      const { LobbyPanel } = await import('./LobbyPanel');
      if (this.opening || this.frame) return;
      history.pushState({ priamoLobby: true }, '', location.href);
      this.lobby = new LobbyPanel(this.root, {
        slots: playerSlots,
        store: this.store,
        game: GAMES[this.scene3d.selected].id,
        onClose: () => {
          this.disposeLobby();
          history.back();
        },
        sound: (kind) => this.audio.sfx(kind),
        keepAwake: (on) => this.device.keepAwake(on),
        // Dopo: può chiederlo il gioco stesso, che sta nell'iframe da togliere.
        onMatch: (bridge) => window.setTimeout(() => this.playNet(bridge)),
      });
    } catch {
      this.message = 'Non riesco ad aprire il gioco in Wi-Fi: riprova.';
      this.renderInfo();
    } finally {
      this.openingLobby = false;
    }
  }

  /** Apre la partita in rete della stanza, o la chiude (`null`). */
  private playNet(bridge: NetBridge | null): void {
    (window as unknown as BridgeWindow).priamoNet = bridge;
    if (this.frame) this.closeGame(history.state?.armed ? 1 : 0);
    if (!bridge || !this.lobby) return;
    this.opening = true;
    this.launch(bridge.setup.game, true, true);
  }

  private disposeLobby(): void {
    this.lobby?.dispose();
    this.lobby = null;
  }

  /** Modalità touch (stessa regola dei giochi, con la preferenza salvata). */
  private touchMode(): boolean {
    return resolveTouchMode(this.settings.touch, this.sawTouch, this.coarse?.matches ?? false);
  }

  private updateTouchMode(): void {
    document.body.classList.toggle('touch-mode', this.touchMode());
    this.renderInfo();
    this.shell.update();
  }

  /** Passa al gioco successivo (+1) o precedente (−1), in cerchio. */
  private step(dir: number): void {
    if (this.opening) return;
    const n = GAMES.length;
    this.audio.sfx('click');
    this.select((this.scene3d.selected + dir + n) % n);
  }

  private select(i: number): void {
    if (i === this.scene3d.selected) return;
    this.scene3d.selected = i;
    this.message = '';
    this.renderInfo();
  }

  private activate(): void {
    if (this.opening) return;
    const game = GAMES[this.scene3d.selected];
    const now = performance.now();
    if (game.status !== 'ready') {
      this.audio.sfx('click');
      this.scene3d.shake(this.scene3d.selected, now);
      this.message = `${game.title.join(' ')} arriva presto!`;
      this.renderInfo();
      return;
    }
    this.audio.sfx('confirm');
    this.opening = true;
    this.scene3d.open(now);
    this.fade.classList.add('on');
    window.setTimeout(() => this.launch(game.id), OPEN_DELAY_MS);
  }

  /**
   * Apre il gioco senza cambiare pagina: l'indirizzo cambia (e l'Indietro
   * funziona) ma il gioco sta in un iframe sopra l'hub. Così lo schermo intero
   * e la rotazione bloccata restano; chi non lo permette ricarica la pagina.
   */
  private launch(id: GameId, push = true, net = false): void {
    const url = gamePath(this.base, id) + gameQuery(net);
    if (!window.history?.pushState) {
      openGame(url);
      return;
    }
    if (push) history.pushState({ priamoGame: id }, '', url);
    this.gameId = id;
    const frame = document.createElement('iframe');
    frame.className = 'hub-game';
    frame.title = GAMES.find((g) => g.id === id)?.title.join(' ') ?? 'Gioco';
    frame.allow = 'fullscreen; gamepad; autoplay; screen-wake-lock';
    frame.addEventListener('load', () => {
      frame.classList.add('ready');
      frame.contentWindow?.focus();
    });
    frame.src = url;
    this.root.appendChild(frame);
    this.frame = frame;
  }

  /** Chiude il gioco in iframe e torna all'hub; `extra` = voci di cronologia aggiunte dal gioco. */
  private closeGame(extra: number, fromHistory = false): void {
    if (!this.frame) return;
    this.frame.remove();
    this.frame = null;
    this.gameId = null;
    window.focus();
    this.reset();
    if (!fromHistory && history.state?.priamoGame) history.go(-(1 + extra));
  }

  private reset(): void {
    this.opening = false;
    this.scene3d.reset();
    this.fade.classList.remove('on');
    this.renderInfo();
  }

  private renderInfo(): void {
    const game = GAMES[this.scene3d.selected];
    const touch = this.sawTouch || window.matchMedia?.('(pointer: coarse)').matches;
    const hint = touch ? 'Usa le frecce per scegliere' : '← → scegli · INVIO avvia';
    this.info.style.setProperty('--accent', game.colors.ink);
    this.info.innerHTML = `
      <h2>${game.title.join(' ')}</h2>
      <p class="hub-tagline">${this.message || game.tagline}</p>
      <p class="hub-players">${game.players}</p>
      <p class="hub-hint">${hint}</p>`;
    this.dots.innerHTML = GAMES.map(
      (_, i) => `<i class="${i === this.scene3d.selected ? 'on' : ''}"></i>`,
    ).join('');
  }
}

function el(tag: string, className: string, html = ''): HTMLElement {
  const e = document.createElement(tag);
  e.className = className;
  e.innerHTML = html;
  return e;
}

/** `?natale=…` dell'hub passa anche al gioco, così il tema forzato resta lo stesso; `?rete` se si gioca in rete. */
function gameQuery(net: boolean): string {
  const value = new URLSearchParams(location.search).get(SEASON_PARAM);
  const params = new URLSearchParams();
  if (value !== null) params.set(SEASON_PARAM, value);
  if (net) params.set(NET_PARAM, '1');
  const text = params.toString();
  return text && `?${text}`;
}
