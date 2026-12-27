import { describe, expect, it } from 'vitest';
import { fromSdp, packQr, readQr, toSdp, type QrLink } from '../src/net/qrLink';

const FP = Array.from({ length: 32 }, (_, i) => (i * 7 + 3).toString(16).padStart(2, '0'))
  .join(':')
  .toUpperCase();
const SDP = [
  'v=0',
  'o=- 4611 2 IN IP4 127.0.0.1',
  's=-',
  't=0 0',
  'm=application 50000 UDP/DTLS/SCTP webrtc-datachannel',
  'a=candidate:1 1 udp 2113937151 2001:db8::7 50001 typ host generation 0',
  'a=candidate:2 1 udp 2113937152 192.168.1.23 50002 typ host generation 0',
  'a=candidate:3 1 tcp 1518280447 192.168.1.23 9 typ host tcptype active',
  'a=candidate:4 1 udp 2113937153 0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0.local 50003 typ host',
  'a=ice-ufrag:a+/9',
  'a=ice-pwd:abcdefghijklmnopqrstuv+/',
  `a=fingerprint:sha-256 ${FP}`,
  'a=setup:actpass',
  '',
].join('\r\n');

describe('aggancio con QR', () => {
  it('dal collegamento al QR e ritorno', () => {
    const link = fromSdp(SDP, 'offer', 'GATT')!;
    expect(link.addresses).toEqual([
      { host: '192.168.1.23', port: 50002 },
      { host: '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0.local', port: 50003 },
      { host: '2001:db8::7', port: 50001 },
    ]);
    const text = packQr(link);
    expect(text.length).toBeLessThan(260); // resta un QR facile da inquadrare
    expect(readQr(text)).toEqual(link);
    expect(fromSdp(toSdp(link), 'offer', 'GATT')).toEqual(link);
    expect(toSdp({ ...link, kind: 'answer' })).toContain('a=setup:active');
  });

  it('scarta i QR di altri e quelli manomessi', () => {
    const link = fromSdp(SDP, 'answer', 'GATT') as QrLink;
    const ok = packQr(link);
    expect(readQr(ok)?.kind).toBe('answer');
    for (const bad of [
      '',
      'https://example.com',
      ok.replace('PRIAMO1', 'PRIAMO9'),
      ok.replace('|R|', '|X|'),
      ok.replace('a+/9', 'a\r\na=x'),
      ok.replace('192.168.1.23', 'evil.example.com'),
      ok.replace(',50002', ',99999'),
      ok.replace(',50002', ',5\r\na=x'),
      ok.split('|').slice(0, 6).join('|'),
      ok + '|1.2.3.4,5'.repeat(3),
    ])
      expect(readQr(bad), bad).toBeNull();
    expect(fromSdp('v=0', 'offer', 'GATT')).toBeNull();
  });
});
