import type { AudioOut } from '../../audio/AudioEngine';
import type { Controller } from '../../config/settings';
import { Rng } from '../../core/Rng';
import { GameClock } from '../../game/GameClock';
import type { AudioStatus, GameSession, SessionDeps, SessionRequest } from '../../game/GameDef';
import type { FrameInput } from '../../input/InputSource';
import type { GuestPlay } from '../../net/NetPlay';
import type { Held } from '../../net/protocol';
import { ScacciaCpu } from './ai/ScacciaCpu';
import {
  IDLE_CONTROL,
  ScacciaMatch,
  assignSides,
  paddleRange,
  type PaddleControl,
  type ScacciaEvent,
  type Side,
  type SmashPress,
} from './core/ScacciaMatch';
import type { ScacciaScene } from './render/ScacciaScene';
import { ScacciaHud } from './ScacciaHud';
import { scacciaTuning } from './tuning';
import { ScacciaView, scacciaPoses } from './view';

/** Musica: andatura normale, ultimi 30 secondi a tempo, spareggio. */
const TEMPO = 126;
const TEMPO_HURRY = 150;
const TEMPO_SUDDEN = 168;
const HURRY_MS = 30_000;

/**
 * Una partita di Scaccia la palla: ScacciaMatch + CPU + HUD + audio, con
 * orologio che si può mettere in pausa. La scena 3D è condivisa.
 */
export class ScacciaSession implements GameSession {
  readonly clock = new GameClock();
  match!: ScacciaMatch;
  seed = 0;
  readonly sides: Side[];
  /** In rete il proprio gatto sta in basso su ogni schermo. */
  private readonly view: ScacciaView;
  private cpus: ScacciaCpu[] = [];
  private readonly hud: ScacciaHud | null;
  private tempo = 0;

  constructor(
    private readonly deps: SessionDeps,
    private readonly scene: ScacciaScene,
    private readonly request: SessionRequest,
    realNow: number,
  ) {
    const net = request.net;
    // In rete i lati devono essere gli stessi per tutti, qualunque sia il dispositivo.
    this.sides = assignSides(request.players, !net && request.touch === true);
    this.view = new ScacciaView(net ? this.sides[net.me] : 0);
    this.hud = request.showHud
      ? new ScacciaHud(
          deps.container,
          deps.slots,
          this.sides.map((s) => this.view.side(s)),
          request.players.map((c) => (c === 'cpu' ? `CPU ${request.difficulty}` : null)),
          request.settings.keys,
          request.touch === true,
          net,
        )
      : null;
    this.restart(realNow, request.seed);
  }

  get players(): readonly Controller[] {
    return this.request.players;
  }

  get finished(): boolean {
    return this.match.phase === 'final';
  }

  get paused(): boolean {
    return this.clock.paused;
  }

  restart(realNow: number, seed?: number): void {
    this.seed = (seed ?? Math.random() * 2 ** 32) >>> 0;
    const now = this.clock.now(realNow);
    const demo = !this.request.showHud;
    const s = this.request.settings;
    this.match = new ScacciaMatch(
      {
        playerCount: this.deps.slots.length,
        sides: this.sides,
        target: demo ? 5 : s.targetScore,
        timeLimitMs: !demo && s.timeLimit ? scacciaTuning.match.timeLimit * 1000 : null,
        predicted: this.request.net?.role === 'guest',
      },
      new Rng(this.seed),
      now,
    );
    const profile = scacciaTuning.cpu[this.request.difficulty];
    // In rete ogni altra persona ha una CPU di riserva, che gioca solo quando lei manca.
    const spare = (p: number) => this.request.net?.role === 'host' && p !== this.request.net.me;
    this.cpus = this.request.players.flatMap((c, p) =>
      c === 'cpu' || spare(p)
        ? [new ScacciaCpu(p, profile, new Rng(this.seed + 7919 * (p + 1)))]
        : [],
    );
    this.deps.audio.stopMusic();
    this.tempo = 0;
    this.scene.effects = this.request.screenEffects;
    const net = this.request.net;
    this.scene.setSides(
      this.sides.map((s) => this.view.side(s)),
      this.request.players.map((c, p) => !demo && (net ? p === net.me : c === 'human')),
    );
    this.hud?.reset();
    const events = this.match.drainEvents();
    // In rete gli eventi li racconta chi ospita, dall'inizio.
    if (net?.role !== 'guest') this.handle(events);
  }

