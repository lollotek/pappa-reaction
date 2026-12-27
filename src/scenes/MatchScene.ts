import * as THREE from 'three';
import type { PlayerSlot } from '../config/controls';
import type { MatchMachine, RoundEvent } from '../core/MatchMachine';
import { currentSeason, isChristmas, onSeasonChange } from '../config/season';
import { Arena, WATER_Y, mapsForSeason, type ArenaMap } from '../render/Arena';
import { CatModel, type CatPose } from '../render/CatModel';
import { DUST_DIRT, DUST_RUG, Fx } from '../render/Fx';
import { playerArrow, SPRITE_PX_PER_UNIT } from '../render/generative/sprites';

const TRACK_RADIUS = 3.4;
/** Raggio a cui il gatto si ferma davanti alla ciotola (muso sul bordo). */
const BOWL_RADIUS = 2.25;
/** Scala dei gatti rispetto al modello base. */
const CAT_SCALE = 1.2;
/** Dove siedono i gatti che saltano il turno (fuori dal tappeto). */
const BENCH_RADIUS = 5.6;
/** Velocità angolare sulla pista (rad/ms). */
const RUN_SPEED = 0.0008;
const DASH_MS = 220;
/** La finta ricalca lo scatto vero per questi ms, poi torna indietro. */
const FAKE_FORWARD_MS = 150;
const FAKE_BACK_MS = 220;
const BONK_IN_MS = 180;
const BONK_OUT_MS = 350;
/** Quanto mangia il vincitore prima di festeggiare. */
const EAT_MS = 1000;
/** Freccina sopra i gatti umani: altezza del centro, scala, oscillazione. */
const ARROW_Y = 1.95;
const ARROW_SCALE = 1;
const ARROW_BOB = 0.07;
/** Balcone: quanto affonda il gatto che nuota in pista e quanto vicino alla ciotola. */
const SWIM_SINK = 0.34;
const WADE_SINK = 0.12;
const SWIM_BOB = 0.035;
/** Sfondo oltre la parete: interno scuro per il salotto, cielo all'aperto. */
const SKY: Record<ArenaMap, string> = {
  salotto: '#2b2236',
  balcone: '#8cc6ea',
  giardino: '#8cc6ea',
};
/** Cielo d'inverno, grigio-azzurro. */
const WINTER_SKY = '#b4c3d4';
/** Balcone: il terzo classificato non deve finire sul bordo gonfiabile. */
const POOL_FINAL_SPOTS: [number, number][] = [
  [-2.6, 2.4],
  [2.6, 2.4],
  [-3.4, 0.4],
];

const flat = (color: string) => new THREE.MeshLambertMaterial({ color, flatShading: true });
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const easeOut = (x: number) => 1 - (1 - x) * (1 - x);
const dashRadius = (ms: number) =>
  THREE.MathUtils.lerp(TRACK_RADIUS, BOWL_RADIUS, easeOut(clamp01(ms / DASH_MS)));

/** Rotazione Y per guardare lungo la pista (senso di marcia) o verso il centro. */
const faceRunning = (a: number) => -a;
const faceCenter = (a: number) => -a - Math.PI / 2;

interface RunnerVisual {
  cat: CatModel;
  ring: THREE.Mesh;
  stars: THREE.Group;
  stink: THREE.Group;
  /** Freccina che indica il gatto di un giocatore umano. */
  arrow: THREE.Sprite;
  /** Cerchio di increspature attorno al gatto che nuota (solo balcone). */
  wake: THREE.Mesh;
  dashAt: number | null;
  fakeAt: number | null;
  falseStartAt: number | null;
  stunnedUntil: number;
  /** Ha preso la cacchetta (nuvoletta fino alla fine del turno saltato). */
  stinky: boolean;
  poopAt: number | null;
}

/**
 * Scena della partita: legge lo stato della MatchMachine
 * e ne mostra l'esito. Non decide nulla del gioco.
 */
export class MatchScene {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(32, 16 / 9, 0.1, 100);
  /** Arena della partita in corso; cambia a ogni nuova partita. */
  arena: Arena;
  /** Arene già costruite, riusate quando la mappa torna. */
  private readonly arenas = new Map<ArenaMap, Arena>();
  /** Mappa forzata (`?mappa=`); altrimenti una a caso a ogni partita. */
  private readonly forcedMap: ArenaMap | undefined;
  private readonly fx = new Fx();

