import { describe, expect, it } from 'vitest';
import { MatchMachine } from '../src/core/MatchMachine';
import { createMatchConfig } from '../src/core/matchConfig';
import { Rng } from '../src/core/Rng';
import { CorsaMatch } from '../src/games/corsa/core/CorsaMatch';
import { GraffioMatch } from '../src/games/graffio/core/GraffioMatch';
import { ScacciaMatch } from '../src/games/scaccia/core/ScacciaMatch';
import { ClientSync, MAX_AHEAD_MS } from '../src/net/ClientSync';
import { ClockSync } from '../src/net/ClockSync';
import { HostSync } from '../src/net/HostSync';
import { NO_HELD, pack, readClient, readHost, type Held } from '../src/net/protocol';
import { capture, decode, encode, restore } from '../src/net/snapshot';
import { FakeLink, type Conditions } from './fakeNetwork';

const FRAME = 1000 / 60;
/** Movimenti diversi per ogni gatto, sempre uguali a parità di istante. */
const wiggle = (p: number, t: number) => ({
  x: Math.sin(t / 700 + p * 2),
  y: Math.cos(t / 900 + p),
});

/** Le quattro partite, con un modo comune di farle avanzare. */
const GAMES = {
  pappa: () => {
    const m = new MatchMachine(createMatchConfig(4, 5), new Rng(5), 0);
    const step = (now: number) => {
      for (let p = 0; p < 4; p++)
        if (Math.floor(now / FRAME) % (97 + p * 13) === 0) m.input(p, 'dash', now - p);
      m.advanceTo(now);
      m.markRevealShown(now);
    };
    return { m, step };
  },
  scaccia: () => {
    const m = new ScacciaMatch(
      { playerCount: 4, sides: [0, 1, 2, 3], target: 7, timeLimitMs: 180_000 },
      new Rng(5),
      0,
    );
    const step = (now: number) =>
      m.advanceTo(now, (p) => ({ axis: wiggle(p, m.time).x, target: null }), [
        { player: Math.floor(now / 400) % 4, t: now - 3 },
      ]);
    return { m, step };
  },
  graffio: () => {
    const m = new GraffioMatch({ playerCount: 4, rounds: 5 }, new Rng(5), 0);
    const step = (now: number) =>
      m.advanceTo(
        now,
        [0, 1, 2].filter((p) => now >= m.crossTime(p) + p * 20).map((p) => ({ player: p, t: now })),
      );
    return { m, step };
  },
  corsa: () => {
    const m = new CorsaMatch({ playerCount: 4, laps: 5 }, new Rng(5), 0);
    const step = (now: number) =>
      m.advanceTo(now, (p) => wiggle(p, m.time), [{ player: 1, t: now - 2 }]);
    return { m, step };
  },
};

describe('fotografia della partita', () => {
  it.each(Object.keys(GAMES) as (keyof typeof GAMES)[])(
    '%s: ripristinata altrove prosegue identica',
    (name) => {
      const a = GAMES[name]();
      const b = GAMES[name]();
      let now = 0;
      const run = (until: number, both: boolean) => {
        for (; now < until; now += FRAME) {
          a.step(now);
          if (both) b.step(now);
        }
      };
      for (let k = 1; k <= 4; k++) {
        run(k * 7000, false);
        restore(b.m, decode(encode(capture(a.m))) as Record<string, unknown>);
        expect(capture(b.m)).toEqual(capture(a.m));
        a.m.drainEvents();
        b.m.drainEvents();
        run(k * 7000 + 3000, true);
        expect(capture(b.m)).toEqual(capture(a.m));
        expect(b.m.drainEvents()).toEqual(a.m.drainEvents());
      }
    },
  );

  it('non resta legata alla partita', () => {
    const { m } = GAMES.corsa();
    const s = capture(m);
    restore(m, s);
    m.runners[0].pos.x += 5;
    expect(capture(m)).not.toEqual(s);
    restore(m, s);
    expect(capture(m)).toEqual(s);
  });

  it('il testo conserva infiniti e mappe, e ignora i campi estranei', () => {
    const v = { a: -Infinity, b: [Infinity, 1.25], c: new Map([[3, Infinity]]), d: null, e: -0 };
    expect(decode(encode(v))).toEqual(v);
    expect(decode('{rotto')).toBeUndefined();
    const { m } = GAMES.graffio();
    restore(m, { config: null, extra: 1, round: 2 });
    expect(m.config.playerCount).toBe(4);
    expect(m.round).toBe(2);
    expect('extra' in m).toBe(false);
  });
});

