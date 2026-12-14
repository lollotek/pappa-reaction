import type * as THREE from 'three';
import { onSeasonChange, type Season } from '../../config/season';

/**
 * Mostra `obj` solo durante la stagione indicata (null = fuori stagione, la
 * versione di tutti i giorni). Si aggiorna da solo quando il tema cambia
 * (anche dal menu, a partita già costruita).
 */
export function showInSeason(obj: THREE.Object3D, season: Season | null): void {
  onSeasonChange((s) => {
    obj.visible = s === season;
  });
}

/**
 * Texture che cambia con la stagione. Quella natalizia si disegna solo la
 * prima volta che serve.
 */
export function seasonalMap(
  material: THREE.MeshLambertMaterial | THREE.MeshBasicMaterial,
  normal: THREE.Texture,
  christmas: () => THREE.Texture,
): void {
  let xmas: THREE.Texture | null = null;
  onSeasonChange((s) => {
    const map = s === 'natale' ? (xmas ??= christmas()) : normal;
    if (material.map === map) return;
    material.map = map;
    material.needsUpdate = true;
  });
}