  private readonly runners: RunnerVisual[] = [];
  private angle = 0;
  private lastNow: number | null = null;
  private fittedAspect = 0;
  /** Posizione e punto di mira "a riposo" della camera (senza scosse né zoom). */
  private readonly camBase = new THREE.Vector3();
  private readonly camTarget = new THREE.Vector3(0, 0, -0.4);
  /** Scosse programmate: istante, intensità, durata (ms). */
  private shakes: { at: number; power: number; ms: number }[] = [];
  /** Lampi e scosse attivi (si possono spegnere dalle Opzioni). */
  effects = true;
  private lidOpenedAt: number | null = null;
  private lidClosingAt: number | null = null;
  private fakeLid: { at: number; durationMs: number } | null = null;

  /** `map` assente: mappa scelta a caso a ogni nuova partita. */
  constructor(slots: readonly PlayerSlot[], map?: ArenaMap) {
    this.forcedMap = map;
    this.arena = this.arenaFor(map ?? 'salotto');
    this.scene.background = new THREE.Color();
    this.scene.add(new THREE.HemisphereLight('#fff4dc', '#5a4a52', 1.5));
    const sun = new THREE.DirectionalLight('#fff0d8', 1.5);
    sun.position.set(3, 10, 7);
    this.scene.add(sun, this.fx.group);
    this.useArena(this.forcedMap ?? this.randomMap());
    onSeasonChange(() => this.paintSky());

    slots.forEach((slot) => this.runners.push(this.createRunner(slot)));
    this.fitCamera();
  }

  onEvent(e: RoundEvent): void {
    switch (e.type) {
      case 'phase':
        if (e.phase === 'intro') {
          for (const r of this.runners) {
            r.dashAt = null;
            r.fakeAt = null;
            r.falseStartAt = null;
            r.poopAt = null;
            r.stunnedUntil = 0;
          }
          this.lidOpenedAt = null;
          this.lidClosingAt = null;
          this.fakeLid = null;
        } else if (e.phase === 'dash') {
          this.lidOpenedAt = e.t;
          this.fakeLid = null;
        } else if (e.phase === 'end') {
          this.lidClosingAt = e.t;
          this.shake(e.t + 330, 0.06, 160); // il coperchio ricade sulla ciotola
        } else if (e.phase === 'final') {
          this.fx.confetti();
        }
        break;
      case 'falseStart':
        this.shake(e.t + 180, 0.14, 260); // bonk contro il coperchio
        this.runners[e.player].falseStartAt = e.t;
        this.runners[e.player].stunnedUntil = e.stunnedUntil;
        this.puff(this.runners[e.player].cat.root.position, 4);
        break;
      case 'dash':
        this.runners[e.player].dashAt = e.t;
        this.puff(this.runners[e.player].cat.root.position);
        break;
      case 'poop':
        this.runners[e.player].dashAt = e.t;
        this.runners[e.player].poopAt = e.t;
        this.runners[e.player].stinky = true;
        this.puff(this.runners[e.player].cat.root.position);
        break;
      case 'fakeDash':
        this.runners[e.player].fakeAt = e.t;
        this.puff(this.runners[e.player].cat.root.position, 3);
        break;
      case 'fakeLid':
        this.fakeLid = { at: e.t, durationMs: e.durationMs };
        break;
      case 'resolved':
        break;
    }
  }

  /** True se il coperchio aperto è visibile in questo frame. */
  get lidIsOpen(): boolean {
    return this.lidOpenedAt !== null && this.lidClosingAt === null;
  }

  /** Mostra la freccina sopra i gatti indicati (i giocatori umani) ed evidenzia il loro anello. */
  setMarkers(marked: readonly boolean[]): void {
    this.runners.forEach((r, i) => {
      const human = marked[i] ?? false;
      r.arrow.userData.marked = human;
      const mat = r.ring.material as THREE.MeshBasicMaterial;
      mat.opacity = human ? 0.9 : 0.42;
      r.ring.scale.setScalar(human ? 1.06 : 0.92);
    });
  }

  /** Nuova partita: toglie nuvolette e coriandoli rimasti. Con `seed` la mappa è la stessa per tutti. */
  reset(seed?: number): void {
    this.useArena(this.forcedMap ?? (seed === undefined ? this.randomMap() : seededMap(seed)));
    for (const r of this.runners) r.stinky = false;
    this.fx.clear();
    this.shakes = [];
  }

