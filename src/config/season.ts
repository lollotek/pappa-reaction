/**
 * Temi stagionali (per ora solo Natale): cappelli, neve, addobbi.
 *
 * Il tema si decide all'avvio di ogni pagina, nel browser: la stessa build
 * si accende e si spegne da sola ogni anno. Priorità:
 *  1. `SEASONAL_THEMES = false` spegne tutto, sempre;
 *  2. parametro `?natale` (o `?natale=1`) / `?natale=0` nell'indirizzo;
 *  3. opzione "Tema" (natale / normale);
 *  4. "auto": dal 1 dicembre al 15 gennaio, ora locale.
 *
 * Tutto ciò che è stagionale si registra con `onSeasonChange`, così cambiare
 * l'opzione nel menu aggiorna subito le scene già costruite.
 */
export const SEASONAL_THEMES = true;

export type Season = 'natale';
export const THEME_PREFS = ['auto', 'natale', 'normale'] as const;
export type ThemePref = (typeof THEME_PREFS)[number];

/** Parametro dell'indirizzo che forza il tema (da passare anche ai giochi in iframe). */
export const SEASON_PARAM = 'natale';

/** Periodo natalizio: dal 1 dicembre al 15 gennaio compresi. */
export function inChristmasWindow(date: Date): boolean {
  const month = date.getMonth();
  return month === 11 || (month === 0 && date.getDate() <= 15);
}

export interface SeasonInput {
  date: Date;
  /** Valore di `?natale` (null se assente). */
  param: string | null;
  pref: ThemePref;
}

export function resolveSeason({ date, param, pref }: SeasonInput): Season | null {
  if (!SEASONAL_THEMES) return null;
  if (param !== null) return param === '0' || param === 'no' ? null : 'natale';
  if (pref === 'natale') return 'natale';
  if (pref === 'normale') return null;
  return inChristmasWindow(date) ? 'natale' : null;
}

let current: Season | null = null;
const listeners = new Set<(season: Season | null) => void>();

export function currentSeason(): Season | null {
  return current;
}

export function isChristmas(): boolean {
  return current === 'natale';
}

export function setSeason(season: Season | null): void {
  if (season === current) return;
  current = season;
  listeners.forEach((fn) => fn(season));
}

/** Chiama subito `fn` con la stagione attuale, poi a ogni cambio. Restituisce la disiscrizione. */
export function onSeasonChange(fn: (season: Season | null) => void): () => void {
  listeners.add(fn);
  fn(current);
  return () => listeners.delete(fn);
}
