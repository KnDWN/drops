// Drops – App-Logik
import { Engine } from './audio.js';
import { Recorder, canRecord } from './recorder.js';
import { Spotify, redirectUri, parseCode, spotifyError } from './spotify.js';
import { sounds as db, prefs, persist, persisted } from './store.js';
import { uid, clamp, autoTrim, peaksOf, fmtSec, fmtClock, fmtBytes, today, toB64, fromB64 } from './dsp.js';
import { $, h, icon, cssColor, toast, haptic, setHaptics, nativeSwitch, sheet, actionSheet, menu, popup, toggle, slider, segmented, group, row } from './ui.js';
import { PAD_ICONS } from './icons.js';
import { PRESETS, VOICES, presetOf, cleanFx, hasFx } from './fx.js';

const VERSION = '1.2.0';

// iOS-Systemfarben, für weiße Schrift leicht abgedunkelt wo nötig
const COLORS = ['#FF3B30', '#FF9500', '#F2B600', '#34C759', '#00C7BE', '#30B0C7', '#32ADE6', '#007AFF', '#5856D6', '#AF52DE', '#FF2D55', '#8E8E93'];
const COLOR_NAMES = ['Rot', 'Orange', 'Gelb', 'Grün', 'Mint', 'Türkis', 'Cyan', 'Blau', 'Indigo', 'Lila', 'Pink', 'Grau'];
const ICON_NAMES = { wave: 'Wellenform', mic: 'Mikrofon', horn: 'Horn', clap: 'Funkeln', siren: 'Sirene', laser: 'Zielscheibe', drop: 'Drop', bolt: 'Blitz', star: 'Stern', flame: 'Flamme', heart: 'Herz', crown: 'Krone', note: 'Note', bell: 'Glocke', smile: 'Smiley', radio: 'Funk', party: 'Party', speaker: 'Lautsprecher', rewind: 'Zurückspulen', disc: 'Schallplatte', drum: 'Trommel' };

// Echte Aufnahmen aus sounds/ (alle CC0, Quellen in sounds/QUELLEN.md). a/b: Zuschnitt in Sekunden.
const BUILTIN = [
  { key: 'airhorn', name: 'Air-Horn', icon: 'horn', color: '#FF3B30' },
  { key: 'applaus', name: 'Applaus', icon: 'party', color: '#FF9500', fade: true },
  { key: 'sirene', name: 'Sirene', icon: 'siren', color: '#007AFF', b: 3.2 },
  { key: 'rewind', name: 'Rewind', icon: 'rewind', color: '#34C759' },
  { key: 'scratch', name: 'Scratch', icon: 'disc', color: '#00C7BE' },
  { key: 'bassdrop', name: 'Bass-Drop', icon: 'drop', color: '#5856D6' },
  { key: 'laser', name: 'Laser', icon: 'laser', color: '#AF52DE', b: 0.9 },
  // Der Beckenschlag am Ende bremst den Abgleich, deshalb etwas mehr Grundlautstärke
  { key: 'trommelwirbel', name: 'Trommelwirbel', icon: 'drum', color: '#F2B600', b: 7, vol: 1.4 },
  { key: 'badumtss', name: 'Ba-Dum-Tss', icon: 'smile', color: '#FF2D55', a: 0.2, b: 5 },
];

const MODES = [['once', 'Einmal'], ['hold', 'Halten'], ['loop', 'Schleife']];
const MODE_HELP = {
  once: 'Tippen spielt den Sound. Nochmal tippen startet ihn von vorn.',
  hold: 'Spielt, solange dein Finger auf der Kachel liegt.',
  loop: 'Tippen startet die Schleife, nochmal tippen stoppt sie.',
};
// Spotifys Stufen beim „Lautstärkepegel“ (LUFS), damit Sounds genauso laut sind wie die Musik
const TARGETS = [['-11', 'Laut'], ['-14', 'Normal'], ['-19', 'Leise'], ['off', 'Aus']];
// Was Spotify macht, solange ein Sound läuft: Anteil leiser, 1 = pausieren
const DUCKS = [['0', 'Normal weiter'], ['0.2', '20 % leiser'], ['0.5', '50 % leiser'], ['0.8', '80 % leiser'], ['1', 'Pausieren']];
const duckName = (v) => (DUCKS.find(([k]) => Number(k) === Number(v)) || DUCKS[0])[1];

// ---------- Umgebung ----------

const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const STANDALONE = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
let FRAMED = false;
try { FRAMED = window.top !== window.self; } catch { FRAMED = true; }

// ---------- Zustand ----------

const set = { target: -14, vol: 1, poly: true, instant: false, silent: false, haptics: true, accessory: true, onboarded: false, duck: 0, ...prefs.get('settings', {}) };
const saveSet = () => prefs.set('settings', set);

const eng = new Engine();
const sp = new Spotify();
const rec = canRecord() ? new Recorder(eng) : null;
const S = { list: [], edit: false, tab: 'pads', storage: true, onFrame: null };

function applySettings() {
  eng.target = set.target;
  eng.poly = set.poly;
  eng.setVolume(set.vol);
  eng.setMixMode(set.silent ? 'playback' : 'ambient');
  setHaptics(set.haptics);
}

const byId = (id) => S.list.find((s) => s.id === id);
// Eigene Wahl des Sounds, sonst die Einstellung. „Spotify pausieren“ aus Version 1.1 zählt als Pausieren.
const duckOf = (s) => (!s ? 0 : s.duck != null ? s.duck : s.talkover ? 1 : set.duck || 0);
const tileOf = (id) => $('#grid').querySelector(`.tile[data-id="${CSS.escape(id)}"]`);

function mk(o) {
  return {
    id: uid(), name: 'Sound', icon: 'wave', color: COLORS[S.list.length % COLORS.length], mode: 'once',
    vol: 1, fade: false, talkover: false, a: 0, b: 0, order: S.list.length, created: Date.now(), kind: 'file', ...o,
  };
}

async function ensureBuf(s) {
  const b = await eng.buffer(s);
  if (s.lufs == null || s.dur == null) {
    Object.assign(s, Engine.analyze(b));
    if (byId(s.id)) db.put(s).catch(() => {});
  }
  // Effekt gleich vorrechnen, damit der erste Tipp ohne Verzögerung klingt
  if (hasFx(s.fx)) await eng.prepared(s).catch(() => {});
  return b;
}

async function saveOrder() {
  S.list.forEach((s, i) => { s.order = i; });
  await db.putMany(S.list).catch(() => {});
}

// ---------- Laden ----------

const builtin = (b, o = {}) => mk({ ...b, kind: 'builtin', ...o });

// Version 1.0 hatte synthetische Sounds. Sie werden durch die echten Aufnahmen ersetzt;
// eigene Änderungen an Farbe, Symbol, Modus und Lautstärke bleiben erhalten.
const SYNTH_TO_KEY = { horn: 'airhorn', clap: 'applaus', siren: 'sirene', laser: 'laser', drop: 'bassdrop' };
const OLD_NAMES = { horn: 'Air-Horn', clap: 'Klatschen', siren: 'Sirene', laser: 'Laser', drop: 'Bass-Drop' };

function fromSynth(s) {
  const b = BUILTIN.find((x) => x.key === SYNTH_TO_KEY[s.synth]);
  if (!b) return null;
  const n = { ...s, kind: 'builtin', key: b.key, a: b.a || 0, b: b.b || 0, fade: b.fade || s.fade };
  if (s.name === OLD_NAMES[s.synth]) n.name = b.name;
  if (s.synth === 'clap' && s.icon === 'clap') n.icon = b.icon;
  delete n.synth; delete n.lufs; delete n.peak; delete n.dur;
  return n;
}

async function migrate() {
  if (prefs.get('builtins', 1) >= 2) return;
  if (S.list.some((s) => s.kind === 'synth')) {
    S.list = S.list.map((s) => (s.kind === 'synth' ? fromSynth(s) : s)).filter(Boolean);
    // Die neuen Aufnahmen dazulegen, die es in Version 1.0 noch nicht gab
    const have = new Set(S.list.filter((s) => s.kind === 'builtin').map((s) => s.key));
    for (const b of BUILTIN) if (!have.has(b.key)) S.list.push(builtin(b, { order: S.list.length }));
    await saveOrder();
  }
  prefs.set('builtins', 2);
}

async function load() {
  try { S.list = await db.all(); } catch { S.list = []; S.storage = false; }
  S.list.sort((a, b) => a.order - b.order);
  if (!S.list.length && !prefs.get('seeded', false)) {
    S.list = BUILTIN.map((b, i) => builtin(b, { order: i }));
    if (S.storage) { await db.putMany(S.list).catch(() => {}); prefs.set('seeded', true); }
    prefs.set('builtins', 2);
  } else {
    await migrate();
  }
  S.list.sort((a, b) => a.order - b.order);
  renderPads();
  // Kurze Sounds vorab dekodieren, damit der erste Tipp sofort klingt
  for (const s of S.list) {
    if ((s.dur || 0) > 30) continue;
    try { await ensureBuf(s); } catch {}
  }
}

