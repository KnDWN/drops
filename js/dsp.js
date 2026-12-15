// Reine Rechenfunktionen ohne DOM – in Node testbar (tests/dsp.test.mjs).

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export const uid = () =>
  Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

// ---------- Lautheit nach ITU-R BS.1770-4 (LUFS) ----------

// K-Bewertung: High-Shelf (Kopfeffekt) + Hochpass (RLB), Koeffizienten wie libebur128.
export function kWeighting(sr) {
  let f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
  let K = Math.tan(Math.PI * f0 / sr);
  const Vh = 10 ** (G / 20), Vb = Vh ** 0.4996667741545416;
  let a0 = 1 + K / Q + K * K;
  const shelf = {
    b0: (Vh + Vb * K / Q + K * K) / a0,
    b1: 2 * (K * K - Vh) / a0,
    b2: (Vh - Vb * K / Q + K * K) / a0,
    a1: 2 * (K * K - 1) / a0,
    a2: (1 - K / Q + K * K) / a0,
  };
  f0 = 38.13547087602444; Q = 0.5003270373238773;
  K = Math.tan(Math.PI * f0 / sr);
  a0 = 1 + K / Q + K * K;
  const hp = { b0: 1, b1: -2, b2: 1, a1: 2 * (K * K - 1) / a0, a2: (1 - K / Q + K * K) / a0 };
  return [shelf, hp];
}

function biquad(x, c) {
  const y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const x0 = x[i];
    const y0 = c.b0 * x0 + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    y[i] = y0; x2 = x1; x1 = x0; y2 = y1; y1 = y0;
  }
  return y;
}

const lufsOf = (z) => -0.691 + 10 * Math.log10(z);

/** Integrierte Lautheit in LUFS. channels: Float32Array[] gleicher Länge. */
export function loudness(channels, sr) {
  const n = channels[0]?.length || 0;
  if (!n) return -Infinity;
  const [shelf, hp] = kWeighting(sr);
  const step = Math.max(1, Math.round(sr * 0.1)); // 100 ms, Blöcke = 4 Schritte (400 ms, 75 % Überlappung)
  const segs = Math.floor(n / step);
  if (segs < 4) {
    // Kurzer Clip: ein einziger Block über die ganze Länge
    let z = 0;
    for (const ch of channels) {
      const y = biquad(biquad(ch, shelf), hp);
      let s = 0;
      for (let i = 0; i < y.length; i++) s += y[i] * y[i];
      z += s / y.length;
    }
    return z > 0 ? lufsOf(z) : -Infinity;
  }
  const seg = new Float64Array(segs);
  for (const ch of channels) {
    const y = biquad(biquad(ch, shelf), hp);
    for (let k = 0; k < segs; k++) {
      let s = 0;
      for (let i = k * step, e = i + step; i < e; i++) s += y[i] * y[i];
      seg[k] += s;
    }
  }
  const blocks = [];
  for (let k = 0; k + 4 <= segs; k++) blocks.push((seg[k] + seg[k + 1] + seg[k + 2] + seg[k + 3]) / (4 * step));
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  const gated = blocks.filter((z) => z > 0 && lufsOf(z) > -70);
  if (!gated.length) return -Infinity;
  const rel = lufsOf(mean(gated)) - 10;
  const final = gated.filter((z) => lufsOf(z) > rel);
  return lufsOf(mean(final.length ? final : gated));
}

export function peak(channels) {
  let m = 0;
  for (const ch of channels) for (let i = 0; i < ch.length; i++) { const v = Math.abs(ch[i]); if (v > m) m = v; }
  return m;
}

/**
 * Lineare Verstärkung, die einen Clip auf target LUFS bringt – so wie Spotify normalisiert:
 * Leiser machen geht immer. Lauter machen nur, bis die Spitze bei maxOverDb (Standard −1 dBFS)
 * ankommt, und höchstens +24 dB. Ein Clip wird nie leiser, nur weil er lauter werden sollte.
 */
export function normGain(lufs, pk, target, maxOverDb = -1) {
  if (target == null || !Number.isFinite(lufs) || !(pk > 0)) return 1;
  const g = 10 ** ((target - lufs) / 20);
  if (g <= 1) return g;
  const cap = 10 ** (maxOverDb / 20) / pk;
  return Math.min(g, Math.max(1, cap), 10 ** (24 / 20));
}

/** Stille am Anfang und Ende finden. Liefert {a, b} in Sekunden, b = 0 heißt "bis zum Ende". */
export function autoTrim(ch, sr, pk) {
  const n = ch.length;
  if (!n || !(pk > 0)) return { a: 0, b: 0 };
  const thr = Math.max(0.008, pk * 0.06);
  let first = 0, last = n - 1;
  while (first < n && Math.abs(ch[first]) < thr) first++;
  while (last > first && Math.abs(ch[last]) < thr) last--;
  const dur = n / sr;
  const a = Math.max(0, first / sr - 0.04);
  const bRaw = Math.min(dur, last / sr + 0.18);
  if (bRaw - a < 0.1) return { a: 0, b: 0 };
  return { a: a < 0.02 ? 0 : a, b: dur - bRaw < 0.02 ? 0 : bRaw };
}

/** n Spitzenwerte (0..1) über den Bereich [from, to) für die Wellenform. */
export function peaksOf(ch, n, from = 0, to = ch.length) {
  const out = new Float32Array(Math.max(0, n));
  const len = Math.max(0, to - from);
  if (!n || !len) return out;
  const per = len / n;
  for (let i = 0; i < n; i++) {
    const s = from + Math.floor(i * per), e = Math.min(to, from + Math.floor((i + 1) * per) + 1);
    let m = 0;
    // Bei langen Dateien nur jede k-te Probe ansehen, reicht für die Anzeige
    const k = Math.max(1, Math.floor((e - s) / 256));
    for (let j = s; j < e; j += k) { const v = Math.abs(ch[j]); if (v > m) m = v; }
    out[i] = m;
  }
  return out;
}

// ---------- Formatierung (deutsch) ----------

export function fmtSec(s) {
  if (!Number.isFinite(s)) return '–';
  if (s < 60) return s.toFixed(s < 10 ? 2 : 1).replace('.', ',') + ' s';
  const m = Math.floor(s / 60), r = Math.round(s % 60);
  return m + ':' + String(r).padStart(2, '0') + ' min';
}

export function fmtClock(s) {
  const m = Math.floor(s / 60), r = s - m * 60;
  const sec = Math.floor(r), d = Math.floor((r - sec) * 10);
  return m + ':' + String(sec).padStart(2, '0') + ',' + d;
}

export function fmtBytes(b) {
  if (b < 1024 * 1024) return Math.max(1, Math.round(b / 1024)) + ' KB';
  return (b / 1024 / 1024).toFixed(1).replace('.', ',') + ' MB';
}

export function today() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

// ---------- Base64 für Backups ----------

export function toB64(buf) {
  const u = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromB64(str) {
  const s = atob(str);
  const u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u.buffer;
}
