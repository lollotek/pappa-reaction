import { joinRoom as joinMqtt } from '@trystero-p2p/mqtt';
import { joinRoom as joinNostr } from '@trystero-p2p/nostr';
import {
  classifyCandidates,
  linkStats,
  networkRoom,
  normalizeCode,
  pickPublicIpv4,
  verdict,
  type LinkStats,
} from './lan';

/**
 * Pagina di prova `/rete/` (fase 0 del multiplayer): i dispositivi aperti su
 * questa pagina nella stessa rete si trovano da soli, si collegano in WebRTC
 * usando solo indirizzi locali e misurano ritardo e pacchetti persi.
 */

const APP_ID = 'priamo-stadium-prova-rete';
/** Solo per scoprire l'IP pubblico: i collegamenti tra dispositivi non lo usano. */
const STUN = 'stun:stun.cloudflare.com:3478';
const LAN_ONLY: RTCConfiguration = { iceServers: [] };
/** Canale negoziato a mano, lontano dagli id usati dalla libreria. */
const CHANNEL_ID = 500;
const MEASURE_MS = 10_000;
const SEND_EVERY_MS = 1000 / 60;
const ECHO_WAIT_MS = 1000;
/** Quanto uno stato di partita al massimo (circa 2 kB). */
const PADDING = 'x'.repeat(2000);
const NOBODY_AFTER_MS = 30_000;

const RELAYS = { nostr: joinNostr, mqtt: joinMqtt } as const;
type Relay = keyof typeof RELAYS;
type AnyRoom = ReturnType<typeof joinNostr>;

interface Peer {
  id: string;
  device: string;
  /** Tempo per trovarsi e collegarsi, per ogni relay (ms). */
  found: Partial<Record<Relay, number>>;
  path: string;
  state: string;
  stats: LinkStats | null;
  /** Collegamenti aperti con questo dispositivo (al massimo uno per relay). */
  links: number;
}

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const startBtn = byId<HTMLButtonElement>('start');
const cameraBtn = byId<HTMLButtonElement>('camera');
const shareBtn = byId<HTMLButtonElement>('share');
const codeInput = byId<HTMLInputElement>('code');
const statusEl = byId('status');
const peersEl = byId('peers');
const reportEl = byId('report');

let rooms: AnyRoom[] = [];
let run = 0;
let camera: MediaStream | null = null;
/** Ogni relay dà ai dispositivi un nome diverso: questo è uguale per tutti. */
const selfId = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16)).join(
  '-',
);
const peers = new Map<string, Peer>();
const info: Record<string, string> = {};
const problems: string[] = [];

startBtn.addEventListener('click', () => void start());
cameraBtn.addEventListener('click', () => void startWithCamera());
shareBtn.addEventListener('click', () => void share());
document.addEventListener('visibilitychange', () => {
  if (document.hidden && rooms.length) problem('Pagina andata in secondo piano durante la prova');
});
render();

/** Alcuni browser mostrano gli indirizzi locali solo dopo il permesso della fotocamera. */
async function startWithCamera(): Promise<void> {
  try {
    camera ??= await navigator.mediaDevices.getUserMedia({ video: true });
  } catch (e) {
    problem(`Fotocamera non disponibile: ${errorText(e)}`);
    return;
  }
  await start();
}

async function start(): Promise<void> {
  const mine = ++run;
  startBtn.disabled = cameraBtn.disabled = true;
  await Promise.all(rooms.map((r) => r.leave().catch(() => {})));
  rooms = [];
  peers.clear();
  problems.length = 0;
  for (const k of Object.keys(info)) delete info[k];
  try {
    if (!window.isSecureContext || !window.RTCPeerConnection)
      throw new Error('serve https e un browser con WebRTC');
    setStatus('Controllo la rete…');
    info['Dispositivo'] = deviceName();
    info['Fotocamera'] = camera ? 'permesso dato' : 'non usata';
    const code = normalizeCode(codeInput.value);
    const [local, wide] = await Promise.all([gather([]), code ? [] : gather([{ urls: STUN }])]);
    const kinds = { mdns: 'sì (nomi .local)', ip: 'sì (IP)', none: 'NESSUNO' };
    info['Indirizzi locali'] = kinds[classifyCandidates(local.map((c) => c.candidate))];
    info['Permesso rete locale'] = await localNetworkPermission();
    let room: string;
    if (code) {
      room = `codice-${code}`;
      info['Stanza'] = `codice ${code}`;
    } else {
      const ip = pickPublicIpv4(wide.filter((c) => c.type === 'srflx').map((c) => c.address ?? ''));
      if (!ip)
        throw new Error('rete non riconosciuta: scrivi lo stesso codice su ogni dispositivo');
      room = await networkRoom(ip);
      // Solo l'inizio: basta per vedere se due dispositivi risultano nella stessa rete.
      info['Stanza'] = `automatica ${room.slice(5, 9)}`;
    }
    setStatus('Cerco altri dispositivi… Apri questa pagina e premi Avvia anche lì.');
    const t0 = performance.now();
    for (const relay of Object.keys(RELAYS) as Relay[]) join(relay, room, t0, mine);
    window.setTimeout(() => {
      if (mine === run && peers.size === 0)
        setStatus('Nessuno trovato finora. Prova con lo stesso codice su tutti i dispositivi.');
    }, NOBODY_AFTER_MS);
  } catch (e) {
    setStatus(`Non riesco a partire: ${errorText(e)}`);
  } finally {
    startBtn.disabled = cameraBtn.disabled = false;
    startBtn.textContent = 'Ripeti';
    render();
  }
}

