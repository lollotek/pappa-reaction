import { networkRoom, pickPublicIpv4 } from './lan';

/** Solo per scoprire l'IP pubblico: i collegamenti tra dispositivi non lo usano. */
const STUN = 'stun:stun.cloudflare.com:3478';
/** Collegamenti con soli indirizzi locali: la partita non esce dalla rete. */
export const LAN_ONLY: RTCConfiguration = { iceServers: [] };
const GATHER_MS = 5000;

/** Indirizzi che il browser offre (con `wide` anche quello pubblico). */
export async function gather(wide: boolean): Promise<RTCIceCandidate[]> {
  const pc = new RTCPeerConnection(wide ? { iceServers: [{ urls: STUN }] } : LAN_ONLY);
  const out: RTCIceCandidate[] = [];
  pc.createDataChannel('x');
  const done = new Promise<void>((r) => {
    pc.addEventListener('icecandidate', (e) => {
      if (e.candidate?.candidate) out.push(e.candidate);
      else if (!e.candidate) r();
    });
    window.setTimeout(r, GATHER_MS);
  });
  await pc.setLocalDescription(await pc.createOffer());
  await done;
  pc.close();
  return out;
}

/** Stanza "stessa rete", ricavata dall'IP pubblico; `null` se non si riconosce. */
export async function findNetworkRoom(): Promise<string | null> {
  const wide = await gather(true);
  const ip = pickPublicIpv4(wide.filter((c) => c.type === 'srflx').map((c) => c.address ?? ''));
  return ip && networkRoom(ip);
}
