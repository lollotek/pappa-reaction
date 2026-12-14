import { hash, shade } from '../generative/canvasTexture';
import { sprite, type Sprite } from '../generative/sprites';
import { LIGHTS } from './textures';

const OUTLINE = '#2b1f24';

/** Albero di Natale addobbato: palline, lucine, stella in cima, vaso rosso. */
export function christmasTree(): Sprite {
  return sprite(36, 64, (p) => {
    // Tre "piani" di rami, dal basso verso l'alto.
    const tiers: [number, number, number][] = [
      [52, 17, 16],
      [38, 13, 14],
      [24, 9, 12],
    ];
    for (const [bottom, half, height] of tiers) {
      for (let i = 0; i < height; i++) {
        const w = Math.max(1, Math.round((half * (i + 1)) / height));
        const y = bottom - height + i;
        p.rect(18 - w - 1, y, w * 2 + 2, 1, '#1d4428');
        p.rect(18 - w, y, w * 2, 1, '#2f6b3a');
        p.rect(18 - w, y, Math.max(1, Math.round(w * 0.6)), 1, '#3f8248');
      }
    }
    // Festone dorato in diagonale.
    for (let x = 6; x < 31; x++) p.dot(x, 48 - Math.round((x - 6) * 0.35), '#f2c94c');
    for (let x = 10; x < 27; x++) p.dot(x, 33 - Math.round((x - 10) * 0.3), '#f2c94c');
    // Palline e lucine.
    const balls: [number, number, string][] = [
      [10, 47, '#d8323c'],
      [24, 44, '#5a8fe0'],
      [16, 50, '#f2c94c'],
      [28, 49, '#d8323c'],
      [13, 35, '#5a8fe0'],
      [22, 33, '#d8323c'],
      [18, 22, '#f2c94c'],
    ];
    for (const [x, y, c] of balls) {
      p.rect(x, y, 3, 3, c);
      p.dot(x, y, shade(c, 60));
    }
    for (let i = 0; i < 14; i++) {
      const y = 14 + Math.floor(hash(i, 7, 3) * 36);
      const tier = tiers.find(([b, , h]) => y >= b - h && y < b) ?? tiers[0];
      const w = Math.round((tier[1] * (y - (tier[0] - tier[2]) + 1)) / tier[2]);
      const x = 18 - w + 1 + Math.floor(hash(i, 8, 3) * Math.max(1, w * 2 - 2));
      p.dot(x, y, LIGHTS[i % LIGHTS.length]);
    }
    // Stella.
    p.rect(17, 4, 2, 8, '#f7d84a');
    p.rect(14, 7, 8, 2, '#f7d84a');
    p.rect(15, 5, 6, 6, '#f2c94c');
    p.dot(17, 6, '#fff6c0');
    // Tronco e vaso.
    p.rect(16, 52, 4, 3, '#6b4423');
    p.rect(10, 55, 16, 2, '#a8222c');
    p.rect(11, 57, 14, 7, '#d8323c');
    p.rect(11, 57, 3, 7, '#e85a5a');
  });
}

/** Mucchietto di pacchi regalo. */
export function presents(): Sprite {
  return sprite(30, 20, (p) => {
    const box = (x: number, y: number, w: number, h: number, paper: string, ribbon: string) => {
      p.rect(x - 1, y - 1, w + 2, h + 2, OUTLINE);
      p.rect(x, y, w, h, paper);
      p.rect(x, y, w, 1, shade(paper, 35));
      p.rect(x + Math.floor(w / 2) - 1, y, 2, h, ribbon);
      p.rect(x, y + Math.floor(h / 2) - 1, w, 2, ribbon);
      // Fiocco.
      const cx = x + Math.floor(w / 2);
      p.rect(cx - 3, y - 3, 2, 2, ribbon);
      p.rect(cx + 1, y - 3, 2, 2, ribbon);
      p.dot(cx - 1, y - 2, shade(ribbon, -30));
    };
    box(2, 9, 12, 10, '#d8323c', '#f2c94c');
    box(16, 11, 12, 8, '#2f8a4a', '#f4efe4');
    box(10, 4, 9, 6, '#5a8fe0', '#d8323c');
  });
}

/** Stella di Natale in vaso (al posto del fiorellino). */
export function poinsettia(): Sprite {
  return sprite(16, 24, (p) => {
    p.rect(7, 10, 2, 6, '#3f7d3a');
    p.ellipse(8, 9, 7, 6, '#2f6b3a');
    for (const [x, y] of [
      [3, 7],
      [10, 5],
      [6, 3],
      [11, 10],
      [4, 11],
    ]) {
      p.rect(x, y, 3, 3, '#d8323c');
      p.dot(x, y, '#f05a5a');
    }
    p.rect(7, 8, 2, 2, '#f7e26b');
    p.rect(3, 16, 10, 2, '#c9a24a');
    p.rect(4, 18, 8, 6, '#e6c35a');
    p.rect(4, 18, 2, 6, '#f2d77a');
  });
}
