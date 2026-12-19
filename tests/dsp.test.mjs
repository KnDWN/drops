// node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { loudness, peak, normGain, autoTrim, peaksOf, fmtSec, fmtClock, toB64, fromB64 } from '../js/dsp.js';

const sr = 48000;
const sine = (f, amp, sec, rate = sr) => {
  const n = Math.round(sec * rate), x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = amp * Math.sin((2 * Math.PI * f * i) / rate);
  return x;
};

test('BS.1770-Referenz: 997-Hz-Sinus mit 0 dBFS in einem Kanal ergibt −3,01 LUFS', () => {
  const l = loudness([sine(997, 1, 5)], sr);
  assert.ok(Math.abs(l - -3.01) < 0.05, `gemessen ${l}`);
});

test('gleiches Ergebnis bei 44,1 kHz', () => {
  const l = loudness([sine(997, 1, 5, 44100)], 44100);
  assert.ok(Math.abs(l - -3.01) < 0.05, `gemessen ${l}`);
});

test('−20 dB Pegel ergibt −23,01 LUFS', () => {
  const l = loudness([sine(997, 0.1, 5)], sr);
  assert.ok(Math.abs(l - -23.01) < 0.05, `gemessen ${l}`);
});

test('Stereo mit gleichem Signal auf beiden Kanälen ist 3 dB lauter', () => {
  const s = sine(997, 0.1, 5);
  const l = loudness([s, s], sr);
  assert.ok(Math.abs(l - -20.0) < 0.06, `gemessen ${l}`);
});

test('Stille vor und nach dem Signal zählt nicht (Gating)', () => {
  const s = sine(997, 0.1, 3);
  const x = new Float32Array(sr * 9);
  x.set(s, sr * 3);
  const l = loudness([x], sr);
  // Ohne Gating wären es −23,01 + 10·log10(3/9) ≈ −27,8 LUFS.
  // Mit Gating bleiben 27 volle und 6 angeschnittene Blöcke (zusammen 3 volle) übrig:
  // −23,01 + 10·log10(30/33) ≈ −23,42 LUFS, wie bei jedem BS.1770-Messgerät.
  const expected = -23.01 + 10 * Math.log10(30 / 33);
  assert.ok(Math.abs(l - expected) < 0.05, `gemessen ${l}, erwartet ${expected}`);
});

test('kurzer Clip unter 400 ms liefert trotzdem einen Wert', () => {
  const l = loudness([sine(997, 1, 0.2)], sr);
  assert.ok(Math.abs(l - -3.01) < 0.3, `gemessen ${l}`);
});

test('komplette Stille ergibt −Infinity', () => {
  assert.equal(loudness([new Float32Array(sr)], sr), -Infinity);
});

test('normGain hebt leise Clips an und begrenzt am Spitzenpegel', () => {
  // −30 LUFS auf −14: +16 dB gewünscht, Spitze 0,1 erlaubt bis +3 dBFS → 14,1-fach
  const g = normGain(-30, 0.1, -14, 3);
  assert.ok(Math.abs(g - 10 ** (16 / 20)) < 1e-9);
  const capped = normGain(-30, 0.5, -14, 3);
  assert.ok(Math.abs(capped - 10 ** (3 / 20) / 0.5) < 1e-9);
  assert.equal(normGain(-Infinity, 0.5, -14), 1);
  assert.equal(normGain(-20, 0.5, null), 1);
});

test('normGain arbeitet wie Spotify: Spitzen bleiben unter −1 dBFS, nie leiser als nötig', () => {
  // Leiser machen geht immer, auch bei hoher Spitze
  assert.ok(Math.abs(normGain(-9, 1, -14) - 10 ** (-5 / 20)) < 1e-9);
  // Anheben stoppt bei −1 dBFS Spitze
  const g = normGain(-20, 0.5, -14);
  assert.ok(Math.abs(g * 0.5 - 10 ** (-1 / 20)) < 1e-9, `Spitze ${g * 0.5}`);
  // Spitze schon über −1 dBFS: bleibt wie er ist, wird nicht leiser gemacht
  assert.equal(normGain(-20, 0.95, -14), 1);
});

