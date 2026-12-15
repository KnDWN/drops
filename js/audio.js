// Audio-Engine: Web Audio im iOS-Modus "ambient", damit Spotify weiterläuft.
import { loudness, peak, normGain, clamp } from './dsp.js';

export class Engine {
  constructor() {
    this.ctx = null;
    this.buf = new Map();     // id -> AudioBuffer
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
      // Limiter am Ende: mehrere Pads gleichzeitig übersteuern nicht
      const l = c.createDynamicsCompressor();
      l.threshold.value = -2; l.knee.value = 0; l.ratio.value = 20; l.attack.value = 0.002; l.release.value = 0.12;
      this.out.connect(l);
      l.connect(c.destination);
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
    const b = s.kind === 'synth' ? await synth(s.synth) : await this.decode(s.data);
    this.buf.set(s.id, b);
    return b;
  }

  forget(id) { this.buf.delete(id); }

  static analyze(b) {
    const ch = [];
    for (let i = 0; i < b.numberOfChannels; i++) ch.push(b.getChannelData(i));
    return { lufs: loudness(ch, b.sampleRate), peak: peak(ch), dur: b.duration };
  }

  gainOf(s) {
    const v = s.vol ?? 1;
    if (this.target == null || s.lufs == null) return v;
    return normGain(s.lufs, s.peak, this.target) * v;
  }

