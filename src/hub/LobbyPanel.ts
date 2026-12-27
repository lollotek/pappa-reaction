import type { PlayerSlot } from '../config/controls';
import { loadSettings, type KeyValueStore } from '../config/settings';
import { GAMES, type GameId } from '../games/registry';
import { CODE_LENGTH, Lobby, cleanName, type Notice } from '../net/Lobby';
import type { BridgeEvents, NetBridge } from '../net/bridge';
import { findNetworkRoom } from '../net/discover';
import { normalizeCode } from '../net/lan';
import { LanNetwork } from '../net/LanNetwork';
import { PROTOCOL_VERSION } from '../net/protocol';
import { NET_GAMES, type NetSetup } from '../net/setup';
import type { MenuKey } from '../ui/MenuModel';
import { onTap } from '../ui/tap';

const NAME_KEY = 'priamo.netName';
/** Col codice, se nessuno risponde entro questo tempo si smette di cercare. */
const SEARCH_MS = 20_000;
/** "Indietro" dentro una stanza: va premuto due volte entro questo tempo. */
const CONFIRM_MS = 3000;

const NOTICES: Record<Notice, string> = {
  refused: 'Chi ospita non ti ha fatto entrare.',
  full: 'La stanza è piena.',
  version: 'Versioni diverse del gioco: ricarica la pagina su tutti i dispositivi.',
  closed: 'La stanza è stata chiusa.',
  removed: 'Chi ospita ti ha tolto dalla stanza.',
  hostGone: 'Collegamento perso con chi ospita.',
  notFound: 'Nessuna stanza con questo codice in questa rete Wi-Fi.',
};

export interface LobbyPanelOptions {
  slots: readonly PlayerSlot[];
  store: KeyValueStore | null;
  /** Gioco scelto nell'hub, proposto a chi ospita. */
  game: GameId;
  /** Il pannello vuole chiudersi (pulsante Indietro dalla prima schermata). */
  onClose: () => void;
  sound: (kind: 'click' | 'confirm') => void;
  /** Dentro una stanza lo schermo non deve spegnersi. */
  keepAwake: (on: boolean) => void;
  /** Partita da aprire (o `null`: chiuderla e tornare alla stanza). */
  onMatch: (bridge: NetBridge | null) => void;
}

type NetState = 'starting' | 'ready' | 'codeOnly' | 'unsupported';

/** Schermate "Gioca in Wi-Fi" sopra l'hub: trovare una stanza e starci dentro. */
export class LobbyPanel {
  private readonly el = document.createElement('div');
  private readonly home: HTMLElement;
  private readonly roomEl: HTMLElement;
  private readonly noticeEl: HTMLElement;
  private readonly nameInput: HTMLInputElement;
  private readonly codeInput: HTMLInputElement;
  private readonly net: LanNetwork | null;
  private readonly lobby: Lobby;
  private netState: NetState = 'starting';
  private message = '';
  private searchTimer = 0;
  private confirmUntil = 0;
  private codeRoom: string | null = null;
  /** Partita aperta sopra l'hub e chi l'ascolta. */
  private match: NetSetup | null = null;
  private game: BridgeEvents | null = null;
  private closed = false;

