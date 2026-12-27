import { joinRoom as joinMqtt } from '@trystero-p2p/mqtt';
import { joinRoom as joinNostr } from '@trystero-p2p/nostr';
import { LAN_ONLY } from './discover';
import type { Channel } from './protocol';
import { fromSdp, packQr, readQr, toSdp, type QrLink } from './qrLink';

const APP_ID = 'priamo-stadium';
/** Due relay insieme: se uno non risponde ci si trova con l'altro. */
const RELAYS = { nostr: joinNostr, mqtt: joinMqtt } as const;
type Relay = keyof typeof RELAYS;
type AnyRoom = ReturnType<typeof joinNostr>;

/** Canali negoziati a mano, lontani dagli id usati dalla libreria. */
const FAST_ID = 501;
const SAFE_ID = 502;
/** Saluti: fitti finché l'altro non conferma, poi uno al secondo. */
const HELLO_MS = 200;
const BEAT_EVERY = 5;
/** Senza saluti per questo tempo il dispositivo si considera sparito. */
const SILENCE_MS = 8000;
/** Prefisso dei saluti, che non sono messaggi della lobby né della partita. */
const HELLO = '~';
/** Aggancio con QR: attesa massima degli indirizzi locali. */
const GATHER_MS = 3000;

/**
 * Uscite in corso, di tutta la pagina: la libreria non fa rientrare in una
 * stanza finché non se n'è usciti del tutto (es. lobby chiusa e riaperta subito).
 */
let leaving: Promise<unknown> = Promise.resolve();
function afterLeaving(work: () => Promise<unknown>): void {
  leaving = Promise.allSettled([leaving, work()]);
}

export interface NetworkEvents {
  deviceJoined(id: string): void;
  deviceGone(id: string): void;
  message(id: string, channel: Channel, text: string): void;
}

/** Primo QR, di chi ospita: aspetta la risposta dell'altro dispositivo. */
export interface QrOffer {
  text: string;
  accept(answer: string): Promise<void>;
  /** Rinuncia, se non ci si è già collegati. */
  cancel(): void;
}

/** Secondo QR, di chi entra. */
export interface QrAnswer {
  text: string;
  code: string;
  cancel(): void;
}

/**
 * Dispositivi raggiungibili nella rete locale. Li trova con i relay pubblici
 * e ci parla in WebRTC diretto. Lo stesso dispositivo può arrivare da più
 * strade (due relay, stanza della rete e del codice): qui conta una volta.
 */
export class LanNetwork {
  /** Nome di questo dispositivo, nuovo a ogni apertura. */
  readonly id = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
  private readonly rooms = new Map<string, AnyRoom[]>();
  private readonly devices = new Map<string, Wire[]>();
  /** Collegamenti fatti coi QR: non hanno una stanza che li chiuda. */
  private readonly byHand = new Set<RTCPeerConnection>();
  private closed = false;

  constructor(private readonly events: NetworkEvents) {}

  join(roomId: string): void {
    if (this.closed || this.rooms.has(roomId)) return;
    const rooms: AnyRoom[] = [];
    this.rooms.set(roomId, rooms);
    void leaving.then(() => {
      // Nel frattempo si può essere usciti (o rientrati, con un elenco nuovo).
      if (this.rooms.get(roomId) !== rooms) return;
      for (const relay of Object.keys(RELAYS) as Relay[]) {
        try {
          rooms.push(this.enter(relay, roomId));
        } catch (e) {
          console.warn(`Rete: ${relay} non disponibile`, e);
        }
      }
    });
  }

  leave(roomId: string): void {
    const rooms = this.rooms.get(roomId);
    this.rooms.delete(roomId);
    if (rooms?.length) afterLeaving(() => Promise.allSettled(rooms.map((r) => r.leave())));
  }

  /** Chiude tutto, lasciando agli ultimi messaggi `graceMs` per partire. */
  close(graceMs = 0): void {
    if (this.closed) return;
    this.closed = true;
    const rooms = [...this.rooms.values()];
    this.rooms.clear();
    afterLeaving(async () => {
      await new Promise((r) => window.setTimeout(r, graceMs));
      for (const wires of this.devices.values()) wires.forEach((w) => w.stop());
      this.devices.clear();
      this.byHand.forEach((pc) => pc.close());
      await Promise.allSettled(rooms.flat().map((r) => r.leave()));
    });
  }

  private enter(relay: Relay, roomId: string): AnyRoom {
    const room = RELAYS[relay](
      { appId: `${APP_ID}-${relay}`, rtcConfig: LAN_ONLY },
      roomId,
    ) as AnyRoom;
    room.onPeerJoin(({ peerId }) => {
      const pc = room.getPeers()[peerId]?.connection;
      if (pc && !this.closed) this.wire(pc);
    });
    return room;
  }

  /** `false` se il dispositivo non è (più) raggiungibile. */
  send(id: string, channel: Channel, text: string): boolean {
    const wire = this.devices.get(id)?.[0];
    wire?.send(channel, text);
    return wire !== undefined;
  }

  // ---------------------------------------------------------------- QR

  async offer(code: string): Promise<QrOffer> {
    const { pc, cancel } = this.manual();
    try {
      await pc.setLocalDescription(await pc.createOffer());
      const text = await describe(pc, 'offer', code);
      const accept = async (answer: string) => {
        const link = readQr(answer);
        if (link?.kind !== 'answer') throw new Error('QR non valido');
        await pc.setRemoteDescription({ type: 'answer', sdp: toSdp(link) });
      };
      return { text, accept, cancel };
    } catch (e) {
      cancel();
      throw e;
    }
  }

