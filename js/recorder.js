// Mikrofonaufnahme. iOS pausiert andere Musik, solange das Mikrofon offen ist.

export function canRecord() {
  // In einem fremden Rahmen (z. B. Vorschau-Seite) erlaubt iOS kein Mikrofon
  let framed = false;
  try { framed = window.top !== window.self; } catch { framed = true; }
  return !framed && window.isSecureContext && !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
}

const TYPES = ['audio/mp4', 'audio/mp4;codecs=mp4a.40.2', 'audio/webm;codecs=opus', 'audio/webm'];

export class Recorder {
  constructor(engine) {
    this.e = engine;
    this.active = false;
  }

  async start() {
    this.e.session('play-and-record');
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
    } catch (err) {
      this.e.session(this.e.mixMode);
      throw err;
    }
    this.mime = TYPES.find((t) => window.MediaRecorder.isTypeSupported?.(t)) || '';
    const opts = this.mime ? { mimeType: this.mime, audioBitsPerSecond: 160000 } : undefined;
    this.mr = new MediaRecorder(this.stream, opts);
    this.chunks = [];
    this.mr.ondataavailable = (ev) => { if (ev.data && ev.data.size) this.chunks.push(ev.data); };

    const c = this.e.ensure();
    if (c.state !== 'running') await c.resume().catch(() => {});
    this.src = c.createMediaStreamSource(this.stream);
    this.an = c.createAnalyser();
    this.an.fftSize = 1024;
    this.src.connect(this.an);
    this.tmp = new Float32Array(this.an.fftSize);

    this.mr.start(250);
    this.t0 = performance.now();
    this.active = true;
  }

  /** Aktueller Spitzenpegel 0..1 */
  level() {
    if (!this.an) return 0;
    this.an.getFloatTimeDomainData(this.tmp);
    let m = 0;
    for (let i = 0; i < this.tmp.length; i++) { const v = Math.abs(this.tmp[i]); if (v > m) m = v; }
    return m;
  }

  elapsed() { return this.t0 ? (performance.now() - this.t0) / 1000 : 0; }

  stop() {
    return new Promise((resolve) => {
      if (!this.mr || this.mr.state === 'inactive') { this.cleanup(); resolve(null); return; }
      this.mr.onstop = () => {
        const type = this.mr.mimeType || this.mime || 'audio/mp4';
        const blob = new Blob(this.chunks, { type });
        this.cleanup();
        resolve(blob);
      };
      this.mr.stop();
    });
  }

  cancel() {
    try { if (this.mr && this.mr.state !== 'inactive') { this.mr.onstop = null; this.mr.stop(); } } catch {}
    this.cleanup();
  }

  cleanup() {
    try { this.src?.disconnect(); } catch {}
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null; this.src = null; this.an = null; this.t0 = 0; this.active = false;
    this.e.session(this.e.mixMode);
  }
}
