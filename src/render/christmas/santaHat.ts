import * as THREE from 'three';

const RED = '#d8323c';
const RED_DARK = '#a8222c';
const WHITE = '#f4f0e8';

const mat = (color: string) => new THREE.MeshLambertMaterial({ color, flatShading: true });

/**
 * Cappello di Babbo Natale low poly, per la testa di `CatModel`
 * (origine sulla calotta, punta piegata all'indietro e di lato).
 */
export function santaHat(): THREE.Group {
  const hat = new THREE.Group();

  // Risvolto bianco: anello schiacciato sulla calotta.
  const brim = new THREE.Mesh(new THREE.TorusGeometry(0.12, 0.05, 5, 10), mat(WHITE));
  brim.rotation.x = Math.PI / 2;
  brim.scale.set(1.1, 1, 1.6);
  hat.add(brim);

  // Corpo: tronco di cono che sale, poi la punta che ricade.
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.13, 0.2, 7), mat(RED));
  body.position.y = 0.1;
  hat.add(body);

  const tipPivot = new THREE.Group();
  tipPivot.position.y = 0.19;
  tipPivot.rotation.set(-1.0, 0, 0.5);
  hat.add(tipPivot);
  const tip = new THREE.Mesh(new THREE.ConeGeometry(0.075, 0.2, 7), mat(RED_DARK));
  tip.position.y = 0.09;
  tipPivot.add(tip);

  const pompom = new THREE.Mesh(new THREE.IcosahedronGeometry(0.055, 0), mat(WHITE));
  pompom.position.y = 0.2;
  tipPivot.add(pompom);

  return hat;
}
