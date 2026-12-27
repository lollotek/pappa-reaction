import { CpuPlayer } from '../ai/CpuPlayer';
import type { AudioOut } from '../audio/AudioEngine';
import { GameAudio } from '../audio/GameAudio';
import { musicTempo } from '../audio/notes';
import type { PlayerSlot } from '../config/controls';
import type { Controller, KeyPair } from '../config/settings';
import { tuning, type Difficulty } from '../config/tuning';
import { createMatchConfig } from '../core/matchConfig';
import { MatchMachine, type RoundEvent } from '../core/MatchMachine';
import type { FrameInput } from '../input/InputSource';
import { Rng } from '../core/Rng';
import { Hud } from '../render/Hud';
import type { PixelRenderer } from '../render/PixelRenderer';
import type { GuestPlay, NetPlay } from '../net/NetPlay';
import type { MatchScene } from '../scenes/MatchScene';
import { GameClock } from './GameClock';
import type { AudioStatus, GameSession } from './GameDef';
import { MatchDriver } from './MatchDriver';

export interface SessionOptions {
  players: readonly Controller[];
  difficulty: Difficulty;
  roundCount: number;
  keys: readonly KeyPair[];
  trickyReferee: boolean;
  /** Lampi, scosse e zoom (accessibilità: si possono spegnere). */
  screenEffects: boolean;
  seed?: number;
  /** Demo dietro al menu: niente HUD. */
  showHud: boolean;
  touch?: boolean;
  /** Partita in rete (vedi `SessionRequest`). */
  net?: NetPlay;
}

/** In rete: attesa in più a fine finestra per chi vede o risponde con ritardo. */
const NET_LATE_MS = 300;

export interface PappaSessionDeps {
  container: HTMLElement;
  slots: readonly PlayerSlot[];
  scene: MatchScene;
  pixel: PixelRenderer;
  audio: AudioOut;
}

/**
 * Una partita di Pappa Reaction: MatchMachine + CPU + HUD + regia sonora, con
 * orologio che si può mettere in pausa. La scena 3D è condivisa tra le sessioni.
 */
export class MatchSession implements GameSession {
  readonly clock = new GameClock();
  machine!: MatchMachine;
  seed = 0;
  private driver!: MatchDriver;
  private readonly hud: Hud | null;
  private readonly gameAudio: GameAudio;
  /** Ospite in rete: in quale round e quando il coperchio aperto è comparso qui. */
  private realNow = 0;
  private lidShown: { round: number; at: number } | null = null;

  constructor(
    private readonly deps: PappaSessionDeps,
    readonly options: SessionOptions,
    realNow: number,
  ) {
    this.hud = options.showHud
      ? new Hud(
          deps.container,
          deps.slots,
          options.players.map((c) => (c === 'cpu' ? `CPU ${options.difficulty}` : null)),
          options.keys,
          options.touch === true,
          options.net,
        )
      : null;
    if (this.hud) this.hud.effects = options.screenEffects;
    this.gameAudio = new GameAudio(deps.audio, { hiccupOnFakeLid: options.trickyReferee });
    this.restart(realNow, options.seed);
  }

  /** Nuova partita con gli stessi giocatori (rivincita). */
  restart(realNow: number, seed?: number): void {
    this.seed = (seed ?? Math.random() * 2 ** 32) >>> 0;
    const now = this.clock.now(realNow);
    const config = createMatchConfig(this.deps.slots.length, this.options.roundCount);
    const net = this.options.net;
    if (net) config.lateMs = NET_LATE_MS;
    this.machine = new MatchMachine(config, new Rng(this.seed), now);
    this.lidShown = null;
    // In rete gli eventi li racconta chi ospita, dall'inizio.
    if (net?.role === 'guest') this.machine.drainEvents();
    // Ogni CPU ha il suo Rng derivato dal seed: la stessa partita si può rigiocare.
    // In rete ogni altra persona ha una CPU di riserva, che gioca solo quando lei manca.
    const spare = (p: number) => net?.role === 'host' && p !== net.me;
    const cpus = this.options.players.flatMap((c, p) =>
      c === 'cpu' || spare(p)
        ? [
            new CpuPlayer(
              p,
              tuning.cpu[this.options.difficulty],
              new Rng(this.seed + 7919 * (p + 1)),
            ),
          ]
        : [],
    );
    this.driver = new MatchDriver(
      this.machine,
      cpus,
      (p) =>
        this.options.players[p] === 'cpu' ||
        (net?.role === 'host' && net.cpuPlays(p, this.realNow)),
    );
    this.deps.audio.stopMusic();
    this.deps.scene.reset(net ? this.seed : undefined);
    // Freccina sopra i gatti umani (non nella demo del titolo, che non ha HUD).
    this.deps.scene.setMarkers(
      this.options.players.map(
        (c, p) => this.options.showHud && (net ? p === net.me : c === 'human'),
      ),
    );
    this.deps.scene.effects = this.options.screenEffects;
    this.hud?.reset();
  }