test('weiche Obergrenze: unten unverändert, nie über 0,99', async () => {
  const { softClipCurve } = await import('../js/audio.js');
  const c = softClipCurve(4097);
  const at = (r) => c[Math.round(((r / 2 + 1) / 2) * (c.length - 1))];
  assert.ok(Math.abs(at(0.5) - 0.5) < 1e-3, `0,5 → ${at(0.5)}`);
  assert.ok(Math.abs(at(-0.7) + 0.7) < 1e-3);
  assert.ok(at(1.0) > 0.9 && at(1.0) < 0.99, `1,0 → ${at(1.0)}`);
  assert.ok(Math.max(...c) <= 0.99 && Math.min(...c) >= -0.99);
  for (let i = 1; i < c.length; i++) assert.ok(c[i] >= c[i - 1], 'monoton');
});

test('autoTrim schneidet Stille ab und lässt etwas Luft', () => {
  const x = new Float32Array(sr * 3);
  x.set(sine(440, 0.5, 1), sr); // Signal von 1 s bis 2 s
  const { a, b } = autoTrim(x, sr, peak([x]));
  assert.ok(a > 0.9 && a < 1.0, `a=${a}`);
  assert.ok(b > 2.0 && b < 2.25, `b=${b}`);
});

test('autoTrim lässt durchgehende Signale unangetastet', () => {
  const x = sine(440, 0.5, 2);
  assert.deepEqual(autoTrim(x, sr, peak([x])), { a: 0, b: 0 });
});

test('peaksOf liefert n Werte zwischen 0 und 1', () => {
  const p = peaksOf(sine(440, 0.8, 1), 50);
  assert.equal(p.length, 50);
  assert.ok(Math.max(...p) <= 0.8 + 1e-6 && Math.min(...p) > 0.5);
});

test('Zeitformate auf Deutsch', () => {
  assert.equal(fmtSec(2.345), '2,35 s');
  assert.equal(fmtSec(12.3), '12,3 s');
  assert.equal(fmtSec(75), '1:15 min');
  assert.equal(fmtClock(65.37), '1:05,3');
});

test('Base64 hin und zurück ist verlustfrei', () => {
  const u = new Uint8Array(100000);
  for (let i = 0; i < u.length; i++) u[i] = (i * 7919) & 255;
  const back = new Uint8Array(fromB64(toB64(u.buffer)));
  assert.deepEqual(back, u);
});

// ---------- Effekte (fx.js): Bereinigen, Voreinstellungen, Zwischenspeicher-Schlüssel ----------
import { cleanFx, hasFx, presetOf, fxKey, rateOf, PRESETS } from '../js/fx.js';

test('cleanFx: ohne Effekt kommt nichts zurück, Werte werden begrenzt', () => {
  assert.equal(cleanFx(undefined), undefined);
  assert.equal(cleanFx({ hall: 0, echo: 0, voice: 'normal' }), undefined);
  assert.deepEqual(cleanFx({ hall: 3, echo: -1, voice: 'gibtsnicht' }), { hall: 1, echo: 0, voice: 'normal' });
  assert.deepEqual(cleanFx({ hall: 0, echo: 0, voice: 'roboter' }), { hall: 0, echo: 0, voice: 'roboter' });
  assert.equal(cleanFx({ hall: NaN, echo: 'x', voice: 'radio' }).hall, 0);
});

test('Voreinstellungen werden wiedererkannt, jede hat einen eigenen Klang', () => {
  for (const p of PRESETS) assert.equal(presetOf(p.fx), p.id);
  assert.equal(presetOf(undefined), 'none');
  assert.equal(presetOf({ hall: 0.33, echo: 0, voice: 'normal' }), null);
  assert.equal(new Set(PRESETS.map((p) => JSON.stringify(p.fx))).size, PRESETS.length);
  assert.equal(PRESETS.filter((p) => !hasFx(p.fx)).length, 1); // nur „Ohne“ ist ohne Effekt
});

test('fxKey ändert sich mit Effekt und Zuschnitt, rateOf nur bei hoch/tief', () => {
  const s = { a: 0.2, b: 3, fx: { hall: 0.5, echo: 0, voice: 'normal' } };
  assert.equal(fxKey(s), fxKey({ ...s }));
  assert.notEqual(fxKey(s), fxKey({ ...s, a: 0.3 }));
  assert.notEqual(fxKey(s), fxKey({ ...s, fx: { ...s.fx, hall: 0.6 } }));
  assert.equal(rateOf(s.fx), 1);
  assert.ok(rateOf({ voice: 'hoch' }) > 1 && rateOf({ voice: 'tief' }) < 1);
});