  pause(realNow: number): void {
    this.clock.pause(realNow);
  }

  resume(realNow: number): void {
    this.clock.resume(realNow);
  }

  controlsEnabled(): boolean {
    return this.match.phase !== 'final';
  }

  frame(realNow: number, input: FrameInput): void {
    const net = this.request.net;
    if (net?.role === 'guest') return this.guestFrame(net, realNow, input);
    const now = this.clock.now(realNow);
    const m = this.match;
    let held: Held[] = [];

    if (!this.clock.paused) {
      // Smash dei gatti umani (lo scatto dei tasti), nel tempo di gioco.
      const smashes: SmashPress[] = input.presses
        .filter((i) => i.action === 'dash' && this.request.players[i.player] === 'human')
        .map((i) => ({ player: i.player, t: this.clock.toGame(i.t) }));
      const cpuControls = new Map<number, PaddleControl>();
      for (const cpu of this.cpus) {
        if (this.request.players[cpu.player] !== 'cpu' && !net?.cpuPlays(cpu.player, realNow))
          continue;
        cpuControls.set(cpu.player, cpu.control(m.time, m));
        smashes.push(...cpu.drainSmashes());
      }
      if (net) smashes.push(...net.sync.drain(now).filter((i) => i.action === 'dash'));
      const controls = (p: number): PaddleControl =>
        cpuControls.get(p) ??
        (net && p !== net.me
          ? this.fromHeld(net.sync.held(p, realNow))
          : this.humanControl(p, input));
      if (net) held = m.paddles.map((_, p) => this.toHeld(controls(p)));
      m.advanceTo(now, controls, smashes);
      this.handle(m.drainEvents());
      this.updateTempo(now);
    }

    net?.sync.sendState(m, { now: realNow, game: now, paused: this.clock.paused }, held);
    this.draw(now, this.view.match(m, null));
  }

  /** Ospite in rete: movimento previsto, tutto il resto da chi ospita. */
  private guestFrame(net: GuestPlay, realNow: number, input: FrameInput): void {
    const m = this.match;
    net.send(
      realNow,
      input.presses.filter((i) => i.action === 'dash'),
      this.toHeld(this.humanControl(net.me, input)),
    );
    const now = net.predict(
      m,
      realNow,
      (t, smashes) => m.advanceTo(t, (p) => this.fromHeld(net.sync.heldAt(p, m.time)), smashes),
      () => scacciaPoses(m),
    );
    m.drainEvents(); // previsti: contano quelli di chi ospita
    if (net.takeLate()) {
      this.hud?.catchUp(m);
      this.show([{ type: 'phase', phase: m.phase, t: m.phaseStart }]);
    }
    this.show(net.sync.drainEvents() as ScacciaEvent[]);
    this.updateTempo(now);
    this.draw(now, this.view.match(m, net.corrections));
  }

  private draw(now: number, m: ScacciaMatch): void {
    const { pixel } = this.deps;
    this.scene.update(now, m);
    pixel.render(this.scene.scene, this.scene.camera);
    this.hud?.update(now, m, this.scene, pixel.layout);
  }

  /** Comandi da spedire: il punto voluto viaggia come posizione sulla striscia (0..1). */
  private toHeld(c: PaddleControl): Held {
    const range = paddleRange(this.match.t);
    return { x: c.axis, y: 0, strip: c.target === null ? null : (c.target / range + 1) / 2 };
  }

  private fromHeld(h: Held): PaddleControl {
    const range = paddleRange(this.match.t);
    return { axis: h.x, target: h.strip === null ? null : (h.strip * 2 - 1) * range };
  }

