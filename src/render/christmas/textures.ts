import * as THREE from 'three';
import {
  WALL_H,
  WALL_W,
  hash,
  makeCanvasTexture,
  paintWall,
  type Painter,
} from '../generative/canvasTexture';

/** Colori delle lucine, in giro. */
export const LIGHTS = ['#ff5a5a', '#ffd84a', '#5ad1ff', '#7dff7a', '#ff8ae0'];
const SNOW = '#f4f7fb';
const SNOW_SHADE = '#c9d6e6';
const PINE = '#2f6b3a';
const PINE_DARK = '#1f4a2a';
const PINE_LIGHT = '#4a8f4f';

/**
 * Parete del salotto a Natale: fuori dalla finestra nevica (cielo di sera,
 * tetti innevati), festone con lucine lungo il soffitto, due calze appese.
 */
export function christmasWallTexture(): THREE.CanvasTexture {
  return makeCanvasTexture(WALL_W, WALL_H, (p) => {
    paintWall(p);
    paintSnowyWindow(p);
    paintGarland(p);
    stocking(p, 72, '#d8323c');
    stocking(p, 178, '#2f8a4a');
  });
}

/** Vetri della finestra (stesse misure di `paintWall`): sera d'inverno con neve. */
function paintSnowyWindow(p: Painter): void {
  const x0 = 102;
  const y0 = 10;
  const w = 52;
  const h = 34;
  for (let y = 0; y < h; y++) {
    const k = y / h;
    p.rect(x0, y0 + y, w, 1, k < 0.35 ? '#3c4f7f' : k < 0.7 ? '#566a9a' : '#7186b3');
  }
  // Tetti e colline innevate in fondo.
  p.rect(x0, y0 + 26, w, 8, SNOW_SHADE);
  p.rect(108, 30, 12, 6, '#8a5a52');
  p.rect(107, 28, 14, 2, SNOW);
  p.rect(110, 32, 3, 2, '#ffd27a');
  p.rect(136, 31, 14, 5, '#7a5a6a');
  p.rect(135, 29, 16, 2, SNOW);
  p.rect(145, 32, 3, 2, '#ffd27a');
  p.rect(x0, y0 + 31, w, 3, SNOW);
  // Fiocchi.
  for (let i = 0; i < 40; i++) {
    const fx = x0 + Math.floor(hash(i, 1, 11) * w);
    const fy = y0 + Math.floor(hash(i, 2, 11) * (h - 6));
    p.dot(fx, fy, i % 3 ? SNOW : SNOW_SHADE);
  }
  // Croce dell'infisso ridisegnata sopra, con neve sul davanzale.
  p.rect(127, 10, 2, 34, '#f4efe4');
  p.rect(102, 26, 52, 2, '#f4efe4');
  p.rect(102, 25, 25, 1, SNOW);
  p.rect(129, 25, 25, 1, SNOW);
  p.rect(96, 46, 64, 2, SNOW);
}

/** Festone di abete a festoni lungo tutta la parete, con lucine. */
function paintGarland(p: Painter): void {
  const span = 32;
  for (let x = 0; x < WALL_W; x++) {
    const t = (x % span) / span;
    const y = 2 + Math.round(Math.sin(t * Math.PI) * 4);
    p.rect(x, y - 1, 1, 3, PINE);
    if (hash(x, 3, 5) < 0.4) p.dot(x, y - 2, PINE_DARK);
    if (hash(x, 4, 5) < 0.35) p.dot(x, y + 2, PINE_LIGHT);
    if (x % 6 === 3) {
      const c = LIGHTS[Math.floor(x / 6) % LIGHTS.length];
      p.rect(x, y + 1, 2, 2, c);
    }
  }
  // Fiocchi rossi dove il festone è agganciato.
  for (let x = 0; x <= WALL_W; x += span) {
    p.rect(x - 2, 0, 5, 3, '#d8323c');
    p.rect(x - 1, 3, 1, 3, '#a8222c');
    p.rect(x + 1, 3, 1, 3, '#a8222c');
  }
}

