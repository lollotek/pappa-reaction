import type { Controller } from '../config/settings';
import type { Difficulty } from '../config/tuning';
import { GAMES, type GameId } from '../games/registry';

/** Opzioni di chi ospita, uguali per tutti nella partita in rete. */
export interface NetOptions {
  difficulty: Difficulty;
  roundCount: number;
  trickyReferee: boolean;
  /** Scaccia la palla: punti per vincere e partita a tempo. */
  targetScore: number;
  timeLimit: boolean;
  /** Corsa pazza. */
  lapCount: number;
}

/** Tutto quel che serve per aprire la stessa partita su ogni dispositivo. */
export interface NetSetup {
  /** Numero della partita: nuovo a ogni rivincita. */
  match: number;
  game: GameId;
  seed: number;
  /** Gatto di chi ospita. */
  host: number;
  players: Controller[];
  /** Nome di chi gioca ogni gatto, `null` per le CPU. */
  names: (string | null)[];
  options: NetOptions;
}

const DIFFICULTIES: readonly Difficulty[] = ['facile', 'normale', 'difficile'];
const PLAYERS = 4;

type Raw = Record<string, unknown>;
const isObject = (v: unknown): v is Raw => typeof v === 'object' && v !== null;
const isInt = (v: unknown, lo: number, hi: number): v is number =>
  Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;

/** Avvio ricevuto dalla rete, controllato; `null` se non valido. */
export function readSetup(v: unknown): NetSetup | null {
  if (!isObject(v) || !isObject(v.options)) return null;
  const game = GAMES.find((g) => g.id === v.game)?.id;
  const difficulty = DIFFICULTIES.find((d) => d === (v.options as Raw).difficulty);
  const { roundCount, trickyReferee, targetScore, timeLimit, lapCount } = v.options;
  if (!game || !difficulty || !isInt(roundCount, 1, 20)) return null;
  if (!isInt(targetScore, 1, 20) || !isInt(lapCount, 1, 20)) return null;
  if (!isInt(v.match, 0, 2 ** 40) || !isInt(v.seed, 0, 2 ** 32)) return null;
  if (!isInt(v.host, 0, PLAYERS - 1)) return null;
  const { players, names } = v;
  if (!Array.isArray(players) || players.length !== PLAYERS) return null;
  if (!Array.isArray(names) || names.length !== PLAYERS) return null;
  if (!players.every((p) => p === 'human' || p === 'cpu')) return null;
  return {
    match: v.match,
    game,
    seed: v.seed,
    host: v.host,
    players: players as Controller[],
    names: names.map((n) => (typeof n === 'string' ? n.slice(0, 24) : null)),
    options: {
      difficulty,
      roundCount,
      trickyReferee: trickyReferee === true,
      targetScore,
      timeLimit: timeLimit === true,
      lapCount,
    },
  };
}
