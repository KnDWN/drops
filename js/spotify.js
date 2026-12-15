// Optionale Spotify-Anbindung: OAuth mit PKCE direkt aus dem Browser, kein Server.
// Braucht eine kostenlose Developer-App; seit Feb. 2026 muss deren Besitzer Spotify Premium haben.
import { prefs } from './store.js';

const AUTH = 'https://accounts.spotify.com/authorize';
const TOKEN = 'https://accounts.spotify.com/api/token';
const API = 'https://api.spotify.com/v1';
const SCOPES = 'user-read-playback-state user-modify-playback-state user-read-currently-playing';

export const redirectUri = () => new URL('./', location.href).href;

const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function randomString(n) {
  const cs = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
  const a = crypto.getRandomValues(new Uint8Array(n));
  let s = '';
  for (const x of a) s += cs[x % cs.length];
  return s;
}

/** Holt den Code aus einem eingefügten Link oder nimmt den Text selbst. */
export function parseCode(text) {
  const t = String(text || '').trim();
  try { const u = new URL(t); return u.searchParams.get('code') || ''; } catch {}
  return /^[A-Za-z0-9_-]{20,}$/.test(t) ? t : '';
}

export function spotifyError(e) {
  if (!e) return '';
  const msg = String(e.message || '');
  if (e.status === 403) {
    if (/premium/i.test(msg) || e.reason === 'PREMIUM_REQUIRED') return 'Dafür braucht dein Spotify-Konto Premium.';
    return 'Spotify lehnt ab. Ist dein Konto in deiner Spotify-App unter „User Management“ eingetragen?';
  }
  if (e.status === 404) return 'Spotify spielt gerade auf keinem Gerät. Starte einen Song in Spotify.';
  if (e.status === 429) return 'Zu viele Anfragen an Spotify. Kurz warten.';
  if (e.message === 'offline') return 'Nicht mit Spotify verbunden.';
  if (e.name === 'TypeError') return 'Spotify ist nicht erreichbar. Internet an?';
  return 'Spotify meldet einen Fehler: ' + msg;
}

export class Spotify {
  constructor() {
    this.tok = prefs.get('sp.tok', null);
    this.clientId = prefs.get('sp.client', '');
    this.user = prefs.get('sp.user', '');
    this.state = null;
    this.err = null;
    this.listeners = new Set();
    this.timer = 0;
    this.pausedByUs = false;
    this.backoff = 0;
  }

  get connected() { return !!(this.tok && this.tok.refresh); }

  get pending() {
    const p = prefs.get('sp.pkce', null);
    return p && Date.now() - p.t < 15 * 60e3 ? p : null;
  }

  on(fn) { this.listeners.add(fn); }
  emit() { this.listeners.forEach((f) => f(this)); }

  setClient(id) {
    this.clientId = String(id || '').trim();
    prefs.set('sp.client', this.clientId);
  }

  async login() {
    if (!this.clientId) throw new Error('client');
    const verifier = randomString(64);
    const state = randomString(16);
    const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    prefs.set('sp.pkce', { v: verifier, st: state, t: Date.now(), client: this.clientId });
    const u = new URL(AUTH);
    u.search = new URLSearchParams({
      client_id: this.clientId,
      response_type: 'code',
      redirect_uri: redirectUri(),
      code_challenge_method: 'S256',
      code_challenge: challenge,
      state,
      scope: SCOPES,
    }).toString();
    location.href = u.href;
  }

  async exchange(code) {
    const p = this.pending;
    if (!p) throw new Error('Die Anmeldung ist abgelaufen. Tippe nochmal auf „Mit Spotify verbinden“.');
    const r = await fetch(TOKEN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code', code, redirect_uri: redirectUri(),
        client_id: p.client || this.clientId, code_verifier: p.v,
      }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error_description || j.error || 'HTTP ' + r.status);
    prefs.del('sp.pkce');
    this.saveToken(j);
    await this.loadUser();
    this.emit();
  }

  saveToken(j) {
    this.tok = {
      access: j.access_token,
      refresh: j.refresh_token || this.tok?.refresh,
      exp: Date.now() + (Number(j.expires_in || 3600) - 60) * 1000,
    };
    prefs.set('sp.tok', this.tok);
  }

  async refresh() {
    const r = await fetch(TOKEN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: this.tok.refresh, client_id: this.clientId }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      if (j.error === 'invalid_grant' || j.error === 'invalid_client') this.logout();
      const e = new Error(j.error_description || 'refresh'); e.status = r.status; throw e;
    }
    this.saveToken(j);
  }

  async api(path, opt = {}) {
    if (!this.connected) throw new Error('offline');
    if (Date.now() > this.tok.exp) await this.refresh();
    const go = () => fetch(API + path, { ...opt, headers: { Authorization: 'Bearer ' + this.tok.access, ...(opt.headers || {}) } });
    let r = await go();
    if (r.status === 401) { await this.refresh(); r = await go(); }
    if (r.status === 204 || r.status === 202) return null;
    const text = await r.text();
    let j = null;
    try { j = text ? JSON.parse(text) : null; } catch {}
    if (!r.ok) {
      const e = new Error(j?.error?.message || text || 'HTTP ' + r.status);
      e.status = r.status; e.reason = j?.error?.reason;
      throw e;
    }
    return j;
  }

  async loadUser() {
    try {
      const me = await this.api('/me');
      this.user = me?.display_name || me?.id || '';
      prefs.set('sp.user', this.user);
    } catch {}
  }

  logout() {
    this.tok = null; this.state = null; this.user = ''; this.err = null;
    prefs.del('sp.tok'); prefs.del('sp.user');
    this.stopPolling();
    this.emit();
  }

  async poll() {
    if (!this.connected || document.hidden) return;
    if (this.backoff > Date.now()) return;
    try {
      this.state = await this.api('/me/player?additional_types=episode');
      this.err = null;
    } catch (e) {
      this.err = e;
      if (e.status === 429) this.backoff = Date.now() + 30e3;
    }
    this.emit();
  }

  startPolling() {
    this.stopPolling();
    if (!this.connected) return;
    this.poll();
    this.timer = setInterval(() => this.poll(), 4000);
  }

  stopPolling() { clearInterval(this.timer); this.timer = 0; }

  async command(method, path) {
    try {
      await this.api('/me/player' + path, { method });
      this.err = null;
    } catch (e) {
      this.err = e; this.emit(); throw e;
    }
    setTimeout(() => this.poll(), 400);
  }

  toggle() {
    const playing = this.state?.is_playing;
    if (this.state) this.state.is_playing = !playing; // sofort im UI zeigen
    this.emit();
    return this.command('PUT', playing ? '/pause' : '/play');
  }

  next() { return this.command('POST', '/next'); }
  previous() { return this.command('POST', '/previous'); }

  /** Durchsage: Musik pausieren (on=true) und danach wieder starten, falls wir pausiert haben. */
  async talkover(on) {
    if (!this.connected) return;
    if (on) {
      if (this.pausedByUs || !this.state?.is_playing) return;
      this.pausedByUs = true;
      try { await this.api('/me/player/pause', { method: 'PUT' }); this.state.is_playing = false; this.emit(); }
      catch (e) { this.pausedByUs = false; this.err = e; this.emit(); }
    } else if (this.pausedByUs) {
      this.pausedByUs = false;
      try { await this.api('/me/player/play', { method: 'PUT' }); } catch (e) { this.err = e; }
      setTimeout(() => this.poll(), 500);
    }
  }
}
