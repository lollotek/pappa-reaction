import type { Rng } from '../src/core/Rng';
import type { Channel, Link } from '../src/net/protocol';

export interface Conditions {
  /** Ritardo di sola andata (ms) e variazione casuale in più. */
  delay: number;
  jitter: number;
  /** Quota di pacchetti `fast` persi e doppi. */
  loss: number;
  duplicate: number;
}

/**
 * Collegamento finto a senso unico, col tempo deciso dal test. `fast` perde,
 * raddoppia e rimescola i pacchetti; `safe` li ritarda e basta, in ordine.
 */
export class FakeLink implements Link {
  private queue: { at: number; order: number; data: string }[] = [];
  private order = 0;
  private lastSafe = 0;
  now = 0;

  constructor(
    private readonly rng: Rng,
    readonly c: Conditions,
    private readonly deliver: (data: string, now: number) => void,
  ) {}

  send(channel: Channel, data: string): void {
    const arrival = () => this.now + this.c.delay + this.rng.next() * this.c.jitter;
    if (channel === 'safe') {
      // Un pacchetto perso si rispedisce: arriva dopo, ma arriva.
      const resend = this.rng.next() < this.c.loss ? this.c.delay * 3 : 0;
      this.lastSafe = Math.max(this.lastSafe, arrival() + resend);
      this.push(this.lastSafe, data);
      return;
    }
    if (this.rng.next() < this.c.loss) return;
    this.push(arrival(), data);
    if (this.rng.next() < this.c.duplicate) this.push(arrival(), data);
  }

  /** Consegna quel che è arrivato entro `now`. */
  advance(now: number): void {
    this.now = now;
    const due = this.queue.filter((m) => m.at <= now);
    this.queue = this.queue.filter((m) => m.at > now);
    due.sort((a, b) => a.at - b.at || a.order - b.order);
    for (const m of due) this.deliver(m.data, now);
  }

  private push(at: number, data: string): void {
    this.queue.push({ at, order: this.order++, data });
  }
}
