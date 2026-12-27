import { describe, expect, it, vi } from 'vitest';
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
import type { CorsaEvent, CorsaMatch } from '../src/games/corsa/core/CorsaMatch';
import { lanePoint, project } from '../src/games/corsa/core/track';
import { CorsaSession } from '../src/games/corsa/CorsaSession';
import type { CorsaScene } from '../src/games/corsa/render/CorsaScene';
import { corsaTuning } from '../src/games/corsa/tuning';
import {
  SIDE_NORMAL,
  SIDE_TANGENT,
  type ScacciaEvent,
  type ScacciaMatch,
  type Side,
} from '../src/games/scaccia/core/ScacciaMatch';
import type { ScacciaScene } from '../src/games/scaccia/render/ScacciaScene';
import { ScacciaSession } from '../src/games/scaccia/ScacciaSession';
import { ScacciaView } from '../src/games/scaccia/view';
import { NO_AXIS, type Axis, type FrameInput } from '../src/input/InputSource';
import type { NetBridge } from '../src/net/bridge';
import { GuestPlay, HostPlay, type NetPlay } from '../src/net/NetPlay';
import { readSetup, type NetOptions, type NetSetup } from '../src/net/setup';
import type { MatchScene } from '../src/scenes/MatchScene';
import { FakeLink, type Conditions } from './fakeNetwork';

// Partite intere simulate: qualche secondo l'una, di più se il computer è occupato.
vi.setConfig({ testTimeout: 30_000 });

const GOOD: Conditions = { delay: 2, jitter: 4, loss: 0, duplicate: 0 };
const BAD: Conditions = { delay: 10, jitter: 40, loss: 0.05, duplicate: 0.02 };
const SLOW: Conditions = { delay: 80, jitter: 20, loss: 0.1, duplicate: 0 };
const FRAME = 1000 / 60;
const OPTIONS: NetOptions = {
  difficulty: 'normale',
  roundCount: 3,
  trickyReferee: false,
  targetScore: 3,
  timeLimit: false,
  lapCount: 3,
};

/** Scena senza grafica: ricorda gli eventi e se il coperchio si vede aperto. */
class FakeScene<E extends { type: string }> {
  readonly events: E[] = [];
  lidIsOpen = false;
  effects = true;
  reset() {}
  setMarkers() {}
  setHumans() {}
  setPlayers() {}
  setSides(sides: readonly number[]) {
    this.sides = sides;
  }
  /** Ultima partita disegnata, com'è a schermo. */
  drawn: object | null = null;
  sides: readonly number[] = [];
  update(_now: number, m: object) {
    this.drawn = m;
  }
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
  /** Direzione tenuta. */
  steer: (d: Device<S, E>) => Axis = () => NO_AXIS,
  /** Dopo ogni fotogramma, coi dispositivi allo stesso istante. */
  watch: (devices: Device<S, E>[]) => void = () => {},
  /** Un ospite sparisce in questo intervallo, poi torna con la pagina ricaricata. */
  outage?: { player: number; from: number; to: number },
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
    options: OPTIONS,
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
  const connect = (player: number): Device<S, E> => {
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
    return { player, skew: player * 54_321, scene, session, net };
  };
  for (const player of people) devices.push(connect(player));
  let end = Infinity;
  let out = false;
  for (let now = 0; now < Math.min(end, 240_000); now += FRAME) {
    for (const l of links.values()) l.advance(now);
    const isOut = outage !== undefined && now >= outage.from && now < outage.to;
    if (outage && isOut !== out) {
      if (isOut) devices[0].net.gone(outage.player);
      else {
        devices[outage.player] = connect(outage.player);
        devices[0].net.back(outage.player);
      }
      out = isOut;
    }
    for (const d of devices) {
      if (isOut && d.player === outage.player) continue;
      const local = now + d.skew;
      const at = bot(d, local);
      const presses =
        at === null ? [] : [{ player: d.player, action: 'dash' as const, t: Math.min(at, local) }];
      const axes = playerSlots.map((_, p) => (p === d.player ? steer(d) : NO_AXIS));
      d.session.frame(local, { presses, axes, strips: [] });
    }
    watch(devices);
    if (end === Infinity && devices[0].session.finished) end = now + 2000;
  }
  expect(end).toBeLessThan(Infinity);
  return devices;
}

