import { describe, expect, it } from 'vitest';
import {
  classifyCandidates,
  linkStats,
  networkRoom,
  normalizeCode,
  pickPublicIpv4,
  verdict,
} from '../src/net/lan';

describe('stanza della rete locale', () => {
  it('ripulisce il codice scritto a mano', () => {
    expect(normalizeCode(' gat-to 7')).toBe('GATTO7');
    expect(normalizeCode('abcdefghilmn')).toHaveLength(8);
    expect(normalizeCode(' - ')).toBe('');
  });

  it('usa solo l’IPv4 pubblico', () => {
    expect(pickPublicIpv4(['2001:db8::1', '203.0.113.7'])).toBe('203.0.113.7');
    expect(pickPublicIpv4(['2001:db8::1', ''])).toBeNull();
  });

  it('stessa rete = stessa stanza, senza IP in chiaro', async () => {
    const a = await networkRoom('203.0.113.7');
    expect(await networkRoom('203.0.113.7')).toBe(a);
    expect(await networkRoom('203.0.113.8')).not.toBe(a);
    expect(a).toMatch(/^rete-[0-9a-f]{16}$/);
  });

  it('riconosce gli indirizzi locali', () => {
    const mdns = 'candidate:1 1 udp 2113937151 1f4712db-ea17.local 5000 typ host';
    const ip = 'candidate:1 1 udp 2113937151 192.168.1.5 5000 typ host';
    const pub = 'candidate:2 1 udp 1677729535 203.0.113.7 5000 typ srflx raddr 0.0.0.0 rport 0';
    expect(classifyCandidates([mdns])).toBe('mdns');
    expect(classifyCandidates([mdns, ip])).toBe('ip');
    expect(classifyCandidates([pub])).toBe('none');
  });
});

describe('misure del collegamento', () => {
  it('calcola percentili e pacchetti persi', () => {
    const s = linkStats(
      200,
      Array.from({ length: 100 }, (_, i) => 100 - i),
    );
    expect(s).toEqual({ sent: 200, received: 100, loss: 0.5, p50: 50, p95: 95, max: 100 });
  });

  it('senza risposte non inventa tempi', () => {
    expect(linkStats(10, [])).toMatchObject({ loss: 1, p50: null, p95: null });
  });

  it('giudica il collegamento', () => {
    const fill = (n: number, v: number) => Array.from({ length: n }, () => v);
    expect(verdict(linkStats(100, fill(100, 20)))).toBe('good');
    expect(verdict(linkStats(100, fill(95, 20)))).toBe('fair');
    expect(verdict(linkStats(100, fill(100, 150)))).toBe('fair');
    expect(verdict(linkStats(100, fill(100, 250)))).toBe('bad');
    expect(verdict(linkStats(100, fill(80, 20)))).toBe('bad');
    expect(verdict(linkStats(100, []))).toBe('bad');
  });
});
