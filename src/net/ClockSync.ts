/** Misure tenute: a due al secondo sono gli ultimi 10 secondi. */
const WINDOW = 20;

/**
 * Stima dell'orologio di chi ospita. Ogni misura è un andata e ritorno; si usa
 * la più veloce tra le ultime, quella che il Wi-Fi ha disturbato di meno.
 */
export class ClockSync {
  private samples: { rtt: number; offset: number }[] = [];

  /** `sentAt` e `now` sull'orologio locale, `host` su quello di chi ospita. */
  add(sentAt: number, host: number, now: number): void {
    const rtt = now - sentAt;
    if (rtt < 0) return;
    this.samples.push({ rtt, offset: host - (sentAt + now) / 2 });
    if (this.samples.length > WINDOW) this.samples.shift();
  }

  get count(): number {
    return this.samples.length;
  }

  private get best(): { rtt: number; offset: number } | null {
    return this.samples.reduce<{ rtt: number; offset: number } | null>(
      (a, b) => (a && a.rtt <= b.rtt ? a : b),
      null,
    );
  }

  /** Istante di chi ospita corrispondente a `now` locale; `null` senza misure. */
  hostTime(now: number): number | null {
    const b = this.best;
    return b && now + b.offset;
  }

  /** Andata e ritorno tipico (mediana), in ms. */
  get rtt(): number {
    const s = this.samples.map((x) => x.rtt).sort((a, b) => a - b);
    return s.length ? s[Math.floor((s.length - 1) / 2)] : 0;
  }
}
