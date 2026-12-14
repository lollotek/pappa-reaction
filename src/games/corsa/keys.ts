import { RESERVED_KEYS, type KeyPair } from '../../config/settings';

/**
 * Tasti predefiniti di Corsa pazza: quattro croci classiche (WASD, TFGH, IJKL,
 * frecce) + un tasto vicino per la cacchetta. Nessun conflitto tra i 4 gatti.
 */
export const CORSA_DEFAULT_KEYS: readonly KeyPair[] = [
  { up: 'KeyW', left: 'KeyA', down: 'KeyS', right: 'KeyD', dash: 'Space', fake: '' }, // Priamo
  { up: 'KeyT', left: 'KeyF', down: 'KeyG', right: 'KeyH', dash: 'KeyR', fake: '' }, // Tempesta
  { up: 'KeyI', left: 'KeyJ', down: 'KeyK', right: 'KeyL', dash: 'KeyU', fake: '' }, // Poh
  { up: 'ArrowUp', left: 'ArrowLeft', down: 'ArrowDown', right: 'ArrowRight', dash: 'ShiftRight', fake: '' }, // Mariù
];

const LEGACY_DEFAULTS: readonly Pick<KeyPair, 'up' | 'down' | 'left' | 'right'>[] = [
  { up: 'KeyS', down: 'KeyD', left: 'KeyZ', right: 'KeyX' },
  { up: 'KeyH', down: 'KeyN', left: 'KeyV', right: 'KeyB' },
  { up: 'KeyK', down: 'Semicolon', left: 'Comma', right: 'Period' },
  { up: 'Quote', down: 'Slash', left: 'ArrowLeft', right: 'ArrowRight' },
];

const isLegacy = (k: KeyPair, i: number) => {
  const leg = LEGACY_DEFAULTS[i % LEGACY_DEFAULTS.length];
  return k.up === leg.up && k.down === leg.down && k.left === leg.left && k.right === leg.right;
};

/**
 * Adatta i tasti a Corsa pazza: per gli slot che non hanno ancora su/giù
 * assegnati a mano usa la croce classica (WASD / TFGH / IJKL / frecce); chi
 * ha già personalizzato i tasti li mantiene.
 */
export function withCorsaKeys(keys: readonly KeyPair[]): KeyPair[] {
  const customized = keys.map((k, i) => (k.up !== '' || k.down !== '') && !isLegacy(k, i));
  const out = keys.map((k, i) =>
    customized[i] ? { ...k } : { ...CORSA_DEFAULT_KEYS[i % CORSA_DEFAULT_KEYS.length] },
  );
  // Se qualcuno ha personalizzato solo su o solo giù, riempie il tasto mancante se libero.
  const used = new Set(out.flatMap((k) => Object.values(k)).filter(Boolean));
  out.forEach((k, i) => {
    const def = CORSA_DEFAULT_KEYS[i % CORSA_DEFAULT_KEYS.length];
    for (const action of ['up', 'down'] as const) {
      const want = def[action];
      if (k[action] === '' && !used.has(want) && !RESERVED_KEYS.includes(want)) {
        k[action] = want;
        used.add(want);
      }
    }
  });
  return out;
}