// ---------- Pads ----------

function tileEl(s, preview = false) {
  const t = h('div', { class: 'tile' + (preview ? ' preview' : ''), style: { '--c': s.color } },
    h('span', { class: 'ic' }, icon(s.icon, 28)),
    h('span', { class: 'eq', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i')),
    h('span', { class: 'nm', text: s.name || 'Sound' }),
  );
  if (s.mode !== 'once') t.append(h('span', { class: 'badge' }, icon(s.mode === 'loop' ? 'loop' : 'hand', 13), s.mode === 'loop' ? 'Schleife' : 'Halten'));
  const fxName = fxLabel(s.fx);
  if (fxName) t.append(h('span', { class: 'fxb', text: fxName }));
  if (preview) { t.setAttribute('aria-hidden', 'true'); return t; }
  t.dataset.id = s.id;
  t.setAttribute('role', 'button');
  t.tabIndex = 0;
  t.setAttribute('aria-label', s.name + (s.mode === 'once' ? '' : ', ' + (s.mode === 'loop' ? 'Schleife' : 'Halten')) + (fxName ? ', Effekt ' + fxName : ''));
  t.append(
    h('button', { class: 'more', type: 'button', 'aria-label': 'Bearbeiten: ' + s.name }, icon('more', 18)),
    h('button', { class: 'del', type: 'button', 'aria-label': s.name + ' löschen' }, h('span')),
    h('span', { class: 'bar' }),
  );
  if (eng.playing(s.id)) t.classList.add('on');
  return t;
}

/** Kurzer Name für den Effekt eines Sounds, z. B. „Stadion“ oder „Hall“. */
function fxLabel(fx) {
  if (!hasFx(fx)) return '';
  const p = presetOf(fx);
  if (p) return PRESETS.find((x) => x.id === p).name;
  if (fx.voice && fx.voice !== 'normal') return VOICES.find(([v]) => v === fx.voice)[1];
  return fx.hall > 0 && fx.echo > 0 ? 'Hall + Echo' : fx.hall > 0 ? 'Hall' : 'Echo';
}

function renderPads() {
  const g = $('#grid');
  g.replaceChildren(...S.list.map((s) => tileEl(s)));
  if (S.list.length) {
    g.append(h('button', { class: 'addtile', type: 'button', 'aria-label': 'Sound hinzufügen', onclick: (e) => addMenu(e.currentTarget) }, icon('plus', 26), h('span', { text: 'Hinzufügen' })));
  }
  $('#empty').hidden = S.list.length > 0;
  const n = S.list.length;
  $('#padsFoot').textContent = n
    ? (n === 1 ? '1 Sound' : n + ' Sounds') + ' · Halte eine Kachel gedrückt für mehr Optionen.'
    : '';
}

function setEdit(on) {
  S.edit = on;
  document.body.classList.toggle('editing', on);
  if (on) eng.stopAll(0.05);
  renderNav();
  haptic();
}

// Gesten auf den Kacheln: Tippen, Halten-Modus, langes Drücken, Ziehen im Bearbeiten-Modus
let press = null;

function bindGrid() {
  const g = $('#grid');

  g.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    const el = e.target.closest('.tile');
    if (!el || e.target.closest('.more,.del')) return;
    const s = byId(el.dataset.id);
    if (!s) return;
    eng.unlock();
    press = { el, s, x: e.clientX, y: e.clientY, pid: e.pointerId, moved: false, long: false, started: false, holding: false, drag: false, timer: 0 };
    el.classList.add('down');

    if (S.edit) {
      press.timer = setTimeout(() => startDrag(), 200);
      return;
    }
    if (s.mode === 'hold') {
      press.started = true; press.holding = true;
      const p = press;
      trigger(s, el).then(() => { if (!p.holding) release(s); });
      return;
    }
    if (set.instant) { press.started = true; trigger(s, el); }
    press.timer = setTimeout(() => {
      if (!press || press.moved) return;
      press.long = true;
      el.classList.remove('down');
      if (press.started) eng.stop(s.id, 0.05);
      haptic();
      tileMenu(s, el);
    }, 480);
  });

  g.addEventListener('pointermove', (e) => {
    if (!press || e.pointerId !== press.pid) return;
    if (press.drag) { moveDrag(e); return; }
    if (!press.moved && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 9) {
      press.moved = true;
      clearTimeout(press.timer);
      press.el.classList.remove('down');
    }
  });

  const end = (e) => {
    if (!press || e.pointerId !== press.pid) return;
    const p = press;
    press = null;
    clearTimeout(p.timer);
    p.el.classList.remove('down');
    if (p.drag) { endDrag(p); return; }
    if (p.holding) { p.holding = false; release(p.s); return; }
    if (e.type === 'pointercancel' || p.long || p.moved) return;
    if (S.edit) { openEditor(p.s); return; }
    if (!p.started) trigger(p.s, p.el);
  };
  g.addEventListener('pointerup', end);
  g.addEventListener('pointercancel', end);

  // Während des Ziehens darf die Seite nicht scrollen
  g.addEventListener('touchmove', (e) => { if (press && press.drag) e.preventDefault(); }, { passive: false });
  g.addEventListener('contextmenu', (e) => { if (e.target.closest('.tile')) e.preventDefault(); });

  g.addEventListener('click', (e) => {
    const t = e.target.closest('.tile');
    if (!t) return;
    const s = byId(t.dataset.id);
    if (!s) return;
    if (e.target.closest('.more')) { openEditor(s); return; }
    if (e.target.closest('.del')) { confirmDelete(s); }
  });

  g.addEventListener('keydown', (e) => {
    if (e.target.classList?.contains('tile') && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      const s = byId(e.target.dataset.id);
      if (!s) return;
      if (S.edit) openEditor(s); else trigger(s, e.target);
    }
  });
}

function startDrag() {
  const p = press;
  if (!p || p.moved) return;
  p.drag = true;
  const r = p.el.getBoundingClientRect();
  p.gx = p.x - r.left;
  p.gy = p.y - r.top;
  p.el.classList.add('lift');
  haptic();
}

function moveDrag(e) {
  const p = press, el = p.el, g = $('#grid');
  const gr = g.getBoundingClientRect();
  el.style.transform = `translate(${e.clientX - gr.left - p.gx - el.offsetLeft}px, ${e.clientY - gr.top - p.gy - el.offsetTop}px) scale(1.06)`;
  el.style.pointerEvents = 'none';
  const under = document.elementFromPoint(e.clientX, e.clientY)?.closest('.tile');
  el.style.pointerEvents = '';
  if (under && under !== el && under.parentNode === g) {
    const tiles = [...g.querySelectorAll('.tile')];
    const i = tiles.indexOf(el), j = tiles.indexOf(under);
    g.insertBefore(el, i < j ? under.nextSibling : under);
    el.style.transform = `translate(${e.clientX - gr.left - p.gx - el.offsetLeft}px, ${e.clientY - gr.top - p.gy - el.offsetTop}px) scale(1.06)`;
    haptic();
  }
}

function endDrag(p) {
  p.el.classList.remove('lift');
  p.el.style.transform = '';
  const ids = [...$('#grid').querySelectorAll('.tile')].map((t) => t.dataset.id);
  S.list = ids.map(byId).filter(Boolean);
  saveOrder();
}

// ---------- Abspielen ----------

async function trigger(s, el) {
  haptic();
  if (el) { el.classList.add('hit'); setTimeout(() => el.classList.remove('hit'), 180); }
  if (s.mode === 'loop' && eng.playing(s.id)) { eng.stop(s.id, s.fade ? 0.25 : 0.05); return; }
  try { await ensureBuf(s); } catch { toast('„' + s.name + '“ lässt sich nicht abspielen.'); return; }
  const dk = duckOf(s);
  if (dk > 0 && sp.connected) sp.duck(dk);
  await eng.play(s);
}

function release(s) { eng.stop(s.id, s.fade ? 0.2 : 0.04); }

let raf = 0;
function progressLoop() {
  if (raf) return;
  const f = () => {
    raf = 0;
    if (!eng.voices.size && !S.onFrame) return;
    for (const id of eng.voices.keys()) {
      const el = tileOf(id);
      if (el) el.style.setProperty('--p', eng.progress(id).toFixed(4));
    }
    S.onFrame && S.onFrame();
    raf = requestAnimationFrame(f);
  };
  raf = requestAnimationFrame(f);
}

function updateStopAll() {
  $('#stopAll').hidden = eng.voices.size === 0;
}

eng.on((id, on) => {
  const el = tileOf(id);
  if (el) { el.classList.toggle('on', on); if (!on) el.style.removeProperty('--p'); }
  updateStopAll();
  if (on) progressLoop();
  else if (sp.ducking) {
    // Musik erst zurückholen, wenn kein Sound mehr läuft, der sie leiser haben will
    setTimeout(() => {
      if (![...eng.voices.keys()].some((k) => duckOf(byId(k)) > 0)) sp.unduck();
    }, 300);
  }
});