  update(now: number, m: MatchMachine): void {
    const dt = this.lastNow === null ? 0 : Math.min(Math.max(now - this.lastNow, 0), 100);
    this.lastNow = now;
    if (this.camera.aspect !== this.fittedAspect) this.fitCamera();

    // I gatti girano tranne mentre il coperchio è aperto (musica ferma).
    const running = m.phase === 'intro' || m.phase === 'circling' || m.phase === 'end';
    if (running) this.angle += RUN_SPEED * dt;

    this.runners.forEach((r, i) => {
      const state = m.players[i];
      // La nuvoletta resta finché il gatto non torna in gioco.
      if (r.stinky && state.active && r.dashAt === null) r.stinky = false;

      if (m.phase === 'final') this.placeFinal(r, i, now, m);
      else if (!state.active) this.placeOnBench(r, i, now);
      else this.placeOnTrack(r, i, now, m, running);

      const stunned = now < r.stunnedUntil && m.phase !== 'final';
      r.stars.visible = stunned;
      r.stars.rotation.y = now * 0.008;
      this.showStink(r, now);
      this.placeArrow(r, i, now, stunned);
      const p = r.cat.root.position;
      r.ring.position.set(p.x, this.arena.swimming ? WATER_Y + 0.03 : 0.03, p.z);
    });

    this.updateLidAndContent(now, m);
    this.arena.animate(now);
    this.arena.faceCamera(this.camera);
    this.fx.update(dt, this.camera);
    this.updateCamera(now, m);
  }

  /** Mappa a caso, diversa da quella attuale quando possibile. */
  private randomMap(): ArenaMap {
    const others = mapsForSeason(currentSeason()).filter((id) => id !== this.arena.map);
    return others[Math.floor(Math.random() * others.length)] ?? this.arena.map;
  }

  private arenaFor(map: ArenaMap): Arena {
    let arena = this.arenas.get(map);
    if (!arena) {
      arena = new Arena(map);
      this.arenas.set(map, arena);
    }
    return arena;
  }

  /** Mette in scena l'arena della mappa scelta (e il suo cielo). */
  private useArena(map: ArenaMap): void {
    this.scene.remove(this.arena.group);
    this.arena = this.arenaFor(map);
    this.scene.add(this.arena.group);
    this.paintSky();
  }

  private paintSky(): void {
    const map = this.arena.map;
    const winter = isChristmas() && map !== 'salotto';
    (this.scene.background as THREE.Color).set(winter ? WINTER_SKY : SKY[map]);
  }

  /** Polvere sul tappeto o sulla terra, spruzzi nella piscinetta. */
  private puff(at: THREE.Vector3, count?: number): void {
    if (this.arena.swimming) this.fx.splash(at, WATER_Y, count);
    else this.fx.dust(at, count, this.arena.map === 'giardino' ? DUST_DIRT : DUST_RUG);
  }

  private shake(at: number, power: number, ms: number): void {
    if (this.effects) this.shakes.push({ at, power, ms });
  }

  /**
   * Camera: posizione base + piccolo zoom sul vincitore del round + scosse.
   * Solo estetica: la logica e il cronometro non ne dipendono.
   */
  private updateCamera(now: number, m: MatchMachine): void {
    const cam = this.camera;
    const look = this.camTarget.clone();
    cam.position.copy(this.camBase);

    // Zoom sul vincitore (o sui vincitori) durante l'esito del round.
    const winners = m.lastResult?.winners ?? [];
    let zoom = 0;
    if (this.effects && winners.length > 0) {
      if (m.phase === 'resolve') zoom = easeOut(clamp01((now - m.phaseStart) / 350));
      else if (m.phase === 'end') zoom = 1 - easeOut(clamp01((now - m.phaseStart) / 400));
    }
    if (zoom > 0) {
      const focus = new THREE.Vector3();
      for (const w of winners) focus.add(this.runners[w].cat.root.position);
      focus.divideScalar(winners.length).setY(0.6);
      cam.position.lerp(focus.clone().add(new THREE.Vector3(0, 6, 6)), zoom * 0.35);
      look.lerp(focus, zoom * 0.5);
    }

    // Scosse: rumore che si smorza nel tempo.
    this.shakes = this.shakes.filter((sh) => now < sh.at + sh.ms);
    for (const sh of this.shakes) {
      if (now < sh.at) continue;
      const k = 1 - (now - sh.at) / sh.ms;
      cam.position.x += (Math.random() - 0.5) * 2 * sh.power * k;
      cam.position.y += (Math.random() - 0.5) * 2 * sh.power * k;
    }
    cam.lookAt(look);
  }

