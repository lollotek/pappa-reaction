/**
 * Pezzi puri del collegamento in rete locale: nome della stanza e misure.
 * Niente DOM né WebRTC, così si provano con i test.
 */

/** Come si presentano gli indirizzi locali che il browser mette a disposizione. */
export type LocalCandidates = 'mdns' | 'ip' | 'none';

/** Codice stanza scritto a mano: solo lettere e cifre, maiuscole. */
export function normalizeCode(text: string): string {
  return text
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
}

/** IPv4 pubblico tra i candidati STUN (l'IPv6 cambia da un dispositivo all'altro). */
export function pickPublicIpv4(addresses: readonly string[]): string | null {
  return addresses.find((a) => /^\d{1,3}(\.\d{1,3}){3}$/.test(a)) ?? null;
}

/** Stanza "stessa rete": impronta dell'IP pubblico, per non scriverlo in chiaro. */
export async function networkRoom(ip: string): Promise<string> {
  const data = new TextEncoder().encode(`priamo-stadium:${ip}`);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return `rete-${Array.from(hash.slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** Riconosce il tipo di indirizzi locali dalle righe `candidate:…` di WebRTC. */
export function classifyCandidates(candidates: readonly string[]): LocalCandidates {
  const hosts = candidates.filter((c) => / typ host/.test(c));
  if (hosts.length === 0) return 'none';
  return hosts.some((c) => !/\.local /.test(c)) ? 'ip' : 'mdns';
}

export interface LinkStats {
  sent: number;
  received: number;
  /** Quota di pacchetti senza risposta (0..1). */
  loss: number;
  /** Andata e ritorno in ms; null se non è tornato niente. */
  p50: number | null;
  p95: number | null;
  max: number | null;
}

export function linkStats(sent: number, rtts: readonly number[]): LinkStats {
  const s = [...rtts].sort((a, b) => a - b);
  const at = (q: number) => (s.length ? s[Math.ceil(q * s.length) - 1] : null);
  return {
    sent,
    received: s.length,
    loss: sent > 0 ? 1 - s.length / sent : 0,
    p50: at(0.5),
    p95: at(0.95),
    max: at(1),
  };
}

export type Verdict = 'good' | 'fair' | 'bad';

/**
 * Giudizio per i giochi di movimento, i più esigenti: nelle simulazioni la
 * previsione tiene l'errore basso fino a 50 ms di sola andata.
 */
export function verdict(s: LinkStats): Verdict {
  if (s.p95 === null || s.p95 > 200 || s.loss > 0.1) return 'bad';
  return s.p95 <= 100 && s.loss <= 0.03 ? 'good' : 'fair';
}
