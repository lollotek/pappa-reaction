import type { TimedInput } from '../core/MatchMachine';
import type { NetBridge } from './bridge';
import { ClientSync } from './ClientSync';
import { Corrections, type Pose } from './Corrections';
import { HostSync } from './HostSync';
import { NO_HELD, type Held } from './protocol';

/** Quel che l'HUD mostra di una partita in rete. */
export interface NetInfo {
  readonly role: 'host' | 'guest';
  /** Gatto di questo dispositivo. */
  readonly me: number;
  /** Nome di chi gioca ogni gatto, `null` per le CPU. */
  readonly names: readonly (string | null)[];
  /** Gatti di persone assenti, giocati per ora da una CPU. */
  readonly away: readonly number[];
}

/** Senza notizie per questo tempo il gatto lo prende una CPU, finché l'altro non torna. */
export const CPU_AFTER_MS = 1500;

/** Partita in rete vista da chi ospita: la logica gira qui. */
export class HostPlay implements NetInfo {
  readonly role = 'host';
  readonly me: number;
  readonly names: readonly (string | null)[];
  readonly sync = new HostSync();

  constructor(private readonly bridge: NetBridge) {
    this.me = bridge.me;
    this.names = bridge.setup.names;
    for (const p of bridge.others) this.back(p);
    this.sync.begin(bridge.setup.match);
  }

  receive(player: number, text: string, now: number): void {
    this.sync.receive(player, text, now);
  }

  gone(player: number): void {
    this.sync.removeGuest(player);
  }

  /** Entra, o rientra, il dispositivo di quel gatto. */
  back(player: number): void {
    this.sync.addGuest(player, {
      send: (channel, text) => this.bridge.send(player, channel, text),
    });
  }

  /** Quel gatto (di una persona) lo gioca adesso una CPU. */
  cpuPlays(player: number, realNow: number): boolean {
    return player !== this.me && this.sync.silence(player, realNow) > CPU_AFTER_MS;
  }

  get away(): readonly number[] {
    return this.sync.away;
  }

  /** Aggiorna chi è assente, per i nomi a schermo di tutti. */
  updateAway(realNow: number): void {
    this.sync.away = this.names.flatMap((n, p) =>
      n !== null && this.cpuPlays(p, realNow) ? [p] : [],
    );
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
  /** Scarti tra previsione e stato vero, da riassorbire nel disegno. */
  readonly corrections = new Corrections();
  /** Stato su cui poggia la previsione in corso, e ultima pressione già applicata. */
  private basedOn = 0;
  private applied = 0;
  private checkedLate = false;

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

  get away(): readonly number[] {
    return this.sync.away;
  }

  /**
   * Vero una volta sola se si è entrati a partita già avanti: gli eventi vecchi
   * si buttano e chi chiama mette a schermo la situazione attuale.
   */
  takeLate(): boolean {
    if (this.checkedLate || !this.sync.ready) return false;
    this.checkedLate = true;
    if (this.sync.firstEvent <= 1) return false;
    this.sync.drainEvents();
    return true;
  }

  back(): void {
    /* solo chi ospita tiene il conto */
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
   * Previsione del movimento: porta `match` ad adesso. Finché non arriva uno
   * stato nuovo la previsione prosegue; quando arriva si riparte da lì e lo
   * scarto finisce in `corrections`. Restituisce il tempo di gioco.
   */
  predict(
    match: object,
    realNow: number,
    /** Fa avanzare la partita, coi comandi di `sync.heldAt` e le proprie pressioni. */
    advance: (now: number, presses: { player: number; t: number }[]) => void,
    poses: () => Map<string, Pose>,
  ): number {
    const now = this.sync.gameNow(realNow);
    // Le pressioni valgono da quando arrivano a chi ospita, come i comandi tenuti.
    const lag = this.sync.clock.rtt / 2;
    const run = () => {
      const due = this.sync.unconfirmed.filter((p) => p.id > this.applied && p.t + lag <= now);
      if (due.length) this.applied = due[due.length - 1].id;
      advance(
        now,
        due.map((p) => ({ player: this.me, t: p.t + lag })),
      );
    };
    if (this.basedOn > 0) run();
    if (this.basedOn !== this.sync.stateSeq) {
      const before = this.basedOn > 0 ? poses() : null;
      this.sync.restore(match);
      this.basedOn = this.sync.stateSeq;
      this.applied = 0;
      run();
      if (before) this.corrections.rebase(before, poses());
    }
    this.corrections.fade(realNow);
    return now;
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
