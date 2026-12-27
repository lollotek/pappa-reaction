import { GAMES, type GameId } from '../games/registry';
import { normalizeCode } from './lan';
import { readSetup, type NetOptions, type NetSetup } from './setup';
import { PROTOCOL_VERSION } from './protocol';

/**
 * La stanza prima della partita: chi ospita, chi entra, chi prende quale
 * gatto. Solo logica e messaggi, senza grafica né rete vera: i dispositivi
 * raggiungibili li annuncia `LanNetwork` e i messaggi escono da `send`.
 *
 * Comanda chi ospita: gli altri chiedono, lui decide e manda a tutti la
 * stanza aggiornata.
 */
export const SEATS = 4;
/** Lettere facili da dettare: senza I e O, che si confondono con 1 e 0. */
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
export const CODE_LENGTH = 4;
const NAME_LENGTH = 12;
const MAX_REQUESTS = 6;
const MAX_TEXT = 4096;

export interface Seat {
  id: string;
  name: string;
}

export interface RoomState {
  host: string;
  code: string;
  game: GameId;
  /** Un posto per gatto; `null` = CPU. */
  seats: (Seat | null)[];
  /** Partita in corso: chi entra adesso gioca dalla prossima. */
  playing: boolean;
}

/** Annuncio di una stanza a chi è nella stessa rete (senza il codice). */
export interface RoomAd {
  name: string;
  game: GameId;
  free: number;
  version: number;
  /** Partita in corso: chi c'era può sempre rientrare. */
  playing: boolean;
}

/** Chi è stato ammesso, con la chiave segreta del suo dispositivo per farlo rientrare. */
interface Member extends Seat {
  key: string;
  seat: number;
  gone: boolean;
  /** Uscito apposta: rientra solo se lo chiede. */
  left: boolean;
}

export type Notice =
  'refused' | 'full' | 'version' | 'closed' | 'removed' | 'hostGone' | 'notFound';

type Message =
  | { k: 'room'; ad: RoomAd | null }
  /** Chi c'è? Chi ospita risponde con l'annuncio. */
  | { k: 'who' }
  | { k: 'join'; name: string; code: string | null; version: number; key: string }
  | { k: 'lobby'; room: RoomState }
  | { k: 'no'; why: 'refused' | 'full' | 'version' | 'code' }
  | { k: 'seat'; seat: number }
  | { k: 'start'; setup: NetSetup }
  | { k: 'end' }
  /** Da un ospite: esco. Da chi ospita: la stanza chiude o sei stato tolto. */
  | { k: 'bye'; why: 'closed' | 'removed' };

export type LobbyMode = 'idle' | 'asking' | 'host' | 'guest';

export class Lobby {
  mode: LobbyMode = 'idle';
  room: RoomState | null = null;
  /** Solo per chi ospita: chi chiede di entrare. */
  requests: Seat[] = [];
  /** Perché si è tornati fuori, da mostrare una volta. */
  notice: Notice | null = null;
  /** Codice cercato, se si sta entrando col codice. */
  searching: string | null = null;
  /** Partita che questo dispositivo sta giocando; un oggetto nuovo a ogni rivincita. */
  match: NetSetup | null = null;
  /** Dispositivo di ogni gatto nella partita in corso. */
  matchIds: (string | null)[] = [];
  private nextMatch: number;
  private readonly ads = new Map<string, RoomAd>();
  private readonly devices = new Set<string>();
  /** Chi ha ricevuto la nostra richiesta: solo lui può farci entrare. */
  private asked = new Set<string>();
  private name = '';
  /** Solo per chi ospita: chi è passato dalla stanza, per chiave. */
  private readonly members = new Map<string, Member>();
  private readonly requestKeys = new Map<string, string>();
  /** Chi ospitava la partita persa: se torna, si rientra da soli. */
  comeBack: string | null = null;

  constructor(
    readonly self: string,
    private readonly send: (id: string, text: string) => void,
    private readonly onChange: () => void = () => {},
    private readonly random: () => number = Math.random,
    /** Chiave segreta di questo dispositivo: resta la stessa se la pagina si ricarica. */
    private readonly key: string = self,
  ) {
    // Non da 1: una stanza rifatta dallo stesso dispositivo non deve riusare i numeri.
    this.nextMatch = 1 + Math.floor(random() * 1e6);
  }

