// ------------------------------------------------------------
// Probenmanager – Handy-App
// ------------------------------------------------------------
'use strict';

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const LIST_KEY = 'pm-plays';
const POLL_MS = 4000;

// ---------- Lokaler Speicher ----------
const store = {
  plays() { try { return JSON.parse(localStorage.getItem(LIST_KEY)) || []; } catch { return []; } },
  savePlays(l) { localStorage.setItem(LIST_KEY, JSON.stringify(l)); },
  cache(id) { try { return JSON.parse(localStorage.getItem('pm-cache-' + id)); } catch { return null; } },
  saveCache(id, c) {
    try { localStorage.setItem('pm-cache-' + id, JSON.stringify(c)); }
    catch { /* Speicher voll – App läuft trotzdem online weiter */ }
  },
  dropCache(id) { localStorage.removeItem('pm-cache-' + id); },
  get deviceName() { return localStorage.getItem('pm-device') || ''; },
  set deviceName(v) { localStorage.setItem('pm-device', v); },
  get pref() { try { return JSON.parse(localStorage.getItem('pm-pref')) || {}; } catch { return {}; } },
  setPref(k, v) { const p = this.pref; p[k] = v; localStorage.setItem('pm-pref', JSON.stringify(p)); },
};

// ---------- Laufzeit-Zustand ----------
let cur = null;
// cur = { token, keys, model, playVersion, seq, raw:[{s,d}], events:[obj], outbox:[{e,d,obj}], state }
let pollTimer = null;
let syncing = false;
let tab = 'att';
let openScene = null;

function toast(text, action) {
  $$('.toast').forEach(t => t.remove());
  const t = document.createElement('div');
  t.className = 'toast';
  t.innerHTML = `<span>${PM.esc(text)}</span>`;
  if (action) {
    const b = document.createElement('button');
    b.className = 'small'; b.style.marginLeft = '.8rem'; b.textContent = action.label;
    b.onclick = () => { t.remove(); action.fn(); };
    t.appendChild(b);
  }
  document.body.appendChild(t);
  setTimeout(() => t.remove(), action ? 6000 : 2500);
}

// ============================================================
//  Startseite / Stückauswahl
// ============================================================
function renderHome() {
  const plays = store.plays();
  $('#playListBox').innerHTML = plays.length
    ? '<h2>Meine Stücke</h2>' + plays.map(p => `
        <button class="play-entry card" data-token="${p.token}">
          <span style="flex:1"><span class="t">${PM.esc(p.title)}</span><br>
          <span class="muted small">zuletzt geöffnet ${PM.fmtDate(p.opened, true)}</span></span>
          <span style="font-size:1.4rem">›</span>
        </button>`).join('')
    : '';
  $$('#playListBox [data-token]').forEach(b => b.onclick = () => openPlay(b.dataset.token));
}

