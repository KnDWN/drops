// Bausteine im iOS-Stil: Sheets, Aktionsblätter, Kontextmenüs, Hinweise, Haptik.
import { ICONS } from './icons.js';

export const $ = (s, r = document) => r.querySelector(s);

const PROPS = new Set(['value', 'checked', 'disabled', 'hidden', 'selected', 'type', 'min', 'max', 'step', 'placeholder', 'tabIndex']);

/** Kleiner DOM-Baukasten. Texte landen immer als Textknoten, nie als HTML. */
export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'style' && typeof v === 'object') {
        for (const [sk, sv] of Object.entries(v)) sk.startsWith('--') ? el.style.setProperty(sk, sv) : (el.style[sk] = sv);
      }
      else if (PROPS.has(k)) el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const c of kids.flat()) {
    if (c == null || c === false) continue;
    el.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return el;
}

/**
 * Farbe einer CSS-Variable als rgb()-Text für das Canvas.
 * Nötig, weil Variablen mit light-dark() erst am Element aufgelöst werden.
 */
export function cssColor(el, name, fallback = '#8e8e93') {
  const probe = document.createElement('span');
  probe.style.cssText = `position:absolute;visibility:hidden;color:var(${name})`;
  el.append(probe);
  const c = getComputedStyle(probe).color;
  probe.remove();
  return c || fallback;
}

/** Symbol aus der festen Symbol-Liste (vertrauenswürdiger, statischer Inhalt). */
export function icon(name, size = 24, cls = '') {
  const w = document.createElement('span');
  w.innerHTML = `<svg class="i ${cls}" viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true">${ICONS[name] || ICONS.wave}</svg>`;
  return w.firstChild;
}

// ---------- Haptik (iOS 18+: Schalter-Element löst den Taptic-Engine-Tick aus) ----------

export const nativeSwitch = (() => {
  try { const i = document.createElement('input'); i.type = 'checkbox'; return 'switch' in i; } catch { return false; }
})();
let hapticsOn = true;
export function setHaptics(on) { hapticsOn = on; }
export function haptic() {
  if (!hapticsOn || !nativeSwitch) return;
  try {
    const l = document.createElement('label');
    l.setAttribute('aria-hidden', 'true');
    l.style.display = 'none';
    const i = document.createElement('input');
    i.type = 'checkbox';
    i.setAttribute('switch', '');
    l.append(i);
    document.body.append(l);
    l.click();
    l.remove();
  } catch {}
}

// ---------- Hinweis oben (wie ein iOS-Banner) ----------

let toastTimer = 0;
export function toast(text, action) {
  const t = $('#toast');
  t.textContent = '';
  t.append(h('span', { text }));
  if (action) t.append(h('button', { class: 'toast-act', text: action.label, onclick: () => { hide(); action.run(); } }));
  t.classList.add('in');
  clearTimeout(toastTimer);
  const hide = () => t.classList.remove('in');
  toastTimer = setTimeout(hide, action ? 8000 : 3200);
}

// ---------- Sheet (Seitenblatt mit zurückweichendem Hintergrund) ----------

const stack = [];

function syncBody() {
  document.body.classList.toggle('has-sheet', stack.some((s) => s.kind === 'sheet'));
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && stack.length) stack[stack.length - 1].dismiss();
});

export function sheet({ title, body, onDone, doneLabel = 'Sichern', onClose, closeLabel = 'Schließen' }) {
  const layer = $('#layer');
  const scrim = h('div', { class: 'scrim' });
  const x = h('button', { class: 'cbtn glass', type: 'button', 'aria-label': onDone ? 'Abbrechen' : closeLabel }, icon('x', 20));
  const ok = onDone ? h('button', { class: 'cbtn tint', 'aria-label': doneLabel }, icon('check', 21)) : h('span');
  const head = h('div', { class: 'sh-h' }, h('div', { class: 'grab' }), x, h('h2', { class: 'sh-t', text: title }), ok);
  const content = h('div', { class: 'sh-b' }, body);
  const box = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, head, content);
  layer.append(scrim, box);

  let closed = false;
  const entry = { kind: 'sheet', dismiss: () => close(false) };
  stack.push(entry);
  syncBody();
  requestAnimationFrame(() => requestAnimationFrame(() => { scrim.classList.add('in'); box.classList.add('in'); }));

  function close(saved) {
    if (closed) return;
    closed = true;
    stack.splice(stack.indexOf(entry), 1);
    syncBody();
    box.style.transform = '';
    box.classList.remove('in');
    scrim.classList.remove('in');
    setTimeout(() => { box.remove(); scrim.remove(); }, 520);
    onClose && onClose(saved);
  }

  x.addEventListener('click', () => close(false));
  scrim.addEventListener('click', () => close(false));
  if (onDone) ok.addEventListener('click', async () => { if ((await onDone()) !== false) close(true); });

  // Nach unten ziehen zum Schließen
  let drag = null;
  head.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    drag = { y: e.clientY, id: e.pointerId, t: performance.now() };
    head.setPointerCapture(e.pointerId);
    box.classList.add('drag');
  });
  head.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dy = Math.max(0, e.clientY - drag.y);
    box.style.transform = `translateY(${dy}px)`;
  });
  const end = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dy = Math.max(0, e.clientY - drag.y);
    const fast = dy / Math.max(1, performance.now() - drag.t) > 0.6;
    drag = null;
    box.classList.remove('drag');
    if (dy > 140 || (fast && dy > 40)) close(false);
    else box.style.transform = '';
  };
  head.addEventListener('pointerup', end);
  head.addEventListener('pointercancel', end);

  return { close, el: box, body: content };
}