describe('orologio comune', () => {
  it('usa la misura meno disturbata', () => {
    const c = new ClockSync();
    expect(c.hostTime(0)).toBeNull();
    c.add(100, 5000 + 170, 180); // 70 ms all'andata, 10 al ritorno
    c.add(200, 5000 + 203, 206); // 3 e 3
    expect(c.hostTime(1000)).toBe(6000);
  });

  it('segue un orologio che va un po’ più veloce', () => {
    const c = new ClockSync();
    for (let t = 0; t < 600_000; t += 500) c.add(t, (t + 4) * 1.00005 + 99, t + 8);
    expect(Math.abs(c.hostTime(600_000)! - (600_000 * 1.00005 + 99))).toBeLessThan(1);
  });
});

describe('messaggi', () => {
  it('scarta quelli malformati', () => {
    const bad = [
      '',
      'null',
      '[]',
      '{"k":"in"}',
      pack({
        k: 'in',
        match: 1,
        seq: 1,
        held: NO_HELD,
        presses: [{ id: 1, action: 'x' as 'dash', t: 0 }],
        seen: 0,
      }),
      pack({
        k: 'in',
        match: 1,
        seq: 1,
        held: { x: NaN, y: 0, strip: null },
        presses: [],
        seen: 0,
      }),
    ];
    for (const text of bad) expect(readClient(text)).toBeNull();
    for (const text of bad) expect(readHost(text)).toBeNull();
  });

  it('limita i comandi tenuti', () => {
    const m = readClient(
      pack({ k: 'in', match: 1, seq: 1, held: { x: 9, y: -9, strip: 3 }, presses: [], seen: 0 }),
    );
    expect(m).toMatchObject({ held: { x: 1, y: -1, strip: 1 } });
  });
});

/** Partita di Corsa pazza tra chi ospita (gatto 0) e altri tre dispositivi. */
function play(c: Conditions, seconds: number, seed = 1) {
  const net = new Rng(seed);
  const config = { playerCount: 4, laps: 3 };
  const hostMatch = new CorsaMatch(config, new Rng(9), 0);
  const host = new HostSync();
  const applied: { player: number; t: number }[] = [];
  const pressed: { player: number; t: number }[] = [];
  const hostEvents: unknown[] = [];
  const errors: number[] = [];
  const clockErrors: number[] = [];

  const guests = [1, 2, 3].map((player) => {
    // Ogni dispositivo ha il suo orologio, partito in un altro momento.
    const skew = player * 12_345;
    const up = new FakeLink(net, c, (d, now) => host.receive(player, d, now));
    const down = new FakeLink(net, c, (d, now) => sync.receive(d, now + skew));
    const sync: ClientSync = new ClientSync(player, up);
    const match = new CorsaMatch(config, new Rng(player), 0);
    host.addGuest(player, down);
    sync.begin(1);
    return { player, skew, up, down, sync, match, events: [] as unknown[] };
  });
  host.begin(1);

  const heldBy = (p: number, t: number): Held => ({ ...wiggle(p, t), strip: null });
  const end = seconds * 1000;
  for (let now = 0, frame = 0; now < end; now += FRAME, frame++) {
    for (const g of guests) {
      g.up.advance(now);
      g.down.advance(now);
    }
    // Chi ospita.
    const held = [heldBy(0, now), ...guests.map((g) => host.held(g.player, now))];
    const presses = host.drain(now);
    applied.push(...presses);
    hostMatch.advanceTo(now, (p) => held[p], presses);
    const events = hostMatch.drainEvents();
    hostEvents.push(...events);
    host.addEvents(events);
    host.sendState(hostMatch, { now, game: now, paused: false }, held);
    // Gli altri.
    for (const g of guests) {
      const local = now + g.skew;
      if (g.sync.ready && frame % (40 + g.player) === 0 && now < end - 2000) {
        const t = g.sync.gameNow(local);
        g.sync.press('dash', t);
        pressed.push({ player: g.player, t });
      }
      g.sync.send(local, heldBy(g.player, now));
      g.events.push(...g.sync.drainEvents());
      if (!g.sync.ready) continue;
      const game = g.sync.gameNow(local);
      g.sync.restore(g.match);
      g.match.advanceTo(game, (p) => g.sync.heldAt(p, g.match.time));
      if (now < 2000) continue;
      clockErrors.push(Math.abs(game - now));
      g.match.runners.forEach((r, i) => {
        const h = hostMatch.runners[i];
        errors.push(Math.hypot(r.pos.x - h.pos.x, r.pos.y - h.pos.y));
      });
    }
  }
  // Ultime consegne.
  for (const g of guests) {
    g.down.advance(end + 5000);
    g.events.push(...g.sync.drainEvents());
  }
  const q = (a: number[], p: number) =>
    [...a].sort((x, y) => x - y)[Math.floor((a.length - 1) * p)];
  return { applied, pressed, hostEvents, guests, errors, clockErrors, q };
}