// ---------- Kontextmenü, Löschen, Duplizieren, Teilen ----------

function tileMenu(s, el) {
  menu(el, [
    { label: 'Bearbeiten', icon: 'edit', run: () => openEditor(s) },
    { label: 'Duplizieren', icon: 'copy', run: () => duplicate(s) },
    s.data && { label: 'Teilen', icon: 'share', run: () => shareSound(s) },
    '-',
    { label: 'Löschen', icon: 'trash', dest: true, run: () => confirmDelete(s) },
  ].filter(Boolean), { lift: true });
}

function addMenu(anchor) {
  menu(anchor, [
    rec && { label: 'Aufnehmen', icon: 'mic', run: () => switchTab('rec') },
    { label: 'Datei importieren', icon: 'folder', run: () => $('#fileIn').click() },
    { label: 'Party-Sounds', icon: 'sparkle', run: restoreBuiltins },
  ].filter(Boolean));
}

async function confirmDelete(s) {
  const r = await actionSheet({
    message: `„${s.name}“ wird von diesem Gerät gelöscht.`,
    actions: [{ id: 'del', label: 'Sound löschen', role: 'destructive' }, { role: 'cancel', label: 'Abbrechen' }],
  });
  if (r !== 'del') return false;
  eng.stop(s.id, 0.03);
  eng.forget(s.id);
  S.list = S.list.filter((x) => x !== s);
  await db.del(s.id).catch(() => {});
  await saveOrder();
  renderPads();
  haptic();
  return true;
}

/** Kopie eines Sounds (eigene id, eigener Effekt), noch nicht gespeichert. */
function cloneOf(s, name) {
  const c = { ...s, id: uid(), name: (name || s.name + ' Kopie').slice(0, 40), created: Date.now(), fx: s.fx ? { ...s.fx } : undefined };
  for (const k of Object.keys(c)) if (k[0] === '_') delete c[k];
  const b = eng.buf.get(s.id);
  if (b) eng.buf.set(c.id, b); // Audiodaten sind dieselben, nicht nochmal dekodieren
  const r = eng.fx.get(s.id);
  if (r) eng.fx.set(c.id, r);  // vorgerechneter Effekt gilt weiter, solange Effekt und Zuschnitt gleich sind
  return c;
}

/** Legt die Kopie direkt hinter dem Original ab und zeigt sie kurz an. */
async function insertCopy(c, after) {
  const i = S.list.indexOf(after);
  const at = i < 0 ? S.list.length : i + 1;
  S.list.splice(at, 0, c);
  try { await db.put(c); } catch { S.list.splice(at, 1); toast('Kein Platz mehr auf dem Gerät.'); return false; }
  await saveOrder();
  renderPads();
  const el = tileOf(c.id);
  if (el) { el.classList.add('born'); el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
  return true;
}

// Duplizieren öffnet die Kopie gleich zum Bearbeiten: meist will man ja etwas daran ändern.
// Sichern legt sie hinter das Original, Abbrechen verwirft sie.
function duplicate(s) {
  openEditor(cloneOf(s), { isNew: true, after: s, title: 'Kopie' });
}

function extFor(mime = '') {
  if (/mpeg|mp3/.test(mime)) return '.mp3';
  if (/wav/.test(mime)) return '.wav';
  if (/webm/.test(mime)) return '.webm';
  if (/ogg/.test(mime)) return '.ogg';
  if (/caf/.test(mime)) return '.caf';
  if (/aiff/.test(mime)) return '.aiff';
  if (/flac/.test(mime)) return '.flac';
  return '.m4a';
}

const safeName = (n) => String(n || '').replace(/[\\/:*?"<>|]+/g, '').trim().slice(0, 60) || 'Sound';

async function shareFile(file, title) {
  try {
    if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], title }); return; }
  } catch (e) { if (e.name === 'AbortError') return; }
  const url = URL.createObjectURL(file);
  const a = h('a', { href: url, download: file.name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15000);
}

function shareSound(s) {
  if (!s.data) return;
  return shareFile(new File([s.data], safeName(s.name) + extFor(s.mime), { type: s.mime || 'audio/mp4' }), s.name);
}

async function restoreBuiltins() {
  const have = new Set(S.list.filter((s) => s.kind === 'builtin').map((s) => s.key));
  const add = BUILTIN.filter((b) => !have.has(b.key)).map((b) => builtin(b));
  if (!add.length) { toast('Alle Party-Sounds sind schon da.'); return; }
  S.list.push(...add);
  await saveOrder();
  renderPads();
  switchTab('pads');
  toast(add.length === 1 ? '1 Sound hinzugefügt' : add.length + ' Sounds hinzugefügt');
  for (const s of add) ensureBuf(s).catch(() => {});
}

// ---------- Import ----------

const cleanName = (n) => String(n).replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim().slice(0, 40) || 'Sound';

function mimeFromName(n) {
  const e = (n.split('.').pop() || '').toLowerCase();
  return { m4a: 'audio/mp4', mp3: 'audio/mpeg', wav: 'audio/wav', aac: 'audio/aac', caf: 'audio/x-caf', aif: 'audio/aiff', aiff: 'audio/aiff', flac: 'audio/flac', ogg: 'audio/ogg', opus: 'audio/ogg', webm: 'audio/webm' }[e] || 'audio/mp4';
}

async function importFiles(files) {
  const added = [];
  for (const f of files) {
    try {
      const data = await f.arrayBuffer();
      const b = await eng.decode(data);
      const info = Engine.analyze(b);
      // Stille am Anfang und Ende gleich abschneiden, wie bei Aufnahmen (im Editor änderbar)
      const s = mk({ name: cleanName(f.name), kind: 'file', mime: f.type || mimeFromName(f.name), data, icon: 'wave', ...info, ...autoTrim(b.getChannelData(0), b.sampleRate, info.peak) });
      try { await db.put(s); } catch { toast('Kein Platz mehr auf dem Gerät.'); break; }
      eng.buf.set(s.id, b);
      S.list.push(s);
      added.push(s);
    } catch {
      toast('„' + f.name + '“ ist keine lesbare Audiodatei.');
    }
  }
  if (!added.length) return;
  persist();
  renderPads();
  switchTab('pads');
  if (added.length === 1) openEditor(added[0]);
  else toast(added.length + ' Sounds hinzugefügt');
}

// ---------- Editor ----------

function trimmer(d, buf, onchange) {
  const ch = buf.getChannelData(0);
  const dur = buf.duration;
  const cv = h('canvas', { class: 'trim-cv' });
  const dimL = h('div', { class: 'trim-dim' });
  const dimR = h('div', { class: 'trim-dim' });
  const hl = h('div', { class: 'trim-h l', role: 'slider', tabindex: '0', 'aria-label': 'Anfang' });
  const hr = h('div', { class: 'trim-h r', role: 'slider', tabindex: '0', 'aria-label': 'Ende' });
  const frame = h('div', { class: 'trim-fr' }, hl, hr);
  const ph = h('div', { class: 'trim-ph' });
  const inner = h('div', { class: 'trim-in' }, cv, dimL, dimR, ph, frame);
  const el = h('div', { class: 'trim' }, inner);
  const A = () => d.a || 0;
  const B = () => d.b || dur;

  function layout() {
    const L = (A() / dur) * 100, R = (B() / dur) * 100;
    frame.style.left = `calc(${L}% - 14px)`;
    frame.style.width = `calc(${R - L}% + 28px)`;
    dimL.style.left = '0'; dimL.style.width = L + '%';
    dimR.style.left = R + '%'; dimR.style.right = '0';
    hl.setAttribute('aria-valuetext', fmtSec(A()));
    hr.setAttribute('aria-valuetext', fmtSec(B()));
  }

  function draw() {
    const w = inner.clientWidth, H = 64, dpr = Math.min(3, devicePixelRatio || 1);
    if (!w) return;
    cv.width = Math.round(w * dpr);
    cv.height = H * dpr;
    const c = cv.getContext('2d');
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, w, H);
    const n = Math.max(1, Math.floor(w / 3));
    const pk = peaksOf(ch, n);
    let mx = 0;
    for (const v of pk) if (v > mx) mx = v;
    const k = mx > 0 ? 1 / mx : 1;
    c.fillStyle = cssColor(el, '--wave');
    c.beginPath();
    for (let i = 0; i < n; i++) {
      const bh = Math.max(2, Math.sqrt(pk[i] * k) * (H - 8));
      if (c.roundRect) c.roundRect(i * 3, (H - bh) / 2, 2, bh, 1); else c.rect(i * 3, (H - bh) / 2, 2, bh);
    }
    c.fill();
  }

  function setPoint(isL, t) {
    if (isL) { d.a = clamp(t, 0, B() - 0.05); if (d.a < 0.005) d.a = 0; }
    else { const v = clamp(t, A() + 0.05, dur); d.b = v >= dur - 0.005 ? 0 : v; }
    layout();
    onchange();
  }

  for (const [hnd, isL] of [[hl, true], [hr, false]]) {
    hnd.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      hnd.setPointerCapture(e.pointerId);
      hnd.classList.add('act');
      haptic();
      const move = (ev) => {
        const r = inner.getBoundingClientRect();
        setPoint(isL, clamp((ev.clientX - r.left) / r.width, 0, 1) * dur);
      };
      const up = () => {
        hnd.classList.remove('act');
        hnd.removeEventListener('pointermove', move);
        hnd.removeEventListener('pointerup', up);
        hnd.removeEventListener('pointercancel', up);
      };
      hnd.addEventListener('pointermove', move);
      hnd.addEventListener('pointerup', up);
      hnd.addEventListener('pointercancel', up);
    });
    hnd.addEventListener('keydown', (e) => {
      const dir = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
      if (!dir) return;
      e.preventDefault();
      setPoint(isL, (isL ? A() : B()) + dir * (e.shiftKey ? 0.5 : 0.05));
    });
  }

  const ro = new ResizeObserver(() => { draw(); layout(); });
  ro.observe(inner);
  layout();

  return {
    el,
    head(t) {
      if (t == null) { ph.style.opacity = '0'; return; }
      ph.style.opacity = '1';
      ph.style.left = (t / dur) * 100 + '%';
    },
    destroy() { ro.disconnect(); },
  };
}