  /** Stanze aperte qui vicino. */
  get nearby(): { id: string; ad: RoomAd }[] {
    return [...this.ads].map(([id, ad]) => ({ id, ad }));
  }

  /** Il proprio posto (= gatto), −1 se fuori. */
  get seat(): number {
    return this.room?.seats.findIndex((s) => s?.id === this.self) ?? -1;
  }

  // ---------------------------------------------------------------- rete

  deviceJoined(id: string): void {
    this.devices.add(id);
    if (this.mode !== 'host') return this.tell(id, { k: 'who' });
    const member = [...this.members.values()].find((m) => m.id === id && m.gone && !m.left);
    if (member) this.seatMember(member, id, member.name);
    else this.tell(id, { k: 'room', ad: this.ad() });
  }

  deviceGone(id: string): void {
    this.devices.delete(id);
    this.ads.delete(id);
    if (this.mode === 'host') {
      this.requests = this.requests.filter((r) => r.id !== id);
      this.vacate(id);
    } else if (this.mode === 'guest' && this.room?.host === id) {
      this.clear();
      this.notice = 'hostGone';
      this.comeBack = id;
    } else if (this.mode === 'asking' && this.asked.delete(id) && this.searching === null) {
      return this.reset('hostGone');
    }
    this.onChange();
  }

  receive(from: string, text: string): void {
    const m = read(text);
    if (!m || !this.devices.has(from)) return;
    switch (m.k) {
      case 'who':
        if (this.mode === 'host') this.tell(from, { k: 'room', ad: this.ad() });
        return;
      case 'room':
        return this.onAd(from, m.ad);
      case 'join':
        return this.onJoin(from, m);
      case 'seat':
        if (this.mode === 'host' && this.move(from, m.seat)) this.publish();
        return;
      case 'lobby':
        // La stanza la racconta solo chi la ospita, e solo a chi ha chiesto di entrare.
        if (m.room.host !== from || !this.asked.has(from)) return;
        if (!m.room.seats.some((s) => s?.id === this.self)) return;
        if (this.mode === 'asking') this.mode = 'guest';
        if (this.mode !== 'guest' || (this.room && this.room.host !== from)) return;
        this.asked = new Set([from]);
        this.searching = null;
        this.room = m.room;
        return this.onChange();
      case 'start':
        if (this.mode !== 'guest' || this.room?.host !== from || this.seat < 0) return;
        if (m.setup.players[this.seat] !== 'human') return;
        // Rientrati nella stessa partita senza averla chiusa: si continua.
        if (this.match?.match !== m.setup.match) this.match = m.setup;
        this.matchIds = this.room.seats.map((s) => s?.id ?? null);
        return this.onChange();
      case 'end':
        if (this.mode !== 'guest' || this.room?.host !== from) return;
        this.match = null;
        return this.onChange();
      case 'no':
        // Col codice si chiede a tutti: "codice sbagliato" vuol dire che non è quella.
        if (this.mode !== 'asking' || m.why === 'code' || !this.asked.has(from)) return;
        return this.reset(m.why);
      case 'bye':
        if (this.mode === 'host') {
          this.requests = this.requests.filter((r) => r.id !== from);
          this.vacate(from, true);
          return this.onChange();
        }
        if (this.asked.has(from) && (this.mode === 'guest' || this.searching === null))
          this.reset(m.why);
    }
  }

  private onAd(from: string, ad: RoomAd | null): void {
    if (ad) this.ads.set(from, ad);
    else this.ads.delete(from);
    if (ad && this.mode === 'asking' && this.searching !== null) this.ask(from, this.searching);
    if (ad && this.mode === 'idle' && this.comeBack === from) return this.join(from, this.name);
    this.onChange();
  }

