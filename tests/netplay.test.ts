import { describe, expect, it } from 'vitest';
import type { AudioOut } from '../src/audio/AudioEngine';
import { playerSlots } from '../src/config/controls';
import { defaultSettings } from '../src/config/settings';
import { MatchMachine, type RoundEvent } from '../src/core/MatchMachine';
import { createMatchConfig } from '../src/core/matchConfig';
import { Rng } from '../src/core/Rng';
import type { SessionDeps, SessionRequest } from '../src/game/GameDef';
import { MatchSession } from '../src/game/MatchSession';
import type { GraffioEvent } from '../src/games/graffio/core/GraffioMatch';
import { GraffioSession } from '../src/games/graffio/GraffioSession';
import type { GraffioScene } from '../src/games/graffio/render/GraffioScene';
import type { FrameInput } from '../src/input/InputSource';
import type { NetBridge } from '../src/net/bridge';
import { GuestPlay, HostPlay, type NetPlay } from '../src/net/NetPlay';
import { readSetup, type NetSetup } from '../src/net/setup';
import type { MatchScene } from '../src/scenes/MatchScene';
import { FakeLink, type Conditions } from './fakeNetwork';

const GOOD: Conditions = { delay: 2, jitter: 4, loss: 0, duplicate: 0 };
const BAD: Conditions = { delay: 10, jitter: 40, loss: 0.05, duplicate: 0.02 };
const SLOW: Conditions = { delay: 80, jitter: 20, loss: 0.1, duplicate: 0 };
const FRAME = 1000 / 60;

/** Scena senza grafica: ricorda gli eventi e se il coperchio si vede aperto. */
class FakeScene<E extends { type: string }> {
  readonly events: E[] = [];
  lidIsOpen = false;
  effects = true;
  reset() {}
  setMarkers() {}
  setHumans() {}
  update() {}
  onEvent(e: E) {
    this.events.push(e);
    const phase = (e as { phase?: string }).phase;
    if (e.type === 'phase') this.lidIsOpen = phase === 'dash' || phase === 'resolve';
  }
}

const silent = new Proxy({}, { get: () => () => {} }) as unknown as AudioOut;

interface Device<S, E extends { type: string }> {
  player: number;
  /** Differenza tra il suo orologio e quello di chi ospita. */
  skew: number;
  scene: FakeScene<E>;
  session: S;
  net: NetPlay;
}

type Session = { frame(now: number, input: FrameInput): void; finished: boolean };

/** Partita intera con un dispositivo per giocatore, orologi diversi e rete finta. */
function play<S extends Session, E extends { type: string }>(
  c: Conditions,
  humans: number,
  seed: number,
  create: (deps: SessionDeps, scene: FakeScene<E>, net: NetPlay, setup: NetSetup) => S,
  /** Istante (orologio di quel dispositivo) in cui preme in questo fotogramma, o `null`. */
  bot: (d: Device<S, E>, local: number) => number | null,
) {
  const rng = new Rng(seed);
  const people = Array.from({ length: humans }, (_, p) => p);
  const setup: NetSetup = {
    match: 1,
    game: 'graffio',
    seed,
    host: 0,
    players: playerSlots.map((_, p) => (p < humans ? 'human' : 'cpu')),
    names: playerSlots.map((_, p) => (p < humans ? `G${p}` : null)),
    options: { difficulty: 'normale', roundCount: 3, trickyReferee: false },
  };
  const links = new Map<string, FakeLink>();
  const devices: Device<S, E>[] = [];
  for (const from of people)
    for (const to of people)
      if ((from === 0) !== (to === 0))
        links.set(
          `${from}>${to}`,
          new FakeLink(rng, c, (text, now) =>
            devices[to].net.receive(from, text, now + devices[to].skew),
          ),
        );
  for (const player of people) {
    const bridge: NetBridge = {
      role: player === 0 ? 'host' : 'guest',
      me: player,
      setup,
      others: people.filter((p) => p !== player),
      send: (to, channel, text) => links.get(`${player}>${to}`)!.send(channel, text),
      listen: () => {},
      rematch: () => {},
      quit: () => {},
    };
    const net = player === 0 ? new HostPlay(bridge) : new GuestPlay(bridge);
    const scene = new FakeScene<E>();
    const deps = {
      container: null,
      slots: playerSlots,
      pixel: { render: () => {}, layout: null },
      audio: silent,
    } as unknown as SessionDeps;
    const session = create(deps, scene, net, setup);
    devices.push({ player, skew: player * 54_321, scene, session, net });
  }
  let end = Infinity;
  for (let now = 0; now < Math.min(end, 240_000); now += FRAME) {
    for (const l of links.values()) l.advance(now);
    for (const d of devices) {
      const local = now + d.skew;
      const at = bot(d, local);
      const presses =
        at === null ? [] : [{ player: d.player, action: 'dash' as const, t: Math.min(at, local) }];
      d.session.frame(local, { presses, moves: [], strips: [] } as unknown as FrameInput);
    }
    if (end === Infinity && devices[0].session.finished) end = now + 2000;
  }
  expect(end).toBeLessThan(Infinity);
  return devices;
}

const request = (setup: NetSetup, net: NetPlay): SessionRequest => ({
  players: setup.players,
  difficulty: setup.options.difficulty,
  settings: { ...defaultSettings(playerSlots), roundCount: 3 },
  screenEffects: false,
  showHud: false,
  seed: setup.seed,
  net,
});

const phases = (events: readonly { type: string }[]) =>
  events.filter((e) => e.type === 'phase').map((e) => (e as { phase?: string }).phase);

