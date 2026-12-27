import type { TimedInput } from '../core/MatchMachine';
import type { NetBridge } from './bridge';
import { ClientSync } from './ClientSync';
import { HostSync } from './HostSync';
import { NO_HELD, type Held } from './protocol';

/** Quel che l'HUD mostra di una partita in rete. */
export interface NetInfo {
  readonly role: 'host' | 'guest';
  /** Gatto di questo dispositivo. */
  readonly me: number;
  /** Nome di chi gioca ogni gatto, `null` per le CPU. */
  readonly names: readonly (string | null)[];
}

/** Partita in rete vista da chi ospita: la logica gira qui. */
export class HostPlay implements NetInfo {
  readonly role = 'host';
  readonly me: number;
  readonly names: readonly (string | null)[];
  readonly sync = new HostSync();

  constructor(bridge: NetBridge) {
    this.me = bridge.me;
    this.names = bridge.setup.names;
    for (const p of bridge.others)
      this.sync.addGuest(p, { send: (channel, text) => bridge.send(p, channel, text) });
    this.sync.begin(bridge.setup.match);
  }

  receive(player: number, text: string, now: number): void {
    this.sync.receive(player, text, now);
  }

  gone(player: number): void {
    this.sync.removeGuest(player);
  }

  /** Tutti hanno aperto la partita. */
  get everyoneIn(): boolean {
    return this.sync.players.every((p) => this.sync.heard(p));
  }
}

/** Partita in rete vista da chi si è unito: la logica qui è una previsione. */
export class GuestPlay implements NetInfo {
  readonly role = 'guest';
  readonly me: number;
  readonly names: readonly (string | null)[];
  readonly sync: ClientSync;
  /** Eventi propri già mostrati, previsti o confermati. */
  private readonly shown = new Set<string>();

  constructor(bridge: NetBridge) {
    this.me = bridge.me;
    this.names = bridge.setup.names;
    const { host, match } = bridge.setup;
    this.sync = new ClientSync(this.me, {
      send: (channel, text) => bridge.send(host, channel, text),
    });
    this.sync.begin(match);
  }

  receive(_player: number, text: string, now: number): void {
    this.sync.receive(text, now);
  }

  gone(): void {
    /* se sparisce chi ospita, l'hub chiude la partita */
  }

  /**
   * Manda i comandi del fotogramma. `shownAt`: istante reale in cui è comparso
   * quel che si aspettava di vedere (`null` = non ancora), dove conta.
   */
  send(
    realNow: number,
    presses: readonly TimedInput[],
    held: Held = NO_HELD,
    shownAt?: number | null,
  ): void {
    if (this.sync.ready && !this.sync.paused) {
      for (const p of presses) {
        const t = this.sync.toGame(p.t, realNow);
        // Reazione misurata sull'orologio di questo dispositivo, senza correzioni di mezzo.
        const shown = shownAt === undefined || shownAt === null ? shownAt : t - (p.t - shownAt);
        this.sync.press(p.action, t, shown);
      }
    }
    this.sync.send(realNow, held);
  }

  /**
   * Eventi da mostrare ora: quelli di chi ospita, più i propri appena previsti
   * (la zampata si vede subito). `ownKey` riconosce i propri, che poi non si
   * ripetono quando arriva la conferma.
   */
  merge<E>(predicted: readonly E[], ownKey: (e: E) => string | null): E[] {
    const fresh = (e: E, own: boolean) => {
      const key = ownKey(e);
      if (key === null) return !own;
      if (this.shown.has(key)) return false;
      this.shown.add(key);
      return true;
    };
    return [
      ...(this.sync.drainEvents() as E[]).filter((e) => fresh(e, false)),
      ...predicted.filter((e) => fresh(e, true)),
    ];
  }
}

export type NetPlay = HostPlay | GuestPlay;