  constructor(
    root: HTMLElement,
    private readonly opts: LobbyPanelOptions,
  ) {
    this.el.className = 'lobby';
    this.el.innerHTML = `
      <header><button type="button" data-tap="back">‹ Indietro</button><h2>Gioca in Wi-Fi</h2></header>
      <p class="lobby-notice" role="status"></p>
      <div class="lobby-home">
        <section>
          <label>Il tuo nome<input class="lobby-name" maxlength="12" autocomplete="off" enterkeyhint="done" /></label>
          <button type="button" class="lobby-main" data-tap="host">Ospita una partita</button>
          <label>Hai un codice?<span class="lobby-row"><input class="lobby-code" maxlength="${CODE_LENGTH}" autocomplete="off" autocapitalize="characters" spellcheck="false" enterkeyhint="go" /><button type="button" data-tap="code">Entra</button></span></label>
        </section>
        <section><h3>Partite vicine</h3><div class="lobby-list"></div></section>
      </div>
      <div class="lobby-room" hidden></div>`;
    root.appendChild(this.el);
    const find = <T extends HTMLElement>(css: string) => this.el.querySelector<T>(css)!;
    this.home = find('.lobby-home');
    this.roomEl = find('.lobby-room');
    this.noticeEl = find('.lobby-notice');
    this.nameInput = find('.lobby-name');
    this.codeInput = find('.lobby-code');
    this.nameInput.value = opts.store?.getItem(NAME_KEY) ?? defaultName();

    onTap(this.el, (tap) => this.tap(tap));

    const supported = window.isSecureContext && 'RTCPeerConnection' in window;
    this.net = supported
      ? new LanNetwork({
          deviceJoined: (id) => this.lobby.deviceJoined(id),
          deviceGone: (id) => {
            const player = this.lobby.matchIds.indexOf(id);
            if (this.match && player >= 0) this.game?.gone(player);
            this.lobby.deviceGone(id);
          },
          message: (id, channel, text) => {
            if (channel === 'safe') return this.lobby.receive(id, text);
            const player = this.lobby.matchIds.indexOf(id);
            if (this.match && player >= 0) this.game?.message(player, text);
          },
        })
      : null;
    this.lobby = new Lobby(
      this.net?.id ?? '',
      (id, text) => this.net?.send(id, 'safe', text),
      () => this.changed(),
      secureRandom,
    );
    if (this.net) void this.findNearby(this.net);
    else this.netState = 'unsupported';
    this.render();
    this.focusFirst();
  }

  private async findNearby(net: LanNetwork): Promise<void> {
    const room = await findNetworkRoom().catch(() => null);
    if (this.closed) return;
    if (room) net.join(room);
    this.netState = room ? 'ready' : 'codeOnly';
    this.render();
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    window.clearTimeout(this.searchTimer);
    this.lobby.leave();
    this.opts.keepAwake(false);
    this.el.remove();
    // Il tempo di far partire "la stanza è chiusa" prima di staccarsi.
    this.net?.close(300);
  }

  /** La partita è stata chiusa dall'hub (es. Indietro del browser). */
  quitMatch(): void {
    if (this.lobby.mode === 'host') this.lobby.endMatch();
    else this.lobby.leave();
  }

  /** Indietro: `true` se si resta nel pannello. */
  back(): boolean {
    if (this.lobby.mode === 'idle') return false;
    if (this.lobby.mode !== 'asking' && performance.now() > this.confirmUntil) {
      this.confirmUntil = performance.now() + CONFIRM_MS;
      this.message =
        this.lobby.mode === 'host'
          ? 'Premi ancora Indietro per chiudere la stanza a tutti.'
          : 'Premi ancora Indietro per uscire dalla stanza.';
      this.render();
      return true;
    }
    this.confirmUntil = 0;
    this.lobby.leave();
    return true;
  }

  /** Controller: si passa da un pulsante all'altro. */
  pad(key: MenuKey): void {
    if (key === 'back') this.tap('back');
    else if (key === 'enter') this.activateFocused();
    else this.moveFocus(key === 'left' || key === 'up' ? -1 : 1);
  }

  // ---------------------------------------------------------------- comandi