  /**
   * Comandi di un umano. In basso e in alto: sinistra/destra. Ai lati il
   * cuscino va su e giù: "sinistra" sale, "destra" scende (anche ↑/↓ e la
   * levetta in verticale). La striscia touch dà direttamente la posizione.
   */
  private humanControl(p: number, input: FrameInput): PaddleControl {
    const side = this.view.side(this.sides[p]);
    // Il verso a schermo e quello nella partita possono essere opposti.
    const sign = this.view.sign(this.sides[p]);
    const strip = input.strips[p];
    if (strip !== null && strip !== undefined) {
      const range = paddleRange(this.match.t);
      return { axis: 0, target: (strip * 2 - 1) * range * sign };
    }
    const a = input.axes[p];
    if (!a) return IDLE_CONTROL;
    const vertical = side === 1 || side === 3;
    const axis = vertical ? Math.max(-1, Math.min(1, a.y + a.x)) : a.x;
    return { axis: axis * sign, target: null };
  }

  private handle(events: readonly ScacciaEvent[]): void {
    const net = this.request.net;
    if (net?.role === 'host') net.sync.addEvents(events);
    this.show(events);
  }

  private show(events: readonly ScacciaEvent[]): void {
    if (events.length === 0) return;
    const seen = this.view.match(this.match, null);
    for (const e of events) {
      this.scene.onEvent(this.view.event(e), seen);
      this.hud?.onEvent(e, this.match);
      this.sound(e);
    }
  }

  /** Regia sonora. */
  private sound(e: ScacciaEvent): void {
    const out = this.deps.audio;
    const kindOf = (id: number) => this.match.balls.find((b) => b.id === id)?.kind;
    switch (e.type) {
      case 'phase':
        if (e.phase === 'intro') {
          out.stopMusic();
          out.sfx('roundStart');
        } else if (e.phase === 'play') {
          out.sfx('go');
          this.setTempo(TEMPO);
        } else if (e.phase === 'final') {
          out.stopMusic();
          this.tempo = 0;
          out.sfx('fanfare');
          if (this.match.winner !== null) out.meow(this.match.winner, 'happy');
        }
        break;
      case 'spawn':
        out.sfx('spawn');
        break;
      case 'swing':
        out.sfx('swing', e.player);
        break;
      case 'hit':
        out.sfx(e.smash ? 'smash' : 'hit', e.player);
        if (kindOf(e.ball) === 'sonaglio') out.sfx('jingle');
        break;
      case 'wall':
        out.sfx('wall');
        if (kindOf(e.ball) === 'sonaglio') out.sfx('jingle');
        break;
      case 'goal':
        out.sfx('goal');
        out.meow(e.conceder, e.scorer === null ? 'sad' : 'annoyed');
        if (e.scorer !== null) out.meow(e.scorer, 'happy');
        break;
      case 'suddenDeath':
        out.sfx('roundStartFinal');
        this.setTempo(TEMPO_SUDDEN);
        break;
      case 'launch':
        break;
    }
  }

  /** Ultimi 30 secondi della partita a tempo: musica più veloce. */
  private updateTempo(now: number): void {
    const left = this.match.timeLeft(now);
    if (
      this.match.phase === 'play' &&
      !this.match.suddenDeath &&
      left !== null &&
      left < HURRY_MS
    ) {
      this.setTempo(TEMPO_HURRY);
    }
  }

  private setTempo(bpm: number): void {
    if (this.tempo === bpm) return;
    this.tempo = bpm;
    this.deps.audio.startMusic(bpm);
  }

  resumeMusicIfNeeded(audio: AudioOut & { musicPlaying: boolean; ready: boolean }): void {
    if (audio.ready && this.match.phase === 'play' && !audio.musicPlaying && this.tempo > 0) {
      audio.startMusic(this.tempo);
    }
  }

  setAudioStatus(status: AudioStatus): void {
    this.hud?.setAudioStatus(status);
  }

  dispose(): void {
    this.deps.audio.stopMusic();
    this.hud?.dispose();
  }
}
