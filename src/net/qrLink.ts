/**
 * Aggancio con due QR, senza internet: il primo dispositivo mostra come
 * raggiungerlo, il secondo risponde, e il collegamento WebRTC parte senza
 * passare da nessun relay. Qui c'è solo il testo dei QR: il minimo che serve a
 * ricostruire la descrizione WebRTC, perché il QR resti facile da leggere.
 */
export interface QrLink {
  kind: 'offer' | 'answer';
  /** Codice della stanza, per entrarci appena collegati. */
  code: string;
  ufrag: string;
  pwd: string;
  /** Impronta del certificato: 32 coppie esadecimali separate da ":". */
  fingerprint: string;
  addresses: { host: string; port: number }[];
}

const MARK = 'PRIAMO1';
const MAX_ADDRESSES = 3;
const MAX_TEXT = 600;

const ICE = /^[A-Za-z0-9+/]+$/;
const HOST = /^(\d{1,3}(\.\d{1,3}){3}|[0-9a-f:]{3,45}|[0-9a-f-]{36}\.local)$/i;

export function packQr(l: QrLink): string {
  const fp = btoa(
    String.fromCharCode(...l.fingerprint.split(':').map((h) => Number.parseInt(h, 16))),
  );
  const kind = l.kind === 'offer' ? 'O' : 'R';
  const addresses = l.addresses.map((a) => `${a.host},${a.port}`);
  return [MARK, kind, l.code, l.ufrag, l.pwd, fp, ...addresses].join('|');
}

/** Testo di un QR qualsiasi, controllato; `null` se non è nostro o è rovinato. */
export function readQr(text: string): QrLink | null {
  if (text.length > MAX_TEXT) return null;
  const [mark, kind, code, ufrag, pwd, fp, ...rest] = text.split('|');
  if (mark !== MARK || (kind !== 'O' && kind !== 'R') || !/^[A-Z0-9]{1,8}$/.test(code)) return null;
  if (!ICE.test(ufrag ?? '') || ufrag.length < 4 || !ICE.test(pwd ?? '') || pwd.length < 22)
    return null;
  let bytes: string;
  try {
    bytes = atob(fp);
  } catch {
    return null;
  }
  if (bytes.length !== 32 || rest.length === 0 || rest.length > MAX_ADDRESSES) return null;
  const addresses = rest.map((a) => {
    const [host, port] = a.split(',');
    return { host, port: Number(port) };
  });
  if (!addresses.every((a) => HOST.test(a.host) && Number.isInteger(a.port) && a.port > 0))
    return null;
  if (addresses.some((a) => a.port > 65535)) return null;
  const fingerprint = Array.from(bytes, (c) => c.charCodeAt(0).toString(16).padStart(2, '0'))
    .join(':')
    .toUpperCase();
  return { kind: kind === 'O' ? 'offer' : 'answer', code, ufrag, pwd, fingerprint, addresses };
}

/** Dalla descrizione WebRTC locale a quel che va nel QR. */
export function fromSdp(sdp: string, kind: QrLink['kind'], code: string): QrLink | null {
  const field = (name: string) => new RegExp(`^a=${name}:(.+?)\\s*$`, 'm').exec(sdp)?.[1];
  const ufrag = field('ice-ufrag');
  const pwd = field('ice-pwd');
  const fingerprint = field('fingerprint')?.replace(/^sha-256 /i, '');
  if (!ufrag || !pwd || !fingerprint) return null;
  const addresses = [...sdp.matchAll(/^a=candidate:\S+ 1 udp \d+ (\S+) (\d+) typ host/gim)]
    .map((m) => ({ host: m[1], port: Number(m[2]) }))
    .filter((a) => HOST.test(a.host))
    // Prima IPv4 e nomi .local: gli IPv6 allungano il QR e servono di rado.
    .sort((a, b) => Number(a.host.includes(':')) - Number(b.host.includes(':')))
    .slice(0, MAX_ADDRESSES);
  return addresses.length ? { kind, code, ufrag, pwd, fingerprint, addresses } : null;
}

/** Descrizione WebRTC con il solo canale dati. */
export function toSdp(l: QrLink): string {
  return [
    'v=0',
    'o=- 1 1 IN IP4 127.0.0.1',
    's=-',
    't=0 0',
    'a=group:BUNDLE 0',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
    'c=IN IP4 0.0.0.0',
    `a=ice-ufrag:${l.ufrag}`,
    `a=ice-pwd:${l.pwd}`,
    `a=fingerprint:sha-256 ${l.fingerprint}`,
    `a=setup:${l.kind === 'offer' ? 'actpass' : 'active'}`,
    'a=mid:0',
    'a=sctp-port:5000',
    'a=max-message-size:262144',
    ...l.addresses.map(
      (a, i) =>
        `a=candidate:${i + 1} 1 udp ${2113937151 - i} ${a.host} ${a.port} typ host generation 0`,
    ),
    '',
  ].join('\r\n');
}
