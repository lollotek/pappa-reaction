import type { TimedInput } from '../core/MatchMachine';
import { NO_HELD, pack, readClient, type Held, type Link, type NetPress } from './protocol';
import { capture } from './snapshot';

/** Stato a circa 60 al secondo anche su monitor più veloci. */
const SEND_EVERY_MS = 1000 / 60 - 2;
/** Senza notizie per questo tempo, la direzione tenuta si lascia andare. */
const STALE_MS = 500;
/** Una pressione non può valere più indietro di così (ms di gioco). */
const MAX_LATE_MS = 500;
/** Un orologio un po' avanti manda pressioni dal futuro: si aspettano, fin qui. */
const MAX_EARLY_MS = 250;
/** Eventi conservati per chi non conferma (es. sta ancora caricando il gioco). */
const MAX_EVENTS = 200;

interface Guest {
  link: Link;
  held: Held;
  lastSeq: number;
  /** Ultima pressione ricevuta: quelle ripetute si riconoscono da qui. */
  ack: number;
  heardAt: number;
  /** Ultimo evento confermato. */
  seen: number;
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
  private wasPaused = false;
  /** Gatti di persone assenti, da dire a tutti. */
  away: readonly number[] = [];
  /** Eventi che qualcuno deve ancora confermare; il primo ha numero `firstEvent`. */
  private events: unknown[] = [];
  private firstEvent = 1;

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
    this.events = [];
    this.firstEvent = 1;
    for (const g of this.guests.values()) Object.assign(g, fresh());
  }

  /** Il dispositivo di quel gatto è entrato in questa partita. */
  heard(player: number): boolean {
    return (this.guests.get(player)?.heardAt ?? -Infinity) > -Infinity;
  }

  /** Da quanto (ms) quel dispositivo non si fa sentire; infinito se non c'è. */
  silence(player: number, now: number): number {
    return now - (this.guests.get(player)?.heardAt ?? -Infinity);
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
    g.seen = Math.max(g.seen, m.seen);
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
      const early = (p: NetPress) => p.t > gameNow && p.t <= gameNow + MAX_EARLY_MS;
      for (const p of g.queue) {
        if (early(p)) continue;
        const t = Math.max(gameNow - MAX_LATE_MS, Math.min(gameNow, p.t));
        out.push({ player, action: p.action, t, shown: p.shown });
      }
      g.queue = g.queue.filter(early);
    }
    return out.sort((a, b) => a.t - b.t);
  }

  /** Eventi della partita (suoni, animazioni): partono con lo stato, ognuno arriva una volta. */
  addEvents(events: readonly unknown[]): void {
    this.events.push(...events);
    const seen = Math.min(...[...this.guests.values()].map((g) => g.seen));
    const done = Math.max(seen - this.firstEvent + 1, this.events.length - MAX_EVENTS, 0);
    // Senza nessuno `seen` è infinito: non si conserva niente.
    this.firstEvent += Math.min(done, this.events.length);
    this.events = this.events.slice(done);
  }

  /** Da chiamare a ogni fotogramma, dopo aver fatto avanzare la partita. */
  sendState(
    match: object,
    time: { now: number; game: number; paused: boolean },
    held: readonly Held[],
  ): void {
    // La pausa parte subito: se la pagina va in secondo piano non ci sono altri fotogrammi.
    const turned = time.paused !== this.wasPaused;
    if (this.guests.size === 0) return;
    if (!turned && time.now - this.sentAt < SEND_EVERY_MS) return;
    this.wasPaused = time.paused;
    this.sentAt = time.now;
    this.seq++;
    const state = capture(match);
    for (const g of this.guests.values()) {
      const first = Math.max(this.firstEvent, g.seen + 1);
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
          away: [...this.away],
          first,
          events: this.events.slice(first - this.firstEvent),
        }),
      );
    }
  }
}

function fresh(): Omit<Guest, 'link'> {
  return { held: NO_HELD, lastSeq: 0, ack: 0, heardAt: -Infinity, seen: 0, queue: [] };
}
