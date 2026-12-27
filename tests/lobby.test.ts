import { describe, expect, it } from 'vitest';
import { Lobby, cleanName, type RoomState } from '../src/net/Lobby';
import { PROTOCOL_VERSION } from '../src/net/protocol';

/** Dispositivi collegati tra loro; i messaggi si consegnano con `flush`. */
function lan(...ids: string[]) {
  const queue: { from: string; to: string; text: string }[] = [];
  const all = new Map<string, Lobby>();
  for (const id of ids)
    all.set(
      id,
      new Lobby(
        id,
        (to, text) => queue.push({ from: id, to, text }),
        undefined,
        () => 0,
      ),
    );
  const flush = () => {
    for (let m = queue.shift(); m; m = queue.shift()) all.get(m.to)?.receive(m.from, m.text);
  };
  for (const a of ids) for (const b of ids) if (a !== b) all.get(a)!.deviceJoined(b);
  const cut = (id: string) => {
    for (const [other, l] of all) if (other !== id) l.deviceGone(id);
    flush();
  };
  /** Torna la stessa pagina (`as` assente) o una ricaricata, con la stessa chiave. */
  const back = (id: string, as = id) => {
    if (as !== id) {
      all.set(
        as,
        new Lobby(
          as,
          (to, text) => queue.push({ from: as, to, text }),
          undefined,
          () => 0,
          id,
        ),
      );
      all.delete(id);
    }
    for (const [other, l] of all) {
      if (other === as) continue;
      l.deviceJoined(as);
      all.get(as)!.deviceJoined(other);
    }
    flush();
  };
  return { back, get: (id: string) => all.get(id)!, flush, cut, queue };
}

const options = {
  difficulty: 'normale',
  roundCount: 3,
  trickyReferee: false,
  targetScore: 5,
  timeLimit: false,
  lapCount: 3,
} as const;

const names = (l: Lobby) => l.room?.seats.map((s) => s?.name ?? null);

