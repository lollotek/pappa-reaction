import { afterEach, describe, expect, it } from 'vitest';
import { playerSlots } from '../src/config/controls';
import {
  currentSeason,
  inChristmasWindow,
  onSeasonChange,
  resolveSeason,
  setSeason,
} from '../src/config/season';
import { mapsForSeason } from '../src/render/Arena';
import { defaultSettings, loadSettings, type KeyValueStore } from '../src/config/settings';

const day = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h);

describe('periodo natalizio', () => {
  it('va dal 1 dicembre al 15 gennaio compresi', () => {
    expect(inChristmasWindow(day(2026, 11, 30, 23))).toBe(false);
    expect(inChristmasWindow(day(2026, 12, 1, 0))).toBe(true);
    expect(inChristmasWindow(day(2026, 12, 25))).toBe(true);
    expect(inChristmasWindow(day(2026, 12, 31, 23))).toBe(true);
    expect(inChristmasWindow(day(2027, 1, 1, 0))).toBe(true);
    expect(inChristmasWindow(day(2027, 1, 15, 23))).toBe(true);
    expect(inChristmasWindow(day(2027, 1, 16, 0))).toBe(false);
    expect(inChristmasWindow(day(2027, 7, 10))).toBe(false);
  });
});

describe('resolveSeason', () => {
  const xmas = day(2026, 12, 14);
  const summer = day(2027, 7, 10);

  it('auto segue la data', () => {
    expect(resolveSeason({ date: xmas, param: null, pref: 'auto' })).toBe('natale');
    expect(resolveSeason({ date: summer, param: null, pref: 'auto' })).toBe(null);
  });

  it("l'opzione forza il tema", () => {
    expect(resolveSeason({ date: summer, param: null, pref: 'natale' })).toBe('natale');
    expect(resolveSeason({ date: xmas, param: null, pref: 'normale' })).toBe(null);
  });

  it("il parametro dell'indirizzo vince sull'opzione", () => {
    expect(resolveSeason({ date: summer, param: '', pref: 'normale' })).toBe('natale');
    expect(resolveSeason({ date: summer, param: '1', pref: 'auto' })).toBe('natale');
    expect(resolveSeason({ date: xmas, param: '0', pref: 'natale' })).toBe(null);
  });
});

describe('stagione attuale', () => {
  afterEach(() => setSeason(null));

  it('avvisa chi è iscritto, subito e a ogni cambio', () => {
    const seen: (string | null)[] = [];
    const off = onSeasonChange((s) => seen.push(s));
    setSeason('natale');
    setSeason('natale');
    setSeason(null);
    off();
    setSeason('natale');
    expect(seen).toEqual([null, 'natale', null]);
    expect(currentSeason()).toBe('natale');
  });
});

describe('opzione Tema', () => {
  const store = (value: unknown): KeyValueStore => ({
    getItem: () => JSON.stringify(value),
    setItem: () => {},
  });

  it('predefinita su auto, valori non validi tornano ad auto', () => {
    expect(defaultSettings(playerSlots).theme).toBe('auto');
    expect(loadSettings(store({ theme: 'natale' }), playerSlots).theme).toBe('natale');
    expect(loadSettings(store({ theme: 'pasqua' }), playerSlots).theme).toBe('auto');
  });
});

describe('mappe di Pappa per stagione', () => {
  it('a Natale il balcone con la piscinetta non esce', () => {
    expect(mapsForSeason('natale')).toEqual(['salotto', 'giardino']);
    expect(mapsForSeason(null)).toEqual(['salotto', 'balcone', 'giardino']);
  });
});