async function openEditor(orig, { isNew = false, after = null, title = '' } = {}) {
  eng.stopAll(0.05);
  let buf = null;
  try { buf = await ensureBuf(orig); } catch {}
  const d = { ...orig, fx: { hall: 0, echo: 0, voice: 'normal', ...(orig.fx || {}) } };

  const prev = h('div', { class: 'ed-prev' });
  const paint = () => prev.replaceChildren(tileEl({ ...d, name: d.name.trim() || 'Sound' }, true));
  paint();

  // Wellenform und Vorhören
  const times = h('div', { class: 'trim-times' });
  const timeText = () => {
    const a = d.a || 0, b = d.b || (buf ? buf.duration : 0);
    times.textContent = `${fmtSec(a)} – ${fmtSec(b)}  ·  Länge ${fmtSec(b - a)}`;
  };
  const trim = buf ? trimmer(d, buf, timeText) : null;
  if (buf) timeText();
  const playBtn = h('button', { class: 'cbtn tint', type: 'button', 'aria-label': 'Vorhören' }, icon('play', 18));
  const setPlayIcon = (on) => {
    playBtn.replaceChildren(icon(on ? 'stop' : 'play', 18));
    playBtn.setAttribute('aria-label', on ? 'Stoppen' : 'Vorhören');
  };
  const preview = async () => {
    try { await eng.play({ ...d, mode: d.mode === 'loop' ? 'loop' : 'once' }); } catch { toast('Abspielen nicht möglich.'); }
  };
  playBtn.addEventListener('click', () => {
    eng.unlock();
    if (eng.playing(d.id)) { eng.stop(d.id, 0.05); return; }
    preview();
  });
  // Läuft das Vorhören, klingt eine Änderung am Effekt kurz danach gleich mit
  let rt = 0;
  const replay = () => {
    if (!eng.playing(d.id)) return;
    clearTimeout(rt);
    rt = setTimeout(preview, 300);
  };
  const listener = (id, on) => { if (id === d.id) { setPlayIcon(on); if (!on) trim?.head(null); } };
  eng.on(listener);
  S.onFrame = () => {
    if (!trim || !buf) return;
    const pos = eng.position(d.id);
    if (pos == null) return;
    const a = d.a || 0, b = d.b || buf.duration;
    trim.head(a + pos <= b ? a + pos : null); // im Nachhall steht der Kopf nicht mehr auf der Wellenform
  };

  // Name
  const name = h('input', {
    type: 'text', class: 'tf', value: d.name, placeholder: 'Name', maxlength: '40', 'aria-label': 'Name',
    enterkeyhint: 'done', autocomplete: 'off', autocapitalize: 'sentences',
    oninput: (e) => { d.name = e.target.value; paint(); },
    onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
  });

  // Farbe und Symbol
  const pick = (cls, items, isSel, onPick, label, render) => {
    const wrap = h('div', { class: cls, role: 'radiogroup', 'aria-label': label });
    for (const it of items) {
      const b = h('button', {
        type: 'button', role: 'radio', 'aria-checked': String(isSel(it)), ...render(it),
        onclick: () => {
          onPick(it);
          wrap.querySelectorAll('[role=radio]').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
          paint(); haptic();
        },
      });
      if (cls === 'glyphs') b.append(icon(it, 22));
      wrap.append(b);
    }
    return wrap;
  };
  const colors = pick('swatches', COLORS, (c) => c === d.color, (c) => { d.color = c; }, 'Farbe',
    (c) => ({ class: 'swatch', style: { '--c': c }, 'aria-label': COLOR_NAMES[COLORS.indexOf(c)] }));
  const glyphs = pick('glyphs', PAD_ICONS, (n) => n === d.icon, (n) => { d.icon = n; }, 'Symbol',
    (n) => ({ class: 'glyph', 'aria-label': ICON_NAMES[n] || n }));

  // Wiedergabe
  const modeHelp = h('span', { text: MODE_HELP[d.mode] });
  const seg = segmented(MODES, d.mode, (m) => { d.mode = m; modeHelp.textContent = MODE_HELP[m]; paint(); }, 'Wiedergabe');

  // Lautstärke
  const volVal = h('span', { class: 'dt', text: Math.round(d.vol * 100) + ' %' });
  const vol = slider({ min: 0, max: 150, value: Math.round(d.vol * 100), label: 'Lautstärke', oninput: (v) => { d.vol = v / 100; volVal.textContent = v + ' %'; } });
  const volFoot = set.target == null
    ? '100 % ist die Originallautstärke der Datei. Den automatischen Abgleich schaltest du in den Einstellungen ein.'
    : 'Drops passt den Sound automatisch an deine Musik an: 100 % ist genauso laut wie der Song. Mehr geht, ein Begrenzer verhindert Übersteuern.';

  // Effekte: Voreinstellungen zum Antippen, darunter fein einstellen
  const hallVal = h('span', { class: 'dt', text: Math.round(d.fx.hall * 100) + ' %' });
  const echoVal = h('span', { class: 'dt', text: Math.round(d.fx.echo * 100) + ' %' });
  const fxChange = () => {
    const p = presetOf(d.fx);
    chips.forEach((c) => c.setAttribute('aria-pressed', String(c.dataset.p === p)));
    paint();
    replay();
  };
  const hallSl = slider({ min: 0, max: 100, value: Math.round(d.fx.hall * 100), label: 'Hall', oninput: (v) => { d.fx.hall = v / 100; hallVal.textContent = v + ' %'; fxChange(); } });
  const echoSl = slider({ min: 0, max: 100, value: Math.round(d.fx.echo * 100), label: 'Echo', oninput: (v) => { d.fx.echo = v / 100; echoVal.textContent = v + ' %'; fxChange(); } });
  const voiceSlot = h('span', { class: 'slot' });
  const drawVoice = () => voiceSlot.replaceChildren(popup(VOICES, d.fx.voice, (v) => { d.fx.voice = v; fxChange(); }, 'Stimme'));
  drawVoice();
  const setSl = (el, out, v) => { el.value = String(Math.round(v * 100)); el.style.setProperty('--p', Math.round(v * 100) + '%'); out.textContent = Math.round(v * 100) + ' %'; };
  const chips = PRESETS.map((p) => h('button', {
    class: 'chip', type: 'button', 'data-p': p.id, 'aria-pressed': String(presetOf(d.fx) === p.id), text: p.name,
    onclick: () => {
      d.fx = { ...p.fx };
      setSl(hallSl, hallVal, d.fx.hall);
      setSl(echoSl, echoVal, d.fx.echo);
      drawVoice();
      haptic();
      fxChange();
      if (!eng.playing(d.id) && buf) { eng.unlock(); preview(); } // gleich hören, wie es klingt
    },
  }));
  const fxGroup = group('Effekte', [
    h('div', { class: 'pad-in chips-in' }, h('div', { class: 'chips', role: 'group', 'aria-label': 'Voreinstellungen' }, chips)),
    h('div', { class: 'row slrow' }, h('span', { class: 'lbl', text: 'Hall' }), hallSl, hallVal),
    h('div', { class: 'row slrow' }, h('span', { class: 'lbl', text: 'Echo' }), echoSl, echoVal),
    row({ title: 'Stimme', right: voiceSlot }),
  ], 'Tippe eine Voreinstellung an, dann hörst du sie sofort. Das Original bleibt erhalten, mit „Ohne“ geht es jederzeit zurück.');

  // Spotify bei diesem Sound
  const duckOpts = [['auto', 'Standard'], ...DUCKS];
  const dk = popup(duckOpts, d.duck != null ? String(d.duck) : d.talkover ? '1' : 'auto', (v) => {
    d.talkover = false;
    d.duck = v === 'auto' ? undefined : Number(v);
  }, 'Spotify bei diesem Sound');
  const dkFoot = sp.connected
    ? `„Standard“ ist, was in den Einstellungen steht, gerade „${duckName(set.duck)}“. Zum Beispiel leiser für Durchsagen und normal für das Air-Horn.`
    : 'Braucht die Spotify-Verbindung in den Einstellungen. Ohne Verbindung läuft die Musik normal weiter.';

  // Kopie mit den Änderungen, das Original bleibt
  const saveAsCopy = async () => {
    const nm = d.name.trim();
    const c = cloneOf({ ...d, fx: cleanFx(d.fx) }, nm && nm !== orig.name ? nm : orig.name + ' Kopie');
    eng.stop(d.id, 0.04);
    if (!(await insertCopy(c, orig))) return;
    persist();
    haptic();
    sh.close(false);
    toast('„' + c.name + '“ angelegt');
  };

  const body = h('div', { class: 'ed' },
    prev,
    buf
      ? group(null, [h('div', { class: 'trim-row' }, playBtn, h('div', { class: 'trim-col' }, trim.el, times))], 'Zieh die gelben Griffe, um Anfang und Ende abzuschneiden.')
      : group(null, [row({ title: 'Die Audiodaten lassen sich nicht lesen.' })]),
    buf && fxGroup,
    group(null, [h('div', { class: 'row tfrow' }, name)]),
    group('Farbe', [h('div', { class: 'pad-in' }, colors)]),
    group('Symbol', [h('div', { class: 'pad-in' }, glyphs)]),
    group('Wiedergabe', [h('div', { class: 'pad-in' }, seg)], modeHelp),
    group('Lautstärke', [
      row({ title: 'Lautstärke', right: volVal }),
      h('div', { class: 'row slrow' }, icon('speakerLow', 18, 'dim'), vol, icon('speakerHigh', 18, 'dim')),
      row({ title: 'Weich ein- und ausblenden', right: toggle(d.fade, (v) => { d.fade = v; }, 'Weich ein- und ausblenden') }),
    ], volFoot),
    group('Spotify', [row({ title: 'Musik dabei', right: dk })], dkFoot),
    !isNew && group(null, [
      h('button', { class: 'row tintx', type: 'button', onclick: saveAsCopy }, icon('copy', 20), h('span', { text: 'Als neuen Sound sichern' })),
    ], 'Legt eine Kopie mit deinen Änderungen an, zum Beispiel mit Hall. Das Original bleibt, wie es war.'),
    !isNew && group(null, [h('button', {
      class: 'row dest', type: 'button', text: 'Sound löschen',
      onclick: async () => { if (await confirmDelete(orig)) sh.close(false); },
    })]),
  );

  const sh = sheet({
    title: title || (isNew ? 'Neuer Sound' : 'Sound bearbeiten'),
    body,
    doneLabel: 'Sichern',
    onDone: async () => {
      d.name = d.name.trim() || 'Sound';
      d.fx = cleanFx(d.fx);
      eng.stop(d.id, 0.04);
      clearTimeout(rt);
      if (isNew && after) {
        if (!(await insertCopy(d, after))) return false;
      } else if (isNew) {
        d.order = S.list.length;
        try { await db.put(d); } catch { toast('Speichern fehlgeschlagen. Ist der Speicher voll?'); return false; }
        S.list.push(d);
      } else {
        const before = { ...orig };
        Object.assign(orig, d);
        try { await db.put(orig); } catch { Object.assign(orig, before); toast('Speichern fehlgeschlagen.'); return false; }
      }
      persist();
      if (!(isNew && after)) renderPads(); // insertCopy hat schon gezeichnet und die Kopie markiert
      if (isNew && !after) switchTab('pads');
      haptic();
      const saved = isNew ? d : orig;
      if (hasFx(saved.fx)) eng.prepared(saved).catch(() => {});
      return true;
    },
    onClose: (saved) => {
      clearTimeout(rt);
      eng.stop(d.id, 0.04);
      eng.off(listener);
      S.onFrame = null;
      trim?.destroy();
      if (isNew && !saved) eng.forget(d.id);
    },
  });
}

