// Audio-Engine: Web Audio im iOS-Modus "ambient", damit Spotify weiterläuft.
import { loudness, peak, normGain, clamp } from './dsp.js';
import { hasFx, fxKey, renderFx, rateOf } from './fx.js';

export class Engine {
  constructor() {
    this.ctx = null;
    this.buf = new Map();     // id -> AudioBuffer (Original)
    this.fx = new Map();      // id -> { key, buf, lufs, peak } (mit Effekt vorgerechnet)
    this.voices = new Map();  // id -> laufende Stimme
    this.listeners = new Set();
    this.target = -14;        // LUFS oder null (kein Abgleich)
    this.vol = 1;
    this.poly = true;
    this.mixMode = 'ambient'; // 'ambient' mischt mit anderer Musik, 'playback' ignoriert Stummmodus
  }

  session(type) {
    try { if (navigator.audioSession) navigator.audioSession.type = type; } catch {}
  }

  ensure() {
    if (!this.ctx) {
      this.session(this.mixMode);
      const AC = window.AudioContext || window.webkitAudioContext;
      const c = new AC({ latencyHint: 'interactive' });
      this.out = c.createGain();
      this.out.gain.value = this.vol;
      // Am Ende zwei Stufen gegen Übersteuern:
      // 1. Kompressor als Begrenzer, fängt mehrere Pads gleichzeitig ab
      const l = c.createDynamicsCompressor();
      l.threshold.value = -3; l.knee.value = 0; l.ratio.value = 20; l.attack.value = 0; l.release.value = 0.12;
      // 2. Weiche Obergrenze: Der Kompressor reagiert auf schnelle Spitzen (Klatschen) zu spät.
      //    Bis −2 dBFS bleibt das Signal unverändert, darüber wird es sanft gerundet und erreicht nie 0 dBFS.
      const pre = c.createGain();
      pre.gain.value = 0.5; // Kurve deckt so Eingänge bis ±2 ab
      const clip = c.createWaveShaper();
      clip.curve = softClipCurve();
      clip.oversample = '2x';
      this.out.connect(l);
      l.connect(pre);
      pre.connect(clip);
      clip.connect(c.destination);
      this.ctx = c;
    }
    return this.ctx;
  }

  unlock() {
    const c = this.ensure();
    if (c.state !== 'running') c.resume().catch(() => {});
  }

  setVolume(v) {
    this.vol = v;
    if (this.out) this.out.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
  }

  setMixMode(m) {
    this.mixMode = m;
    this.session(m);
  }

  decode(ab) {
    const c = this.ensure();
    return new Promise((resolve, reject) => {
      const p = c.decodeAudioData(ab.slice(0), resolve, reject);
      if (p && p.catch) p.catch(reject);
    });
  }

  async buffer(s) {
    if (this.buf.has(s.id)) return this.buf.get(s.id);
    const b = await this.decode(s.kind === 'builtin' ? await fetchBuiltin(s.key) : s.data);
    this.buf.set(s.id, b);
    return b;
  }

  forget(id) { this.buf.delete(id); this.fx.delete(id); }

  static analyze(b) {
    const ch = [];
    for (let i = 0; i < b.numberOfChannels; i++) ch.push(b.getChannelData(i));
    return { lufs: loudness(ch, b.sampleRate), peak: peak(ch), dur: b.duration };
  }

  /**
   * Was genau gespielt wird: das Original mit Zuschnitt oder, mit Effekt,
   * der vorgerechnete Puffer (schon zugeschnitten, mit Nachhall). Wird zwischengespeichert.
   */
  async prepared(s) {
    const b = await this.buffer(s);
    if (!hasFx(s.fx)) return { buf: b, a: s.a || 0, e: s.b || 0, lufs: s.lufs, peak: s.peak };
    const key = fxKey(s);
    let r = this.fx.get(s.id);
    if (!r || r.key !== key) {
      const c = this.ensure();
      const out = await renderFx(b, s.a || 0, s.b || 0, s.fx, (n, len, sr) => c.createBuffer(n, len, sr));
      const an = Engine.analyze(out);
      r = { key, buf: out, lufs: an.lufs, peak: an.peak };
      this.fx.set(s.id, r);
    }
    return { buf: r.buf, a: 0, e: 0, lufs: r.lufs, peak: r.peak };
  }

  gainOf(s, lufs = s.lufs, pk = s.peak) {
    const v = s.vol ?? 1;
    if (this.target == null || lufs == null || !Number.isFinite(lufs)) return v;
    // Wie Spotify: anheben nur so weit, dass die Spitzen unter −1 dBFS bleiben
    return normGain(lufs, pk, this.target) * v;
  }