const request = (setup: NetSetup, net: NetPlay): SessionRequest => ({
  players: setup.players,
  difficulty: setup.options.difficulty,
  settings: { ...defaultSettings(playerSlots), ...setup.options },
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

const quantile = (a: number[], p: number) =>
  [...a].sort((x, y) => x - y)[Math.floor((a.length - 1) * p)];

/** Eventi uguali per tutti, una volta sola e nello stesso ordine. */
function sameStory(devices: { scene: { events: { type: string }[] } }[]) {
  for (const d of devices) expect(d.scene.events).toEqual(devices[0].scene.events);
}

describe('Corsa in rete', () => {
  it.each([
    // Scarto da chi ospita (95%) e scatto massimo in un fotogramma, in unità di gioco.
    ['buona', GOOD, 0.05, 0.16],
    ['disturbata', BAD, 0.12, 0.16],
    ['lenta', SLOW, 0.3, 0.25],
  ])('rete %s: tutti vedono la stessa gara, senza scatti', (_name, c, maxGap, maxJump) => {
    const gaps: number[] = [];
    const jumps: number[] = [];
    const last = new Map<string, { x: number; y: number }>();
    const devices = play<CorsaSession, CorsaEvent>(
      c,
      3,
      7,
      (deps, scene, net, setup) =>
        new CorsaSession(deps, scene as unknown as CorsaScene, request(setup, net), 0),
      (d, local) => (d.session.match.runners[d.player].traps > 0 ? local : null),
      (d) => {
        const { pos } = d.session.match.runners[d.player];
        const here = project(pos, corsaTuning);
        const to = lanePoint(here.s + 2.8, d.player * 0.6 - 0.8, corsaTuning);
        const len = Math.hypot(to.x - pos.x, to.y - pos.y) || 1;
        return { x: (to.x - pos.x) / len, y: (to.y - pos.y) / len };
      },
      (all) => {
        const host = all[0].scene.drawn as CorsaMatch;
        if (host.phase !== 'play') return;
        for (const d of all.slice(1)) {
          (d.scene.drawn as CorsaMatch).runners.forEach((r, i) => {
            const h = host.runners[i].pos;
            gaps.push(Math.hypot(r.pos.x - h.x, r.pos.y - h.y));
            const was = last.get(`${d.player}${i}`);
            if (was) jumps.push(Math.hypot(r.pos.x - was.x, r.pos.y - was.y));
            last.set(`${d.player}${i}`, r.pos);
          });
        }
      },
    );
    sameStory(devices);
    const events = devices[0].scene.events;
    for (const d of devices) {
      expect(d.session.match.standings).toEqual(devices[0].session.match.standings);
      // Le cacchette degli ospiti arrivano davvero in pista (chi è primo non ne riceve).
      const count = (ok: (e: CorsaEvent) => boolean) => events.filter(ok).length;
      const got = count((e) => e.type === 'lap' && e.player === d.player && e.gained > 0);
      const left = count((e) => e.type === 'drop' && e.player === d.player);
      expect(left > 0).toBe(got > 0);
    }
    expect(events.some((e) => e.type === 'drop' && (e.player === 1 || e.player === 2))).toBe(true);
    expect(quantile(gaps, 0.95)).toBeLessThan(maxGap);
    expect(Math.max(...jumps)).toBeLessThan(maxJump);
  });
});

describe('Scaccia in rete', () => {
  it('la vista girata mette ogni gatto in basso senza cambiare il campo', () => {
    for (const mine of [0, 1, 2, 3] as Side[]) {
      const v = new ScacciaView(mine);
      expect(v.side(mine)).toBe(0);
      for (const s of [0, 1, 2, 3] as Side[]) {
        const n = v.point(SIDE_NORMAL[s]);
        expect(n.x).toBeCloseTo(SIDE_NORMAL[v.side(s)].x);
        expect(n.y).toBeCloseTo(SIDE_NORMAL[v.side(s)].y);
        const t = v.point(SIDE_TANGENT[s]);
        expect(t.x).toBeCloseTo(SIDE_TANGENT[v.side(s)].x * v.sign(s));
        expect(t.y).toBeCloseTo(SIDE_TANGENT[v.side(s)].y * v.sign(s));
      }
    }
  });

  it.each([
    ['buona', GOOD, 0.05],
    ['disturbata', BAD, 0.15],
    ['lenta', SLOW, 0.2],
  ])('rete %s: ognuno para in basso sul suo schermo', (_name, c, maxGap) => {
    const gaps: number[] = [];
    const jumps: number[] = [];
    const last = new Map<string, { x: number; y: number }>();
    const hostJumps: number[] = [];
    const near = (d: { scene: { drawn: object | null } }) => {
      const m = d.scene.drawn as ScacciaMatch | null;
      const ball = m?.balls
        .filter((b) => b.dir.y > 0 && b.launchAt < m.time)
        .sort((a, b) => b.pos.y - a.pos.y)[0];
      return { m, ball };
    };
    const devices = play<ScacciaSession, ScacciaEvent>(
      c,
      4,
      4,
      (deps, scene, net, setup) =>
        new ScacciaSession(deps, scene as unknown as ScacciaScene, request(setup, net), 0),
      (d, local) => {
        const { ball } = near(d);
        return ball && ball.pos.y > 2.6 && ball.id % 3 === 0 ? local : null;
      },
      (d) => {
        const { m, ball } = near(d);
        const want = ball ? ball.pos.x : 0;
        const gap = want - (m?.paddles[d.player].pos ?? 0);
        return { x: Math.max(-1, Math.min(1, gap * 4)), y: 0 };
      },
      (all) => {
        const host = all[0].session.match;
        for (const b of host.balls) {
          const was = last.get(`${b.id}`);
          if (was) hostJumps.push(Math.hypot(b.pos.x - was.x, b.pos.y - was.y));
          last.set(`${b.id}`, { ...b.pos });
        }
        for (const d of all.slice(1)) {
          const v = new ScacciaView(d.session.sides[d.player]);
          for (const b of (d.scene.drawn as ScacciaMatch).balls) {
            const h = host.balls.find((x) => x.id === b.id);
            if (!h) continue;
            const p = v.point(h.pos);
            gaps.push(Math.hypot(b.pos.x - p.x, b.pos.y - p.y));
            const was = last.get(`${d.player}:${b.id}`);
            if (was) jumps.push(Math.hypot(b.pos.x - was.x, b.pos.y - was.y));
            last.set(`${d.player}:${b.id}`, b.pos);
          }
        }
      },
    );
    const events = devices[0].scene.events;
    for (const d of devices) {
      expect(d.scene.sides[d.player]).toBe(0);
      expect(d.session.match.standings).toEqual(devices[0].session.match.standings);
      expect(d.session.match.scores).toEqual(devices[0].session.match.scores);
      // Chi gioca così para quasi tutto: i comandi vanno dal verso giusto.
      const saves = events.filter((e) => e.type === 'hit' && e.player === d.player).length;
      const missed = events.filter((e) => e.type === 'goal' && e.conceder === d.player).length;
      expect(saves).toBeGreaterThan(missed);
    }
    // Stessi eventi per tutti; posizione e lato di gol e rimbalzi sono girati.
    const plain = (ev: ScacciaEvent[]) => ev.map((e) => [e.type, e.t, 'ball' in e ? e.ball : null]);
    for (const d of devices) expect(plain(d.scene.events)).toEqual(plain(events));
    expect(quantile(gaps, 0.95)).toBeLessThan(maxGap);
    // Nessuno scatto più grande di quelli che la partita fa da sola (rinvii del cuscino).
    expect(Math.max(...jumps)).toBeLessThan(Math.max(...hostJumps) + 0.05);
  });
});

describe('chi esce e rientra', () => {
  const outage = { player: 1, from: 6000, to: 14_000 };
  const during = (e: { t: number }) => e.t > outage.from + 300 && e.t < outage.to;

  it('Corsa: intanto corre una CPU, poi si riprende da dove si è', () => {
    const track: number[] = [];
    const devices = play<CorsaSession, CorsaEvent>(
      GOOD,
      3,
      7,
      (deps, scene, net, setup) =>
        new CorsaSession(deps, scene as unknown as CorsaScene, request(setup, net), 0),
      () => null,
      (d) => {
        // Chi c'è corre; Bruno (1) sta fermo: se avanza, è la CPU.
        if (d.player === 1) return NO_AXIS;
        const { pos } = d.session.match.runners[d.player];
        const to = lanePoint(project(pos, corsaTuning).s + 2.8, 0, corsaTuning);
        return { x: to.x - pos.x, y: to.y - pos.y };
      },
      (all) => track.push(all[0].session.match.runners[1].dist),
      outage,
    );
    const at = (ms: number) => track[Math.floor(ms / FRAME)];
    expect(Math.abs(at(5900) - at(3000))).toBeLessThan(1);
    expect(at(13_900) - at(6300)).toBeGreaterThan(20);
    expect(Math.abs(at(17_000) - at(14_800))).toBeLessThan(1);
    const [host, back] = devices;
    expect(back.session.match.standings).toEqual(host.session.match.standings);
    // Rientrato: prima la situazione com'è, poi solo gli eventi nuovi.
    expect(back.scene.events[0]).toMatchObject({ type: 'phase', phase: 'play' });
    expect(back.scene.events.at(-1)).toEqual(host.scene.events.at(-1));
    expect(back.scene.events.slice(1).every((e) => e.t > outage.to - 100)).toBe(true);
  });

  it('Scaccia, Graffio e Pappa: la CPU gioca per chi manca', () => {
    const scaccia = play<ScacciaSession, ScacciaEvent>(
      GOOD,
      2,
      4,
      (deps, scene, net, setup) =>
        new ScacciaSession(deps, scene as unknown as ScacciaScene, request(setup, net), 0),
      () => null,
      undefined,
      undefined,
      { ...outage, to: 40_000 },
    );
    const hits = scaccia[0].scene.events.filter((e) => e.type === 'hit' && e.player === 1);
    expect(hits.some((e) => e.t > outage.from + 300 && e.t < 40_000)).toBe(true);

    const graffio = play<GraffioSession, GraffioEvent>(
      GOOD,
      2,
      3,
      (deps, scene, net, setup) =>
        new GraffioSession(deps, scene as unknown as GraffioScene, request(setup, net), 0),
      () => null,
      undefined,
      undefined,
      outage,
    );
    const cuts = graffio[0].scene.events.filter(
      (e) => e.type === 'cut' && e.result.player === 1 && e.result.whiff === null,
    );
    expect(cuts.some(during)).toBe(true);
    expect(graffio[1].session.match.scores).toEqual(graffio[0].session.match.scores);

    const pappa = play<MatchSession, RoundEvent>(
      GOOD,
      2,
      5,
      (deps, scene, net, setup) =>
        new MatchSession(
          { ...deps, scene: scene as unknown as MatchScene },
          { ...request(setup, net), roundCount: 3, keys: [], trickyReferee: false },
          0,
        ),
      () => null,
      undefined,
      undefined,
      { ...outage, to: 30_000 },
    );
    const moves = pappa[0].scene.events.filter(
      (e) => (e.type === 'dash' || e.type === 'poop') && e.player === 1,
    );
    expect(moves.length).toBeGreaterThan(0);
    expect(moves.every((e) => e.t > outage.from && e.t < 30_100)).toBe(true);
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
    options: { ...OPTIONS, difficulty: 'facile', trickyReferee: true, timeLimit: true },
  };
  expect(readSetup(JSON.parse(JSON.stringify(ok)))).toEqual(ok);
  for (const bad of [
    null,
    { ...ok, game: 'altro' },
    { ...ok, players: ['human'] },
    { ...ok, seed: -1 },
    { ...ok, options: { ...ok.options, roundCount: 1e9 } },
    { ...ok, options: { ...ok.options, difficulty: 'x' } },
    { ...ok, options: { ...ok.options, lapCount: 'tanti' } },
    { ...ok, options: { ...ok.options, targetScore: 0 } },
  ])
    expect(readSetup(bad)).toBeNull();
});