// ---------- Aktionsblatt (Bestätigungsdialog) ----------

export function actionSheet({ title, message, actions }) {
  return new Promise((resolve) => {
    const layer = $('#layer');
    const scrim = h('div', { class: 'scrim light' });
    const card = h('div', { class: 'as-card glass-thick' });
    if (title || message) card.append(h('div', { class: 'as-msg' }, title && h('strong', { text: title }), message && h('span', { text: message })));
    let cancel = null;
    for (const a of actions) {
      if (a.role === 'cancel') { cancel = a; continue; }
      card.append(h('button', { class: 'as-btn' + (a.role === 'destructive' ? ' dest' : ''), text: a.label, onclick: () => done(a.id) }));
    }
    const cancelBtn = h('button', { class: 'as-btn cancel glass-thick', text: cancel ? cancel.label : 'Abbrechen', onclick: () => done(null) });
    const box = h('div', { class: 'asheet', role: 'alertdialog', 'aria-label': title || message || '' }, card, cancelBtn);
    layer.append(scrim, box);
    const entry = { kind: 'action', dismiss: () => done(null) };
    stack.push(entry);
    requestAnimationFrame(() => requestAnimationFrame(() => { scrim.classList.add('in'); box.classList.add('in'); }));
    scrim.addEventListener('click', () => done(null));
    let finished = false;
    function done(id) {
      if (finished) return;
      finished = true;
      stack.splice(stack.indexOf(entry), 1);
      box.classList.remove('in'); scrim.classList.remove('in');
      setTimeout(() => { box.remove(); scrim.remove(); }, 420);
      resolve(id);
    }
  });
}

// ---------- Kontextmenü (langes Drücken / Plus-Knopf) ----------

export function menu(anchor, items, { lift = false, plain = false } = {}) {
  const layer = $('#layer');
  const r = anchor.getBoundingClientRect();
  // Kontextmenüs (Gedrückthalten) verschwimmen den Hintergrund, Auswahlmenüs nicht – wie in iOS
  const scrim = h('div', { class: 'scrim ' + (plain ? 'clear' : 'blur') });
  let ghost = null;
  if (lift) {
    ghost = anchor.cloneNode(true);
    ghost.classList.add('ghost');
    ghost.classList.remove('down');
    Object.assign(ghost.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
  }
  const list = h('div', { class: 'cm glass-thick', role: 'menu' });
  for (const it of items) {
    if (it === '-') { list.append(h('div', { class: 'cm-gap' })); continue; }
    // Aktion direkt im Klick ausführen: iOS öffnet die Dateiauswahl nur aus einer Nutzergeste heraus
    const pick = it.checked !== undefined;
    list.append(h('button', {
      class: 'cm-it' + (it.dest ? ' dest' : '') + (pick ? ' chk' : ''), type: 'button',
      role: pick ? 'menuitemradio' : 'menuitem', 'aria-checked': pick ? String(!!it.checked) : null,
      onclick: () => { close(); it.run(); },
    }, pick && h('span', { class: 'ck' }, icon('check', 18)), h('span', { class: 'cm-l', text: it.label }), it.icon && icon(it.icon, 20)));
  }
  layer.append(scrim);
  if (ghost) layer.append(ghost);
  layer.append(list);

  // Position: unter dem Anker, sonst darüber; bündig links oder rechts
  const vw = innerWidth, vh = innerHeight, mw = Math.min(260, vw - 32);
  list.style.width = mw + 'px';
  const mh = list.offsetHeight;
  const below = r.bottom + 10 + mh < vh - 20;
  const top = below ? r.bottom + 10 : Math.max(20, r.top - 10 - mh);
  const left = r.left + mw > vw - 16 ? Math.max(16, r.right - mw) : Math.max(16, r.left);
  Object.assign(list.style, { left: left + 'px', top: top + 'px', transformOrigin: `${r.left + r.width / 2 - left}px ${below ? 0 : mh}px` });

  const entry = { kind: 'menu', dismiss: () => close() };
  stack.push(entry);
  requestAnimationFrame(() => requestAnimationFrame(() => {
    scrim.classList.add('in'); list.classList.add('in'); ghost && ghost.classList.add('in');
  }));
  scrim.addEventListener('click', () => close());
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    stack.splice(stack.indexOf(entry), 1);
    scrim.classList.remove('in'); list.classList.remove('in'); ghost && ghost.classList.remove('in');
    setTimeout(() => { scrim.remove(); list.remove(); ghost && ghost.remove(); }, 300);
  }
  (list.querySelector('[aria-checked="true"]') || list.querySelector('button'))?.focus({ preventScroll: true });
  return { close };
}