// ---------- Aufnehmen ----------

const REC_HINT = 'Tippe auf den Knopf und sprich. Spotify pausiert, solange das Mikrofon an ist.';

function nextRecName() {
  let n = 0;
  for (const s of S.list) { const m = /^Aufnahme (\d+)$/.exec(s.name); if (m) n = Math.max(n, +m[1]); }
  return 'Aufnahme ' + (n + 1);
}

function drawLevels(cv, levels) {
  const w = cv.clientWidth, H = cv.clientHeight, dpr = Math.min(3, devicePixelRatio || 1);
  if (!w || !H) return;
  if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(H * dpr); }
  const c = cv.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, H);
  const cx = Math.round(w / 2), step = 4, mid = H / 2;
  const box = cv.parentNode;
  c.fillStyle = cssColor(box, '--rec-dot');
  for (let x = cx + step; x < w; x += step) c.fillRect(x, mid - 1, 2, 2);
  c.fillStyle = cssColor(box, '--red', '#ff3b30');
  c.beginPath();
  for (let i = levels.length - 1, x = cx - step; i >= 0 && x > -step; i--, x -= step) {
    const bh = Math.max(2, Math.min(1, Math.sqrt(levels[i]) * 1.15) * (H - 8));
    if (c.roundRect) c.roundRect(x, mid - bh / 2, 2.5, bh, 1.25); else c.rect(x, mid - bh / 2, 2.5, bh);
  }
  c.fill();
}

function initRecorder() {
  const box = $('#recBox');
  if (!rec) {
    box.replaceChildren(
      h('div', { class: 'empty static' },
        h('div', { class: 'empty-ic' }, icon('mic', 40)),
        h('h2', { text: FRAMED ? 'Aufnahme in der App' : 'Aufnahme nicht verfügbar' }),
        h('p', { text: FRAMED
          ? 'In dieser Vorschau darf die Seite kein Mikrofon nutzen. Installiere Drops auf dem Home-Bildschirm, dann geht es. Bis dahin: In Sprachmemos aufnehmen, „In Dateien sichern“ und hier importieren.'
          : 'Dieser Browser erlaubt hier kein Mikrofon. Nimm in Sprachmemos auf, sichere die Datei in „Dateien“ und importiere sie.' }),
        h('div', { class: 'empty-acts' }, h('button', { class: 'pbtn tint', type: 'button', text: 'Datei importieren', onclick: () => $('#fileIn').click() })),
      ),
    );
    return;
  }
  const btn = $('#recBtn'), time = $('#recTime'), hint = $('#recHint'), cv = $('#recCv');
  hint.textContent = REC_HINT;
  let levels = [], last = 0, frameId = 0, finishing = false;

  const frame = () => {
    frameId = requestAnimationFrame(frame);
    const t = rec.elapsed();
    time.textContent = fmtClock(t);
    const now = performance.now();
    if (now - last > 45) { levels.push(rec.level()); last = now; if (levels.length > 2000) levels = levels.slice(-1000); }
    drawLevels(cv, levels);
    if (t >= 300) finish();
  };

  async function finish() {
    if (finishing) return;
    finishing = true;
    cancelAnimationFrame(frameId);
    const blob = await rec.stop();
    document.body.classList.remove('recording');
    btn.setAttribute('aria-label', 'Aufnahme starten');
    hint.textContent = REC_HINT;
    haptic();
    time.textContent = fmtClock(0);
    levels = [];
    drawLevels(cv, levels);
    finishing = false;
    if (!blob || blob.size < 800) { toast('Die Aufnahme ist zu kurz.'); return; }
    try {
      const data = await blob.arrayBuffer();
      const b = await eng.decode(data);
      const info = Engine.analyze(b);
      const s = mk({ name: nextRecName(), kind: 'rec', mime: blob.type || 'audio/mp4', data, icon: 'mic', ...info, ...autoTrim(b.getChannelData(0), b.sampleRate, info.peak) });
      eng.buf.set(s.id, b);
      openEditor(s, { isNew: true });
    } catch {
      toast('Die Aufnahme konnte nicht gelesen werden.');
    }
  }

  btn.addEventListener('click', async () => {
    eng.unlock();
    if (rec.active) { finish(); return; }
    eng.stopAll(0.05);
    try { await rec.start(); } catch (e) {
      toast(e && e.name === 'NotAllowedError'
        ? 'Kein Zugriff aufs Mikrofon. Erlaube es in den iPhone-Einstellungen unter Safari › Mikrofon.'
        : 'Die Aufnahme konnte nicht starten.');
      return;
    }
    levels = [];
    document.body.classList.add('recording');
    btn.setAttribute('aria-label', 'Aufnahme stoppen');
    hint.textContent = 'Aufnahme läuft. Tippe nochmal zum Beenden.';
    haptic();
    frame();
  });

  new ResizeObserver(() => drawLevels(cv, levels)).observe(cv);
}