  get finished(): boolean {
    return this.machine.phase === 'final';
  }

  get players() {
    return this.options.players;
  }

  /** Pulsanti touch spenti da storditi e in panchina. */
  controlsEnabled(player: number, realNow: number): boolean {
    const st = this.machine.players[player];
    return st.active && this.now(realNow) >= st.stunnedUntil;
  }

  /** Tempo di gioco (si ferma in pausa). */
  now(realNow: number): number {
    const net = this.options.net;
    return net?.role === 'guest' ? net.sync.gameNow(realNow) : this.clock.now(realNow);
  }

  get paused(): boolean {
    return this.clock.paused;
  }

  pause(realNow: number): void {
    this.clock.pause(realNow);
  }

  resume(realNow: number): void {
    this.clock.resume(realNow);
  }

  /** Un frame: input → logica → animazioni → rendering. */
  frame(realNow: number, input: FrameInput): void {
    const net = this.options.net;
    if (net?.role === 'guest') return this.guestFrame(net, realNow, input);
    const inputs = input.presses;
    this.realNow = realNow;
    const { scene } = this.deps;
    const now = this.clock.now(realNow);

    if (!this.clock.paused) {
      // Timestamp dei tasti convertiti nel tempo di gioco (le pause non contano).
      const timed = inputs.map((i) => ({ ...i, t: this.clock.toGame(i.t) }));
      if (net) timed.push(...net.sync.drain(now));
      const events = this.driver.step(now, timed);
      net?.sync.addEvents(events);
      this.show(events);
    }
    this.draw(now);

    // Il primo frame che mostra il coperchio aperto è il t0 delle reazioni.
    if (!this.clock.paused) this.driver.afterRender(now, scene.lidIsOpen);
    net?.sync.sendState(this.machine, { now: realNow, game: now, paused: this.clock.paused }, []);
  }

  /**
   * Ospite in rete: stato di chi ospita, più i propri scatti senza aspettare.
   * La reazione si misura da quando il coperchio si è aperto su questo schermo.
   */
  private guestFrame(net: GuestPlay, realNow: number, input: FrameInput): void {
    const m = this.machine;
    const shown = this.lidShown?.round === m.round ? this.lidShown.at : null;
    net.send(realNow, input.presses, undefined, shown);
    const now = net.sync.gameNow(realNow);
    if (net.sync.restore(m)) {
      if (net.takeLate()) {
        this.hud?.catchUp(m);
        this.show([{ type: 'phase', phase: m.phase, round: m.round, t: m.phaseStart }]);
      }
      for (const p of net.sync.unconfirmed) m.input(net.me, p.action, Math.min(now, p.t), p.shown);
      m.advanceTo(now);
      const own = (e: RoundEvent) =>
        'player' in e && e.player === net.me ? `${e.type}:${e.t}` : null;
      this.show(net.merge(m.drainEvents(), own));
    }
    this.draw(now);
    if (this.deps.scene.lidIsOpen && m.phase === 'dash' && this.lidShown?.round !== m.round)
      this.lidShown = { round: m.round, at: realNow };
  }

  private show(events: readonly RoundEvent[]): void {
    for (const e of events) {
      this.deps.scene.onEvent(e);
      this.hud?.onEvent(e, this.machine);
      this.gameAudio.onEvent(e, this.machine);
    }
  }

  private draw(now: number): void {
    const { scene, pixel } = this.deps;
    scene.update(now, this.machine);
    pixel.render(scene.scene, scene.camera);
    this.hud?.update(now, this.machine, scene, pixel.layout);
  }

  /** Audio sbloccato a giro già iniziato: la musica parte subito. */
  resumeMusicIfNeeded(audio: AudioOut & { musicPlaying: boolean; ready: boolean }): void {
    if (audio.ready && this.machine.phase === 'circling' && !audio.musicPlaying) {
      audio.startMusic(musicTempo(this.machine.round, this.machine.suddenDeath));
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
