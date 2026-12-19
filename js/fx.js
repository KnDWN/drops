// Effekte für Sounds: Hall, Echo und Stimmen (Radio, Megafon, Roboter …).
// Die Originalaufnahme bleibt unverändert. Drops rechnet den Effekt einmal vorab
// in einen eigenen Puffer (OfflineAudioContext); beim Abspielen gibt es dadurch keine Verzögerung.

export const VOICES = [
  ['normal', 'Normal'], ['radio', 'Radio'], ['telefon', 'Telefon'], ['megafon', 'Megafon'],
  ['roboter', 'Roboter'], ['tief', 'Tief'], ['hoch', 'Hoch'],
];

export const PRESETS = [
  { id: 'none', name: 'Ohne', fx: { hall: 0, echo: 0, voice: 'normal' } },
  { id: 'stadion', name: 'Stadion', fx: { hall: 0.7, echo: 0.35, voice: 'normal' } },
  { id: 'halle', name: 'Halle', fx: { hall: 0.45, echo: 0, voice: 'normal' } },
  { id: 'echo', name: 'Echo', fx: { hall: 0, echo: 0.6, voice: 'normal' } },
  { id: 'radio', name: 'Radio', fx: { hall: 0, echo: 0, voice: 'radio' } },
  { id: 'megafon', name: 'Megafon', fx: { hall: 0.25, echo: 0, voice: 'megafon' } },
  { id: 'roboter', name: 'Roboter', fx: { hall: 0.15, echo: 0, voice: 'roboter' } },
  { id: 'monster', name: 'Monster', fx: { hall: 0.3, echo: 0, voice: 'tief' } },
  { id: 'mickey', name: 'Mickey', fx: { hall: 0, echo: 0, voice: 'hoch' } },
];

// Tonhöhe über die Abspielgeschwindigkeit: höher klingt kürzer, tiefer länger
const RATE = { hoch: 1.45, tief: 0.72 };

const unit = (v) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

/** Bereinigt Effektwerte (auch aus Backups). Ohne Effekt kommt undefined zurück. */
export function cleanFx(o) {
  if (!o || typeof o !== 'object') return undefined;
  const fx = { hall: unit(o.hall), echo: unit(o.echo), voice: VOICES.some(([v]) => v === o.voice) ? o.voice : 'normal' };
  return hasFx(fx) ? fx : undefined;
}

export const hasFx = (fx) => !!fx && (fx.hall > 0 || fx.echo > 0 || (!!fx.voice && fx.voice !== 'normal'));
export const rateOf = (fx) => (fx && RATE[fx.voice]) || 1;

/** Passt die Einstellung zu einer Voreinstellung? */
export function presetOf(fx) {
  const f = fx || PRESETS[0].fx;
  const same = (p) => Math.abs(p.fx.hall - (f.hall || 0)) < 0.005 && Math.abs(p.fx.echo - (f.echo || 0)) < 0.005 && p.fx.voice === (f.voice || 'normal');
  return (PRESETS.find(same) || {}).id || null;
}

/** Schlüssel für den Zwischenspeicher: ändert sich, sobald Effekt oder Zuschnitt sich ändern. */
export function fxKey(s) {
  const f = s.fx || {};
  return [Math.round((f.hall || 0) * 100), Math.round((f.echo || 0) * 100), f.voice || 'normal', (s.a || 0).toFixed(3), (s.b || 0).toFixed(3)].join('|');
}

// ---------- Bausteine ----------

/** Wiederholbares Rauschen, damit derselbe Hall immer gleich klingt. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Raumantwort: abklingendes Rauschen, das mit der Zeit dumpfer wird – wie ein echter Saal. */
function impulse(ctx, seconds) {
  const sr = ctx.sampleRate, n = Math.max(1, Math.round(seconds * sr));
  const ir = ctx.createBuffer(2, n, sr);
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch), r = rng(ch ? 7919 : 104729);
    let y = 0;
    for (let i = 0; i < n; i++) {
      const t = i / n;
      const c = 0.85 - 0.7 * t; // Dämpfung der Höhen nimmt zu
      y += ((r() * 2 - 1) - y) * c;
      d[i] = y * Math.pow(1 - t, 3.2);
    }
  }
  return ir;
}

function shaper(ctx, k) {
  const ws = ctx.createWaveShaper();
  const n = 2048, c = new Float32Array(n);
  for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; c[i] = ((1 + k) * x) / (1 + k * Math.abs(x)); }
  ws.curve = c;
  return ws;
}

function biq(ctx, type, f, q = 0.7, g = 0) {
  const b = ctx.createBiquadFilter();
  b.type = type; b.frequency.value = f; b.Q.value = q; b.gain.value = g;
  return b;
}

function gain(ctx, v) { const g = ctx.createGain(); g.gain.value = v; return g; }

/** Verbindet die Knoten der Reihe nach und gibt den letzten zurück. */
function chain(...nodes) {
  for (let i = 0; i < nodes.length - 1; i++) nodes[i].connect(nodes[i + 1]);
  return nodes[nodes.length - 1];
}