  private onJoin(from: string, m: Extract<Message, { k: 'join' }>): void {
    const room = this.room;
    if (this.mode !== 'host' || !room) return;
    if (m.code !== null && m.code !== room.code) return this.tell(from, { k: 'no', why: 'code' });
    if (m.version !== PROTOCOL_VERSION) return this.tell(from, { k: 'no', why: 'version' });
    const at = room.seats.findIndex((s) => s?.id === from);
    if (at >= 0) {
      this.tell(from, { k: 'lobby', room });
      return this.resume(at);
    }
    const key = m.key || from;
    const member = this.members.get(key);
    if (member) {
      // Pagina ricaricata prima che il vecchio collegamento risultasse perso.
      if (!member.gone) {
        this.tell(member.id, { k: 'bye', why: 'removed' });
        this.vacate(member.id);
      }
      return this.seatMember(member, from, m.name);
    }
    if (this.freeSeat() < 0) return this.tell(from, { k: 'no', why: 'full' });
    const guest = { id: from, name: m.name };
    this.requestKeys.set(from, key);
    // Chi conosce il codice è stato invitato; gli altri aspettano un sì.
    if (m.code !== null) return this.admit(guest);
    if (this.requests.some((r) => r.id === from)) return;
    if (this.requests.length >= MAX_REQUESTS) return this.tell(from, { k: 'no', why: 'full' });
    this.requests.push(guest);
    this.onChange();
  }

  // ---------------------------------------------------------------- chi ospita

  host(name: string, game: GameId): void {
    this.clear();
    this.mode = 'host';
    this.name = cleanName(name);
    const letter = () => CODE_LETTERS[Math.floor(this.random() * CODE_LETTERS.length)];
    this.room = {
      host: this.self,
      code: Array.from({ length: CODE_LENGTH }, letter).join(''),
      game,
      seats: [{ id: this.self, name: this.name }, ...Array<null>(SEATS - 1).fill(null)],
      playing: false,
    };
    this.publish();
  }

  setGame(game: GameId): void {
    if (this.mode !== 'host' || !this.room) return;
    this.room = { ...this.room, game };
    this.publish();
  }

  /** Partita nuova o rivincita, con chi c'è adesso nella stanza. */
  start(options: NetOptions): void {
    if (this.mode !== 'host' || !this.room) return;
    this.room = { ...this.room, playing: true };
    // Prima la stanza (chi è seduto dove), poi la partita.
    this.publish();
    const { seats, game } = this.room;
    this.match = {
      match: this.nextMatch++,
      game,
      seed: Math.floor(this.random() * 2 ** 32),
      host: this.seat,
      players: seats.map((s) => (s ? 'human' : 'cpu')),
      names: seats.map((s) => s?.name ?? null),
      options,
    };
    this.matchIds = seats.map((s) => s?.id ?? null);
    for (const s of seats)
      if (s && s.id !== this.self) this.tell(s.id, { k: 'start', setup: this.match });
    this.onChange();
  }

  /** Tutti di nuovo nella stanza. */
  endMatch(): void {
    if (this.mode !== 'host' || !this.room || !this.match) return;
    this.match = null;
    for (const s of this.room.seats) if (s && s.id !== this.self) this.tell(s.id, { k: 'end' });
    this.room = { ...this.room, playing: false };
    this.publish();
  }

  accept(id: string): void {
    const guest = this.requests.find((r) => r.id === id);
    if (guest) this.admit(guest);
  }

  refuse(id: string): void {
    if (!this.requests.some((r) => r.id === id)) return;
    this.requests = this.requests.filter((r) => r.id !== id);
    this.tell(id, { k: 'no', why: 'refused' });
    this.onChange();
  }

  /** Toglie un giocatore dalla stanza. */
  remove(id: string): void {
    if (this.mode !== 'host' || id === this.self) return;
    if (!this.room?.seats.some((s) => s?.id === id)) return;
    this.tell(id, { k: 'bye', why: 'removed' });
    this.vacate(id);
    for (const [key, m] of this.members) if (m.id === id) this.members.delete(key);
  }

  private admit(guest: Seat): void {
    if (!this.room) return;
    this.requests = this.requests.filter((r) => r.id !== guest.id);
    const seat = this.freeSeat();
    const key = this.requestKeys.get(guest.id) ?? guest.id;
    this.requestKeys.delete(guest.id);
    this.sit({ ...guest, key, seat, gone: false, left: false });
  }

  /** Chi era già stato ammesso riprende il suo gatto, senza chiedere di nuovo. */
  private seatMember(m: Member, id: string, name: string): void {
    const seat = this.room?.seats[m.seat] === null ? m.seat : this.freeSeat();
    this.sit({ key: m.key, id, name, seat, gone: false, left: false });
  }

