import type { TimedInput } from '../core/MatchMachine';
import { NO_HELD, pack, readClient, type Held, type Link, type NetPress } from './protocol';
import { capture } from './snapshot';

/** Stato a circa 60 al secondo anche su monitor più veloci. */
const SEND_EVERY_MS = 1000 / 60 - 2;
/** Senza notizie per questo tempo, la direzione tenuta si lascia andare. */
const STALE_MS = 500;
/** Una pressione non può valere più indietro di così (ms di gioco). */
const MAX_LATE_MS = 500;

interface Guest {
  link: Link;
  held: Held;
  lastSeq: number;
  /** Ultima pressione ricevuta: quelle ripetute si riconoscono da qui. */
  ack: number;
  heardAt: number;
  queue: NetPress[];
}

/**
 * Lato di chi ospita: raccoglie i comandi degli altri dispositivi, uno per
 * gatto, e manda a tutti lo stato e gli eventi della partita.
 */
export class HostSync {
  private readonly guests = new Map<number, Guest>();
  private match = 0;
  private seq = 0;
  private sentAt = -Infinity;

  addGuest(player: number, link: Link): void {
    this.guests.set(player, { link, ...fresh() });
  }

  removeGuest(player: number): void {
    this.guests.delete(player);
  }

  get players(): number[] {
    return [...this.guests.keys()];
  }

  /** Nuova partita o rivincita: `match` diverso dalle precedenti. */
  begin(match: number): void {
    this.match = match;
    this.seq = 0;
    this.sentAt = -Infinity;
    for (const g of this.guests.values()) Object.assign(g, fresh());
  }

  /** Il gatto lo decide il collegamento, non il messaggio: nessuno comanda gli altri. */
  receive(player: number, text: string, now: number): void {
    const g = this.guests.get(player);
    const m = g && readClient(text);
    if (!g || !m) return;
    if (m.k === 'ping') {
      g.link.send('fast', pack({ k: 'pong', at: m.at, host: now }));
      return;
    }
    if (m.match !== this.match) return;
    g.heardAt = now;
    // Pacchetti arrivati in disordine: la direzione è quella del più recente.
    if (m.seq > g.lastSeq) {
      g.lastSeq = m.seq;
      g.held = m.held;
    }
    for (const p of [...m.presses].sort((a, b) => a.id - b.id)) {
      if (p.id <= g.ack) continue;
      g.ack = p.id;
      g.queue.push(p);
    }
  }

  /** Comandi tenuti da un gatto remoto. */
  held(player: number, now: number): Held {
    const g = this.guests.get(player);
    return g && now - g.heardAt <= STALE_MS ? g.held : NO_HELD;
  }

  /** Pressioni arrivate dall'ultima volta, col loro istante di gioco. */
  drain(gameNow: number): TimedInput[] {
    const out: TimedInput[] = [];
    for (const [player, g] of this.guests) {
      for (const p of g.queue) {
        const t = Math.max(gameNow - MAX_LATE_MS, Math.min(gameNow, p.t));
        out.push({ player, action: p.action, t });
      }
      g.queue = [];
    }
    return out.sort((a, b) => a.t - b.t);
  }

  /** Eventi della partita (suoni, animazioni): ognuno arriva una volta sola. */
  sendEvents(events: readonly unknown[]): void {
    if (events.length === 0) return;
    const text = pack({ k: 'ev', match: this.match, events: [...events] });
    for (const g of this.guests.values()) g.link.send('safe', text);
  }

  /** Da chiamare a ogni fotogramma, dopo aver fatto avanzare la partita. */
  sendState(
    match: object,
    time: { now: number; game: number; paused: boolean },
    held: readonly Held[],
  ): void {
    if (this.guests.size === 0 || time.now - this.sentAt < SEND_EVERY_MS) return;
    this.sentAt = time.now;
    this.seq++;
    const state = capture(match);
    for (const g of this.guests.values()) {
      g.link.send(
        'fast',
        pack({
          k: 'st',
          match: this.match,
          seq: this.seq,
          host: time.now,
          game: time.game,
          paused: time.paused,
          ack: g.ack,
          held: [...held],
          state,
        }),
      );
    }
  }
}

function fresh(): Omit<Guest, 'link'> {
  return { held: NO_HELD, lastSeq: 0, ack: 0, heardAt: -Infinity, queue: [] };
}
