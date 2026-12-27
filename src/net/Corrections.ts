/** Posizione (e, se serve, direzione in radianti) di qualcosa che si muove. */
export interface Pose {
  x: number;
  y: number;
  angle?: number;
}

/** Tempo in cui una correzione si riduce a circa un terzo (ms). */
const FADE_MS = 70;
/** Oltre questa distanza (unità mondo) si salta: sarebbe una scivolata strana. */
const SNAP = 2.5;

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * Correzioni morbide: quando lo stato di chi ospita smentisce la previsione,
 * la differenza non si vede come uno scatto ma si riassorbe in pochi
 * fotogrammi. Riguarda solo il disegno: la partita prevista resta esatta.
 */
export class Corrections {
  private offsets = new Map<string, Required<Pose>>();
  private last: number | null = null;

  /** Dove si credeva fosse ogni cosa e dove risulta, nello stesso istante. */
  rebase(before: ReadonlyMap<string, Pose>, after: ReadonlyMap<string, Pose>): void {
    const next = new Map<string, Required<Pose>>();
    for (const [key, to] of after) {
      const from = before.get(key);
      if (!from) continue;
      const old = this.offsets.get(key) ?? { x: 0, y: 0, angle: 0 };
      const x = old.x + from.x - to.x;
      const y = old.y + from.y - to.y;
      if (Math.hypot(x, y) > SNAP) continue;
      next.set(key, { x, y, angle: wrap(old.angle + (from.angle ?? 0) - (to.angle ?? 0)) });
    }
    this.offsets = next;
  }

  /** Da chiamare una volta per fotogramma. */
  fade(now: number): void {
    const k = this.last === null ? 0 : Math.exp(-Math.max(0, now - this.last) / FADE_MS);
    this.last = now;
    for (const o of this.offsets.values()) {
      o.x *= k;
      o.y *= k;
      o.angle *= k;
    }
  }

  /** Posizione da disegnare. */
  apply(key: string, p: Pose): Required<Pose> {
    const o = this.offsets.get(key);
    const angle = p.angle ?? 0;
    return o
      ? { x: p.x + o.x, y: p.y + o.y, angle: wrap(angle + o.angle) }
      : { x: p.x, y: p.y, angle };
  }
}