  private sit(m: Member): void {
    if (!this.room) return;
    if (m.seat < 0) {
      this.tell(m.id, { k: 'no', why: 'full' });
      return this.onChange();
    }
    this.members.set(m.key, m);
    const seats = [...this.room.seats];
    seats[m.seat] = { id: m.id, name: m.name };
    this.room = { ...this.room, seats };
    if (this.match?.players[m.seat] === 'human')
      this.matchIds = this.matchIds.map((id, i) => (i === m.seat ? m.id : id));
    this.publish();
    this.resume(m.seat);
  }

  /** Partita in corso a chi rientra: ricomincia da dove si trova adesso. */
  private resume(seat: number): void {
    const id = this.room?.seats[seat]?.id;
    if (id && this.match?.players[seat] === 'human')
      this.tell(id, { k: 'start', setup: this.match });
  }

  /** Gatti di chi manca dalla partita in corso: restano suoi fino alla fine. */
  private reserved(seat: number): boolean {
    return this.match?.players[seat] === 'human' && this.room?.seats[seat] === null;
  }

  private freeSeat(): number {
    return this.room?.seats.findIndex((s, i) => s === null && !this.reserved(i)) ?? -1;
  }

  private vacate(id: string, left = false): void {
    const seat = this.room?.seats.findIndex((s) => s?.id === id) ?? -1;
    if (!this.room || seat < 0) return;
    for (const m of this.members.values())
      if (m.id === id) Object.assign(m, { seat, gone: true, left });
    this.room = { ...this.room, seats: this.room.seats.map((s) => (s?.id === id ? null : s)) };
    this.publish();
  }

  /** Sposta un giocatore su un gatto libero. */
  private move(id: string, to: number): boolean {
    const room = this.room;
    const from = room?.seats.findIndex((s) => s?.id === id) ?? -1;
    if (!room || room.playing || from < 0 || room.seats[to] !== null) return false;
    const seats = [...room.seats];
    [seats[from], seats[to]] = [null, seats[from]];
    this.room = { ...room, seats };
    return true;
  }

  private ad(): RoomAd | null {
    if (this.mode !== 'host' || !this.room) return null;
    const { seats, game, playing } = this.room;
    const free = seats.filter((s, i) => s === null && !this.reserved(i)).length;
    return { name: this.name, game, free, version: PROTOCOL_VERSION, playing };
  }

  /** Stanza a chi è dentro, annuncio a tutti. */
  private publish(): void {
    const ad = this.ad();
    for (const id of this.devices) this.tell(id, { k: 'room', ad });
    for (const s of this.room?.seats ?? [])
      if (s && s.id !== this.self) this.tell(s.id, { k: 'lobby', room: this.room! });
    this.onChange();
  }

  // ---------------------------------------------------------------- chi entra

  /** Chiede di entrare in una stanza dell'elenco: chi ospita deve accettare. */
  join(hostId: string, name: string): void {
    if (!this.ads.has(hostId)) return;
    this.clear();
    this.mode = 'asking';
    this.name = cleanName(name);
    this.ask(hostId, null);
    this.onChange();
  }

  /** Entra col codice: si chiede a ogni stanza, ora e man mano che compaiono. */
  joinCode(code: string, name: string): void {
    this.clear();
    this.mode = 'asking';
    this.name = cleanName(name);
    this.searching = normalizeCode(code);
    for (const id of this.ads.keys()) this.ask(id, this.searching);
    this.onChange();
  }

  /** Nessuna risposta in tempo utile. */
  giveUp(): void {
    if (this.mode === 'asking') this.leave('notFound');
  }

  chooseSeat(seat: number): void {
    if (this.mode === 'host') {
      if (this.move(this.self, seat)) this.publish();
    } else if (this.mode === 'guest' && this.room) {
      this.tell(this.room.host, { k: 'seat', seat });
    }
  }

  /** Esce dalla stanza (chi ospita la chiude) o ritira la richiesta. */
  leave(notice: Notice | null = null): void {
    if (this.mode === 'host') {
      const inside = [...(this.room?.seats ?? []), ...this.requests];
      for (const s of inside)
        if (s && s.id !== this.self) this.tell(s.id, { k: 'bye', why: 'closed' });
      for (const id of this.devices) this.tell(id, { k: 'room', ad: null });
    } else {
      for (const id of this.asked) this.tell(id, { k: 'bye', why: 'closed' });
    }
    this.reset(notice);
  }