  /** Posizione mondo sopra la testa del gatto `i` (per le nuvolette HUD). */
  headPosition(i: number, out = new THREE.Vector3()): THREE.Vector3 {
    return out.copy(this.runners[i].cat.root.position).add(new THREE.Vector3(0, 2.35, 0)); // sopra la freccina
  }

  private placeOnTrack(
    r: RunnerVisual,
    i: number,
    now: number,
    m: MatchMachine,
    running: boolean,
  ): void {
    const a = this.angle + (i * Math.PI) / 2;
    const winners = m.phase === 'resolve' ? (m.lastResult?.winners ?? []) : [];
    const backK = m.phase === 'end' ? easeOut(clamp01((now - m.phaseStart) / m.config.endMs)) : 0;

    let radius = TRACK_RADIUS;
    let hop = 0;
    let facing = running ? faceRunning(a) : faceCenter(a);
    let pose: CatPose = running ? 'run' : 'idle';
    let poseU = 0;

    if (r.dashAt !== null) {
      const u = now - r.dashAt;
      radius = THREE.MathUtils.lerp(TRACK_RADIUS, dashRadius(u), 1 - backK);
      facing = faceCenter(a);
      if (m.phase === 'end') {
        pose = 'run';
        facing = faceCenter(a) + Math.PI; // torna in pista
        if (backK > 0.6) facing = faceRunning(a);
      } else if (u < DASH_MS) {
        pose = 'dash';
      } else if (r.poopAt !== null) {
        pose = 'yuck';
      } else if (winners.includes(i)) {
        const sinceResolve = now - m.phaseStart;
        pose = sinceResolve < EAT_MS ? 'eat' : 'celebrate';
        if (pose === 'celebrate') hop = Math.abs(Math.sin(sinceResolve * 0.012)) * 0.3;
      } else {
        pose = m.phase === 'resolve' ? 'sad' : 'idle';
      }
    } else if (r.falseStartAt !== null && now - r.falseStartAt < BONK_IN_MS + BONK_OUT_MS) {
      const u = now - r.falseStartAt;
      facing = faceCenter(a);
      if (u < BONK_IN_MS) {
        radius = THREE.MathUtils.lerp(TRACK_RADIUS, BOWL_RADIUS - 0.25, u / BONK_IN_MS);
        pose = 'dash';
      } else {
        const k = easeOut((u - BONK_IN_MS) / BONK_OUT_MS);
        radius = THREE.MathUtils.lerp(BOWL_RADIUS - 0.25, TRACK_RADIUS, k);
        hop = Math.sin(k * Math.PI) * 0.5;
        pose = 'bonk';
        poseU = u - BONK_IN_MS;
      }
    } else if (r.fakeAt !== null && now - r.fakeAt < FAKE_FORWARD_MS + FAKE_BACK_MS) {
      // Identica allo scatto vero per i primi 150 ms, poi rientra.
      const u = now - r.fakeAt;
      facing = faceCenter(a);
      pose = 'dash';
      const peak = dashRadius(FAKE_FORWARD_MS);
      radius =
        u < FAKE_FORWARD_MS
          ? dashRadius(u)
          : THREE.MathUtils.lerp(peak, TRACK_RADIUS, easeOut((u - FAKE_FORWARD_MS) / FAKE_BACK_MS));
    } else if (now < r.stunnedUntil) {
      pose = 'stunned';
    }

    let y = hop;
    if (this.arena.swimming) {
      // Nuota: affonda in pista e "tocca il fondo" avvicinandosi alla ciotola.
      const deep = clamp01((radius - BOWL_RADIUS) / (TRACK_RADIUS - BOWL_RADIUS));
      const bob = Math.sin(now * 0.006 + i * 1.7) * SWIM_BOB;
      y += -THREE.MathUtils.lerp(WADE_SINK, SWIM_SINK, deep) + bob * deep;
    }
    r.cat.root.position.set(Math.cos(a) * radius, y, Math.sin(a) * radius);
    r.cat.root.rotation.y = facing;
    r.cat.pose(pose, now, poseU);
    this.placeWake(r, i, now, pose === 'run' || pose === 'dash');
  }