  /** Startet einen Sound. Ein laufender Sound mit derselben id beginnt von vorn. */
  async play(s) {
    const c = this.ensure();
    if (c.state !== 'running') c.resume().catch(() => {});
    const b = await this.buffer(s);
    this.stop(s.id, 0.02);
    if (!this.poly) for (const id of [...this.voices.keys()]) this.stop(id, 0.08);

    const src = c.createBufferSource();
    const g = c.createGain();
    src.buffer = b;
    src.connect(g);
    g.connect(this.out);

    const a = clamp(s.a || 0, 0, Math.max(0, b.duration - 0.01));
    const e = s.b ? clamp(s.b, a + 0.01, b.duration) : b.duration;
    const len = e - a;
    const t = c.currentTime + 0.005;
    const gain = this.gainOf(s);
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

    const v = { src, g, t, len, loop, id: s.id };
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

  on(fn) { this.listeners.add(fn); }
  off(fn) { this.listeners.delete(fn); }
  emit(id, on) { this.listeners.forEach((f) => f(id, on)); }
}

// ---------- Eingebaute Sounds, live erzeugt (keine fremden Dateien, keine Lizenzfragen) ----------

const SR = 44100;

function noiseSrc(c, sec) {
  const b = c.createBuffer(1, Math.ceil(sec * c.sampleRate), c.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const s = c.createBufferSource();
  s.buffer = b;
  return s;
}

function shaper(c, amount) {
  const ws = c.createWaveShaper();
  const n = 1024, curve = new Float32Array(n);
  for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; curve[i] = Math.tanh(x * amount) / Math.tanh(amount); }
  ws.curve = curve;
  return ws;
}

const RECIPES = {
  // Air-Horn: drei Stöße, kurz-kurz-lang, verzerrte Sägezähne mit leichtem Pitch-Anstieg
  horn: { dur: 1.75, build(c, out) {
    const bp = c.createBiquadFilter(); bp.type = 'lowpass'; bp.frequency.value = 3200; bp.Q.value = 0.8;
    const ws = shaper(c, 2.2);
    ws.connect(bp); bp.connect(out);
    [[0, 0.17], [0.24, 0.17], [0.48, 1.2]].forEach(([t, l]) => {
      [[392, 0.22], [394.5, 0.22], [588, 0.12], [784, 0.06]].forEach(([f, v]) => {
        const o = c.createOscillator(), g = c.createGain();
        o.type = 'sawtooth';
        o.frequency.setValueAtTime(f * 0.86, t);
        o.frequency.exponentialRampToValueAtTime(f, t + 0.06);
        o.connect(g); g.connect(ws);
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(v, t + 0.015);
        g.gain.setValueAtTime(v, t + l - 0.04);
        g.gain.linearRampToValueAtTime(0, t + l);
        o.start(t); o.stop(t + l + 0.01);
      });
    });
  } },
  // Klatschen: vier sehr kurze Rauschstöße + Hall-Schwanz, bandpassgefiltert
  clap: { dur: 0.7, build(c, out) {
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1250; bp.Q.value = 0.7;
    const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 500;
    bp.connect(hp); hp.connect(out);
    [0, 0.011, 0.022, 0.034].forEach((t, i) => {
      const n = noiseSrc(c, 0.5), g = c.createGain();
      n.connect(g); g.connect(bp);
      const l = i < 3 ? 0.01 : 0.32, v = i < 3 ? 1.4 : 1.8;
      g.gain.setValueAtTime(v, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + l);
      n.start(t); n.stop(t + l + 0.02);
    });
  } },
  // Sirene: auf- und absteigender Rechteckton mit Vibrato
  siren: { dur: 2.4, build(c, out) {
    const o = c.createOscillator(), lfo = c.createOscillator(), lg = c.createGain(), g = c.createGain();
    o.type = 'square';
    o.frequency.setValueAtTime(520, 0);
    o.frequency.linearRampToValueAtTime(1150, 1.1);
    o.frequency.linearRampToValueAtTime(560, 2.3);
    lfo.frequency.value = 6.5; lg.gain.value = 38;
    lfo.connect(lg); lg.connect(o.frequency);
    const lp = c.createBiquadFilter(); lp.frequency.value = 2600;
    o.connect(lp); lp.connect(g); g.connect(out);
    g.gain.setValueAtTime(0, 0);
    g.gain.linearRampToValueAtTime(0.25, 0.08);
    g.gain.setValueAtTime(0.25, 2.2);
    g.gain.linearRampToValueAtTime(0, 2.4);
    o.start(0); lfo.start(0);
  } },
  // Laser: drei schnelle, fallende "Pew"
  laser: { dur: 0.75, build(c, out) {
    [0, 0.18, 0.36].forEach((t) => {
      const o = c.createOscillator(), g = c.createGain();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(2100, t);
      o.frequency.exponentialRampToValueAtTime(140, t + 0.22);
      const lp = c.createBiquadFilter(); lp.frequency.value = 4200;
      o.connect(lp); lp.connect(g); g.connect(out);
      g.gain.setValueAtTime(0.3, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
      o.start(t); o.stop(t + 0.25);
    });
  } },
  // Bass-Drop: fallender Sinus mit Sättigung, darunter ein Rauschstoß
  drop: { dur: 1.9, build(c, out) {
    const o = c.createOscillator(), g = c.createGain(), ws = shaper(c, 2.6);
    o.type = 'sine';
    o.frequency.setValueAtTime(150, 0);
    o.frequency.exponentialRampToValueAtTime(34, 1.5);
    o.connect(g); g.connect(ws); ws.connect(out);
    g.gain.setValueAtTime(0, 0);
    g.gain.linearRampToValueAtTime(0.9, 0.02);
    g.gain.setValueAtTime(0.9, 1.2);
    g.gain.linearRampToValueAtTime(0, 1.85);
    o.start(0); o.stop(1.9);
    const n = noiseSrc(c, 0.3), ng = c.createGain(), lp = c.createBiquadFilter();
    lp.frequency.value = 900;
    n.connect(lp); lp.connect(ng); ng.connect(out);
    ng.gain.setValueAtTime(0.5, 0);
    ng.gain.exponentialRampToValueAtTime(0.001, 0.25);
    n.start(0);
  } },
};

export const SYNTHS = Object.keys(RECIPES);

export function synth(kind) {
  const r = RECIPES[kind] || RECIPES.clap;
  const c = new OfflineAudioContext(1, Math.ceil(SR * r.dur), SR);
  const out = c.createGain();
  out.connect(c.destination);
  r.build(c, out);
  return c.startRendering();
}