  /** Tastiera: la passa l'hub, che intanto non usa le sue scorciatoie. */
  key(e: KeyboardEvent): void {
    const input = e.target instanceof HTMLInputElement;
    switch (e.code) {
      case 'Escape':
        if (!e.repeat) this.tap('back');
        break;
      case 'Enter':
      case 'NumpadEnter':
        if (e.repeat) return;
        if (e.target === this.codeInput) this.tap('code');
        else if (e.target === this.nameInput) this.nameInput.blur();
        else this.activateFocused();
        break;
      case 'Space':
        if (input) return;
        if (!e.repeat) this.activateFocused();
        break;
      case 'ArrowLeft':
      case 'ArrowRight':
        if (input) return;
        this.moveFocus(e.code === 'ArrowLeft' ? -1 : 1);
        break;
      case 'ArrowUp':
      case 'ArrowDown':
        this.moveFocus(e.code === 'ArrowUp' ? -1 : 1);
        break;
      default:
        return;
    }
    e.preventDefault();
  }

  private focusables(): HTMLElement[] {
    return [...this.el.querySelectorAll<HTMLElement>('button, input')].filter(
      (b) => b.offsetParent !== null && !(b as HTMLButtonElement).disabled,
    );
  }

  private moveFocus(dir: number): void {
    const list = this.focusables();
    if (list.length === 0) return;
    const i = list.indexOf(document.activeElement as HTMLElement);
    list[i < 0 ? 0 : (i + dir + list.length) % list.length].focus();
    this.opts.sound('click');
  }

  private activateFocused(): void {
    const tap = (document.activeElement as HTMLElement | null)?.dataset?.tap;
    if (tap && this.el.contains(document.activeElement)) this.tap(tap);
  }

  /** Sul touch niente focus: aprirebbe la tastiera o evidenzierebbe a caso. */
  private focusFirst(): void {
    if (!window.matchMedia?.('(pointer: coarse)').matches)
      this.el.querySelector<HTMLElement>('[data-tap="host"]')?.focus();
  }

  private tap(tap: string): void {
    const button = this.el.querySelector<HTMLButtonElement>(`[data-tap="${CSS.escape(tap)}"]`);
    if (button?.disabled) return;
    this.opts.sound(tap === 'back' ? 'click' : 'confirm');
    const [action, arg = ''] = tap.split(':');
    const l = this.lobby;
    if (action !== 'back') this.message = '';
    switch (action) {
      case 'back':
        if (!this.back()) this.opts.onClose();
        return;
      case 'host':
        l.host(this.saveName(), this.opts.game);
        return;
      case 'code': {
        const code = normalizeCode(this.codeInput.value);
        if (code.length !== CODE_LENGTH) {
          this.message = `Il codice è di ${CODE_LENGTH} lettere: lo vedi sul dispositivo di chi ospita.`;
          return this.render();
        }
        this.codeInput.blur();
        l.joinCode(code, this.saveName());
        return;
      }
      case 'join':
        l.join(arg, this.saveName());
        return;
      case 'accept':
        l.accept(arg);
        return;
      case 'refuse':
        l.refuse(arg);
        return;
      case 'remove':
        l.remove(arg);
        return;
      case 'seat':
        l.chooseSeat(Number(arg));
        return;
      case 'game': {
        const i = GAMES.findIndex((g) => g.id === l.room?.game);
        l.setGame(GAMES[(i + Number(arg) + GAMES.length) % GAMES.length].id);
        return;
      }
      case 'start':
        this.startMatch();
    }
  }

  /** Con le opzioni salvate su questo dispositivo, lette ora: valgono per tutti. */
  private startMatch(): void {
    const { difficulty, roundCount, trickyReferee } = loadSettings(
      this.opts.store,
      this.opts.slots,
    );
    this.lobby.start({ difficulty, roundCount, trickyReferee });
  }

  private openMatch(setup: NetSetup): void {
    const lobby = this.lobby;
    const ids = lobby.matchIds;
    const me = lobby.seat;
    this.game = null;
    this.opts.onMatch({
      role: lobby.mode === 'host' ? 'host' : 'guest',
      me,
      get setup() {
        return lobby.match ?? setup;
      },
      get others() {
        return lobby.matchIds.flatMap((id, p) => (id && p !== me ? [p] : []));
      },
      send: (player, channel, text) => {
        const id = (lobby.match ? lobby.matchIds : ids)[player];
        if (id) this.net?.send(id, channel, text);
      },
      listen: (events) => (this.game = events),
      rematch: () => this.startMatch(),
      quit: () => this.quitMatch(),
    });
  }