// ---------- Spotify-Leiste über den Tabs ----------

function coverOf(it) {
  const imgs = it?.album?.images || it?.images || it?.show?.images || [];
  const sorted = [...imgs].sort((a, b) => (a.width || 0) - (b.width || 0));
  return (sorted.find((i) => (i.width || 0) >= 64) || sorted[sorted.length - 1])?.url || '';
}

function renderAcc() {
  const a = $('#acc');
  const show = S.tab === 'pads' && !FRAMED && set.accessory && !S.edit;
  a.hidden = !show;
  if (!show) return;
  if (!sp.connected) {
    a.replaceChildren(h('a', { class: 'acc-main', href: 'spotify:' },
      h('span', { class: 'acc-art ph' }, icon('note', 18)),
      h('span', { class: 'acc-tx' }, h('b', { text: 'Spotify öffnen' }), h('small', { text: 'Song starten, dann zurück zu Drops' })),
      icon('chevron', 16, 'chev')));
    return;
  }
  const st = sp.state, it = st && st.item;
  if (!it) {
    a.replaceChildren(h('a', { class: 'acc-main', href: 'spotify:' },
      h('span', { class: 'acc-art ph' }, icon('note', 18)),
      h('span', { class: 'acc-tx' }, h('b', { text: sp.err ? 'Spotify' : 'Gerade läuft nichts' }), h('small', { text: sp.err ? spotifyError(sp.err) : 'Starte einen Song in Spotify' })),
      icon('chevron', 16, 'chev')));
    return;
  }
  const artist = it.artists ? it.artists.map((x) => x.name).join(', ') : (it.show?.name || '');
  const art = coverOf(it);
  a.replaceChildren(
    h('a', { class: 'acc-main', href: it.uri || 'spotify:', 'aria-label': `${it.name} von ${artist} in Spotify öffnen` },
      art ? h('img', { class: 'acc-art', src: art, alt: '' }) : h('span', { class: 'acc-art ph' }, icon('note', 18)),
      h('span', { class: 'acc-tx' }, h('b', { text: it.name }), h('small', { text: sp.err ? spotifyError(sp.err) : artist }))),
    h('button', { class: 'acc-btn', type: 'button', 'aria-label': st.is_playing ? 'Pause' : 'Abspielen', onclick: () => { haptic(); sp.toggle().catch(() => toast(spotifyError(sp.err))); } }, icon(st.is_playing ? 'pause' : 'play', 22)),
    h('button', { class: 'acc-btn', type: 'button', 'aria-label': 'Nächster Titel', onclick: () => { haptic(); sp.next().catch(() => toast(spotifyError(sp.err))); } }, icon('next', 22)),
  );
}

// ---------- Einstellungen ----------

async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('Kopiert'); }
  catch { toast('Kopieren geht hier nicht. Halte den Text gedrückt und kopiere ihn von Hand.'); }
}

function spotifyRows() {
  if (FRAMED) {
    return group('Spotify', [row({ icon: 'note', color: '#34C759', title: 'Spotify', detail: 'In der Vorschau aus' })],
      'In dieser Vorschau ist keine Verbindung möglich. In der installierten App geht es.');
  }
  if (sp.connected) {
    return group('Spotify', [
      row({ icon: 'note', color: '#34C759', title: 'Verbunden', detail: sp.user || '' }),
      row({ icon: 'phone', color: '#007AFF', title: 'Leiste über den Tabs', right: toggle(set.accessory, (v) => { set.accessory = v; saveSet(); renderAcc(); }, 'Spotify-Leiste anzeigen') }),
      h('button', { class: 'row dest', type: 'button', text: 'Verbindung trennen', onclick: () => { sp.logout(); renderSettings(); renderAcc(); } }),
    ], 'Drops zeigt den laufenden Titel und kann die Musik während eines Sounds leiser stellen oder pausieren.');
  }
  return group('Spotify', [
    row({ icon: 'note', color: '#34C759', title: 'Spotify verbinden', detail: sp.pending ? 'Code fehlt' : 'Optional', onclick: spotifySetup, chevron: true }),
  ], 'Zeigt den laufenden Song über den Tabs und stellt die Musik bei Sounds leiser oder pausiert sie. Für Sounds über der Musik brauchst du das nicht.');
}

// Fußzeile unter „Musik bei Sounds“: sagt ehrlich, ob das Leiserstellen auf dem aktuellen Gerät klappt
let duckFoot = null;
function duckText() {
  if (!sp.connected) return 'Dafür muss Spotify verbunden sein (unten). Ohne Verbindung läuft die Musik immer normal weiter.';
  const dv = sp.device;
  const lvl = set.duck || 0;
  if (!dv) return 'Läuft gerade kein Song, sieht Drops noch kein Gerät. „Pausieren“ klappt immer, „leiser“ nur, wenn Spotifys Gerät es erlaubt.';
  if (!dv.volume) {
    return `Spotify spielt auf „${dv.name}“. Dort lässt Spotify die Lautstärke nicht von anderen Apps ändern, bei iPhones ist das so.`
      + (lvl > 0 && lvl < 1 ? ' Wähle „Pausieren“ oder lass Spotify über ein anderes Gerät laufen.' : ' „Pausieren“ klappt.');
  }
  return `Spotify spielt auf „${dv.name}“, dort klappt das Leiserstellen. Nach dem Sound geht die Lautstärke wieder zurück.`;
}
function paintDuckFoot() { if (duckFoot && duckFoot.isConnected) duckFoot.textContent = duckText(); }

function renderSettings() {
  const root = $('#setBody');
  const level = popup(TARGETS, String(set.target ?? 'off'), (v) => {
    set.target = v === 'off' ? null : Number(v);
    eng.target = set.target;
    saveSet();
  }, 'Lautstärke wie Spotify');

  const bytes = S.list.reduce((n, s) => n + (s.data ? s.data.byteLength : 0), 0);
  const storeRow = row({ icon: 'disk', color: '#8E8E93', title: 'Speicher', detail: S.storage ? '…' : 'Nicht verfügbar' });
  if (S.storage) persisted().then((p) => { storeRow.querySelector('.dt').textContent = p ? 'Dauerhaft' : 'Normal'; });

  root.replaceChildren(...[
    group('Lautstärke', [
      row({ icon: 'speakerHigh', color: '#FF2D55', title: 'Wie Spotify', right: level }),
      h('div', { class: 'row slrow' }, icon('speakerLow', 18, 'dim'),
        slider({ min: 0, max: 150, value: Math.round(set.vol * 100), label: 'Lautstärke aller Sounds', oninput: (v) => { set.vol = v / 100; eng.setVolume(set.vol); saveSet(); } }),
        icon('speakerHigh', 18, 'dim')),
    ], 'Drops macht jeden Sound so laut wie deine Musik. Wähl dieselbe Stufe wie in Spotify beim „Lautstärkepegel“, meist „Normal“. Der Regler gilt für alle Sounds.'),
    group('Musik bei Sounds', [
      row({ icon: 'note', color: '#34C759', title: 'Spotify dabei', right: popup(DUCKS, String(set.duck || 0), (v) => { set.duck = Number(v); saveSet(); paintDuckFoot(); }, 'Spotify, solange ein Sound läuft') }),
    ], (duckFoot = h('span', { text: duckText() }))),
    group('Abspielen', [
      row({ icon: 'copy', color: '#5856D6', title: 'Mehrere gleichzeitig', right: toggle(set.poly, (v) => { set.poly = v; eng.poly = v; saveSet(); }, 'Mehrere Sounds gleichzeitig') }),
    ], 'Aus: Ein neuer Sound stoppt den vorherigen.'),
    group(null, [
      row({ icon: 'bolt', color: '#FF9500', title: 'Sofort beim Berühren', right: toggle(set.instant, (v) => { set.instant = v; saveSet(); }, 'Sofort beim Berühren auslösen') }),
    ], 'Ohne jede Verzögerung. Beim Scrollen über die Kacheln kann dann aber ein Sound losgehen.'),
    group(null, [
      row({ icon: 'moon', color: '#5E5CE6', title: 'Auch im Stummmodus', right: toggle(set.silent, (v) => { set.silent = v; applySettings(); saveSet(); }, 'Auch im Stummmodus abspielen') }),
    ], 'Spielt trotz Stummschalter, stoppt dafür aber Spotify. Nur einschalten, wenn keine Musik läuft.'),
    spotifyRows(),
    nativeSwitch && group('Bedienung', [
      row({ icon: 'hand', color: '#FF3B30', title: 'Haptisches Feedback', right: toggle(set.haptics, (v) => { set.haptics = v; setHaptics(v); saveSet(); haptic(); }, 'Haptisches Feedback') }),
    ]),
    group('Daten', [
      row({ icon: 'wave', color: '#FF9500', title: 'Sounds', detail: `${S.list.length} · ${fmtBytes(bytes)}` }),
      storeRow,
      row({ icon: 'upload', color: '#007AFF', title: 'Backup sichern', onclick: exportBackup, chevron: true }),
      row({ icon: 'download', color: '#34C759', title: 'Backup laden', onclick: () => $('#backupIn').click(), chevron: true }),
    ], 'Deine Sounds liegen nur auf diesem Gerät. Ein Backup speicherst du über das Teilen-Menü in „Dateien“ oder iCloud.'),
    group('Hilfe', [
      row({ icon: 'phone', color: '#007AFF', title: 'Zum Home-Bildschirm', onclick: installHelp, chevron: true }),
      row({ icon: 'speakerLow', color: '#FF2D55', title: 'Kein Ton?', onclick: soundHelp, chevron: true }),
      row({ icon: 'note', color: '#FF9500', title: 'Sound-Quellen', detail: 'Freesound, CC0', href: 'https://github.com/KnDWN/drops/blob/main/sounds/QUELLEN.md', chevron: true }),
      row({ icon: 'info', color: '#8E8E93', title: 'Über Drops', detail: 'Version ' + VERSION }),
    ]),
    group(null, [h('button', { class: 'row dest', type: 'button', text: 'Alle Sounds löschen', onclick: resetAll })]),
  ].filter(Boolean));
}