/** Calza della Befana appesa al festone. */
function stocking(p: Painter, x: number, color: string): void {
  p.rect(x + 2, 5, 1, 4, '#8f8471'); // cordino
  p.rect(x, 9, 7, 3, SNOW);
  p.rect(x + 1, 12, 5, 8, color);
  p.rect(x + 1, 20, 9, 4, color);
  p.rect(x + 7, 21, 3, 3, '#f4efe4');
  p.rect(x + 3, 15, 1, 1, SNOW);
  p.rect(x + 4, 18, 1, 1, SNOW);
}

/** Prato innevato: neve con ombre azzurrine e qualche ciuffo d'erba che spunta. Da ripetere. */
export function snowyGrassTexture(): THREE.CanvasTexture {
  const snow = ['#eef3f8', '#e6edf5', '#f6f9fc'];
  const tex = makeCanvasTexture(64, 64, (p) => {
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        const n = hash(x >> 2, y >> 2, 81);
        p.dot(x, y, snow[Math.floor(n * snow.length)]);
      }
    }
    // Avvallamenti più freddi.
    for (let k = 0; k < 6; k++) {
      const x = hash(k, 1, 82) * 64;
      const y = hash(k, 2, 82) * 64;
      p.ellipse(x, y, 6, 2, '#d5e0ec');
    }
    // Ciuffi d'erba e sassolini che spuntano.
    for (let k = 0; k < 18; k++) {
      const x = Math.floor(hash(k, 3, 83) * 63);
      const y = Math.floor(hash(k, 4, 83) * 62);
      p.rect(x, y, 1, 2, k % 3 ? '#5f8a4a' : '#7d9a6a');
      if (k % 2) p.dot(x + 1, y + 1, '#4f7a3f');
    }
  });
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

/** Fondale del giardino d'inverno: cielo grigio, abeti innevati, siepe e steccato con la neve. */
export function snowyGardenBackTexture(): THREE.CanvasTexture {
  return makeCanvasTexture(256, 64, (p) => {
    for (let y = 0; y < 64; y++) p.rect(0, y, 256, 1, y < 14 ? '#aab9cc' : '#c2cfdd');
    // Abeti lontani, con la neve sui rami.
    for (const [cx, h] of [
      [14, 24],
      [44, 20],
      [76, 28],
      [112, 22],
      [150, 27],
      [186, 21],
      [222, 26],
      [248, 19],
    ] as const) {
      const top = 40 - h;
      for (let i = 0; i < h; i++) {
        const w = Math.round(1 + i * 0.42);
        p.rect(cx - w, top + i, w * 2 + 1, 1, i % 6 === 0 ? SNOW : '#2f5a3e');
        if (i % 6 === 1) p.rect(cx - w + 1, top + i, w, 1, SNOW_SHADE);
      }
      p.dot(cx, top - 1, SNOW);
    }
    // Siepe con la neve sopra.
    for (let x = 0; x < 256; x++) {
      const top = 34 + Math.round(hash(x >> 2, 0, 41) * 3);
      for (let y = top; y < 46; y++) p.dot(x, y, hash(x, y, 42) < 0.25 ? '#355f3a' : '#43744a');
      p.rect(x, top - 1, 1, 3, hash(x, 5, 43) < 0.3 ? SNOW_SHADE : SNOW);
    }
    // Steccato: legno più scuro (bagnato), neve sulle punte e sulle traverse.
    p.rect(0, 46, 256, 18, '#9b7248');
    for (let x = 0; x < 256; x += 8) {
      p.rect(x, 40, 7, 24, '#b38654');
      p.rect(x, 40, 1, 24, '#c99a64');
      p.rect(x + 6, 40, 1, 24, '#80592f');
      p.rect(x, 38, 7, 2, SNOW);
      p.rect(x + 2, 37, 3, 1, SNOW);
    }
    p.rect(0, 47, 256, 2, '#7a522c');
    p.rect(0, 46, 256, 1, SNOW);
    p.rect(0, 57, 256, 2, '#7a522c');
    p.rect(0, 56, 256, 1, SNOW_SHADE);
    // Cumulo di neve ai piedi dello steccato.
    for (let x = 0; x < 256; x++) {
      const h = 2 + Math.round(hash(x >> 3, 9, 44) * 3);
      p.rect(x, 64 - h, 1, h, x % 9 ? SNOW : SNOW_SHADE);
    }
  });
}
