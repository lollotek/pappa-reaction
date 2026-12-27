import type { Channel } from './protocol';
import type { NetSetup } from './setup';

/**
 * Ponte tra l'hub, che tiene i collegamenti, e il gioco aperto nell'iframe:
 * così la rete resta viva mentre si cambia gioco. Stesso dominio, quindi il
 * gioco lo legge dalla finestra dell'hub.
 */
export interface NetBridge {
  readonly role: 'host' | 'guest';
  /** Gatto di questo dispositivo. */
  readonly me: number;
  readonly setup: NetSetup;
  /** Gatti degli altri dispositivi collegati adesso. */
  readonly others: readonly number[];
  send(player: number, channel: Channel, text: string): void;
  listen(events: BridgeEvents): void;
  /** Solo chi ospita: partita nuova con chi c'è nella stanza. */
  rematch(): void;
  /** Chi ospita riporta tutti nella stanza; un ospite esce. */
  quit(): void;
}

export interface BridgeEvents {
  message(player: number, text: string): void;
  /** Rivincita: `setup` del ponte è già quello nuovo. */
  start(): void;
  gone(player: number): void;
  /** Il dispositivo di quel gatto è rientrato. */
  back(player: number): void;
}

export interface BridgeWindow {
  priamoNet?: NetBridge | null;
}

/** Parametro della pagina del gioco quando si gioca in rete. */
export const NET_PARAM = 'rete';

/** Ponte dell'hub, se il gioco è stato aperto da una stanza. */
export function findBridge(params: URLSearchParams): NetBridge | null {
  if (!params.has(NET_PARAM) || window.parent === window) return null;
  try {
    return (window.parent as unknown as BridgeWindow).priamoNet ?? null;
  } catch {
    return null; // iframe di un altro sito
  }
}
