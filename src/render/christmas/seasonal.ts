import type * as THREE from 'three';
import { onSeasonChange, type Season } from '../../config/season';

/**
 * Mostra `obj` solo durante la stagione indicata. Si aggiorna da solo quando
 * il tema cambia (anche dal menu, a partita già costruita).
 */
export function showInSeason(obj: THREE.Object3D, season: Season): void {
  onSeasonChange((s) => {
    obj.visible = s === season;
  });
}
