import jsQR from 'jsqr';
import qrcode from 'qrcode-generator';
import type { LanNetwork, QrOffer } from '../net/LanNetwork';
import { readQr } from '../net/qrLink';

const SCAN_MS = 140;
/** Larghezza a cui si legge l'immagine: basta per un QR e resta veloce sui telefoni. */
const SCAN_WIDTH = 640;
/** Letti i due codici, se non ci si collega entro questo tempo si ricomincia. */
const LINK_MS = 12_000;
/** Bordo bianco attorno al codice, in moduli: serve a riconoscerlo. */
const QUIET = 4;

export interface QrPanelOptions {
  net: LanNetwork;
  /** Codice della stanza se si ospita, `null` se si vuole entrare. */
  code: string | null;
  /** Chi entra: codice della stanza letto dal QR di chi ospita. */
  onCode: (code: string) => void;
}

/** Aggancio con due QR, quando manca internet: si mostra il proprio e si legge l'altro. */
export class QrPanel {
  readonly el = document.createElement('div');
  private readonly status = document.createElement('p');
  private readonly canvas = document.createElement('canvas');
  private readonly video = document.createElement('video');
  private stream: MediaStream | null = null;
  private offer: QrOffer | null = null;
  private cancelAnswer: (() => void) | null = null;
  private scanTimer = 0;
  private linkTimer = 0;
  private closed = false;

  constructor(private readonly opts: QrPanelOptions) {
    this.el.className = 'lobby-qr';
    this.status.setAttribute('role', 'status');
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.hidden = true;
    this.canvas.hidden = true;
    this.canvas.setAttribute('aria-label', 'Codice QR da inquadrare con l’altro dispositivo');
    const views = document.createElement('div');
    views.append(this.canvas, this.video);
    this.el.append(this.status, views);
    void this.start();
  }

  close(): void {
    this.closed = true;
    window.clearTimeout(this.scanTimer);
    window.clearTimeout(this.linkTimer);
    this.stopCamera();
    this.offer?.cancel();
    this.cancelAnswer?.();
    this.el.remove();
  }

  private say(text: string): void {
    this.status.textContent = text;
  }

  private async start(): Promise<void> {
    this.say('Dai il permesso di usare la fotocamera: serve per leggere il codice dell’altro.');
    // Prima la fotocamera: col permesso il browser dà anche indirizzi più facili da raggiungere.
    if (!(await this.startCamera()) || this.closed) return;
    try {
      if (this.opts.code !== null) await this.showOffer(this.opts.code);
      else this.say('Inquadra il codice QR sullo schermo di chi ospita.');
    } catch {
      return this.say('Questo dispositivo non riesce a preparare il collegamento.');
    }
    this.scan();
  }

  private async startCamera(): Promise<boolean> {
    const phone = window.matchMedia('(pointer: coarse)').matches;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: phone ? 'environment' : 'user', width: { ideal: 1280 } },
      });
      if (this.closed) {
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }
      this.stream = stream;
      this.video.srcObject = stream;
      this.video.classList.toggle('mirror', !phone);
      this.video.hidden = false;
      await this.video.play();
      return true;
    } catch {
      if (!this.closed)
        this.say('Senza fotocamera non si può usare il QR: controlla il permesso e riprova.');
      return false;
    }
  }

  private stopCamera(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.hidden = true;
  }

  private async showOffer(code: string): Promise<void> {
    this.offer?.cancel();
    this.offer = null;
    const offer = await this.opts.net.offer(code);
    if (this.closed) return offer.cancel();
    this.offer = offer;
    this.draw(offer.text);
    this.say(
      'Sull’altro dispositivo: Gioca in Wi-Fi, poi "Entra con un QR". Quando mostra il suo codice, inquadralo qui.',
    );
  }

  private scan(): void {
    if (this.closed || !this.stream) return;
    const link = this.read();
    if (link !== null) {
      void this.found(link);
      return;
    }
    this.scanTimer = window.setTimeout(() => this.scan(), SCAN_MS);
  }

  /** Testo del QR nostro e del tipo atteso, se c'è nell'immagine. */
  private read(): string | null {
    const { videoWidth, videoHeight } = this.video;
    if (!videoWidth) return null;
    const w = Math.min(SCAN_WIDTH, videoWidth);
    const h = Math.round((videoHeight * w) / videoWidth);
    const c = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true })!;
    c.drawImage(this.video, 0, 0, w, h);
    const { data } = c.getImageData(0, 0, w, h);
    const text = jsQR(data, w, h, { inversionAttempts: 'dontInvert' })?.data;
    const want = this.opts.code !== null ? 'answer' : 'offer';
    return text && readQr(text)?.kind === want ? text : null;
  }

  private async found(text: string): Promise<void> {
    try {
      if (this.offer) {
        await this.offer.accept(text);
        this.say('Codice letto: mi collego…');
        this.linkTimer = window.setTimeout(() => void this.retry(), LINK_MS);
        return;
      }
      const answer = await this.opts.net.answer(text);
      if (this.closed) return answer.cancel();
      this.cancelAnswer = answer.cancel;
      this.stopCamera();
      this.draw(answer.text);
      this.say('Fatto! Ora fai inquadrare questo codice alla fotocamera di chi ospita.');
      this.opts.onCode(answer.code);
    } catch {
      void this.retry();
    }
  }

  private async retry(): Promise<void> {
    if (this.closed) return;
    if (this.opts.code !== null) {
      await this.showOffer(this.opts.code).catch(() => {});
      this.say(
        'Non ci siamo collegati: siete sullo stesso Wi-Fi? Riprova da capo su tutti e due i dispositivi.',
      );
    }
    this.scan();
  }

  private draw(text: string): void {
    const qr = qrcode(0, 'L');
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount();
    const size = n + 2 * QUIET;
    const scale = Math.ceil(640 / size);
    this.canvas.width = this.canvas.height = size * scale;
    const c = this.canvas.getContext('2d')!;
    c.fillStyle = '#fff';
    c.fillRect(0, 0, size * scale, size * scale);
    c.fillStyle = '#000';
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++)
        if (qr.isDark(y, x)) c.fillRect((x + QUIET) * scale, (y + QUIET) * scale, scale, scale);
    this.canvas.hidden = false;
  }
}
