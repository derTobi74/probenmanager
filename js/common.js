// ------------------------------------------------------------
// Probenmanager – gemeinsame Funktionen
// Token, Verschlüsselung (AES-256-GCM), Server-API, Zustand
// ------------------------------------------------------------
'use strict';

const PM = (() => {
  // Die Server-Adresse steht nicht im Code: sie kommt mit dem Zugangslink
  // (#p=… für Stücke, #a=… für die Verwaltung) und wird pro Gerät gemerkt.
  // Nur lokal zum Testen gibt config.js eine Vorgabe ('api.php').
  const DEFAULT_SERVER = (window.PM_CONFIG && window.PM_CONFIG.apiUrl) || '';
  let server = DEFAULT_SERVER;
  const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford Base32, ohne I L O U
  const TOKEN_LEN = 24; // 24 Zeichen = 120 Bit Zufall
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  // ---------- Token ----------
  function newToken() {
    const bytes = crypto.getRandomValues(new Uint8Array(TOKEN_LEN));
    let t = '';
    for (const b of bytes) t += ALPHABET[b & 31];
    return t;
  }
  function normalizeToken(input) {
    return String(input || '')
      .toUpperCase()
      .replace(/O/g, '0').replace(/[IL]/g, '1')
      .replace(/[^0-9A-Z]/g, '');
  }
  function isValidToken(t) {
    t = normalizeToken(t);
    return t.length === TOKEN_LEN && [...t].every(c => ALPHABET.includes(c));
  }
  function formatToken(t) {
    return normalizeToken(t).replace(/(.{4})(?=.)/g, '$1-');
  }

  // ---------- Base64 / Hex ----------
  function b64(buf) {
    const bytes = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function unb64(str) {
    const s = atob(str);
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }
  const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

  // ---------- Schlüsselableitung ----------
  // Aus dem Token werden drei unabhängige Werte abgeleitet:
  //   id   – Name des Ordners auf dem Server
  //   auth – Zugangsnachweis gegenüber dem Server
  //   key  – AES-Schlüssel, verlässt nie das Gerät
  const keyCache = new Map();
  async function deriveKeys(token) {
    token = normalizeToken(token);
    if (keyCache.has(token)) return keyCache.get(token);
    if (!crypto.subtle) throw new Error('Verschlüsselung nicht verfügbar – die Seite muss über https:// aufgerufen werden.');
    const base = await crypto.subtle.importKey('raw', enc.encode(token), 'HKDF', false, ['deriveBits', 'deriveKey']);
    const salt = enc.encode('probenmanager-v1');
    const bits = info => crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode(info) }, base, 256);
    const id = hex(await bits('id'));
    const auth = hex(await bits('auth'));
    const key = await crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('key') },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const res = { token, id, auth, key };
    keyCache.set(token, res);
    return res;
  }

  // Admin-Token: eigener Zugangsnachweis und eigener Schlüssel für die Stückliste
  async function deriveAdminKeys(token) {
    token = normalizeToken(token);
    if (!crypto.subtle) throw new Error('Verschlüsselung nicht verfügbar – die Seite muss über https:// aufgerufen werden.');
    const base = await crypto.subtle.importKey('raw', enc.encode(token), 'HKDF', false, ['deriveBits', 'deriveKey']);
    const salt = enc.encode('probenmanager-v1');
    const auth = hex(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('admin-auth') }, base, 256));
    const key = await crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('admin-key') },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    return { token, auth, key };
  }

  async function encryptJSON(key, obj) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj)));
    const out = new Uint8Array(12 + ct.byteLength);
    out.set(iv, 0); out.set(new Uint8Array(ct), 12);
    return b64(out);
  }
  async function decryptJSON(key, data) {
    const bytes = unb64(data);
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12) }, key, bytes.subarray(12));
    return JSON.parse(dec.decode(pt));
  }

  // ---------- Zugangscode: Server-Adresse + Token ----------
  function b64url(str) {
    return btoa(String.fromCharCode(...enc.encode(str))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function unb64url(str) {
    const s = atob(str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4));
    return dec.decode(Uint8Array.from(s, c => c.charCodeAt(0)));
  }
  function absServer(u) { return new URL(u || server, location.href).href; }
  function encodeAccess(token, u) {
    return b64url(JSON.stringify({ u: absServer(u), t: normalizeToken(token) }));
  }
  // Nimmt einen Link, einen Zugangscode oder einen nackten Token an.
  // Ergebnis: { token, server } – server ist null, wenn nur ein Token kam.
  function parseAccess(input) {
    input = String(input || '').trim();
    const m = /[#&?](?:p|a)=([A-Za-z0-9_-]+)/.exec(input);
    const code = m ? m[1] : (/^[A-Za-z0-9_-]{40,}$/.test(input) ? input : null);
    if (code) {
      try {
        const o = JSON.parse(unb64url(code));
        if (o && typeof o.u === 'string' && /^https?:\/\//.test(o.u) && isValidToken(o.t)) {
          return { token: normalizeToken(o.t), server: o.u };
        }
      } catch { }
      return null;
    }
    const t = /[#&?]t=([0-9A-Za-z-]+)/.exec(input);
    const raw = t ? t[1] : input;
    return isValidToken(raw) ? { token: normalizeToken(raw), server: null } : null;
  }
  // ---------- Verschlüsselter Admin-Link (#e=…) ----------
  // Server-Adresse und Admin-Token werden mit einem Passwort verschlüsselt
  // (PBKDF2-SHA-256 mit 600 000 Durchläufen → AES-256-GCM). Ohne Passwort
  // verrät der Link nichts – weder Server noch Token.
  const PBKDF2_ITER = 600000;
  async function passKey(password, salt) {
    if (!crypto.subtle) throw new Error('Verschlüsselung nicht verfügbar – die Seite muss über https:// aufgerufen werden.');
    const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITER },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  function bytesToB64url(bytes) {
    let s = '';
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function b64urlToBytes(str) {
    const s = atob(str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4));
    return Uint8Array.from(s, c => c.charCodeAt(0));
  }
  async function encryptAccess(token, u, password) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await passKey(password, salt);
    const pt = enc.encode(JSON.stringify({ u: absServer(u), t: normalizeToken(token) }));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, pt));
    const out = new Uint8Array(1 + 16 + 12 + ct.length);
    out[0] = 1; out.set(salt, 1); out.set(iv, 17); out.set(ct, 29);
    return bytesToB64url(out);
  }
  async function decryptAccess(code, password) {
    let bytes;
    try { bytes = b64urlToBytes(code); } catch { throw new Error('Der Link ist beschädigt.'); }
    if (bytes[0] !== 1 || bytes.length < 46) throw new Error('Der Link ist beschädigt.');
    const key = await passKey(password, bytes.subarray(1, 17));
    let o;
    try {
      o = JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(17, 29) }, key, bytes.subarray(29))));
    } catch { throw new Error('Falsches Passwort für den Admin-Link.'); }
    return { token: normalizeToken(o.t), server: o.u };
  }
  // Gibt den verschlüsselten Teil zurück, wenn die Eingabe ein #e=-Link ist
  function encryptedCode(input) {
    const m = /[#&?]e=([A-Za-z0-9_-]+)/.exec(String(input || ''));
    return m ? m[1] : null;
  }

  // ---------- Selbst-Aktualisierung ----------
  // Die veröffentlichte App kennt ihre Version (PM_CONFIG.version). Ist auf
  // GitHub eine neuere online, lädt sie sich von selbst neu – aber nur, wenn
  // gerade niemand tippt und isBusy() nichts dagegen hat.
  function autoUpdate(isBusy = () => false) {
    const mine = (window.PM_CONFIG || {}).version;
    if (!mine || location.protocol === 'file:') return;
    let newer = false, checking = false;
    const idle = () => {
      const a = document.activeElement;
      return !(a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) && !isBusy();
    };
    async function check() {
      if (checking) return;
      checking = true;
      try {
        if (!newer) {
          const r = await fetch('version.json?' + Date.now(), { cache: 'no-store' });
          if (r.ok) {
            const v = (await r.json()).v;
            // Pro neuer Version höchstens einmal neu laden – nie in einer Schleife
            newer = v !== mine && sessionStorage.getItem('pm-reloaded-for') !== v ? v : false;
          }
        }
        if (newer && idle()) {
          sessionStorage.setItem('pm-reloaded-for', newer);
          const reg = navigator.serviceWorker && await navigator.serviceWorker.getRegistration();
          if (reg) await reg.update().catch(() => { });
          location.reload();
        }
      } catch { /* offline – später nochmal */ }
      finally { checking = false; }
    }
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
    window.addEventListener('focus', check);
    setInterval(() => { if (document.visibilityState === 'visible') check(); }, 60000);
    check();
  }

  function setServer(u) { server = u || DEFAULT_SERVER; }
  function getServer() { return server; }

  // ---------- Server ----------
  async function api(action, body = {}) {
    if (!server) {
      throw new Error('Dieses Gerät kennt den Server noch nicht. Öffne einmal den Zugangslink aus der Verwaltung '
        + '(oder füge ihn hier ein) – danach reicht auch der Token.');
    }
    if (location.protocol === 'file:') {
      throw new Error('Die Seite wurde direkt als Datei geöffnet. Sie muss über den Server aufgerufen werden, '
        + 'lokal: http://localhost:8765/admin.html, sonst über die GitHub-Pages-Adresse.');
    }
    let res;
    try {
      res = await fetch(server, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, // „einfache“ Anfrage, kein CORS-Vorabaufruf
        body: JSON.stringify({ action, ...body }),
        cache: 'no-store',
      });
    } catch (e) {
      // Der Server sendet bei ungültigem Token absichtlich nur die Platzhalterseite,
      // ohne Freigabe für die App – der Browser meldet das wie einen Netzfehler.
      // Ist der Server aber erreichbar, war es eine Ablehnung, kein Verbindungsproblem.
      let reachable = false;
      try { await fetch(server, { method: 'POST', mode: 'no-cors', body: '', cache: 'no-store' }); reachable = true; } catch { }
      if (reachable) {
        const err = new Error('Kein Zugang: Token oder Link ist ungültig (oder das Stück ist noch nicht hochgeladen). '
          + 'Bitte den Zugangslink aus der Verwaltung verwenden.');
        err.status = 404;
        throw err;
      }
      const err = new Error('Keine Verbindung zum Server');
      err.offline = true;
      throw err;
    }
    let data;
    try { data = await res.json(); } catch (e) {
      // Ohne gültigen Token antwortet der Server absichtlich nur mit einer 404-Seite.
      const err = new Error('Kein Zugang: Token oder Link ist ungültig (oder das Stück gibt es nicht mehr). '
        + 'Bitte den Zugangslink aus der Verwaltung verwenden.');
      err.status = res.status;
      throw err;
    }
    if (!data.ok) { const err = new Error(data.error || 'Fehler'); err.status = res.status; throw err; }
    return data;
  }

  // ---------- Szenen natürlich sortieren (1, 2, 10, A, B, 1.2 …) ----------
  const collator = new Intl.Collator('de', { numeric: true, sensitivity: 'base' });
  const sceneSort = (a, b) => collator.compare(String(a), String(b));

  // ---------- Zustand aus Ereignissen berechnen ----------
  // Ereignistypen:
  //   grade   {s, v}            Note einer Szene
  //   att     {a, p}            Anwesenheit eines Darstellers
  //   attReset {}               alle abwesend (neue Probe)
  //   reh     {id, s, p, g}     Szene geprobt (Anwesende, Note danach)
  //   rehDel  {id}              Probeneintrag löschen
  // Alle Ereignisse tragen ts (Zeitstempel) und by (Gerätename).
  function emptyState() {
    return { grades: {}, attendance: {}, attTs: 0, history: [], deleted: new Set(), lastSeq: 0 };
  }
  function applyEvent(state, ev) {
    switch (ev.t) {
      case 'grade': state.grades[ev.s] = { v: ev.v, ts: ev.ts, by: ev.by }; break;
      case 'att': state.attendance[ev.a] = !!ev.p; state.attTs = Math.max(state.attTs, ev.ts || 0); break;
      case 'attReset': state.attendance = {}; state.attTs = Math.max(state.attTs, ev.ts || 0); break;
      case 'reh':
        state.history.push({ id: ev.id, s: ev.s, ts: ev.ts, p: ev.p || [], g: ev.g, by: ev.by });
        if (ev.g) state.grades[ev.s] = { v: ev.g, ts: ev.ts, by: ev.by };
        break;
      case 'rehDel': state.deleted.add(ev.id); break;
    }
  }
  function activeHistory(state) {
    return state.history.filter(h => !state.deleted.has(h.id));
  }

  // ---------- Kleinkram ----------
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const randId = () => hex(crypto.getRandomValues(new Uint8Array(8)));
  function fmtDate(ts, withTime = false) {
    if (!ts) return '–';
    const d = new Date(ts);
    const opt = { day: '2-digit', month: '2-digit', year: '2-digit' };
    if (withTime) Object.assign(opt, { hour: '2-digit', minute: '2-digit' });
    return d.toLocaleString('de-DE', opt);
  }

  return {
    newToken, normalizeToken, isValidToken, formatToken,
    deriveKeys, deriveAdminKeys, encryptJSON, decryptJSON, api,
    encodeAccess, parseAccess, setServer, getServer, absServer,
    encryptAccess, decryptAccess, encryptedCode, autoUpdate,
    sceneSort, emptyState, applyEvent, activeHistory,
    esc, randId, fmtDate,
  };
})();
