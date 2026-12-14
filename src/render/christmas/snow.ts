import * as THREE from 'three';
import { hash } from '../generative/canvasTexture';
import { showInSeason } from './seasonal';

export interface SnowBox {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  /** Altezza da cui cadono i fiocchi (si fermano a terra, y = 0). */
  top: number;
}

/** Velocità di caduta (unità/s) e ondeggiamento dei fiocchi. */
const FALL = 0.9;
const SWAY = 0.35;

/**
 * Nevicata leggera: punti bianchi che scendono ondeggiando e ricominciano
 * dall'alto. Visibile solo a Natale; `count` basso basta a dare l'idea.
 */
export class Snowfall {
  readonly points: THREE.Points;
  private readonly base: Float32Array;
  private readonly speed: Float32Array;
  private last: number | null = null;
  private elapsed = 0;

  constructor(
    private readonly box: SnowBox,
    count = 160,
  ) {
    const pos = new Float32Array(count * 3);
    this.base = new Float32Array(count * 3);
    this.speed = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      this.base[i * 3] = box.minX + hash(i, 1, 71) * (box.maxX - box.minX);
      this.base[i * 3 + 1] = hash(i, 2, 71) * box.top;
      this.base[i * 3 + 2] = box.minZ + hash(i, 3, 71) * (box.maxZ - box.minZ);
      this.speed[i] = 0.7 + hash(i, 4, 71) * 0.6;
    }
    pos.set(this.base);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.points = new THREE.Points(
      geo,
      new THREE.PointsMaterial({ color: '#ffffff', size: 0.14, sizeAttenuation: true }),
    );
    this.points.frustumCulled = false;
    showInSeason(this.points, 'natale');
  }

  update(now: number): void {
    const dt = this.last === null ? 0 : Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    if (!this.points.visible) return;
    this.elapsed += dt;
    const t = this.elapsed;
    const { top } = this.box;
    const attr = this.points.geometry.getAttribute('position') as THREE.BufferAttribute;
    const pos = attr.array as Float32Array;
    for (let i = 0; i < this.speed.length; i++) {
      const s = this.speed[i];
      const y = this.base[i * 3 + 1] - t * FALL * s;
      pos[i * 3] = this.base[i * 3] + Math.sin(t * s * 1.3 + i) * SWAY;
      pos[i * 3 + 1] = ((y % top) + top) % top;
      pos[i * 3 + 2] = this.base[i * 3 + 2] + Math.cos(t * s + i * 0.7) * SWAY * 0.5;
    }
    attr.needsUpdate = true;
  }
}