  private saveName(): string {
    const name = cleanName(this.nameInput.value);
    this.nameInput.value = name;
    try {
      this.opts.store?.setItem(NAME_KEY, name);
    } catch {
      /* memoria piena o bloccata: il nome vale per questa volta */
    }
    return name;
  }

  // ---------------------------------------------------------------- stato

  private changed(): void {
    if (this.closed) return;
    const l = this.lobby;
    // Stanza del codice: chi ospita ci aspetta gli altri, chi cerca ci entra.
    // Una volta dentro si tiene, perché il collegamento può passare da lì.
    const code = l.searching ?? l.room?.code ?? null;
    if (code !== this.codeRoom) {
      if (this.codeRoom) this.net?.leave(`codice-${this.codeRoom}`);
      if (code) this.net?.join(`codice-${code}`);
      this.codeRoom = code;
    }
    window.clearTimeout(this.searchTimer);
    if (l.mode === 'asking' && l.searching !== null)
      this.searchTimer = window.setTimeout(() => l.giveUp(), SEARCH_MS);
    this.opts.keepAwake(l.mode === 'host' || l.mode === 'guest');
    if (l.match !== this.match) {
      const before = this.match;
      this.match = l.match;
      if (!l.match) {
        this.game = null;
        this.opts.onMatch(null);
      } else if (before && before.game === l.match.game) this.game?.start();
      else this.openMatch(l.match);
    }
    this.render();
  }

  // ---------------------------------------------------------------- grafica

  private render(): void {
    const l = this.lobby;
    const focused = (document.activeElement as HTMLElement | null)?.dataset?.tap;
    const inside = l.mode === 'host' || l.mode === 'guest';
    this.noticeEl.textContent = this.message || (l.notice ? NOTICES[l.notice] : this.hint());
    this.home.hidden = inside;
    this.roomEl.hidden = !inside;
    if (inside) this.roomEl.replaceChildren(...this.roomView());
    else {
      this.el.querySelector('.lobby-list')!.replaceChildren(...this.nearbyView());
      const busy = l.mode === 'asking' || !this.net;
      for (const b of this.home.querySelectorAll<HTMLButtonElement>('section:first-child button'))
        b.disabled = busy;
    }
    // Pulsante sparito (rifatto o nascosto): il focus passa al suo sostituto o al primo.
    const active = document.activeElement as HTMLElement | null;
    if (focused && (!active || active === document.body || active.offsetParent === null))
      (
        this.el.querySelector<HTMLElement>(`[data-tap="${CSS.escape(focused)}"]:not(:disabled)`) ??
        this.focusables()[0]
      )?.focus();
  }

  private hint(): string {
    const l = this.lobby;
    if (this.netState === 'unsupported')
      return 'Questo browser non permette il gioco in Wi-Fi (serve una pagina https).';
    if (l.mode === 'asking')
      return l.searching ? `Cerco la stanza ${l.searching}…` : 'Aspetto che chi ospita accetti…';
    if (l.mode === 'host')
      return 'Gli altri aprono "Gioca in Wi-Fi" e ti trovano, o usano il codice.';
    if (l.mode === 'guest') return 'Sei dentro! Tocca un gatto libero per cambiarlo.';
    return 'Tutti sullo stesso Wi-Fi, un dispositivo a testa.';
  }