  async answer(offer: string): Promise<QrAnswer> {
    const link = readQr(offer);
    if (link?.kind !== 'offer') throw new Error('QR non valido');
    const { pc, cancel } = this.manual();
    try {
      await pc.setRemoteDescription({ type: 'offer', sdp: toSdp(link) });
      await pc.setLocalDescription(await pc.createAnswer());
      return { text: await describe(pc, 'answer', link.code), code: link.code, cancel };
    } catch (e) {
      cancel();
      throw e;
    }
  }

  private manual(): { pc: RTCPeerConnection; cancel: () => void } {
    const pc = new RTCPeerConnection(LAN_ONLY);
    this.byHand.add(pc);
    const wire = this.wire(pc);
    const cancel = () => {
      if (wire.linked) return;
      wire.stop();
      pc.close();
      this.byHand.delete(pc);
    };
    return { pc, cancel };
  }

  private wire(pc: RTCPeerConnection): Wire {
    const wire: Wire = new Wire(pc, this.id, {
      up: (id) => {
        if (this.closed || id === this.id) return;
        const wires = this.devices.get(id);
        if (wires) wires.push(wire);
        else {
          this.devices.set(id, [wire]);
          this.events.deviceJoined(id);
        }
      },
      down: (id) => {
        const left = this.devices.get(id)?.filter((w) => w !== wire);
        if (!left) return;
        if (left.length > 0) {
          this.devices.set(id, left);
          return;
        }
        this.devices.delete(id);
        if (!this.closed) this.events.deviceGone(id);
      },
      message: (id, channel, text) => {
        if (this.devices.has(id)) this.events.message(id, channel, text);
      },
    });
    return wire;
  }
}

/** Testo del QR, quando il browser ha finito di elencare i suoi indirizzi. */
async function describe(
  pc: RTCPeerConnection,
  kind: QrLink['kind'],
  code: string,
): Promise<string> {
  await new Promise<void>((done) => {
    if (pc.iceGatheringState === 'complete') return done();
    pc.addEventListener('icegatheringstatechange', () => {
      if (pc.iceGatheringState === 'complete') done();
    });
    window.setTimeout(done, GATHER_MS);
  });
  const link = fromSdp(pc.localDescription?.sdp ?? '', kind, code);
  if (!link) throw new Error('Nessun indirizzo locale');
  return packQr(link);
}

interface WireEvents {
  up(id: string): void;
  down(id: string): void;
  message(id: string, channel: Channel, text: string): void;
}

/** Un collegamento WebRTC coi suoi due canali e i saluti che lo tengono d'occhio. */
class Wire {
  private readonly channels: Record<Channel, RTCDataChannel>;
  private peer: string | null = null;
  /** L'altro ha ricevuto i nostri saluti. */
  private seen = false;
  private heardAt = 0;
  private ticks = 0;
  /** Messaggi arrivati prima di sapere da chi. */
  private early: [Channel, string][] = [];
  private readonly timer: number;

  constructor(
    pc: RTCPeerConnection,
    private readonly self: string,
    private readonly events: WireEvents,
  ) {
    this.channels = {
      fast: pc.createDataChannel('fast', {
        negotiated: true,
        id: FAST_ID,
        ordered: false,
        maxRetransmits: 0,
      }),
      safe: pc.createDataChannel('safe', { negotiated: true, id: SAFE_ID }),
    };
    for (const channel of ['fast', 'safe'] as const) {
      const ch = this.channels[channel];
      ch.addEventListener('message', (e) => this.receive(channel, String(e.data)));
      ch.addEventListener('close', () => this.stop());
    }
    this.timer = window.setInterval(() => this.tick(), HELLO_MS);
  }

  send(channel: Channel, text: string): void {
    const ch = this.channels[channel];
    if (ch.readyState !== 'open') return;
    try {
      ch.send(text);
    } catch {
      /* coda piena o canale in chiusura: se cade del tutto lo dicono i saluti */
    }
  }

  /** Collegato almeno una volta. */
  get linked(): boolean {
    return this.heardAt > 0;
  }

  stop(): void {
    window.clearInterval(this.timer);
    this.drop();
  }

  private drop(): void {
    const id = this.peer;
    this.peer = null;
    this.seen = false;
    if (id) this.events.down(id);
  }

  private tick(): void {
    // Non si chiude: se torna a farsi sentire (telefono riacceso), ricompare.
    if (this.peer && performance.now() - this.heardAt > SILENCE_MS) this.drop();
    if (this.seen && this.ticks++ % BEAT_EVERY !== 0) return;
    this.send('fast', HELLO + JSON.stringify({ id: this.self, seen: this.peer !== null }));
  }

  private receive(channel: Channel, text: string): void {
    if (channel === 'fast' && text.startsWith(HELLO)) return this.onHello(text.slice(1));
    if (this.peer) this.events.message(this.peer, channel, text);
    else if (channel === 'safe' && this.early.length < 50) this.early.push([channel, text]);
  }

  private onHello(text: string): void {
    let m: { id?: unknown; seen?: unknown };
    try {
      m = JSON.parse(text) as typeof m;
    } catch {
      return;
    }
    // `safe` si apre insieme a `fast`: finché non c'è, si aspetta il prossimo saluto.
    if (typeof m?.id !== 'string' || this.channels.safe.readyState !== 'open') return;
    this.heardAt = performance.now();
    this.seen = m.seen === true;
    if (this.peer) return;
    this.peer = m.id;
    this.events.up(m.id);
    const early = this.early;
    this.early = [];
    for (const [channel, data] of early) this.events.message(m.id, channel, data);
  }
}