describe('Graffio in rete', () => {
  it.each([
    ['buona', GOOD],
    ['disturbata', BAD],
    ['lenta', SLOW],
  ])('rete %s: chi taglia bene sul suo schermo prende i punti', (_, c) => {
    for (const seed of [3, 11]) {
      const cut = new Map<number, number>();
      const devices = play<GraffioSession, GraffioEvent>(
        c,
        3,
        seed,
        (deps, scene, net, setup) =>
          new GraffioSession(deps, scene as unknown as GraffioScene, request(setup, net), 0),
        (d, local) => {
          const m = d.session.match;
          const now =
            d.net instanceof GuestPlay ? d.net.sync.gameNow(local) : d.session.clock.now(local);
          if (m.phase !== 'drop' || m.hasCut(d.player) || cut.get(d.player) === m.round)
            return null;
          const cross = m.crossTime(d.player);
          if (now < cross) return null;
          cut.set(d.player, m.round);
          return local - (now - cross);
        },
      );
      const host = devices[0];
      const rounds = host.session.match.roundCount;
      expect(host.session.match.scores[0]).toBe(10 * rounds);
      for (const d of devices) {
        expect(d.session.match.scores).toEqual(host.session.match.scores);
        expect(d.session.match.standings).toEqual(host.session.match.standings);
        // Un orologio stimato male di pochi ms può costare al più una fascia.
        expect(d.session.match.scores[d.player]).toBeGreaterThanOrEqual(7 * rounds);
        // Suoni e animazioni: tutti, una volta sola.
        expect(phases(d.scene.events)).toEqual(phases(host.scene.events));
        const cuts = d.scene.events.filter((e) => e.type === 'cut').map((e) => e.result.player);
        expect(cuts).toHaveLength(4 * rounds);
      }
    }
  });
});

describe('Pappa in rete', () => {
  /** Riflessi (ms) da quando ognuno vede il coperchio aperto sul suo schermo. */
  const run = (c: Conditions, seed: number, reflex: number[]) => {
    const seen = new Map<number, number>();
    const done = new Set<string>();
    return play<MatchSession, RoundEvent>(
      c,
      reflex.length,
      seed,
      (deps, scene, net, setup) =>
        new MatchSession(
          { ...deps, scene: scene as unknown as MatchScene },
          {
            players: setup.players,
            difficulty: setup.options.difficulty,
            roundCount: 3,
            keys: [],
            trickyReferee: false,
            screenEffects: false,
            seed: setup.seed,
            showHud: false,
            net,
          },
          0,
        ),
      (d, local) => {
        const key = `${d.player}:${d.session.machine.round}`;
        if (!d.scene.lidIsOpen) {
          seen.delete(d.player);
          return null;
        }
        // Si vede dal fotogramma prima di questo.
        if (!seen.has(d.player)) seen.set(d.player, local - FRAME);
        const at = seen.get(d.player)! + reflex[d.player];
        if (done.has(key) || local < at) return null;
        done.add(key);
        return at;
      },
    );
  };

  it.each([
    ['buona', GOOD],
    ['disturbata', BAD],
    ['lenta', SLOW],
  ])('rete %s: il ritardo non conta nei riflessi', (_, c) => {
    for (const seed of [5, 8]) {
      const devices = run(c, seed, [260, 200, 330]);
      const host = devices[0];
      const results = host.scene.events.filter((e) => e.type === 'resolved').map((e) => e.result);
      expect(results.length).toBeGreaterThanOrEqual(3);
      for (const r of results) {
        // Fuori dal round (stordito dalla cacchetta) o cacchetta: nessun tempo.
        [260, 200, 330].forEach((ms, p) => {
          const got = r.reactions[p];
          if (got !== null) expect(Math.abs(got - ms)).toBeLessThan(2);
        });
      }
      expect(results.some((r) => r.reactions[1] !== null)).toBe(true);
      for (const d of devices) {
        expect(d.session.machine.scores).toEqual(host.session.machine.scores);
        expect(phases(d.scene.events)).toEqual(phases(host.scene.events));
        const by = (type: string, ev: readonly RoundEvent[]) =>
          ev.filter((e) => e.type === type).length;
        for (const type of ['dash', 'poop', 'falseStart', 'resolved'])
          expect([type, by(type, d.scene.events)]).toEqual([type, by(type, host.scene.events)]);
      }
    }
  });

  it('chi preme prima di vedere il coperchio fa falsa partenza', () => {
    const m = new MatchMachine(createMatchConfig(4, 3), new Rng(1), 0);
    while (m.phase !== 'dash') m.advanceTo(m.phaseEndsAt());
    const t = m.phaseStart;
    m.markRevealShown(t + 5);
    m.input(1, 'dash', t + 30, null); // il suo schermo è ancora indietro
    m.input(2, 'dash', t + 300, t + 100);
    expect(m.drainEvents().some((e) => e.type === 'falseStart' && e.player === 1)).toBe(true);
    expect(m.players[2].reactionMs === 200 || m.players[2].grabbedPoop).toBe(true);
  });
});

it('avvio della partita: scarta quelli malformati', () => {
  const ok: NetSetup = {
    match: 4,
    game: 'pappa',
    seed: 9,
    host: 0,
    players: ['human', 'human', 'cpu', 'cpu'],
    names: ['A', 'B', null, null],
    options: { difficulty: 'facile', roundCount: 5, trickyReferee: true },
  };
  expect(readSetup(JSON.parse(JSON.stringify(ok)))).toEqual(ok);
  for (const bad of [
    null,
    { ...ok, game: 'altro' },
    { ...ok, players: ['human'] },
    { ...ok, seed: -1 },
    { ...ok, options: { ...ok.options, roundCount: 1e9 } },
    { ...ok, options: { ...ok.options, difficulty: 'x' } },
  ])
    expect(readSetup(bad)).toBeNull();
});