describe('stanza in Wi-Fi', () => {
  it('chi ospita compare agli altri e fa entrare chi chiede', () => {
    const net = lan('a', 'b');
    const [a, b] = [net.get('a'), net.get('b')];
    a.host('Anna', 'graffio');
    net.flush();
    expect(b.nearby).toEqual([
      {
        id: 'a',
        ad: { name: 'Anna', game: 'graffio', free: 3, version: PROTOCOL_VERSION, playing: false },
      },
    ]);
    b.join('a', 'Bruno');
    net.flush();
    expect(b.mode).toBe('asking');
    expect(a.requests).toEqual([{ id: 'b', name: 'Bruno' }]);
    a.accept('b');
    net.flush();
    expect(b.mode).toBe('guest');
    expect(names(b)).toEqual(['Anna', 'Bruno', null, null]);
    expect(b.seat).toBe(1);
    expect(b.room).toEqual(a.room);
  });

  it('col codice giusto si entra subito, con quello sbagliato no', () => {
    const net = lan('a', 'b', 'c');
    const [a, b, c] = [net.get('a'), net.get('b'), net.get('c')];
    b.joinCode('aa aa', 'Bruno'); // cerca prima ancora che la stanza ci sia
    c.joinCode('BBBB', 'Carla');
    a.host('Anna', 'pappa');
    net.flush();
    expect(a.room?.code).toBe('AAAA');
    expect(b.mode).toBe('guest');
    expect(c.mode).toBe('asking');
    expect(a.requests).toEqual([]);
    c.giveUp();
    expect([c.mode, c.notice]).toEqual(['idle', 'notFound']);
    b.giveUp(); // già dentro: non cambia nulla
    expect(b.mode).toBe('guest');
  });

  it('il codice non viaggia negli annunci', () => {
    const net = lan('a', 'b');
    net.get('a').host('Anna', 'pappa');
    expect(net.queue.every((m) => !m.text.includes('AAAA'))).toBe(true);
  });

  it('si sceglie un gatto libero, non quello di un altro', () => {
    const net = lan('a', 'b');
    const [a, b] = [net.get('a'), net.get('b')];
    a.host('Anna', 'pappa');
    b.joinCode('AAAA', 'Bruno');
    net.flush();
    b.chooseSeat(3);
    net.flush();
    expect(names(b)).toEqual(['Anna', null, null, 'Bruno']);
    b.chooseSeat(0);
    net.flush();
    expect(names(b)).toEqual(['Anna', null, null, 'Bruno']);
    a.chooseSeat(2);
    net.flush();
    expect(names(b)).toEqual([null, null, 'Anna', 'Bruno']);
    expect(names(a)).toEqual(names(b));
  });

  it('al massimo quattro; il posto liberato si può riprendere', () => {
    const net = lan('a', 'b', 'c', 'd', 'e');
    const a = net.get('a');
    a.host('Anna', 'corsa');
    for (const id of ['b', 'c', 'd']) net.get(id).joinCode('AAAA', id);
    net.flush();
    net.get('e').join('a', 'e');
    net.flush();
    expect(net.get('e').notice).toBe('full');
    net.get('c').leave();
    net.flush();
    expect(names(a)).toEqual(['Anna', 'b', null, 'd']);
    net.get('e').joinCode('AAAA', 'e');
    net.flush();
    expect(names(a)).toEqual(['Anna', 'b', 'e', 'd']);
  });

  it('rifiutato, tolto, stanza chiusa, chi ospita sparito', () => {
    const net = lan('a', 'b');
    const [a, b] = [net.get('a'), net.get('b')];
    a.host('Anna', 'pappa');
    net.flush();
    b.join('a', 'Bruno');
    net.flush();
    a.refuse('b');
    net.flush();
    expect([b.mode, b.notice]).toEqual(['idle', 'refused']);
    const enter = () => {
      b.joinCode('AAAA', 'Bruno');
      net.flush();
      expect(b.mode).toBe('guest');
      expect(b.notice).toBeNull();
    };
    enter();
    a.remove('b');
    net.flush();
    expect(b.notice).toBe('removed');
    enter();
    a.leave();
    net.flush();
    expect(b.notice).toBe('closed');
    expect(b.nearby).toEqual([]);
    a.host('Anna', 'pappa');
    net.flush();
    enter();
    net.cut('a');
    expect([b.mode, b.notice]).toEqual(['idle', 'hostGone']);
  });

  it('chi sparisce o ritira la richiesta non resta appeso', () => {
    const net = lan('a', 'b', 'c');
    const a = net.get('a');
    a.host('Anna', 'pappa');
    net.flush();
    net.get('b').join('a', 'Bruno');
    net.get('c').join('a', 'Carla');
    net.flush();
    net.get('b').leave();
    net.flush();
    expect(a.requests.map((r) => r.id)).toEqual(['c']);
    a.accept('c');
    net.flush();
    net.cut('c');
    expect(names(a)).toEqual(['Anna', null, null, null]);
  });

  it('nessuno può entrare, spostare o raccontare stanze di nascosto', () => {
    const net = lan('a', 'b', 'x');
    const [a, b] = [net.get('a'), net.get('b')];
    a.host('Anna', 'pappa');
    b.joinCode('AAAA', 'Bruno');
    net.flush();
    const before = structuredClone(a.room);
    a.receive('x', '{"k":"seat","seat":2}');
    a.receive('b', '{"k":"seat","seat":9}');
    a.receive('b', '{"k":"seat","seat":"2"}');
    a.receive('sconosciuto', '{"k":"join","name":"X","code":"AAAA","version":1}');
    for (const text of ['', 'null', '[]', '{}', '{"k":"lobby"}']) a.receive('x', text);
    expect(a.room).toEqual(before);
    const fake: RoomState = { ...before!, host: 'x' };
    b.receive('x', JSON.stringify({ k: 'lobby', room: fake }));
    b.receive('x', '{"k":"bye","why":"closed"}');
    expect(b.room).toEqual(before);
  });

  it('versioni diverse non giocano insieme', () => {
    const net = lan('a', 'b');
    net.get('a').host('Anna', 'pappa');
    net.get('a').receive('b', '{"k":"join","name":"B","code":"AAAA","version":999}');
    expect(names(net.get('a'))).toEqual(['Anna', null, null, null]);
    expect(net.queue.at(-1)).toMatchObject({ to: 'b', text: '{"k":"no","why":"version"}' });
  });

  it('chi ospita avvia, rigioca e chiude; un ospite non può', () => {
    const net = lan('a', 'b', 'c');
    const [a, b, c] = [net.get('a'), net.get('b'), net.get('c')];
    a.host('Anna', 'graffio');
    net.flush();
    b.join('a', 'Bruno');
    net.flush();
    a.accept('b');
    net.flush();
    b.start(options);
    net.flush();
    expect(a.match).toBeNull();
    a.start(options);
    net.flush();
    expect(b.match).toEqual(a.match);
    expect(a.match?.players).toEqual(['human', 'human', 'cpu', 'cpu']);
    expect(b.matchIds).toEqual(['a', 'b', null, null]);
    // Un altro dispositivo non può avviare né chiudere.
    b.receive('c', JSON.stringify({ k: 'end' }));
    expect(b.match).not.toBeNull();
    // Chi entra adesso aspetta la prossima.
    c.join('a', 'Carla');
    net.flush();
    a.accept('c');
    net.flush();
    expect(c.room?.playing).toBe(true);
    expect(c.match).toBeNull();
    const first = a.match!.match;
    a.start(options);
    net.flush();
    expect(c.match?.match).toBe(first + 1);
    expect(b.match).toEqual(c.match);
    a.endMatch();
    net.flush();
    expect([a.match, b.match, c.match]).toEqual([null, null, null]);
    expect(b.room?.playing).toBe(false);
  });

  describe('rientro a partita in corso', () => {
    /** Anna ospita, Bruno e Carla giocano. */
    const playing = () => {
      const net = lan('a', 'b', 'c', 'x', 'y');
      const [a, b, c] = [net.get('a'), net.get('b'), net.get('c')];
      a.host('Anna', 'corsa');
      b.joinCode('AAAA', 'Bruno');
      c.joinCode('AAAA', 'Carla');
      net.flush();
      a.start(options);
      net.flush();
      expect(b.match).toEqual(a.match);
      return { net, a, b, c };
    };

    it('chi perde il collegamento riprende da solo il suo gatto', () => {
      const { net, a, b } = playing();
      a.deviceGone('b');
      b.deviceGone('a');
      net.flush();
      expect([b.mode, b.notice, b.match]).toEqual(['idle', 'hostGone', null]);
      expect(names(a)).toEqual(['Anna', null, 'Carla', null]);
      net.back('b');
      expect(b.mode).toBe('guest');
      expect(b.match).toEqual(a.match);
      expect(names(a)).toEqual(['Anna', 'Bruno', 'Carla', null]);
      expect(a.requests).toEqual([]);
    });

    it('se solo un lato ha perso l’altro si ritrovano lo stesso', () => {
      const one = playing();
      const before = one.b.match;
      one.a.deviceGone('b'); // Bruno non se n'è accorto
      one.a.deviceJoined('b');
      one.net.flush();
      expect(names(one.a)).toEqual(['Anna', 'Bruno', 'Carla', null]);
      expect(one.b.match).toBe(before); // la partita aperta continua
      const two = playing();
      two.b.deviceGone('a'); // Anna non se n'è accorta
      two.b.deviceJoined('a');
      two.net.flush();
      expect(two.b.match).toEqual(two.a.match);
    });

    it('pagina ricaricata: stesso gatto, senza chiedere di nuovo', () => {
      for (const noticed of [true, false]) {
        const { net, a } = playing();
        if (noticed) net.cut('b');
        net.back('b', 'b2');
        net.get('b2').join('a', 'Bruno');
        net.flush();
        expect(a.matchIds).toEqual(['a', 'b2', 'c', null]);
        expect(a.requests).toEqual([]);
        expect(net.get('b2').match).toEqual(a.match);
      }
    });

    it('il gatto di chi manca resta suo; chi esce apposta non rientra da solo', () => {
      const { net, a, b } = playing();
      b.leave();
      net.flush();
      net.back('b');
      expect(b.mode).toBe('idle');
      net.get('x').joinCode('AAAA', 'Ics');
      net.flush();
      net.get('y').joinCode('AAAA', 'Ipsilon');
      net.flush();
      expect(names(a)).toEqual(['Anna', null, 'Carla', 'Ics']);
      expect(net.get('x').match).toBeNull(); // gioca dalla prossima
      expect(net.get('y').notice).toBe('full');
      b.join('a', 'Bruno');
      net.flush();
      expect(b.seat).toBe(1);
      expect(b.match).toEqual(a.match);
    });

    it('chi è stato tolto deve chiedere di nuovo', () => {
      const { net, a, b } = playing();
      a.remove('b');
      net.flush();
      b.join('a', 'Bruno');
      net.flush();
      expect(b.mode).toBe('asking');
      expect(a.requests).toHaveLength(1);
    });

    it('la partita dopo chi manca non c’è più', () => {
      const { net, a, b } = playing();
      net.cut('b');
      b.deviceGone('a');
      a.start(options);
      net.flush();
      net.back('b');
      expect(b.mode).toBe('guest');
      expect(b.match).toBeNull();
      a.start(options);
      net.flush();
      expect(b.match).toEqual(a.match);
    });
  });

  it('ripulisce i nomi', () => {
    expect(cleanName('  Gatto\u0000\n Matto  ')).toBe('Gatto Matto');
    expect(cleanName('')).toBe('Giocatore');
    expect(cleanName('abcdefghijklmnop')).toHaveLength(12);
  });
});