describe('partita in rete', () => {
  const NETWORKS: [string, Conditions, number, number][] = [
    // Nome, condizioni, errore di posizione al 95% (unità), errore d'orologio al 95% (ms).
    ['Wi-Fi misurato', { delay: 2, jitter: 4, loss: 0, duplicate: 0 }, 0.05, 20],
    ['Wi-Fi disturbato', { delay: 10, jitter: 40, loss: 0.05, duplicate: 0.05 }, 0.15, 35],
    ['Wi-Fi pessimo', { delay: 40, jitter: 60, loss: 0.2, duplicate: 0.1 }, 0.3, 50],
  ];

  it.each(NETWORKS)('%s: comandi, eventi e posizioni', (_name, c, maxPos, maxClock) => {
    const r = play(c, 24);
    // Ogni pressione arriva una volta sola, anche con pacchetti persi o doppi.
    for (const p of [1, 2, 3]) {
      const sent = r.pressed.filter((x) => x.player === p);
      expect(sent.length).toBeGreaterThan(20);
      expect(r.applied.filter((x) => x.player === p)).toHaveLength(sent.length);
    }
    // Gli eventi arrivano tutti e in ordine.
    expect(r.hostEvents.length).toBeGreaterThan(5);
    for (const g of r.guests) expect(g.events).toEqual(r.hostEvents);
    if (process.env.NET_REPORT)
      console.log(_name, r.q(r.errors, 0.5), r.q(r.errors, 0.95), r.q(r.clockErrors, 0.95));
    expect(r.q(r.clockErrors, 0.95)).toBeLessThan(maxClock);
    expect(r.q(r.errors, 0.95)).toBeLessThan(maxPos);
  });

  const quiet: Conditions = { delay: 5, jitter: 0, loss: 0, duplicate: 0 };

  it('le pressioni conservano il loro istante', () => {
    const r = play(quiet, 15);
    r.applied.forEach((a) => {
      const own = r.pressed.filter((p) => p.player === a.player);
      expect(own.some((p) => Math.abs(p.t - a.t) < 1e-6)).toBe(true);
    });
  });

  it('chi non risponde lascia andare i comandi', () => {
    const host = new HostSync();
    host.addGuest(2, { send: () => {} });
    host.begin(1);
    const msg = {
      k: 'in',
      match: 1,
      seq: 3,
      held: { x: 1, y: 0, strip: null },
      presses: [],
      seen: 0,
    };
    host.receive(2, JSON.stringify(msg), 100);
    host.receive(2, JSON.stringify({ ...msg, seq: 2, held: NO_HELD }), 110);
    expect(host.held(2, 200).x).toBe(1);
    expect(host.held(2, 1000)).toEqual(NO_HELD);
  });

  it('dopo la rivincita i messaggi vecchi non contano', () => {
    const host = new HostSync();
    host.addGuest(1, { send: () => {} });
    host.begin(1);
    const press = (match: number, id: number, t: number) =>
      pack({
        k: 'in',
        match,
        seq: 1,
        held: NO_HELD,
        presses: [{ id, action: 'dash', t }],
        seen: 0,
      });
    host.receive(1, press(1, 1, 50), 60);
    host.begin(2);
    host.receive(1, press(1, 2, 70), 80);
    expect(host.drain(100)).toEqual([]);
    host.receive(1, press(2, 1, 90), 100);
    // L'istante non può essere nel futuro né troppo indietro.
    expect(host.drain(80)).toEqual([]); // orologio un po' avanti: si aspetta quell'istante
    expect(host.drain(95)).toEqual([{ player: 1, action: 'dash', t: 90 }]);
    host.receive(1, press(2, 2, 9999), 100);
    expect(host.drain(100)[0].t).toBe(100);
    host.receive(1, press(2, 3, -9999), 1000);
    expect(host.drain(1000)[0].t).toBe(500);
  });

  it('in pausa o senza notizie il tempo si ferma, e non torna indietro', () => {
    const sync = new ClientSync(1, { send: () => {} });
    sync.begin(1);
    expect(sync.ready).toBe(false);
    const state = (seq: number, host: number, game: number, paused: boolean) =>
      pack({
        k: 'st',
        match: 1,
        seq,
        host,
        game,
        paused,
        ack: 0,
        held: [],
        state: {},
        away: [],
        first: 1,
        events: [],
      });
    sync.receive(pack({ k: 'pong', at: 0, host: 1005 }), 10);
    sync.receive(state(1, 1010, 500, false), 10);
    expect(sync.ready).toBe(true);
    expect(sync.gameNow(20)).toBe(510);
    expect(sync.gameNow(9999)).toBe(500 + MAX_AHEAD_MS);
    sync.receive(state(2, 1100, 590, true), 100);
    expect(sync.paused).toBe(true);
    expect(sync.gameNow(5000)).toBe(500 + MAX_AHEAD_MS);
    sync.receive(state(3, 3000, 800, true), 2000);
    expect(sync.gameNow(5000)).toBe(800);
  });
});