/** Stimmen-Klang. Gibt den Ausgang zurück. */
function voice(ctx, src, v) {
  switch (v) {
    case 'radio':
      return chain(src, biq(ctx, 'highpass', 450), biq(ctx, 'lowpass', 3600), biq(ctx, 'peaking', 1500, 1, 5), shaper(ctx, 3), gain(ctx, 0.8));
    case 'telefon':
      return chain(src, biq(ctx, 'highpass', 380, 1), biq(ctx, 'highpass', 380, 1), biq(ctx, 'lowpass', 3000, 1), biq(ctx, 'lowpass', 3000, 1), shaper(ctx, 1.5));
    case 'megafon':
      return chain(src, biq(ctx, 'highpass', 650), biq(ctx, 'lowpass', 3200), biq(ctx, 'peaking', 1800, 1, 9), shaper(ctx, 18), biq(ctx, 'lowpass', 4500), gain(ctx, 0.6));
    case 'roboter': {
      // Ringmodulation: Stimme mal 50-Hz-Ton, dazu ein kurzer Kammfilter für den Blechklang
      const ring = gain(ctx, 0);
      const osc = ctx.createOscillator();
      osc.frequency.value = 50;
      osc.connect(ring.gain);
      osc.start(0);
      src.connect(ring);
      const out = gain(ctx, 1);
      ring.connect(out);
      const d = ctx.createDelay(0.05); d.delayTime.value = 0.011;
      const fb = gain(ctx, 0.55);
      ring.connect(d); d.connect(fb); fb.connect(d);
      chain(d, gain(ctx, 0.6), out);
      return out;
    }
    default:
      return src;
  }
}

function renderOffline(ctx) {
  return new Promise((resolve, reject) => {
    ctx.oncomplete = (e) => resolve(e.renderedBuffer);
    try {
      const p = ctx.startRendering();
      if (p && p.then) p.then(resolve, reject);
    } catch (e) { reject(e); }
  });
}

/** Nachhall-Ende abschneiden, sobald es unhörbar ist, und sanft ausblenden. */
function trimTail(buf, minLen, make) {
  const chs = [];
  for (let c = 0; c < buf.numberOfChannels; c++) chs.push(buf.getChannelData(c));
  let pk = 0;
  for (const d of chs) for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > pk) pk = a; }
  const thr = Math.max(1e-5, pk * 0.002); // −54 dB unter der Spitze
  let last = Math.min(buf.length - 1, minLen);
  for (const d of chs) for (let i = d.length - 1; i > last; i--) if (Math.abs(d[i]) > thr) { last = i; break; }
  const sr = buf.sampleRate;
  const n = Math.min(buf.length, last + Math.round(0.03 * sr));
  const out = make(chs.length, n, sr);
  const fade = Math.min(n, Math.round(0.02 * sr));
  chs.forEach((d, c) => {
    const o = out.getChannelData(c);
    o.set(d.subarray(0, n));
    for (let i = 0; i < fade; i++) o[n - 1 - i] *= i / fade;
  });
  return out;
}

/**
 * Rechnet den Effekt in einen neuen Puffer.
 * buf: Original, a/b: Zuschnitt in Sekunden (b = 0 heißt bis zum Ende),
 * make(kanäle, länge, rate): erzeugt einen leeren AudioBuffer im Haupt-Kontext.
 */
export async function renderFx(buf, a, b, fxIn, make) {
  const fx = cleanFx(fxIn) || PRESETS[0].fx;
  const rate = rateOf(fx);
  const sr = buf.sampleRate;
  const start = Math.min(Math.max(0, a || 0), Math.max(0, buf.duration - 0.01));
  const end = b ? Math.min(b, buf.duration) : buf.duration;
  const span = Math.max(0.01, end - start);
  const dry = span / rate;

  const hallLen = fx.hall > 0 ? 0.6 + 2.6 * fx.hall : 0;
  const echoTime = 0.24 + 0.14 * fx.echo, echoFb = 0.25 + 0.4 * fx.echo;
  const echoLen = fx.echo > 0 ? echoTime * Math.ceil(Math.log(0.003) / Math.log(echoFb)) : 0;
  const len = Math.ceil((dry + Math.max(hallLen, echoLen) + 0.1) * sr);

  const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const ctx = new OAC(2, len, sr);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.playbackRate.value = rate;
  const sig = voice(ctx, src, fx.voice);
  const out = gain(ctx, 1);
  out.connect(ctx.destination);

  // Trocken, etwas leiser je mehr Effekt
  chain(sig, gain(ctx, 1 - 0.3 * fx.hall - 0.15 * fx.echo), out);

  if (fx.echo > 0) {
    const d = ctx.createDelay(1);
    d.delayTime.value = echoTime;
    const fb = gain(ctx, echoFb);
    const lp = biq(ctx, 'lowpass', 3800);
    sig.connect(d);
    chain(d, lp, fb, d);
    chain(lp, gain(ctx, 0.25 + 0.5 * fx.echo), out);
  }
  if (fx.hall > 0) {
    const conv = ctx.createConvolver();
    conv.buffer = impulse(ctx, hallLen);
    const pre = ctx.createDelay(0.1);
    pre.delayTime.value = 0.02 + 0.02 * fx.hall;
    sig.connect(pre);
    chain(pre, conv, gain(ctx, 0.15 + 0.85 * fx.hall), out);
  }

  src.start(0, start, span);
  const res = await renderOffline(ctx);
  return trimTail(res, Math.round(dry * sr), make);
}