/**
 * Auswahlknopf wie in den iOS-Einstellungen: aktueller Wert in Grau mit ⌃⌄,
 * Tippen öffnet ein Menü mit Häkchen. Sieht auf jedem Gerät gleich aus.
 */
export function popup(options, value, onchange, label) {
  let cur = value;
  const text = h('span', { class: 'pop-v' });
  const btn = h('button', { class: 'pop', type: 'button', 'aria-haspopup': 'menu', 'aria-label': label }, text, icon('updown', 14));
  const paint = () => { text.textContent = (options.find(([v]) => v === cur) || options[0])[1]; };
  paint();
  btn.addEventListener('click', () => {
    haptic();
    menu(btn, options.map(([v, t]) => ({
      label: t, checked: v === cur,
      run: () => { if (v === cur) return; cur = v; paint(); haptic(); onchange(v); },
    })), { plain: true });
  });
  return btn;
}

// ---------- Formular-Bausteine ----------

/** iOS-Schalter. Auf dem iPhone der echte Systemschalter, sonst nachgebaut. */
export function toggle(checked, onchange, label) {
  return h('input', { type: 'checkbox', class: 'sw', switch: true, checked, 'aria-label': label, onchange: (e) => onchange(e.target.checked) });
}

/** Schieberegler mit gefüllter Spur. */
export function slider({ min, max, step = 1, value, oninput, label }) {
  const el = h('input', { type: 'range', min, max, step, value, 'aria-label': label });
  const fill = () => el.style.setProperty('--p', ((el.value - min) / (max - min)) * 100 + '%');
  fill();
  el.addEventListener('input', () => { fill(); oninput(Number(el.value)); });
  return el;
}

/** Segmentierte Auswahl (Kapsel wie in iOS 26). */
export function segmented(options, value, onchange, label) {
  const wrap = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': label });
  const btns = options.map(([v, text]) => h('button', {
    type: 'button', role: 'radio', 'aria-checked': String(v === value), text,
    onclick: () => {
      btns.forEach((b) => b.setAttribute('aria-checked', String(b === btn(v))));
      haptic();
      onchange(v);
    },
  }));
  const btn = (v) => btns[options.findIndex((o) => o[0] === v)];
  wrap.append(...btns);
  return wrap;
}

export function group(header, rows, footer) {
  return h('div', { class: 'gwrap' },
    header && h('div', { class: 'gh', text: header }),
    h('div', { class: 'group' }, rows),
    footer && h('div', { class: 'gf' }, footer));
}

/** Listenzeile. Mit onclick wird sie zum Knopf. */
export function row({ icon: ic, color, title, detail, right, onclick, cls = '', chevron = false, href }) {
  const tag = href ? 'a' : onclick ? 'button' : 'div';
  const r = h(tag, { class: 'row ' + (ic ? 'has-ic ' : '') + cls, onclick, href, type: tag === 'button' ? 'button' : null, target: href && /^https?:/.test(href) ? '_blank' : null, rel: href ? 'noopener' : null });
  if (ic) r.append(h('span', { class: 'sq', style: { background: color || 'var(--tint)' } }, icon(ic, 18)));
  r.append(h('span', { class: 'tx' }, title));
  if (detail != null) r.append(h('span', { class: 'dt', text: detail }));
  if (right) r.append(right);
  if (chevron) r.append(icon('chevron', 16, 'chev'));
  return r;
}