  private ask(id: string, code: string | null): void {
    if (this.asked.has(id)) return;
    this.asked.add(id);
    this.tell(id, { k: 'join', name: this.name, code, version: PROTOCOL_VERSION, key: this.key });
  }

  private reset(notice: Notice | null): void {
    this.clear();
    this.notice = notice;
    this.onChange();
  }

  private clear(): void {
    this.mode = 'idle';
    this.room = null;
    this.match = null;
    this.matchIds = [];
    this.requests = [];
    this.searching = null;
    this.asked = new Set();
    this.notice = null;
    this.comeBack = null;
    this.members.clear();
    this.requestKeys.clear();
  }

  private tell(id: string, m: Message): void {
    this.send(id, JSON.stringify(m));
  }
}

/** Nome mostrato agli altri: corto, senza caratteri di controllo. */
export function cleanName(text: string): string {
  const clean = text.replace(/\p{C}/gu, '').replace(/\s+/g, ' ').trim();
  return [...clean].slice(0, NAME_LENGTH).join('').trim() || 'Giocatore';
}

// ---------------------------------------------------------------- lettura

type Raw = Record<string, unknown>;
const isObject = (v: unknown): v is Raw => typeof v === 'object' && v !== null;
const isGame = (v: unknown): v is GameId => GAMES.some((g) => g.id === v);
const isSeatIndex = (v: unknown): v is number =>
  Number.isInteger(v) && (v as number) >= 0 && (v as number) < SEATS;

function readSeat(v: unknown): Seat | null | undefined {
  if (v === null) return null;
  if (!isObject(v) || typeof v.id !== 'string' || typeof v.name !== 'string') return undefined;
  return { id: v.id, name: cleanName(v.name) };
}

function readRoom(v: unknown): RoomState | null {
  if (!isObject(v) || typeof v.host !== 'string' || typeof v.code !== 'string') return null;
  if (!isGame(v.game) || !Array.isArray(v.seats) || v.seats.length !== SEATS) return null;
  const seats = v.seats.map(readSeat);
  if (seats.includes(undefined)) return null;
  return {
    host: v.host,
    code: normalizeCode(v.code),
    game: v.game,
    seats: seats as (Seat | null)[],
    playing: v.playing === true,
  };
}

function readAd(v: unknown): RoomAd | null {
  if (!isObject(v) || typeof v.name !== 'string' || !isGame(v.game)) return null;
  if (typeof v.free !== 'number' || typeof v.version !== 'number') return null;
  return {
    name: cleanName(v.name),
    game: v.game,
    free: v.free,
    version: v.version,
    playing: v.playing === true,
  };
}

const NO = ['refused', 'full', 'version', 'code'] as const;
const BYE = ['closed', 'removed'] as const;

/** Messaggio ricevuto, controllato; `null` se non valido. */
function read(text: string): Message | null {
  if (text.length > MAX_TEXT) return null;
  let m: unknown;
  try {
    m = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(m)) return null;
  switch (m.k) {
    case 'who':
      return { k: 'who' };
    case 'room':
      return { k: 'room', ad: readAd(m.ad) };
    case 'join':
      if (typeof m.name !== 'string' || typeof m.version !== 'number') return null;
      return {
        k: 'join',
        name: cleanName(m.name),
        code: typeof m.code === 'string' ? normalizeCode(m.code) : null,
        version: m.version,
        key: typeof m.key === 'string' ? m.key.slice(0, 64) : '',
      };
    case 'lobby': {
      const room = readRoom(m.room);
      return room && { k: 'lobby', room };
    }
    case 'no': {
      const why = NO.find((w) => w === m.why);
      return why ? { k: 'no', why } : null;
    }
    case 'seat':
      return isSeatIndex(m.seat) ? { k: 'seat', seat: m.seat } : null;
    case 'start': {
      const setup = readSetup(m.setup);
      return setup && { k: 'start', setup };
    }
    case 'end':
      return { k: 'end' };
    case 'bye': {
      const why = BYE.find((w) => w === m.why);
      return why ? { k: 'bye', why } : null;
    }
    default:
      return null;
  }
}
