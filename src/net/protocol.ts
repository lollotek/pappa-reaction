import type { PlayerAction } from '../core/MatchMachine';
import { decode, encode, type Snapshot } from './snapshot';

/**
 * Messaggi della partita in rete. Chi ospita fa da arbitro: riceve i comandi
 * e manda lo stato; gli altri mandano comandi e disegnano.
 */

/** Da alzare quando cambiano i messaggi: versioni diverse non giocano insieme. */
export const PROTOCOL_VERSION = 4;

/**
 * Un collegamento con un altro dispositivo.
 * - `fast`: senza ritrasmissione né ordine (comandi, stato: conta l'ultimo)
 * - `safe`: tutto arriva e in ordine (stanza, avvio della partita)
 */
export interface Link {
  send(channel: Channel, data: string): void;
}
export type Channel = 'fast' | 'safe';

/** Comandi tenuti: direzione e, se c'è, posizione della striscia touch (0..1). */
export interface Held {
  x: number;
  y: number;
  strip: number | null;
}
export const NO_HELD: Held = { x: 0, y: 0, strip: null };

/** Pressione numerata: si rispedisce finché chi ospita non la conferma. */
export interface NetPress {
  id: number;
  action: PlayerAction;
  /** Tempo di gioco. */
  t: number;
  /** Vedi `TimedInput.shown`: assente nei giochi che non lo usano. */
  shown?: number | null;
}

export type ClientMessage =
  | { k: 'ping'; at: number }
  | {
      k: 'in';
      match: number;
      seq: number;
      held: Held;
      presses: NetPress[];
      /** Ultimo evento ricevuto. */
      seen: number;
    };

export interface StateMessage {
  k: 'st';
  /** Partita (cambia a ogni rivincita: i messaggi della vecchia si scartano). */
  match: number;
  seq: number;
  /** Orologio reale di chi ospita e tempo di gioco nello stesso istante. */
  host: number;
  game: number;
  paused: boolean;
  /** Ultima pressione ricevuta da chi legge questo messaggio. */
  ack: number;
  /** Comandi in uso per ogni gatto, CPU comprese: servono a prevedere il movimento. */
  held: Held[];
  state: Snapshot;
  /** Gatti di persone assenti, giocati per ora da una CPU. */
  away: number[];
  /**
   * Eventi (suoni, animazioni) non ancora confermati da chi legge, numerati da
   * `first`. Ripetuti in ogni stato: un pacchetto perso costa un fotogramma,
   * non l'attesa di una ritrasmissione.
   */
  first: number;
  events: unknown[];
}

export type HostMessage = { k: 'pong'; at: number; host: number } | StateMessage;

export const pack = (m: ClientMessage | HostMessage): string => encode(m);

/** Oltre questa misura non è un nostro messaggio. */
const MAX_TEXT = 64 * 1024;
const MAX_PRESSES = 64;

type Raw = Record<string, unknown>;
const isObject = (v: unknown): v is Raw => typeof v === 'object' && v !== null;
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function parse(text: string): Raw | null {
  if (text.length > MAX_TEXT) return null;
  const v = decode(text);
  return isObject(v) ? v : null;
}

function readHeld(v: unknown): Held | null {
  if (!isObject(v) || !isNumber(v.x) || !isNumber(v.y)) return null;
  return {
    x: clamp(v.x, -1, 1),
    y: clamp(v.y, -1, 1),
    strip: isNumber(v.strip) ? clamp(v.strip, 0, 1) : null,
  };
}

function readPress(v: unknown): NetPress | null {
  if (!isObject(v) || !isNumber(v.id) || !isNumber(v.t)) return null;
  if (v.action !== 'dash' && v.action !== 'fake') return null;
  const press: NetPress = { id: v.id, action: v.action, t: v.t };
  if (v.shown === null || isNumber(v.shown)) press.shown = v.shown;
  return press;
}

/** Messaggio di un ospite, controllato; `null` se non valido. */
export function readClient(text: string): ClientMessage | null {
  const m = parse(text);
  if (m?.k === 'ping' && isNumber(m.at)) return { k: 'ping', at: m.at };
  if (m?.k !== 'in' || !isNumber(m.match) || !isNumber(m.seq) || !Array.isArray(m.presses))
    return null;
  const held = readHeld(m.held);
  if (!held || !isNumber(m.seen) || m.presses.length > MAX_PRESSES) return null;
  const presses = m.presses.map(readPress);
  if (presses.includes(null)) return null;
  return {
    k: 'in',
    match: m.match,
    seq: m.seq,
    held,
    presses: presses as NetPress[],
    seen: m.seen,
  };
}

/** Messaggio di chi ospita, controllato; `null` se non valido. */
export function readHost(text: string): HostMessage | null {
  const m = parse(text);
  if (m?.k === 'pong' && isNumber(m.at) && isNumber(m.host))
    return { k: 'pong', at: m.at, host: m.host };
  if (m?.k !== 'st' || !isNumber(m.match) || !isNumber(m.seq)) return null;
  if (!isNumber(m.host) || !isNumber(m.game) || !isNumber(m.ack)) return null;
  if (!Array.isArray(m.held) || !isObject(m.state)) return null;
  if (!isNumber(m.first) || !Array.isArray(m.events)) return null;
  const held = m.held.map(readHeld);
  if (held.includes(null)) return null;
  return {
    k: 'st',
    match: m.match,
    seq: m.seq,
    host: m.host,
    game: m.game,
    paused: m.paused === true,
    ack: m.ack,
    held: held as Held[],
    state: m.state,
    away: Array.isArray(m.away) ? m.away.filter(isNumber) : [],
    first: m.first,
    events: m.events,
  };
}