$('#tokenInput').addEventListener('input', e => {
  const el = e.target;
  // Link oder Zugangscode eingefügt? Dann so lassen.
  if (/[:/#=_]/.test(el.value) || el.value.replace(/[\s-]/g, '').length > 24) return;
  const formatted = PM.formatToken(el.value).slice(0, 29);
  if (formatted !== el.value) el.value = formatted;
});

$('#tokenForm').addEventListener('submit', async e => {
  e.preventDefault();
  const msg = $('#tokenMsg');
  msg.innerHTML = '';
  if (/[#&?](a|e)=/.test($('#tokenInput').value)) {
    msg.innerHTML = '<div class="msg error">Das ist der Admin-Link. Er gehört in die Verwaltung (admin.html), nicht in die Handy-App. Hier brauchst du den Zugangslink eines Stücks – du bekommst ihn in der Verwaltung beim Stück („Direktlink kopieren“).</div>';
    return;
  }
  const t = PM.parseAccess($('#tokenInput').value);
  if (!t) { msg.innerHTML = '<div class="msg error">Bitte den Zugangslink einfügen oder den Token (24 Zeichen) eingeben.</div>'; return; }
  const btn = e.submitter || $('#tokenForm button');
  btn.disabled = true;
  try {
    await addPlay(t);
    $('#tokenInput').value = '';
  } catch (err) {
    msg.innerHTML = `<div class="msg error">${PM.esc(err.message)}</div>`;
  } finally { btn.disabled = false; }
});

// Server, den dieses Gerät schon kennt (vom zuletzt geöffneten Stück)
function knownServer() {
  const p = store.plays().filter(x => x.u).sort((a, b) => (b.opened || 0) - (a.opened || 0))[0];
  return p ? p.u : null;
}

async function addPlay(access) {
  const token = access.token;
  const server = access.server || knownServer();
  PM.setServer(server);
  const keys = await PM.deriveKeys(token);
  let pd;
  try { pd = await PM.api('play.get', { id: keys.id, auth: keys.auth }); }
  catch (err) {
    // Häufiger Fehler: der Admin-Token wurde hier statt in der Verwaltung eingegeben
    let isAdmin = false;
    try { await PM.api('admin.check', { admin: (await PM.deriveAdminKeys(token)).auth }); isAdmin = true; } catch { }
    if (isAdmin) throw new Error('Das ist der Admin-Token. Er gehört in die Verwaltung (admin.html). Hier brauchst du den Token eines Stücks – du bekommst ihn in der Verwaltung beim Hochladen.');
    throw err;
  }
  let model;
  try { model = await PM.decryptJSON(keys.key, pd.play); }
  catch { throw new Error('Entschlüsselung fehlgeschlagen – Token prüfen.'); }
  const plays = store.plays().filter(p => p.token !== token);
  plays.unshift({ token, u: server || undefined, title: model.title, opened: Date.now() });
  store.savePlays(plays);
  store.saveCache(keys.id, { play: pd.play, playVersion: pd.playVersion, raw: [], seq: 0, outbox: [] });
  if (!store.deviceName) {
    const n = prompt('Wie heißt du? (wird im Verlauf angezeigt, optional)', '');
    if (n && n.trim()) store.deviceName = n.trim().slice(0, 40);
  }
  await openPlay(token);
}

// ============================================================
//  Stück öffnen, Synchronisation
// ============================================================
async function openPlay(token) {
  const entry = store.plays().find(x => x.token === token);
  PM.setServer(entry && entry.u);
  const keys = await PM.deriveKeys(token);
  const c = store.cache(keys.id) || { raw: [], seq: 0, outbox: [] };
  cur = { token, keys, model: null, playEnc: c.play, playVersion: c.playVersion || 0, seq: c.seq || 0, raw: c.raw || [], events: [], outbox: [], state: null };

  if (c.play) {
    try { cur.model = await PM.decryptJSON(keys.key, c.play); } catch { cur.model = null; }
  }
  for (const r of cur.raw) {
    try { cur.events.push(await PM.decryptJSON(keys.key, r.d)); } catch { /* ignorieren */ }
  }
  for (const o of c.outbox || []) {
    try { cur.outbox.push({ d: o.d, obj: await PM.decryptJSON(keys.key, o.d) }); } catch { }
  }

  if (!cur.model) {
    try { await fetchPlay(); }
    catch (err) { alert(err.message); cur = null; return; }
  }

  const plays = store.plays();
  const p = plays.find(x => x.token === token);
  if (p) { p.opened = Date.now(); p.title = cur.model.title; store.savePlays(plays); }
  store.setPref('last', token);

  $('#homeView').classList.add('hidden');
  $('#playView').classList.remove('hidden');
  $('#playTitle').textContent = cur.model.title;
  document.title = cur.model.title + ' – Proben';
  recompute();
  showTab(store.pref.tab || 'att');
  history.replaceState(null, '', location.pathname);
  startPolling();
}

async function fetchPlay() {
  const pd = await PM.api('play.get', { id: cur.keys.id, auth: cur.keys.auth });
  cur.model = await PM.decryptJSON(cur.keys.key, pd.play);
  cur.playVersion = pd.playVersion;
  cur.playEnc = pd.play;
  persist();
}

function persist() {
  if (!cur) return;
  const old = store.cache(cur.keys.id) || {};
  store.saveCache(cur.keys.id, {
    play: cur.playEnc || old.play,
    playVersion: cur.playVersion,
    raw: cur.raw, seq: cur.seq,
    outbox: cur.outbox.map(o => ({ d: o.d })),
  });
}

function closePlay() {
  stopPolling();
  cur = null;
  closeSheet();
  $('#playView').classList.add('hidden');
  $('#homeView').classList.remove('hidden');
  document.title = 'Probenmanager';
  store.setPref('last', null);
  renderHome();
}
$('#backBtn').addEventListener('click', closePlay);

function setSync(status) {
  const d = $('#syncDot');
  d.className = 'sync ' + status;
  d.title = { '': 'Synchronisiert', pending: 'Wird gespeichert …', offline: 'Offline – Änderungen werden später übertragen' }[status] || '';
}

async function sync() {
  if (!cur || syncing) return;
  syncing = true;
  const me = cur;
  let ok = false;
  try {
    // 1. Eigene Änderungen senden
    if (me.outbox.length) {
      const batch = me.outbox.slice();
      await PM.api('events.add', { id: me.keys.id, auth: me.keys.auth, events: batch.map(o => o.d) });
      me.outbox = me.outbox.filter(o => !batch.includes(o));
      persist();
    }
    // 2. Neue Ereignisse holen
    const res = await PM.api('events.get', { id: me.keys.id, auth: me.keys.auth, since: me.seq });
    if (cur !== me) return;
    let changed = false;
    for (const e of res.events) {
      if (e.s <= me.seq) continue;
      me.raw.push(e);
      me.seq = e.s;
      try { me.events.push(await PM.decryptJSON(me.keys.key, e.d)); changed = true; } catch { }
    }
    if (res.playVersion !== me.playVersion) { await fetchPlay(); changed = true; $('#playTitle').textContent = me.model.title; }
    if (changed) { persist(); recompute(); render(); }
    setSync(me.outbox.length ? 'pending' : '');
    ok = true;
  } catch (err) {
    if (cur === me) setSync('offline');
    if (err.status === 404) { stopPolling(); alert('Das Stück wurde auf dem Server gelöscht oder der Token ist ungültig.'); }
  } finally {
    syncing = false;
    // Während des Abgleichs neu entstandene Änderungen gleich hinterherschicken
    if (ok && cur === me && me.outbox.length) setTimeout(sync, 50);
  }
}

function startPolling() {
  stopPolling();
  sync();
  pollTimer = setInterval(() => { if (!document.hidden) sync(); }, POLL_MS);
}
function stopPolling() { clearInterval(pollTimer); pollTimer = null; }
document.addEventListener('visibilitychange', () => { if (!document.hidden && cur) sync(); });
window.addEventListener('online', () => cur && sync());

// Neues Ereignis erzeugen: sofort lokal anwenden, dann senden
async function emit(obj) {
  obj.e = PM.randId();
  obj.ts = Date.now();
  if (store.deviceName) obj.by = store.deviceName;
  const d = await PM.encryptJSON(cur.keys.key, obj);
  cur.outbox.push({ d, obj });
  persist();
  recompute();
  render();
  setSync('pending');
  sync();
  return obj;
}

// ============================================================
//  Zustand berechnen
// ============================================================
function recompute() {
  const st = PM.emptyState();
  const seen = new Set();
  for (const e of cur.events) { PM.applyEvent(st, e); if (e.e) seen.add(e.e); }
  for (const o of cur.outbox) if (!seen.has(o.obj.e)) PM.applyEvent(st, o.obj);
  st.hist = PM.activeHistory(st);
  cur.state = st;
}

const gradeOf = s => (cur.state.grades[s] ? cur.state.grades[s].v : 1);
const isPresent = a => !!cur.state.attendance[a];

function sceneInfo(scene) {
  const m = cur.model;
  const missing = [];
  let covered = 0;
  for (const rn of scene.r) {
    const role = m.roles.find(r => r.n === rn) || { n: rn, a: [] };
    if (role.a.some(isPresent)) covered++;
    else missing.push(role);
  }
  const h = cur.state.hist.filter(x => x.s === scene.n);
  return {
    scene, covered, total: scene.r.length, missing,
    grade: gradeOf(scene.n),
    count: h.length,
    last: h.length ? Math.max(...h.map(x => x.ts)) : 0,
  };
}

// ============================================================
//  Darstellung
// ============================================================
function showTab(name) {
  tab = name;
  store.setPref('tab', name);
  $$('.tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  $$('.tab').forEach(t => t.classList.toggle('hidden', t.id !== 'tab-' + name));
  render();
  window.scrollTo(0, 0);
}
$$('.tabs button').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));

function render() {
  if (!cur || !cur.state) return;
  if (tab === 'att') renderAttendance();
  if (tab === 'scenes') renderScenes();
  if (tab === 'hist') renderHistory();
  if (openScene) renderSheet();
}

// ---------- Anwesenheit ----------
function renderAttendance() {
  const m = cur.model;
  const present = m.actors.filter(isPresent).length;
  $('#attCount').textContent = `${present} / ${m.actors.length} da`;
  $('#attCount').className = 'pill ' + (present === m.actors.length ? 'ok' : present ? 'warn' : '');

  const age = Date.now() - cur.state.attTs;
  $('#attHint').innerHTML = present && cur.state.attTs && age > 10 * 3600 * 1000
    ? `<div class="msg info">Die Anwesenheit ist vom ${PM.fmtDate(cur.state.attTs, true)}. Für eine neue Probe „Neue Probe“ tippen.</div>` : '';

  $('#actorList').innerHTML = m.actors.map(a => {
    const roles = m.roles.filter(r => r.a.includes(a)).map(r => r.n);
    return `<button class="actor ${isPresent(a) ? 'present' : ''}" data-actor="${PM.esc(a)}">
      <span><span class="name">${PM.esc(a)}</span><br><span class="roles">${roles.map(PM.esc).join(', ')}</span></span>
      <span class="check"></span></button>`;
  }).join('');
  $$('#actorList .actor').forEach(b => b.onclick = () => {
    const a = b.dataset.actor;
    emit({ t: 'att', a, p: !isPresent(a) });
  });
}
$('#allPresentBtn').addEventListener('click', async () => {
  for (const a of cur.model.actors) if (!isPresent(a)) await emit({ t: 'att', a, p: true });
});
$('#newRehearsalBtn').addEventListener('click', () => {
  if (!confirm('Neue Probe beginnen? Alle werden auf „nicht da“ gesetzt – für alle Geräte.')) return;
  emit({ t: 'attReset' });
});

// ---------- Szenen ----------
function sortedScenes() {
  const infos = cur.model.scenes.map(sceneInfo);
  const mode = $('#sortSelect').value;
  const miss = i => i.total - i.covered;
  const byScene = (a, b) => PM.sceneSort(a.scene.n, b.scene.n);
  const cmp = {
    smart: (a, b) => miss(a) - miss(b) || a.grade - b.grade || a.count - b.count || byScene(a, b),
    grade: (a, b) => a.grade - b.grade || miss(a) - miss(b) || byScene(a, b),
    present: (a, b) => miss(a) - miss(b) || (b.covered / b.total) - (a.covered / a.total) || a.grade - b.grade || byScene(a, b),
    count: (a, b) => a.count - b.count || a.grade - b.grade || byScene(a, b),
    scene: byScene,
  }[mode] || byScene;
  infos.sort(cmp);
  const f = store.pref.filter || 'all';
  return infos.filter(i => f === 'all' || (f === 'full' && miss(i) === 0) || (f === 'one' && miss(i) <= 1));
}

function missingText(i) {
  return i.missing.map(r => `${PM.esc(r.n)}${r.a.length ? ' (' + r.a.map(PM.esc).join(' / ') + ')' : ''}`).join(', ');
}

function renderScenes() {
  const f = store.pref.filter || 'all';
  $$('#filterChips .chip').forEach(c => c.classList.toggle('active', c.dataset.f === f));
  const list = sortedScenes();
  if (!list.length) { $('#sceneList').innerHTML = '<p class="muted">Keine Szene passt zum Filter.</p>'; return; }
  $('#sceneList').innerHTML = list.map(i => {
    const miss = i.total - i.covered;
    const cls = miss === 0 ? 'full' : miss === 1 ? 'near' : 'far';
    const pill = miss === 0 ? 'ok' : miss === 1 ? 'warn' : 'bad';
    return `<button class="scene ${cls}" data-scene="${PM.esc(i.scene.n)}">
      <span class="sname">${PM.esc(i.scene.n)}</span>
      <span><span class="pill ${pill}">${i.covered}/${i.total} da</span>
        <span class="meta"> · ${i.count}× geprobt${i.last ? ' · zuletzt ' + PM.fmtDate(i.last) : ''}</span></span>
      <span class="grade g${i.grade}">${i.grade}</span>
      ${miss ? `<span class="missing">Fehlt: ${missingText(i)}</span>` : ''}
    </button>`;
  }).join('');
  $$('#sceneList .scene').forEach(b => b.onclick = () => showSheet(b.dataset.scene));
}
$('#sortSelect').addEventListener('change', e => { store.setPref('sort', e.target.value); renderScenes(); });
$$('#filterChips .chip').forEach(c => c.addEventListener('click', () => { store.setPref('filter', c.dataset.f); renderScenes(); }));

// ---------- Szenen-Detail ----------
function showSheet(name) {
  openScene = name;
  $('#sheet').classList.remove('hidden');
  renderSheet();
}
function closeSheet() { openScene = null; $('#sheet').classList.add('hidden'); }
$$('#sheet [data-close]').forEach(el => el.addEventListener('click', closeSheet));

function renderSheet() {
  const scene = cur.model.scenes.find(s => s.n === openScene);
  if (!scene) { closeSheet(); return; }
  const i = sceneInfo(scene);
  $('#sheetTitle').textContent = 'Szene ' + scene.n;
  $('#sheetSub').textContent = `${i.covered}/${i.total} Rollen besetzt · ${i.count}× geprobt` + (i.last ? ` · zuletzt ${PM.fmtDate(i.last)}` : '');

  $('#gradeButtons').innerHTML = Array.from({ length: 10 }, (_, k) => k + 1)
    .map(g => `<button data-g="${g}" class="${g === i.grade ? 'sel g' + g : ''}">${g}</button>`).join('');
  $$('#gradeButtons button').forEach(b => b.onclick = () => {
    const g = +b.dataset.g;
    if (g !== gradeOf(scene.n)) emit({ t: 'grade', s: scene.n, v: g });
  });

  $('#sheetCast').innerHTML = scene.r.map(rn => {
    const role = cur.model.roles.find(r => r.n === rn) || { n: rn, a: [] };
    const actors = role.a.length
      ? role.a.map(a => `<span class="pill ${isPresent(a) ? 'ok' : 'bad'}">${PM.esc(a)}</span>`).join(' ')
      : '<span class="pill bad">unbesetzt</span>';
    return `<div class="cast-row"><b>${PM.esc(rn)}</b><span>${actors}</span></div>`;
  }).join('');

  const h = cur.state.hist.filter(x => x.s === scene.n).sort((a, b) => b.ts - a.ts);
  $('#sheetHist').innerHTML = h.length ? h.map(x => `
    <div class="hist-item"><span style="flex:1">${PM.fmtDate(x.ts, true)}
      ${x.g ? `<span class="grade g${x.g}" style="font-size:.8rem">${x.g}</span>` : ''}
      <br><span class="who">${x.p.length} anwesend${x.by ? ' · eingetragen von ' + PM.esc(x.by) : ''}</span></span>
      <button class="small ghost" data-del="${x.id}" aria-label="Löschen">🗑</button></div>`).join('')
    : '<p class="muted small">Noch nicht geprobt.</p>';
  $$('#sheetHist [data-del]').forEach(b => b.onclick = () => deleteRehearsal(b.dataset.del));
}

$('#rehearsedBtn').addEventListener('click', async () => {
  const scene = cur.model.scenes.find(s => s.n === openScene);
  if (!scene) return;
  const actors = new Set(scene.r.flatMap(rn => (cur.model.roles.find(r => r.n === rn) || { a: [] }).a));
  const p = [...actors].filter(isPresent);
  const ev = await emit({ t: 'reh', id: PM.randId(), s: scene.n, p, g: gradeOf(scene.n) });
  toast(`Szene ${scene.n} als geprobt eingetragen`, { label: 'Rückgängig', fn: () => emit({ t: 'rehDel', id: ev.id }) });
});

function deleteRehearsal(id) {
  if (!confirm('Diesen Probeneintrag löschen?')) return;
  emit({ t: 'rehDel', id });
}

// ---------- Verlauf ----------
function renderHistory() {
  const h = cur.state.hist.slice().sort((a, b) => b.ts - a.ts);
  const days = new Set(h.map(x => new Date(x.ts).toDateString()));
  const never = cur.model.scenes.filter(s => !h.some(x => x.s === s.n)).map(s => s.n);
  $('#histStats').innerHTML = `
    <div class="stats">
      <div><b>${days.size}</b><span class="muted small">Probentage</span></div>
      <div><b>${h.length}</b><span class="muted small">Szenen geprobt</span></div>
      <div><b>${never.length}</b><span class="muted small">nie geprobt</span></div>
    </div>
    ${never.length ? `<p class="small" style="margin:.75rem 0 0"><b>Noch nie geprobt:</b> ${never.map(PM.esc).join(', ')}</p>` : ''}`;

  let html = '', lastDay = '';
  for (const x of h) {
    const day = new Date(x.ts).toLocaleDateString('de-DE', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });
    if (day !== lastDay) { html += `<div class="hist-day">${day}</div>`; lastDay = day; }
    html += `<div class="hist-item">
      <span class="sname" style="font-weight:700;min-width:2.5em">${PM.esc(x.s)}</span>
      <span style="flex:1">${new Date(x.ts).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr
        <br><span class="who">${x.p.length} anwesend${x.by ? ' · ' + PM.esc(x.by) : ''}</span></span>
      ${x.g ? `<span class="grade g${x.g}">${x.g}</span>` : ''}
      <button class="small ghost" data-del="${x.id}" aria-label="Löschen">🗑</button></div>`;
  }
  $('#histList').innerHTML = html || '<p class="muted">Noch keine Proben eingetragen. In der Szenenansicht auf eine Szene tippen und „Als geprobt eintragen“ wählen.</p>';
  $$('#histList [data-del]').forEach(b => b.onclick = () => deleteRehearsal(b.dataset.del));
}

// ---------- Einstellungen ----------
$('#settingsBtn').addEventListener('click', () => {
  $('#deviceName').value = store.deviceName;
  $('#settingsSheet').classList.remove('hidden');
  renderSettingsPlays();
});
$$('#settingsSheet [data-close]').forEach(el => el.addEventListener('click', () => {
  store.deviceName = $('#deviceName').value.trim().slice(0, 40);
  $('#settingsSheet').classList.add('hidden');
}));
function renderSettingsPlays() {
  let box = $('#settingsPlays');
  if (!box) {
    box = document.createElement('div');
    box.id = 'settingsPlays';
    $('#versionInfo').before(box);
  }
  const plays = store.plays();
  box.innerHTML = plays.length ? '<h3 style="margin-top:1rem">Stücke auf diesem Gerät</h3>' + plays.map(p => `
    <div class="cast-row"><span>${PM.esc(p.title)}</span>
    <button class="small danger" data-remove="${p.token}">Entfernen</button></div>`).join('') : '';
  box.querySelectorAll('[data-remove]').forEach(b => b.onclick = async () => {
    if (!confirm('Stück von diesem Gerät entfernen? Die Daten auf dem Server bleiben erhalten – du brauchst danach wieder den Token.')) return;
    const keys = await PM.deriveKeys(b.dataset.remove);
    store.dropCache(keys.id);
    store.savePlays(store.plays().filter(p => p.token !== b.dataset.remove));
    renderSettingsPlays(); renderHome();
  });
}

// ============================================================
//  Als App installieren
// ============================================================
let installPrompt = null;
function setupInstall() {
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  if (standalone || store.pref.installHidden) return; // läuft schon als App oder ausgeblendet
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const show = id => { $('#installCard').classList.remove('hidden'); ['installAndroid', 'installIos', 'installOther'].forEach(x => $('#' + x).classList.toggle('hidden', x !== id)); };
  if (ios) show('installIos');
  else if (/Android/.test(ua)) show('installOther'); // bis der Browser den Knopf erlaubt
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    installPrompt = e;
    show('installAndroid');
  });
  window.addEventListener('appinstalled', () => $('#installCard').classList.add('hidden'));
  $('#installAppBtn').onclick = async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    const r = await installPrompt.userChoice;
    installPrompt = null;
    if (r.outcome === 'accepted') $('#installCard').classList.add('hidden');
    else show('installOther');
  };
  $('#installHide').onclick = () => { store.setPref('installHidden', true); $('#installCard').classList.add('hidden'); };
}

// ============================================================
//  Start
// ============================================================
(async function init() {
  $('#sortSelect').value = store.pref.sort || 'smart';
  $('#versionInfo').textContent = 'Probenmanager · Daten Ende-zu-Ende verschlüsselt (AES-256)';
  renderHome();

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(() => { });
  }
  setupInstall();
  // Neue Version auf GitHub → von selbst neu laden (nicht während eines offenen Dialogs)
  PM.autoUpdate(() => !!document.querySelector('dialog[open], .modal:not(.hidden), .sheet:not(.hidden)'));

  // Zugangslink: index.html#p=CODE (Server + Token), alt: #t=TOKEN
  const acc = location.hash.length > 1 ? PM.parseAccess(location.hash) : null;
  if (acc) {
    history.replaceState(null, '', location.pathname);
    const known = store.plays().find(p => p.token === acc.token);
    if (known && (!acc.server || known.u === acc.server)) return openPlay(acc.token);
    try { await addPlay(acc); } catch (err) { alert(err.message); }
    return;
  }
  const last = store.pref.last;
  if (last && store.plays().some(p => p.token === last)) openPlay(last);
})();