  /** Startet einen Sound. Ein laufender Sound mit derselben id beginnt von vorn. */
  async play(s) {
    const c = this.ensure();
    if (c.state !== 'running') c.resume().catch(() => {});
    const p = await this.prepared(s);
    const b = p.buf;
    this.stop(s.id, 0.02);
    if (!this.poly) for (const id of [...this.voices.keys()]) this.stop(id, 0.08);

    const src = c.createBufferSource();
    const g = c.createGain();
    src.buffer = b;
    src.connect(g);
    g.connect(this.out);

    const a = clamp(p.a, 0, Math.max(0, b.duration - 0.01));
    const e = p.e ? clamp(p.e, a + 0.01, b.duration) : b.duration;
    const len = e - a;
    const t = c.currentTime + 0.005;
    const gain = this.gainOf(s, p.lufs, p.peak);
    const fin = s.fade ? 0.05 : 0.004;

    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + fin);
    const loop = s.mode === 'loop';
    if (loop) {
      src.loop = true; src.loopStart = a; src.loopEnd = e;
      src.start(t, a);
    } else {
      src.start(t, a, len);
      const fout = s.fade ? Math.min(0.25, len / 3) : 0.006;
      g.gain.setValueAtTime(gain, t + Math.max(fin, len - fout));
      g.gain.linearRampToValueAtTime(0, t + len);
    }

    const v = { src, g, t, len, loop, id: s.id, rate: hasFx(s.fx) ? rateOf(s.fx) : 1 };
    this.voices.set(s.id, v);
    src.onended = () => {
      if (this.voices.get(s.id) === v) { this.voices.delete(s.id); this.emit(s.id, false); }
    };
    this.emit(s.id, true);
    return v;
  }

  stop(id, fade = 0.06) {
    const v = this.voices.get(id);
    if (!v) return;
    this.voices.delete(id);
    const t = this.ctx.currentTime;
    try {
      v.g.gain.cancelScheduledValues(t);
      v.g.gain.setValueAtTime(v.g.gain.value, t);
      v.g.gain.linearRampToValueAtTime(0, t + fade);
      v.src.stop(t + fade + 0.01);
    } catch {}
    this.emit(id, false);
  }

  stopAll(fade) { for (const id of [...this.voices.keys()]) this.stop(id, fade); }

  playing(id) { return this.voices.has(id); }

  /** Fortschritt 0..1 und Position in Sekunden innerhalb der Datei. */
  progress(id) {
    const v = this.voices.get(id);
    if (!v || !this.ctx) return 0;
    const p = Math.max(0, (this.ctx.currentTime - v.t) / v.len);
    return v.loop ? p % 1 : Math.min(1, p);
  }

  /** Stelle im Original (Sekunden ab Anfang des Zuschnitts), für den Abspielkopf im Editor. */
  position(id) {
    const v = this.voices.get(id);
    if (!v || !this.ctx) return null;
    let t = Math.max(0, this.ctx.currentTime - v.t);
    if (v.loop) t %= v.len;
    return t * v.rate;
  }

  on(fn) { this.listeners.add(fn); }
  off(fn) { this.listeners.delete(fn); }
  emit(id, on) { this.listeners.forEach((f) => f(id, on)); }
}

/**
 * Kennlinie für die weiche Obergrenze. Der Eingang ist vorher halbiert,
 * also steht x für den echten Pegel 2x. Bis 0,8 (−2 dBFS) linear,
 * darüber sanft gegen 0,99 – nie hartes Clipping.
 */
export function softClipCurve(n = 4096) {
  const curve = new Float32Array(n);
  const knee = 0.8, room = 0.19;
  for (let i = 0; i < n; i++) {
    const u = ((i / (n - 1)) * 2 - 1) * 2;
    const a = Math.abs(u);
    const y = a <= knee ? a : knee + room * Math.tanh((a - knee) / room);
    curve[i] = Math.sign(u) * y;
  }
  return curve;
}

// ---------- Eingebaute Sounds: echte Aufnahmen (CC0, Quellen in sounds/QUELLEN.md) ----------

/** Lädt einen eingebauten Sound aus dem Ordner sounds/ (offline aus dem Cache). */
export async function fetchBuiltin(key) {
  const res = await fetch(new URL(`../sounds/${encodeURIComponent(key)}.mp3`, import.meta.url));
  if (!res.ok) throw new Error('Sound nicht gefunden: ' + key);
  return res.arrayBuffer();
}
