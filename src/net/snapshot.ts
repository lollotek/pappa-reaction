import { Rng } from '../core/Rng';

/**
 * Stato di una partita da spedire e ripristinare su un altro dispositivo.
 *
 * Vale per tutte le classi di logica (`MatchMachine`, `ScacciaMatch`,
 * `GraffioMatch`, `CorsaMatch`): si copiano tutti i campi tranne la
 * configurazione, uguale per tutti dall'inizio, e gli eventi, che viaggiano a
 * parte. Il generatore casuale si salva col suo stato: ripristinata, la
 * partita prosegue identica a parità di comandi.
 */
export type Snapshot = Record<string, unknown>;

const SKIP = new Set(['config', 't', 'events']);

/** Fotografia indipendente dalla partita (le modifiche dopo non la toccano). */
export function capture(match: object): Snapshot {
  const out: Snapshot = {};
  for (const [key, value] of Object.entries(match)) {
    if (SKIP.has(key)) continue;
    out[key] = value instanceof Rng ? value.save() : structuredClone(value);
  }
  return out;
}

/** Porta la partita allo stato della fotografia, che resta riutilizzabile. */
export function restore(match: object, snapshot: Snapshot): void {
  const target = match as Record<string, unknown>;
  // Si guardano solo i campi della partita: dalla rete non ne arrivano di nuovi.
  for (const key of Object.keys(target)) {
    if (SKIP.has(key) || !Object.hasOwn(snapshot, key)) continue;
    const current = target[key];
    if (current instanceof Rng) current.load(Number(snapshot[key]));
    else target[key] = structuredClone(snapshot[key]);
  }
}

// ---------------------------------------------------------------- testo

/** JSON non conosce ±Infinity, NaN, −0 e Map, usati negli stati: si marcano così. */
const MARK = '$';

export function encode(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (Object.is(v, -0)) return { [MARK]: '-0' };
    if (typeof v === 'number' && !Number.isFinite(v)) return { [MARK]: String(v) };
    if (v instanceof Map) return { [MARK]: 'Map', v: [...v] };
    return v;
  });
}

/** Testo ricevuto → valore; `undefined` se non è leggibile. */
export function decode(text: string): unknown {
  try {
    return JSON.parse(text, (_key, v: unknown) => {
      if (typeof v !== 'object' || v === null || !Object.hasOwn(v, MARK)) return v;
      const m = v as { $: unknown; v?: unknown };
      return m.$ === 'Map' ? new Map(m.v as [unknown, unknown][]) : Number(m.$);
    });
  } catch {
    return undefined;
  }
}
