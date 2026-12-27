import type { PlayerAction } from '../core/MatchMachine';
import { ClockSync } from './ClockSync';
import {
  NO_HELD,
  pack,
  readHost,
  type Held,
  type Link,
  type NetPress,
  type StateMessage,
} from './protocol';
import { restore } from './snapshot';

const SEND_EVERY_MS = 1000 / 60 - 2;
/** Prime misure dell'orologio ravvicinate, poi ogni tanto. */
const FAST_PINGS = 6;
const FAST_PING_MS = 100;
const PING_MS = 500;
/** Senza stato nuovo si prevede al massimo fin qui, poi la partita sta ferma. */
export const MAX_AHEAD_MS = 250;
/** Pressioni in attesa di conferma (oltre si perdono le più vecchie). */
const MAX_PENDING = 64;
/** Quanto indietro si ricordano i propri comandi tenuti. */
const HISTORY_MS = 1000;

/**
 * Lato di chi si unisce: manda i propri comandi e ricostruisce la partita
 * dall'ultimo stato ricevuto, prevedendo il tratto fino ad adesso.
 */
export class ClientSync {
  readonly clock = new ClockSync();
  private match = 0;
  private seq = 0;
  private latest: StateMessage | null = null;
  private pending: NetPress[] = [];
  private nextPress = 1;
  private events: unknown[] = [];
  /** Numero dell'ultimo evento ricevuto. */
  private lastEvent = 0;
  /** Primo evento ricevuto: oltre 1, la partita era già avanti. */
  firstEvent = 1;
  private history: { t: number; held: Held }[] = [];
  private lastGame = -Infinity;
  private sentAt = -Infinity;
  private pingAt = -Infinity;

  constructor(
    readonly player: number,
    private readonly link: Link,
  ) {}

  /** Nuova partita o rivincita, con lo stesso numero di chi ospita. */
  begin(match: number): void {
    this.match = match;
    this.seq = 0;
    this.latest = null;
    this.pending = [];
    this.nextPress = 1;
    this.events = [];
    this.lastEvent = 0;
    this.history = [];
    this.lastGame = -Infinity;
    this.sentAt = -Infinity;
  }

  receive(text: string, now: number): void {
    const m = readHost(text);
    if (!m) return;
    if (m.k === 'pong') return this.clock.add(m.at, m.host, now);
    if (m.match !== this.match) return;
    if (this.latest && m.seq <= this.latest.seq) return;
    if (!this.latest) this.firstEvent = m.first;
    this.latest = m;
    this.pending = this.pending.filter((p) => p.id > m.ack);
    this.events.push(...m.events.slice(Math.max(0, this.lastEvent + 1 - m.first)));
    this.lastEvent = Math.max(this.lastEvent, m.first + m.events.length - 1);
  }

  /** Pronti a disegnare: c'è uno stato e l'orologio è allineato. */
  get ready(): boolean {
    return this.latest !== null && this.clock.count > 0;
  }

  /** Numero dell'ultimo stato ricevuto: cambia quando ne arriva uno nuovo. */
  get stateSeq(): number {
    return this.latest?.seq ?? 0;
  }

  get away(): readonly number[] {
    return this.latest?.away ?? [];
  }

  get paused(): boolean {
    return this.latest?.paused ?? false;
  }

  /** Da quanto (ms) lo stato è vecchio; Infinity se non è mai arrivato. */
  staleness(now: number): number {
    const host = this.clock.hostTime(now);
    return this.latest && host !== null ? Math.max(0, host - this.latest.host) : Infinity;
  }

  /** Tempo di gioco di chi ospita, adesso. Non torna mai indietro. */
  gameNow(now: number): number {
    const s = this.latest;
    if (!s) return 0;
    const ahead = s.paused ? 0 : Math.min(MAX_AHEAD_MS, this.staleness(now));
    this.lastGame = Math.max(this.lastGame, s.game + ahead);
    return this.lastGame;
  }

  /** Istante locale (es. di un tasto) → tempo di gioco. */
  toGame(real: number, now: number): number {
    return this.gameNow(now) - Math.max(0, now - real);
  }

  /** Pressioni che lo stato ricevuto non comprende ancora. */
  get unconfirmed(): readonly NetPress[] {
    return this.pending;
  }

  /** Pressione del giocatore, all'istante di gioco `t` (`shown`: vedi `TimedInput`). */
  press(action: PlayerAction, t: number, shown?: number | null): void {
    const press: NetPress = { id: this.nextPress++, action, t };
    if (shown !== undefined) press.shown = shown;
    this.pending.push(press);
    if (this.pending.length > MAX_PENDING) this.pending.shift();
  }

  /** Da chiamare a ogni fotogramma coi comandi tenuti ora. */
  send(now: number, held: Held): void {
    if (now - this.pingAt >= (this.clock.count < FAST_PINGS ? FAST_PING_MS : PING_MS)) {
      this.pingAt = now;
      this.link.send('fast', pack({ k: 'ping', at: now }));
    }
    if (this.latest) {
      const t = this.gameNow(now);
      this.history.push({ t, held });
      while (this.history.length > 1 && this.history[1].t < t - HISTORY_MS) this.history.shift();
    }
    if (now - this.sentAt < SEND_EVERY_MS) return;
    this.sentAt = now;
    this.link.send(
      'fast',
      pack({
        k: 'in',
        match: this.match,
        seq: ++this.seq,
        held,
        presses: this.pending,
        seen: this.lastEvent,
      }),
    );
  }

  /** Eventi arrivati da chi ospita, in ordine. */
  drainEvents(): unknown[] {
    const out = this.events;
    this.events = [];
    return out;
  }

  /**
   * Porta `match` all'ultimo stato ricevuto. Per arrivare ad adesso, chi chiama
   * la fa poi avanzare fino a `gameNow` coi comandi di `heldAt`.
   */
  restore(match: object): boolean {
    if (!this.latest) return false;
    restore(match, this.latest.state);
    return true;
  }

  /**
   * Comandi di un gatto all'istante di gioco `t`. Per il proprio si usa quel
   * che si teneva premuto, ritardato quanto ci mette ad arrivare a chi ospita:
   * così la previsione coincide con quello che calcolerà lui.
   */
  heldAt(player: number, t: number): Held {
    if (player !== this.player) return this.latest?.held[player] ?? NO_HELD;
    const at = t - this.clock.rtt / 2;
    for (let i = this.history.length - 1; i >= 0; i--)
      if (this.history[i].t <= at) return this.history[i].held;
    return this.latest?.held[player] ?? NO_HELD;
  }
}