function join(relay: Relay, roomId: string, t0: number, mine: number): void {
  const room = RELAYS[relay]({ appId: `${APP_ID}-${relay}`, rtcConfig: LAN_ONLY }, roomId);
  rooms.push(room as AnyRoom);
  room.onError((e) => {
    if (mine === run) problem(`${relay}: ${errorText(e)}`);
  });
  room.onPeerJoin(({ peerId }) => {
    const pc = room.getPeers()[peerId]?.connection;
    if (mine !== run || !pc) return;
    if (peers.size === 0) setStatus('Collegato, aspetto la risposta…');
    link(pc, relay, Math.round(performance.now() - t0), mine);
  });
}

/**
 * Canale di prova su un collegamento: risponde sempre all'altro dispositivo e,
 * se è il primo collegamento con lui, fa partire la misura.
 */
function link(pc: RTCPeerConnection, relay: Relay, foundMs: number, mine: number): void {
  const ch = pc.createDataChannel('prova', {
    negotiated: true,
    id: CHANNEL_ID,
    ordered: false,
    maxRetransmits: 0,
  });
  const rtts: number[] = [];
  let peer: Peer | null = null;
  const send = (m: object) => {
    if (ch.readyState === 'open') ch.send(JSON.stringify(m));
  };

  // Il primo saluto può arrivare prima che l'altro abbia aperto il canale: si ripete.
  const hello = window.setInterval(() => send({ k: 'hi', id: selfId, d: deviceName() }), 200);
  ch.addEventListener('message', (e) => {
    const m = JSON.parse(String(e.data)) as { k: string; id?: string; d?: string; t?: number };
    if (m.k === 'ping') send({ k: 'pong', t: m.t });
    else if (m.k === 'pong' && m.t !== undefined) rtts.push(performance.now() - m.t);
    else if (m.k === 'hi' && m.id && !peer && mine === run) {
      const known = peers.get(m.id);
      peer = known ?? {
        id: m.id,
        device: String(m.d).slice(0, 40),
        found: {},
        path: '',
        state: 'misuro per 10 secondi…',
        stats: null,
        links: 0,
      };
      peers.set(m.id, peer);
      peer.found[relay] = foundMs;
      peer.links++;
      setStatus('Dispositivi trovati. Tieni la pagina aperta fino al risultato.');
      if (!known) void measure(peer, pc, ch, send, rtts, mine);
    }
  });
  ch.addEventListener('close', () => {
    window.clearInterval(hello);
    if (!peer || mine !== run) return;
    peer.links--;
    if (peer.links === 0 && !peer.stats) peer.state = 'uscito prima della fine';
    render();
  });
}

/** Pacchetti da 2 kB a 60 al secondo, senza ritrasmissione, come nella partita. */
async function measure(
  peer: Peer,
  pc: RTCPeerConnection,
  ch: RTCDataChannel,
  send: (m: object) => void,
  rtts: readonly number[],
  mine: number,
): Promise<void> {
  let sent = 0;
  const t0 = performance.now();
  await new Promise<void>((done) => {
    const timer = window.setInterval(() => {
      if (performance.now() - t0 >= MEASURE_MS || ch.readyState !== 'open') {
        window.clearInterval(timer);
        done();
        return;
      }
      sent++;
      send({ k: 'ping', t: performance.now(), p: PADDING });
    }, SEND_EVERY_MS);
  });
  const complete = performance.now() - t0 >= MEASURE_MS;
  await new Promise((r) => window.setTimeout(r, ECHO_WAIT_MS));
  if (mine !== run) return;
  peer.path = await selectedPath(pc);
  peer.stats = linkStats(sent, rtts);
  peer.state = complete ? 'finito' : 'collegamento caduto durante la prova';
  render();
}