  /** Increspature attorno al gatto che nuota; più ampie mentre si muove. */
  private placeWake(r: RunnerVisual, i: number, now: number, moving: boolean): void {
    r.wake.visible = this.arena.swimming;
    if (!r.wake.visible) return;
    const p = r.cat.root.position;
    r.wake.position.set(p.x, WATER_Y + 0.01, p.z);
    const pulse = (now * (moving ? 0.0025 : 0.0012) + i * 0.25) % 1;
    r.wake.scale.setScalar(0.8 + pulse * (moving ? 0.7 : 0.4));
    (r.wake.material as THREE.MeshBasicMaterial).opacity = 0.7 * (1 - pulse);
  }

  private placeOnBench(r: RunnerVisual, i: number, now: number): void {
    r.wake.visible = false;
    // Seduto fuori dal tappeto, davanti al proprio angolo, a guardare gli altri.
    const a = Math.PI / 4 + (i * Math.PI) / 2;
    r.cat.root.position.set(Math.cos(a) * BENCH_RADIUS, 0, Math.sin(a) * BENCH_RADIUS);
    r.cat.root.rotation.y = faceCenter(a);
    r.cat.pose(r.stinky ? 'sad' : 'sit', now);
  }

  private placeFinal(r: RunnerVisual, i: number, now: number, m: MatchMachine): void {
    const rank = m.standings?.indexOf(i) ?? 3;
    r.wake.visible = false;
    if (rank === 0) {
      // Il vincitore festeggia davanti alla ciotola, rivolto alla camera.
      r.cat.root.position.set(0, Math.abs(Math.sin(now * 0.008)) * 0.45, 3.3);
      r.cat.root.rotation.y = 0;
      r.cat.pose('celebrate', now);
      return;
    }
    // Gli altri ai lati del vincitore, rivolti verso di lui: 2° seduto, poi tristi.
    const spots: [number, number][] = this.arena.swimming
      ? POOL_FINAL_SPOTS
      : [
          [-2.6, 2.4],
          [2.6, 2.4],
          [-4.2, 0.6],
        ];
    const [x, z] = spots[Math.max(0, rank - 1)] ?? spots[2];
    r.cat.root.position.set(x, 0, z);
    r.cat.root.rotation.y = Math.atan2(0 - x, 3.3 - z);
    r.cat.pose(rank === 1 ? 'sit' : 'sad', now);
  }

  private placeArrow(r: RunnerVisual, i: number, now: number, stunned: boolean): void {
    // Da stordito le stelline occupano lo stesso spazio: la freccina si nasconde.
    r.arrow.visible = r.arrow.userData.marked === true && !stunned;
    if (!r.arrow.visible) return;
    const bob = Math.sin(now * 0.006 + i) * ARROW_BOB;
    r.arrow.position.copy(r.cat.root.position).setY(r.cat.root.position.y + ARROW_Y + bob);
  }

  private showStink(r: RunnerVisual, now: number): void {
    r.stink.visible = r.stinky;
    if (!r.stinky) return;
    r.stink.children.forEach((puff, k) => {
      const ph = now * 0.002 + k * 2.1;
      puff.position.set(
        Math.cos(ph) * 0.45,
        1.1 + ((now * 0.0006 + k * 0.33) % 1) * 0.8,
        Math.sin(ph) * 0.45,
      );
    });
  }

