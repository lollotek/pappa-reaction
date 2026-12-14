/**
 * Note e spartiti delle musichette (logica pura, testabile).
 * Brano normale: melodia originale in Do maggiore, 8 battute da 8 crome, in loop.
 * Brano di Natale: "Jingle Bells" (J. Pierpont, 1857, pubblico dominio), 16 battute.
 */

const SEMITONES: Record<string, number> = {
  C: 0,
  'C#': 1,
  D: 2,
  'D#': 3,
  E: 4,
  F: 5,
  'F#': 6,
  G: 7,
  'G#': 8,
  A: 9,
  'A#': 10,
  B: 11,
};

/** Frequenza (Hz) di una nota tipo "A4", "C#5". */
export function noteToFreq(note: string): number {
  const m = /^([A-G]#?)(-?\d)$/.exec(note);
  if (!m) throw new Error(`Nota non valida: ${note}`);
  const midi = (Number(m[2]) + 1) * 12 + SEMITONES[m[1]];
  return 440 * 2 ** ((midi - 69) / 12);
}

/** "." = pausa, "-" = prolunga la nota precedente. */
const MELODY = [
  'C5 E5 G5 E5 A5 G5 E5 -',
  'F5 A5 G5 E5 D5 E5 C5 -',
  'C5 E5 G5 C6 B5 G5 A5 -',
  'G5 F5 E5 D5 C5 . G4 .',
  'C5 E5 G5 E5 A5 G5 E5 -',
  'F5 A5 G5 E5 D5 E5 C5 -',
  'E5 G5 A5 C6 D6 C6 A5 -',
  'G5 E5 D5 E5 C5 - . .',
];

/** Accordo (fondamentale e quinta del basso) per battuta. */
const BASS: [string, string][] = [
  ['C3', 'G3'],
  ['F2', 'C3'],
  ['C3', 'G3'],
  ['G2', 'D3'],
  ['C3', 'G3'],
  ['F2', 'C3'],
  ['A2', 'E3'],
  ['G2', 'D3'],
];

export const STEPS_PER_BAR = 8;

export interface Song {
  /** Una battuta per riga, 8 crome: nota, "." pausa, "-" prolunga. */
  melody: readonly string[];
  /** Fondamentale e quinta del basso, per battuta. */
  bass: readonly [string, string][];
  /** Campanelli: melodia con timbro di campana e sonagli da slitta su ogni croma. */
  bells?: boolean;
}

export const MAIN_SONG: Song = { melody: MELODY, bass: BASS };

/** Ritornello di Jingle Bells in Do maggiore, con i due finali. */
export const CHRISTMAS_SONG: Song = {
  bells: true,
  melody: [
    'E5 - E5 - E5 - - -',
    'E5 - E5 - E5 - - -',
    'E5 - G5 - C5 - - D5',
    'E5 - - - - - - -',
    'F5 - F5 - F5 - - F5',
    'F5 - E5 - E5 - E5 E5',
    'E5 - D5 - D5 - E5 -',
    'D5 - - - G5 - - -',
    'E5 - E5 - E5 - - -',
    'E5 - E5 - E5 - - -',
    'E5 - G5 - C5 - - D5',
    'E5 - - - - - - -',
    'F5 - F5 - F5 - - F5',
    'F5 - E5 - E5 - E5 E5',
    'G5 - G5 - F5 - D5 -',
    'C5 - - - - - . .',
  ],
  bass: [
    ['C3', 'G3'],
    ['C3', 'G3'],
    ['C3', 'G3'],
    ['C3', 'G3'],
    ['F2', 'C3'],
    ['C3', 'G3'],
    ['G2', 'D3'],
    ['G2', 'D3'],
    ['C3', 'G3'],
    ['C3', 'G3'],
    ['C3', 'G3'],
    ['C3', 'G3'],
    ['F2', 'C3'],
    ['C3', 'G3'],
    ['G2', 'D3'],
    ['C3', 'G3'],
  ],
};

export const loopSteps = (song: Song) => song.melody.length * STEPS_PER_BAR;
export const LOOP_STEPS = loopSteps(MAIN_SONG);

export interface StepNotes {
  /** Nota della melodia che inizia su questa croma, con durata in crome. */
  lead: { note: string; steps: number } | null;
  /** Basso "oom-pah": fondamentale sui tempi forti, quinta sui deboli. */
  bass: string;
  /** Charleston (rumore) sui controtempi. */
  hat: boolean;
}

/** Cosa suona alla croma `step` (qualsiasi intero ≥ 0, il pezzo è in loop). */
export function notesAt(step: number, song: Song = MAIN_SONG): StepNotes {
  const loop = loopSteps(song);
  const s = ((step % loop) + loop) % loop;
  const bar = Math.floor(s / STEPS_PER_BAR);
  const inBar = s % STEPS_PER_BAR;
  const tokens = song.melody[bar].split(' ');
  const token = tokens[inBar];

  let lead: StepNotes['lead'] = null;
  if (token !== '.' && token !== '-') {
    let steps = 1;
    while (tokens[inBar + steps] === '-') steps++;
    lead = { note: token, steps };
  }
  return { lead, bass: song.bass[bar][inBar % 2], hat: inBar % 2 === 1 };
}

/** Tempo della musica: accelera a ogni round, ancora di più nello spareggio. */
export function musicTempo(round: number, suddenDeath: boolean): number {
  if (suddenDeath) return 176;
  return 132 + 8 * (Math.min(round, 5) - 1);
}