  private nearbyView(): HTMLElement[] {
    const l = this.lobby;
    const rooms = l.nearby;
    if (rooms.length === 0) {
      const text = {
        starting: 'Cerco…',
        ready: 'Nessuna per ora: compaiono qui da sole.',
        codeOnly: 'Non riesco a riconoscere la rete: usate il codice.',
        unsupported: '–',
      }[this.netState];
      return [make('p', 'lobby-empty', text)];
    }
    return rooms.map(({ id, ad }) => {
      const b = button(`join:${id}`, 'lobby-ad');
      const game = GAMES.find((g) => g.id === ad.game)!;
      const old = ad.version !== PROTOCOL_VERSION;
      const free = old ? 'altra versione' : ad.free === 0 ? 'piena' : `${ad.free} posti`;
      b.append(make('b', '', ad.name), make('span', '', `${game.title.join(' ')} · ${free}`));
      b.disabled = l.mode === 'asking' || old || ad.free === 0;
      return b;
    });
  }

  private roomView(): HTMLElement[] {
    const l = this.lobby;
    const room = l.room!;
    const hosting = l.mode === 'host';
    const game = GAMES.find((g) => g.id === room.game)!;

    const left = make('section');
    const code = make('p', 'lobby-bigcode');
    code.append(make('span', '', 'Codice'), make('b', '', room.code));
    const pick = make('div', 'lobby-game');
    pick.style.setProperty('--accent', game.colors.ink);
    const title = make('b', '', game.title.join(' '));
    if (hosting)
      pick.append(
        button('game:-1', '', '‹', 'Gioco precedente'),
        title,
        button('game:1', '', '›', 'Gioco successivo'),
      );
    else pick.append(title);
    left.append(code, pick);
    if (hosting) {
      const start = button('start', 'lobby-main', 'Inizia');
      const why = !NET_GAMES.includes(room.game)
        ? 'Questo gioco arriva presto in Wi-Fi.'
        : room.seats.filter(Boolean).length < 2
          ? 'Aspetta almeno un altro giocatore.'
          : '';
      start.disabled = why !== '';
      left.append(start, make('p', 'lobby-empty', why || 'I gatti liberi li giocano le CPU.'));
    } else {
      const text = room.playing
        ? 'Partita in corso: entri alla prossima.'
        : 'La partita la avvia chi ospita.';
      left.append(make('p', 'lobby-empty', text));
    }

    const right = make('section');
    for (const r of l.requests) {
      const row = make('div', 'lobby-request');
      row.append(
        make('span', '', `${r.name} vuole entrare`),
        button(`accept:${r.id}`, 'lobby-yes', 'Accetta'),
        button(`refuse:${r.id}`, '', 'No'),
      );
      right.append(row);
    }
    const seats = make('div', 'lobby-seats');
    room.seats.forEach((s, i) => {
      const slot = this.opts.slots[i];
      const cell = make('div', 'lobby-seat');
      cell.style.setProperty('--accent', slot.badgeColor);
      const b = button(`seat:${i}`, i === l.seat ? 'mine' : s ? 'taken' : '');
      const who = i === l.seat ? `${s!.name} (tu)` : (s?.name ?? 'CPU');
      b.append(make('b', '', slot.name), make('span', '', who));
      b.disabled = s !== null;
      cell.append(b);
      if (hosting && s && i !== l.seat)
        cell.append(button(`remove:${s.id}`, 'lobby-remove', '×', `Togli ${s.name}`));
      seats.append(cell);
    });
    right.append(seats);
    return [left, right];
  }
}

/** Testi sempre con `textContent`: i nomi arrivano dagli altri dispositivi. */
function make(tag: string, className = '', text = ''): HTMLElement {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text) e.textContent = text;
  return e;
}

function button(tap: string, className = '', text = '', label = ''): HTMLButtonElement {
  const b = make('button', className, text) as HTMLButtonElement;
  b.type = 'button';
  b.dataset.tap = tap;
  if (label) b.setAttribute('aria-label', label);
  return b;
}

function defaultName(): string {
  return /Android/.test(navigator.userAgent) ? 'Telefono' : 'PC';
}

function secureRandom(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;
}