  private updateLidAndContent(now: number, m: MatchMachine): void {
    if (this.lidOpenedAt === null) {
      // Coperchio chiuso, eventualmente con una finta in corso: si solleva appena e ricade.
      let open = 0;
      let wobble = 0;
      if (this.fakeLid && now >= this.fakeLid.at) {
        const u = (now - this.fakeLid.at) / this.fakeLid.durationMs;
        if (u < 1) {
          open = Math.sin(u * Math.PI) * 0.12;
          wobble = Math.sin(now * 0.09) * 0.25 * (1 - u);
        }
      }
      this.arena.setLid(open, wobble);
      this.arena.setContent(null);
      return;
    }
    // Apertura istantanea (il frame di reveal deve già mostrare la pappa) + rimbalzo.
    const sinceOpen = now - this.lidOpenedAt;
    const wobble = Math.exp(-sinceOpen / 150) * Math.sin(sinceOpen / 30);
    let open = 1;
    if (this.lidClosingAt !== null) {
      open = 1 - easeOut(clamp01((now - this.lidClosingAt) / 400));
    }
    this.arena.setLid(open, this.lidClosingAt === null ? wobble : 0);

    // Chi vince "mangia" la pappa durante il resolve.
    let scale = 1;
    const eating =
      (m.phase === 'resolve' || m.phase === 'end') && (m.lastResult?.winners.length ?? 0) > 0;
    if (eating) {
      const resolveStart = m.phase === 'resolve' ? m.phaseStart : -Infinity;
      scale = 1 - clamp01((now - resolveStart - 200) / EAT_MS);
    }
    if (m.phase === 'end' || m.phase === 'final') scale = Math.min(scale, open);
    this.arena.setContent(m.content.id, scale, now);
  }

  private createRunner(slot: PlayerSlot): RunnerVisual {
    const cat = new CatModel({
      breed: slot.breed,
      variant: slot.variant,
      collar: slot.badgeColor,
    });

    // Stelline dello stordimento.
    const stars = new THREE.Group();
    for (let k = 0; k < 3; k++) {
      const star = new THREE.Mesh(new THREE.OctahedronGeometry(0.1, 0), flat('#ffe066'));
      const a = (k / 3) * Math.PI * 2;
      star.position.set(Math.cos(a) * 0.4, 0, Math.sin(a) * 0.4);
      stars.add(star);
    }
    stars.position.y = 1.5;
    stars.visible = false;

    // Nuvoletta puzzolente (cacchetta).
    const stink = new THREE.Group();
    for (let k = 0; k < 3; k++) {
      stink.add(new THREE.Mesh(new THREE.IcosahedronGeometry(0.16, 0), flat('#8fae4a')));
    }
    stink.visible = false;

    // Freccina pixel nel colore del giocatore; sempre davanti a tutto.
    const sprite = playerArrow(slot.badgeColor);
    const arrow = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: sprite.texture, alphaTest: 0.5, depthTest: false }),
    );
    arrow.scale.set(
      (sprite.width / SPRITE_PX_PER_UNIT) * ARROW_SCALE,
      (sprite.height / SPRITE_PX_PER_UNIT) * ARROW_SCALE,
      1,
    );
    arrow.renderOrder = 10;
    arrow.visible = false;
    arrow.userData.marked = false;

    // Increspature sull'acqua (balcone).
    const wake = new THREE.Mesh(
      new THREE.RingGeometry(0.55, 0.68, 16),
      new THREE.MeshBasicMaterial({ color: '#e9f8fd', transparent: true, depthWrite: false }),
    );
    wake.rotation.x = -Math.PI / 2;
    wake.renderOrder = 2;
    wake.visible = false;

    // Anello a terra nel colore del giocatore (più marcato per gli umani).
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.56, 0.72, 18),
      new THREE.MeshBasicMaterial({
        color: slot.badgeColor,
        transparent: true,
        opacity: 0.42,
        depthWrite: false,
      }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.renderOrder = 2;

    cat.root.scale.setScalar(CAT_SCALE);
    cat.root.add(stars, stink);
    this.scene.add(cat.root, ring, arrow, wake);
    return {
      cat,
      ring,
      stars,
      stink,
      arrow,
      wake,
      dashAt: null,
      fakeAt: null,
      falseStartAt: null,
      stunnedUntil: 0,
      stinky: false,
      poopAt: null,
    };
  }

  /** Camera fissa inclinata ~55°; si allontana su schermi più stretti del 16:9. */
  private fitCamera(): void {
    const tilt = THREE.MathUtils.degToRad(55);
    const dist = 16 * Math.max(1, 16 / 9 / this.camera.aspect);
    this.camBase.set(0, Math.sin(tilt) * dist, Math.cos(tilt) * dist);
    this.camera.position.copy(this.camBase);
    // Puntata un po' indietro per includere la parete del salotto.
    this.camera.lookAt(this.camTarget);
    this.fittedAspect = this.camera.aspect;
  }
}

/** Mappa ricavata dal seed: in rete tutti i dispositivi scelgono la stessa. */
function seededMap(seed: number): ArenaMap {
  const maps = mapsForSeason(currentSeason());
  return maps[seed % maps.length];
}