// ---------- Backup ----------

async function exportBackup() {
  if (!S.list.length) { toast('Es gibt noch keine Sounds.'); return; }
  const items = S.list.map((s) => {
    const o = {};
    for (const k in s) if (k[0] !== '_') o[k] = s[k];
    if (o.data) o.data = toB64(o.data);
    if (!Number.isFinite(o.lufs)) delete o.lufs;
    return o;
  });
  const json = JSON.stringify({ app: 'drops', version: 1, exported: new Date().toISOString(), sounds: items });
  await shareFile(new File([json], `Drops-Backup-${today()}.json`, { type: 'application/json' }), 'Drops-Backup');
}

function sanitize(o) {
  const num = (v, d) => (Number.isFinite(v) ? v : d);
  const s = mk({
    id: typeof o.id === 'string' && o.id.length < 40 && !byId(o.id) ? o.id : uid(),
    name: String(o.name || 'Sound').slice(0, 40),
    icon: PAD_ICONS.includes(o.icon) ? o.icon : 'wave',
    color: /^#[0-9a-f]{6}$/i.test(o.color) ? o.color : COLORS[0],
    mode: ['once', 'hold', 'loop'].includes(o.mode) ? o.mode : 'once',
    vol: clamp(num(o.vol, 1), 0, 1.5),
    fade: !!o.fade, talkover: !!o.talkover,
    a: Math.max(0, num(o.a, 0)), b: Math.max(0, num(o.b, 0)),
    kind: ['file', 'rec', 'builtin', 'synth'].includes(o.kind) ? o.kind : 'file',
    created: num(o.created, Date.now()),
    fx: cleanFx(o.fx),
    duck: Number.isFinite(o.duck) ? clamp(o.duck, 0, 1) : undefined,
  });
  if (s.kind === 'synth') {
    // Backup aus Version 1.0: synthetischen Sound gegen die echte Aufnahme tauschen
    if (!SYNTH_TO_KEY[o.synth]) return null;
    return fromSynth({ ...s, synth: o.synth });
  }
  if (s.kind === 'builtin') {
    if (!BUILTIN.some((b) => b.key === o.key)) return null;
    s.key = o.key;
  } else {
    if (typeof o.data !== 'string') return null;
    s.data = fromB64(o.data);
    s.mime = typeof o.mime === 'string' ? o.mime.slice(0, 60) : 'audio/mp4';
  }
  if (Number.isFinite(o.lufs)) s.lufs = o.lufs;
  if (Number.isFinite(o.peak)) s.peak = o.peak;
  if (Number.isFinite(o.dur)) s.dur = o.dur;
  return s;
}

async function importBackup(file) {
  let j;
  try { j = JSON.parse(await file.text()); } catch { toast('Diese Datei ist kein Drops-Backup.'); return; }
  if (!j || j.app !== 'drops' || !Array.isArray(j.sounds)) { toast('Diese Datei ist kein Drops-Backup.'); return; }
  const add = [];
  for (const o of j.sounds) { try { const s = sanitize(o); if (s) add.push(s); } catch {} }
  if (!add.length) { toast('Im Backup sind keine Sounds.'); return; }
  S.list.push(...add);
  try { await saveOrder(); } catch {}
  persist();
  renderPads();
  if (S.tab === 'set') renderSettings();
  toast(add.length === 1 ? '1 Sound geladen' : add.length + ' Sounds geladen');
  for (const s of add) if ((s.dur || 0) <= 30) ensureBuf(s).catch(() => {});
}

async function resetAll() {
  const r = await actionSheet({
    title: 'Alle Sounds löschen?',
    message: 'Alle Sounds werden von diesem Gerät entfernt. Das lässt sich nicht rückgängig machen. Sichere vorher ein Backup, wenn du sie behalten willst.',
    actions: [{ id: 'del', label: 'Alle löschen', role: 'destructive' }, { role: 'cancel', label: 'Abbrechen' }],
  });
  if (r !== 'del') return;
  eng.stopAll(0.03);
  S.list.forEach((s) => eng.forget(s.id));
  S.list = [];
  await db.clear().catch(() => {});
  prefs.set('seeded', true);
  renderPads();
  renderSettings();
  toast('Alle Sounds gelöscht');
}

// ---------- Hilfe-Sheets ----------

const feat = (ic, color, title, text) => h('div', { class: 'feat' },
  h('span', { class: 'feat-ic', style: { color } }, icon(ic, 30)),
  h('span', null, h('b', { text: title }), h('span', { text })));

function welcome() {
  const body = h('div', { class: 'welcome' },
    h('img', { class: 'wl-icon', src: 'icons/icon-180.png', alt: '', width: '88', height: '88' }),
    h('h1', { text: 'Willkommen bei Drops' }),
    feat('note', '#FF2D55', 'Läuft über deiner Musik', 'Deine Sounds kommen oben drauf, Spotify spielt einfach weiter.'),
    feat('mic', '#FF9500', 'Deine Stimme als Effekt', 'Aufnehmen, die Stille wird abgeschnitten, fertig.'),
    feat('speakerHigh', '#5856D6', 'Gleich laut wie der Song', 'Jeder Sound wird automatisch auf Spotifys Lautheit gebracht.'),
    IOS && !STANDALONE && !FRAMED && feat('share', '#007AFF', 'Als App installieren', 'Tippe in Safari auf Teilen und dann auf „Zum Home-Bildschirm“. Danach läuft Drops auch offline.'),
    h('p', { class: 'wl-note', text: 'Wichtig: Schalte den Stummmodus am iPhone aus, sonst bleiben die Sounds still.' }),
    h('button', { class: 'bigbtn', type: 'button', text: 'Los geht’s', onclick: () => { eng.unlock(); sh.close(true); } }),
  );
  const sh = sheet({ title: '', body, onClose: () => { set.onboarded = true; saveSet(); } });
}

const step = (n, text, ic) => h('li', { class: 'step' }, h('span', { class: 'num', text: String(n) }), h('span', { class: 'st-tx' }, text, ic && h('span', { class: 'inl' }, icon(ic, 18))));

function installHelp() {
  sheet({
    title: 'Zum Home-Bildschirm',
    body: h('div', { class: 'help' },
      h('p', { class: 'lead', text: STANDALONE ? 'Drops läuft bereits als App vom Home-Bildschirm.' : 'So wird Drops zu einer App mit eigenem Symbol, die auch ohne Internet startet.' }),
      h('ol', { class: 'steps' },
        step(1, 'Öffne diese Seite in Safari.'),
        step(2, 'Tippe auf Teilen.', 'share'),
        step(3, 'Wähle „Zum Home-Bildschirm“.'),
        step(4, 'Lass „Als Web-App öffnen“ an und tippe auf „Hinzufügen“.'),
      ),
      h('p', { class: 'note', text: 'Sounds, die du im Browser angelegt hast, sind in der installierten App nicht automatisch da. Übertrage sie mit „Backup sichern“ und „Backup laden“.' }),
    ),
  });
}

function soundHelp() {
  sheet({
    title: 'Kein Ton?',
    body: h('div', { class: 'help' },
      h('ol', { class: 'steps' },
        step(1, 'Stummmodus aus: Schalter oder Aktionstaste am iPhone, oder im Kontrollzentrum.'),
        step(2, 'iPhone-Lautstärke hoch, während Musik läuft. Sie gilt für Spotify und Drops zusammen.'),
        step(3, 'Box per Bluetooth verbunden? Dann kommt alles über die Box.'),
        step(4, 'In Drops: Gesamtlautstärke und Lautstärke des Sounds prüfen.'),
        step(5, 'Während einer Aufnahme pausiert iOS die Musik. Danach läuft sie normal weiter.'),
      ),
      h('p', { class: 'note', text: 'Wenn du ohne Musik spielst und der Stummschalter an bleiben soll, schalte in den Einstellungen „Auch im Stummmodus“ ein. Spotify stoppt dann allerdings, sobald ein Sound kommt.' }),
    ),
  });
}