/** Indirizzi che il browser offre (con STUN anche quello pubblico). */
async function gather(iceServers: RTCIceServer[]): Promise<RTCIceCandidate[]> {
  const pc = new RTCPeerConnection({ iceServers });
  const out: RTCIceCandidate[] = [];
  pc.createDataChannel('x');
  const done = new Promise<void>((r) => {
    pc.addEventListener('icecandidate', (e) => {
      if (e.candidate?.candidate) out.push(e.candidate);
      else if (!e.candidate) r();
    });
    window.setTimeout(r, 5000);
  });
  await pc.setLocalDescription(await pc.createOffer());
  await done;
  pc.close();
  return out;
}

/** Tipo di percorso usato davvero, senza mostrare indirizzi. */
async function selectedPath(pc: RTCPeerConnection): Promise<string> {
  try {
    const all = new Map<string, Record<string, unknown>>();
    (await pc.getStats()).forEach((s) => all.set(s.id, s));
    const list = [...all.values()];
    const chosen = list.find((s) => s.type === 'transport')?.selectedCandidatePairId;
    const pair = chosen
      ? all.get(String(chosen))
      : list.find((s) => s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded');
    const l = all.get(String(pair?.localCandidateId));
    const r = all.get(String(pair?.remoteCandidateId));
    return `${l?.candidateType ?? '?'}/${r?.candidateType ?? '?'} ${l?.protocol ?? ''}`.trim();
  } catch {
    return 'sconosciuto';
  }
}

async function localNetworkPermission(): Promise<string> {
  try {
    return (await navigator.permissions.query({ name: 'local-network' as PermissionName })).state;
  } catch {
    return 'non previsto dal browser';
  }
}

function deviceName(): string {
  const ua = navigator.userAgent;
  const os = /iPhone/.test(ua)
    ? 'iPhone'
    : /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)
      ? 'iPad'
      : /Android/.test(ua)
        ? 'Android'
        : /Windows/.test(ua)
          ? 'Windows'
          : /Macintosh/.test(ua)
            ? 'Mac'
            : 'Altro';
  const m = /(Edg|Firefox|FxiOS|CriOS|SamsungBrowser|Chrome|Version)\w*\/(\d+)/;
  const found =
    /(Edg|SamsungBrowser)\w*\/(\d+)/.exec(ua) ?? m.exec(ua) ?? (['', 'browser', ''] as const);
  const app = window.matchMedia('(display-mode: standalone)').matches ? ' app' : '';
  return `${os} ${found[1].replace('Version', 'Safari')} ${found[2]}${app}`;
}

function errorText(e: unknown): string {
  if (e && typeof e === 'object' && 'message' in e) return String(e.message);
  return String(e);
}

function problem(text: string): void {
  if (!problems.includes(text)) problems.push(text);
  render();
}

function setStatus(text: string): void {
  statusEl.textContent = text;
  render();
}

const ms = (v: number | null) => (v === null ? '–' : `${v.toFixed(v < 10 ? 1 : 0)} ms`);
const VERDICT = { good: 'Ottimo', fair: 'Giocabile', bad: 'Troppo lento o instabile' };

function peerLines(p: Peer): string[] {
  const found = Object.entries(p.found).map(([r, t]) => `${r} ${(t / 1000).toFixed(1)} s`);
  const lines = [`Trovato in: ${found.join(', ') || '–'}`, `Stato: ${p.state}`];
  if (p.stats) {
    const s = p.stats;
    lines.push(
      `Giudizio: ${VERDICT[verdict(s)]}`,
      `Andata e ritorno: tipico ${ms(s.p50)}, 95% ${ms(s.p95)}, massimo ${ms(s.max)}`,
      `Persi: ${(s.loss * 100).toFixed(1)}% di ${s.sent}`,
      `Percorso: ${p.path}`,
    );
  }
  return lines;
}

function render(): void {
  peersEl.replaceChildren(
    ...[...peers.values()].map((p) => {
      const card = document.createElement('section');
      card.className = `peer ${p.stats ? verdict(p.stats) : ''}`;
      const title = document.createElement('h2');
      title.textContent = p.device;
      card.append(title, ...peerLines(p).map(paragraph));
      return card;
    }),
  );
  reportEl.textContent = reportText();
  shareBtn.hidden = Object.keys(info).length === 0;
}

function paragraph(text: string): HTMLElement {
  const p = document.createElement('p');
  p.textContent = text;
  return p;
}

function reportText(): string {
  return [
    ...Object.entries(info).map(([k, v]) => `${k}: ${v}`),
    ...[...peers.values()].flatMap((p) => ['', `→ ${p.device}`, ...peerLines(p)]),
    ...(problems.length ? ['', 'Problemi:', ...problems] : []),
  ].join('\n');
}

async function share(): Promise<void> {
  const text = reportText();
  try {
    if (navigator.share && navigator.maxTouchPoints > 0) await navigator.share({ text });
    else {
      await navigator.clipboard.writeText(text);
      shareBtn.textContent = 'Copiato';
    }
  } catch {
    /* condivisione annullata: il testo resta selezionabile nella pagina */
  }
}
