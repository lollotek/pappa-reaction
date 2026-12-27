import type { Corrections, Pose } from '../../net/Corrections';
import {
  SIDE_TANGENT,
  type ScacciaEvent,
  type ScacciaMatch,
  type Side,
  type Vec,
} from './core/ScacciaMatch';

/**
 * In rete ognuno vede il proprio gatto in basso: il campo si gira a quarti di
 * giro solo nel disegno, la partita resta la stessa per tutti.
 */
export class ScacciaView {
  /** Quarti di giro: il lato `turns` finisce in basso. */
  constructor(private readonly turns: Side = 0) {}

  side(s: Side): Side {
    return ((s - this.turns + 4) % 4) as Side;
  }

  point(v: Vec): Vec {
    let { x, y } = v;
    for (let i = 0; i < this.turns; i++) [x, y] = [-y, x];
    return { x, y };
  }

  /** +1 se il verso positivo di quel lato resta tale a schermo, −1 se si inverte. */
  sign(s: Side): number {
    const a = this.point(SIDE_TANGENT[s]);
    const b = SIDE_TANGENT[this.side(s)];
    return Math.sign(a.x * b.x + a.y * b.y);
  }

  event(e: ScacciaEvent): ScacciaEvent {
    if (this.turns === 0 || (e.type !== 'wall' && e.type !== 'goal')) return e;
    const { x, y } = this.point(e);
    return e.type === 'goal' ? { ...e, x, y, side: this.side(e.side) } : { ...e, x, y };
  }

  /** La partita come va disegnata: girata e con le correzioni morbide. */
  match(m: ScacciaMatch, fix: Corrections | null): ScacciaMatch {
    if (this.turns === 0 && !fix) return m;
    const at = (key: string, p: Pose) => (fix ? fix.apply(key, p) : p);
    const paddles = m.paddles.map((p, i) => {
      const sign = this.sign(p.side);
      const pos = at(`p${i}`, { x: p.pos, y: 0 }).x;
      return { ...p, side: this.side(p.side), pos: pos * sign, vel: p.vel * sign };
    });
    const balls = m.balls.map((b) => ({
      ...b,
      pos: this.point(at(`b${b.id}`, b.pos)),
      dir: this.point(b.dir),
    }));
    return Object.create(m, {
      paddles: { value: paddles },
      balls: { value: balls },
    }) as ScacciaMatch;
  }
}

/** Quel che si muove, per le correzioni morbide. */
export function scacciaPoses(m: ScacciaMatch): Map<string, Pose> {
  return new Map<string, Pose>([
    ...m.paddles.map((p, i): [string, Pose] => [`p${i}`, { x: p.pos, y: 0 }]),
    ...m.balls.map((b): [string, Pose] => [`b${b.id}`, { ...b.pos }]),
  ]);
}