/** Spotify einrichten: Anleitung und Eingabefelder auf einer Seite, Schritt für Schritt. */
function spotifySetup() {
  const uri = redirectUri();
  const cid = h('input', {
    type: 'text', class: 'tf', value: sp.clientId, placeholder: '32 Zeichen', 'aria-label': 'Client ID',
    autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false',
    oninput: (e) => sp.setClient(e.target.value.trim()),
  });
  const connect = () => {
    if (!sp.clientId) { toast('Füge zuerst die Client ID ein.'); cid.focus(); return; }
    if (!/^[0-9a-f]{32}$/i.test(sp.clientId)) { toast('Die Client ID hat 32 Zeichen aus 0–9 und a–f. Bitte prüfen.'); cid.focus(); return; }
    sp.login().catch(() => toast('Anmeldung konnte nicht starten.'));
  };
  const parts = [
    h('p', { class: 'lead', text: 'Einmalig, etwa fünf Minuten. Du brauchst Spotify Premium.' }),
    h('ol', { class: 'steps' },
      step(1, h('span', null, 'Öffne das ', h('a', { href: 'https://developer.spotify.com/dashboard', target: '_blank', rel: 'noopener', text: 'Spotify Developer Dashboard' }), ' und melde dich mit deinem Spotify-Konto an.')),
      step(2, 'Tippe auf „Create app“. Name: Drops, Beschreibung: beliebig.'),
      step(3, h('span', null, 'Bei „Redirect URIs“ diese Adresse eintragen: ', h('span', { class: 'mono', text: uri }), ' ', h('button', { class: 'mini', type: 'button', text: 'Kopieren', onclick: () => copy(uri) }))),
      step(4, '„Web API“ ankreuzen, zustimmen, speichern. Dann unter „Settings“ die Client ID kopieren.'),
      step(5, 'Client ID unten einfügen und verbinden.'),
    ),
    group(null, [
      h('div', { class: 'row tfrow' }, h('span', { class: 'lbl', text: 'Client ID' }), cid),
      h('button', { class: 'row tintx', type: 'button', text: 'Mit Spotify verbinden', onclick: connect }),
    ]),
  ];
  if (sp.pending) {
    const code = h('input', { type: 'text', class: 'tf', placeholder: 'Code oder Link', 'aria-label': 'Code von Spotify', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
    parts.push(group('Code aus Safari', [
      h('div', { class: 'row tfrow' }, h('span', { class: 'lbl', text: 'Code' }), code),
      h('button', {
        class: 'row tintx', type: 'button', text: 'Code bestätigen',
        onclick: async () => {
          const c = parseCode(code.value);
          if (!c) { toast('Das sieht nicht nach einem Spotify-Code aus.'); return; }
          try { await sp.exchange(c); toast('Mit Spotify verbunden'); sp.startPolling(); sh.close(); renderSettings(); renderAcc(); }
          catch (e) { toast(String(e.message || e)); }
        },
      }),
    ], 'Nur nötig, wenn die Anmeldung in Safari statt in Drops gelandet ist. Safari zeigt dir dann den Code.'));
  }
  parts.push(h('p', { class: 'note', text: 'Lehnt Spotify ab, trag dein Konto in der Developer-App unter „User Management“ ein. Spotify erlaubt dort höchstens fünf Personen.' }));
  const sh = sheet({ title: 'Spotify verbinden', body: h('div', { class: 'help' }, ...parts) });
}

function codeHandoff(code) {
  sheet({
    title: 'Fast geschafft',
    body: h('div', { class: 'help' },
      h('p', { class: 'lead', text: 'Die Spotify-Anmeldung ist hier in Safari gelandet statt in der Drops-App. Kopiere den Code, öffne Drops vom Home-Bildschirm und füge ihn unter Einstellungen › Spotify verbinden › Code ein.' }),
      h('div', { class: 'codebox' }, h('span', { class: 'mono', text: code })),
      h('button', { class: 'bigbtn', type: 'button', text: 'Code kopieren', onclick: () => copy(code) }),
      h('p', { class: 'note', text: 'Der Code gilt etwa zehn Minuten.' }),
    ),
  });
}

async function handleCallback() {
  const q = new URLSearchParams(location.search);
  if (!q.has('code') && !q.has('error')) return;
  history.replaceState(null, '', redirectUri());
  if (q.get('error')) {
    toast(q.get('error') === 'access_denied' ? 'Spotify-Anmeldung abgebrochen.' : 'Spotify-Anmeldung fehlgeschlagen.');
    return;
  }
  const code = q.get('code');
  const p = sp.pending;
  if (p && p.st === q.get('state')) {
    try {
      await sp.exchange(code);
      toast('Mit Spotify verbunden');
      sp.startPolling();
      switchTab('set');
      renderAcc();
    } catch (e) { toast(String(e.message || e)); }
  } else {
    codeHandoff(code);
  }
}

// ---------- Navigation ----------

const TITLES = { pads: 'Drops', rec: 'Aufnehmen', set: 'Einstellungen' };

function renderNav() {
  $('#navT').textContent = TITLES[S.tab];
  const r = $('#navR');
  r.replaceChildren();
  if (S.tab === 'pads' && S.list.length) {
    r.append(h('button', { class: 'pbtn glass' + (S.edit ? ' tint' : ''), type: 'button', text: S.edit ? 'Fertig' : 'Bearbeiten', onclick: () => setEdit(!S.edit) }));
  }
  if (S.tab === 'pads' && !S.edit) {
    r.append(h('button', { class: 'cbtn glass', type: 'button', 'aria-label': 'Sound hinzufügen', onclick: (e) => addMenu(e.currentTarget) }, icon('plus', 22)));
  }
  renderAcc();
}

const activeScreen = () => document.querySelector(`.screen[data-tab="${S.tab}"]`);

function onScroll() {
  const sc = activeScreen();
  document.body.classList.toggle('scrolled', !!sc && sc.scrollTop > 38);
}

function switchTab(tab) {
  if (S.tab === tab) {
    activeScreen()?.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    return;
  }
  if (S.edit) setEdit(false);
  S.tab = tab;
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.dataset.tab !== tab;
  for (const b of document.querySelectorAll('.tab')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  if (tab === 'set') renderSettings();
  renderNav();
  onScroll();
}

function bindStatic() {
  for (const el of document.querySelectorAll('[data-icon]')) el.replaceWith(icon(el.dataset.icon, +(el.dataset.size || 24)));
  for (const b of document.querySelectorAll('.tab')) b.addEventListener('click', () => { haptic(); switchTab(b.dataset.tab); });
  for (const s of document.querySelectorAll('.screen')) s.addEventListener('scroll', onScroll, { passive: true });
  $('#stopAll').addEventListener('click', () => { eng.stopAll(0.15); haptic(); });
  $('#emptyRec').addEventListener('click', () => (rec ? switchTab('rec') : $('#fileIn').click()));
  $('#emptyImp').addEventListener('click', () => $('#fileIn').click());
  $('#emptyBuiltin').addEventListener('click', restoreBuiltins);
  $('#recImport').addEventListener('click', () => $('#fileIn').click());
  $('#fileIn').addEventListener('change', (e) => { const f = [...e.target.files]; e.target.value = ''; if (f.length) importFiles(f); });
  $('#backupIn').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) importBackup(f); });
  // Audio darf erst nach einer Berührung starten (iOS)
  document.addEventListener('touchend', () => eng.unlock(), { passive: true });
  document.addEventListener('click', () => eng.unlock());
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { sp.stopPolling(); return; }
    if (eng.ctx && eng.ctx.state !== 'running') eng.ctx.resume().catch(() => {});
    if (sp.connected) sp.startPolling();
  });
  if (!nativeSwitch) document.documentElement.classList.add('no-switch');
}

// ---------- Offline-Fähigkeit ----------

function registerSW() {
  if (!('serviceWorker' in navigator) || FRAMED) return;
  if (location.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(location.hostname)) return;
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').then((reg) => {
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => {
        if (w.state === 'activated' && hadController) toast('Neue Version installiert', { label: 'Neu laden', run: () => location.reload() });
      });
    });
  }).catch(() => {});
}

// ---------- Start ----------

async function init() {
  applySettings();
  bindStatic();
  bindGrid();
  renderNav();
  await load();
  renderNav();
  initRecorder();
  let lastConn = sp.connected;
  sp.on(() => {
    renderAcc();
    if (lastConn !== sp.connected) { lastConn = sp.connected; if (S.tab === 'set') renderSettings(); }
    else paintDuckFoot();
  });
  sp.onNotice = (msg) => toast(msg);
  await handleCallback();
  if (sp.connected) { sp.loadUser(); sp.startPolling(); }
  if (!set.onboarded) welcome();
  registerSW();
  document.body.classList.add('ready');
}

init();
