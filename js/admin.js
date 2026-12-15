// ------------------------------------------------------------
// Probenmanager – Verwaltungs-App (Desktop)
// ------------------------------------------------------------
'use strict';

const $ = s => document.querySelector(s);
const REG_KEY = 'pm-admin-plays';
const DEL_KEY = 'pm-admin-deleted';
const TOKEN_KEY = 'pm-admin-token';
const SERVER_KEY = 'pm-admin-server';
let admin = null; // { token, auth, key }
let pending = null; // { model, mode: 'create'|'update', token? }

// ---------- Verzeichnis der Stücke (Tokens) ----------
// Lokal im Browser zwischengespeichert und mit dem Admin-Token
// verschlüsselt auf dem Server, damit es an jedem Rechner verfügbar ist.
function loadReg() { try { return JSON.parse(localStorage.getItem(REG_KEY)) || []; } catch { return []; } }
function loadDeleted() { try { return JSON.parse(localStorage.getItem(DEL_KEY)) || []; } catch { return []; } }
function saveReg(list) {
  const before = loadReg().map(e => e.token);
  const removed = before.filter(t => !list.some(e => e.token === t));
  if (removed.length) localStorage.setItem(DEL_KEY, JSON.stringify([...new Set([...loadDeleted(), ...removed])]));
  localStorage.setItem(REG_KEY, JSON.stringify(list));
  pushReg();
}
function upsertReg(entry) {
  const list = loadReg().filter(e => e.token !== entry.token);
  list.unshift(entry);
  saveReg(list);
}

let pushTimer = null;
function pushReg() {
  clearTimeout(pushTimer);
  pushTimer = setTimeout(async () => {
    if (!admin) return;
    try {
      const data = await PM.encryptJSON(admin.key, { plays: loadReg(), deleted: loadDeleted() });
      await PM.api('admin.registry.put', { admin: admin.auth, data });
    } catch (err) { toast('Stückliste nicht gespeichert: ' + err.message); }
  }, 300);
}

// Server-Liste und lokale Liste zusammenführen
async function syncReg() {
  const res = await PM.api('admin.registry.get', { admin: admin.auth });
  let server = { plays: [], deleted: [] };
  if (res.data) {
    try { server = await PM.decryptJSON(admin.key, res.data); }
    catch { throw new Error('Die Stückliste auf dem Server passt nicht zu diesem Admin-Token.'); }
  }
  const deleted = [...new Set([...(server.deleted || []), ...loadDeleted()])];
  const map = new Map();
  for (const e of [...(server.plays || []), ...loadReg()]) {
    if (deleted.includes(e.token)) continue;
    const old = map.get(e.token);
    if (!old || (e.updated || 0) > (old.updated || 0)) map.set(e.token, e);
  }
  localStorage.setItem(DEL_KEY, JSON.stringify(deleted));
  localStorage.setItem(REG_KEY, JSON.stringify([...map.values()].sort((a, b) => (b.updated || 0) - (a.updated || 0))));
  pushReg();
}

function toast(text) {
  const t = document.createElement('div');
  t.className = 'toast'; t.textContent = text;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2500);
}
function showMsg(el, text, kind = 'error') {
  el.innerHTML = text ? `<div class="msg ${kind}">${PM.esc(text)}</div>` : '';
}
async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('Kopiert'); }
  catch { prompt('Zum Kopieren:', text); }
}
// Zugangslink fürs Handy: enthält Server-Adresse und Token (nicht im Code der App)
function appLink(token) {
  return new URL('index.html#p=' + PM.encodeAccess(token), location.href).href;
}

// ---------- Anmeldung ----------
async function login(input, remember) {
  const acc = typeof input === 'string' ? PM.parseAccess(input) : input;
  if (!acc) throw new Error('Bitte den Admin-Link einfügen oder den Admin-Token (24 Zeichen) eingeben.');
  PM.setServer(acc.server || localStorage.getItem(SERVER_KEY));
  const keys = await PM.deriveAdminKeys(acc.token);
  await PM.api('admin.check', { admin: keys.auth });
  admin = keys;
  if (PM.getServer()) localStorage.setItem(SERVER_KEY, PM.getServer());
  sessionStorage.setItem(TOKEN_KEY, keys.token);
  if (remember) localStorage.setItem(TOKEN_KEY, keys.token);
  await syncReg();
  $('#loginView').classList.add('hidden');
  $('#mainView').classList.remove('hidden');
  $('#logoutBtn').classList.remove('hidden');
  renderList();
}
// Verschlüsselter Admin-Link (#e=…), der noch auf das Passwort wartet
let pendingEnc = null;
function askLinkPassword(code) {
  pendingEnc = code;
  $('#pwInput').value = '';
  $('#pwInput').required = false;
  $('#pwInput').closest('form').querySelector('#pwInput').classList.add('hidden');
  $('#linkPassBox').classList.remove('hidden');
  $('#linkPassInput').focus();
}
$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  showMsg($('#loginMsg'), '');
  const btn = e.submitter || $('#loginForm button');
  btn.disabled = true;
  try {
    const code = pendingEnc || PM.encryptedCode($('#pwInput').value);
    if (code && !pendingEnc) { askLinkPassword(code); return; }
    if (code) {
      if (!$('#linkPassInput').value) throw new Error('Bitte das Passwort des Admin-Links eingeben.');
      showMsg($('#loginMsg'), 'Entschlüssele …', 'info');
      const acc = await PM.decryptAccess(code, $('#linkPassInput').value);
      await login(acc, $('#rememberInput').checked);
      return;
    }
    await login($('#pwInput').value, $('#rememberInput').checked);
  } catch (err) { showMsg($('#loginMsg'), err.message); }
  finally { btn.disabled = false; }
});

// Verschlüsselten Admin-Link erstellen
$('#encBtn').addEventListener('click', async () => {
  const p1 = $('#encPass1').value, p2 = $('#encPass2').value;
  showMsg($('#encMsg'), '');
  if (p1.length < 10) { showMsg($('#encMsg'), 'Das Passwort braucht mindestens 10 Zeichen.'); return; }
  if (p1 !== p2) { showMsg($('#encMsg'), 'Die beiden Passwörter sind nicht gleich.'); return; }
  $('#encBtn').disabled = true;
  try {
    const code = await PM.encryptAccess(admin.token, PM.getServer(), p1);
    $('#encLink').value = new URL('admin.html#e=' + code, location.href).href;
    $('#encResult').classList.remove('hidden');
    $('#encPass1').value = $('#encPass2').value = '';
    showMsg($('#encMsg'), 'Fertig. Bewahre den Link und das Passwort getrennt auf.', 'info');
  } catch (err) { showMsg($('#encMsg'), err.message); }
  finally { $('#encBtn').disabled = false; }
});
$('#encCopy').addEventListener('click', () => copy($('#encLink').value));
$('#logoutBtn').addEventListener('click', () => {
  sessionStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(TOKEN_KEY);
  location.reload();
});

// ---------- Excel → Stückmodell ----------
function splitScenes(cell) {
  const out = [];
  for (let part of String(cell || '').split(/[,;\n]+/)) {
    part = part.trim();
    if (!part) continue;
    // "1 2 3" ohne Komma → aufteilen, wenn alle Teile kurz sind
    const ws = part.split(/\s+/);
    if (ws.length > 1 && ws.every(w => w.length <= 4)) { out.push(...ws.flatMap(expandRange)); continue; }
    out.push(...expandRange(part));
  }
  return out;
}
function expandRange(s) {
  let m = /^(\d+)\s*[-–]\s*(\d+)$/.exec(s);
  if (m) {
    const a = +m[1], b = +m[2];
    if (b > a && b - a < 100) return Array.from({ length: b - a + 1 }, (_, i) => String(a + i));
  }
  m = /^([A-Za-z])\s*[-–]\s*([A-Za-z])$/.exec(s);
  if (m) {
    const a = m[1].charCodeAt(0), b = m[2].charCodeAt(0);
    if (b > a && b - a < 26) return Array.from({ length: b - a + 1 }, (_, i) => String.fromCharCode(a + i));
  }
  return [s];
}

function buildModel(rows, fileName) {
  const warnings = [];
  rows = rows.filter(r => r.some(c => c && c.trim()));
  if (!rows.length) throw new Error('Die Tabelle ist leer.');

  // Kopfzeile suchen
  let hi = rows.findIndex(r => r.some(c => /rolle/i.test(c)) && r.some(c => /szene/i.test(c)));
  let cRole = 0, cActor = 1, cScenes = 2;
  if (hi >= 0) {
    const h = rows[hi].map(c => (c || '').toLowerCase());
    cRole = h.findIndex(c => /rolle/.test(c));
    cScenes = h.findIndex(c => /szene/.test(c));
    cActor = h.findIndex((c, i) => i !== cRole && /schauspiel|darsteller|name|besetzung/.test(c));
    if (cActor < 0) cActor = [0, 1, 2].find(i => i !== cRole && i !== cScenes);
  } else {
    warnings.push('Keine Kopfzeile (Rolle | Schauspieler | Szenen) gefunden – verwende Spalten A, B, C.');
  }

  const roles = new Map();
  for (const r of rows.slice(hi + 1)) {
    let role = (r[cRole] || '').trim();
    const actor = (r[cActor] || '').trim();
    const scenes = splitScenes(r[cScenes]);
    if (!role && !actor) continue;
    if (!role) { role = actor; warnings.push(`Zeile mit „${actor}“ hat keine Rolle – Name wird als Rolle verwendet.`); }
    if (!roles.has(role)) roles.set(role, { n: role, a: [], s: new Set() });
    const entry = roles.get(role);
    if (actor && !entry.a.includes(actor)) entry.a.push(actor);
    scenes.forEach(s => entry.s.add(s));
  }
  if (!roles.size) throw new Error('Keine Rollen gefunden.');

  const sceneMap = new Map();
  for (const role of roles.values()) {
    if (!role.a.length) warnings.push(`Rolle „${role.n}“ hat keinen Schauspieler – Szenen damit sind nie vollständig.`);
    if (!role.s.size) warnings.push(`Rolle „${role.n}“ kommt in keiner Szene vor.`);
    for (const s of role.s) {
      if (!sceneMap.has(s)) sceneMap.set(s, []);
      sceneMap.get(s).push(role.n);
    }
  }
  const scenes = [...sceneMap.keys()].sort(PM.sceneSort).map(n => ({ n, r: sceneMap.get(n) }));
  const actors = [...new Set([...roles.values()].flatMap(r => r.a))].sort((a, b) => a.localeCompare(b, 'de'));
  const title = fileName.replace(/\.(xlsx|csv|txt)$/i, '').replace(/[_]+/g, ' ').trim();

  return {
    model: {
      v: 1, title,
      roles: [...roles.values()].map(r => ({ n: r.n, a: r.a })),
      scenes, actors,
      imported: Date.now(), file: fileName,
    },
    warnings,
  };
}

// ---------- Vorschau ----------
function renderPreview() {
  const { model, warnings, mode } = pending;
  $('#previewHeading').textContent = mode === 'update' ? 'Stück aktualisieren – Vorschau' : 'Vorschau';
  $('#uploadBtn').textContent = mode === 'update' ? 'Verschlüsseln und aktualisieren' : 'Verschlüsseln und hochladen';
  $('#titleInput').value = model.title;
  const doubles = model.roles.filter(r => r.a.length > 1).length;
  const multi = model.actors.filter(a => model.roles.filter(r => r.a.includes(a)).length > 1).length;
  $('#previewStats').textContent =
    `${model.scenes.length} Szenen · ${model.roles.length} Rollen · ${model.actors.length} Darsteller` +
    (doubles ? ` · ${doubles} Doppelbesetzung(en)` : '') + (multi ? ` · ${multi} Darsteller mit mehreren Rollen` : '');
  $('#previewWarnings').innerHTML = warnings.map(w => `<li>${PM.esc(w)}</li>`).join('');

  // Matrix Rollen × Szenen
  let html = '<table><thead><tr><th>Rolle</th><th>Schauspieler</th>';
  for (const s of model.scenes) html += `<th class="rot">${PM.esc(s.n)}</th>`;
  html += '</tr></thead><tbody>';
  for (const r of model.roles) {
    html += `<tr><td><b>${PM.esc(r.n)}</b></td><td>${r.a.map(PM.esc).join(' / ') || '<span class="pill bad">fehlt</span>'}</td>`;
    for (const s of model.scenes) html += `<td class="x">${s.r.includes(r.n) ? '●' : ''}</td>`;
    html += '</tr>';
  }
  html += '</tbody></table>';
  $('#previewGrid').innerHTML = html;
  showMsg($('#uploadMsg'), '');
  $('#preview').classList.remove('hidden');
  $('#result').classList.add('hidden');
  $('#preview').scrollIntoView({ behavior: 'smooth' });
}

async function handleFile(file, mode = 'create', token = null) {
  try {
    const rows = await SheetReader.readFile(file);
    const { model, warnings } = buildModel(rows, file.name);
    if (mode === 'update') {
      const reg = loadReg().find(e => e.token === token);
      if (reg && reg.title) model.title = reg.title;
    }
    pending = { model, warnings, mode, token };
    renderPreview();
  } catch (err) {
    alert('Datei konnte nicht gelesen werden:\n' + err.message);
  }
}

$('#drop').addEventListener('click', () => $('#fileInput').click());
$('#fileInput').addEventListener('change', e => { if (e.target.files[0]) handleFile(e.target.files[0]); e.target.value = ''; });
['dragenter', 'dragover'].forEach(ev => $('#drop').addEventListener(ev, e => { e.preventDefault(); $('#drop').classList.add('over'); }));
['dragleave', 'drop'].forEach(ev => $('#drop').addEventListener(ev, e => { e.preventDefault(); $('#drop').classList.remove('over'); }));
$('#drop').addEventListener('drop', e => { const f = e.dataTransfer.files[0]; if (f) handleFile(f); });
$('#cancelPreview').addEventListener('click', () => { pending = null; $('#preview').classList.add('hidden'); });

$('#uploadBtn').addEventListener('click', async () => {
  if (!pending) return;
  const btn = $('#uploadBtn');
  btn.disabled = true;
  showMsg($('#uploadMsg'), '');
  try {
    pending.model.title = $('#titleInput').value.trim() || 'Unbenanntes Stück';
    const token = pending.mode === 'update' ? pending.token : PM.newToken();
    const keys = await PM.deriveKeys(token);
    const play = await PM.encryptJSON(keys.key, pending.model);
    if (pending.mode === 'update') {
      await PM.api('admin.update', { admin: admin.auth, id: keys.id, play });
    } else {
      await PM.api('admin.create', { admin: admin.auth, id: keys.id, auth: keys.auth, play });
    }
    const prev = loadReg().find(e => e.token === token);
    upsertReg({ token, title: pending.model.title, created: prev ? prev.created : Date.now(), updated: Date.now() });
    showResult(token, pending.mode);
    pending = null;
    $('#preview').classList.add('hidden');
    renderList();
  } catch (err) {
    showMsg($('#uploadMsg'), err.message);
  } finally {
    btn.disabled = false;
  }
});

function showResult(token, mode) {
  $('#resultHeading').textContent = mode === 'update' ? 'Stück wurde aktualisiert' : 'Stück ist online';
  $('#resultToken').textContent = PM.formatToken(token);
  $('#copyToken').onclick = () => copy(PM.formatToken(token));
  $('#copyLink').onclick = () => copy(appLink(token));
  $('#openLink').href = appLink(token);
  $('#result').classList.remove('hidden');
  $('#result').scrollIntoView({ behavior: 'smooth' });
}
$('#closeResult').addEventListener('click', () => $('#result').classList.add('hidden'));

// ---------- Liste der Stücke ----------
async function renderList() {
  const box = $('#playList');
  let server = [];
  try {
    server = (await PM.api('admin.list', { admin: admin.auth })).plays;
  } catch (err) {
    box.innerHTML = `<div class="msg error">${PM.esc(err.message)}</div>`;
    return;
  }
  const reg = loadReg();
  const known = new Set();
  let html = '';
  for (const e of reg) {
    const keys = await PM.deriveKeys(e.token);
    known.add(keys.id);
    const s = server.find(p => p.id === keys.id);
    html += `<div class="play-item">
      <div style="flex:1">
        <div class="title">${PM.esc(e.title)}</div>
        <div class="muted small">${s ? `zuletzt geändert ${PM.fmtDate(s.updated * 1000, true)} · ${s.events} Einträge`
                                       : '<span class="pill bad">nicht auf dem Server</span>'}</div>
      </div>
      <button class="small" data-open="${e.token}">Öffnen</button>
    </div>`;
  }
  for (const s of server.filter(p => !known.has(p.id))) {
    html += `<div class="play-item">
      <div style="flex:1">
        <div class="title muted">Unbekanntes Stück</div>
        <div class="muted small">Token nicht in diesem Browser · angelegt ${PM.fmtDate(s.created * 1000)}</div>
      </div>
      <button class="small danger" data-delid="${s.id}">Löschen</button>
    </div>`;
  }
  box.innerHTML = html || '<p class="muted">Noch keine Stücke.</p>';
  box.querySelectorAll('[data-open]').forEach(b => b.onclick = () => openDetail(b.dataset.open));
  box.querySelectorAll('[data-delid]').forEach(b => b.onclick = () => deletePlay(b.dataset.delid, null, 'Unbekanntes Stück'));
}
$('#refreshBtn').addEventListener('click', renderList);

async function deletePlay(id, token, title) {
  if (!confirm(`„${title}“ endgültig vom Server löschen?\n\nAlle Noten, Anwesenheiten und die Probenhistorie gehen verloren. Das kann nicht rückgängig gemacht werden.`)) return;
  try {
    await PM.api('admin.delete', { admin: admin.auth, id });
    if (token) saveReg(loadReg().filter(e => e.token !== token));
    $('#detailDialog').close();
    toast('Gelöscht');
    renderList();
  } catch (err) { alert(err.message); }
}

// ---------- Detailansicht eines Stücks ----------
async function openDetail(token) {
  const dlg = $('#detailDialog');
  const reg = loadReg().find(e => e.token === token);
  $('#detailTitle').textContent = reg ? reg.title : 'Stück';
  $('#detailBody').innerHTML = '<p class="muted">Lade und entschlüssele …</p>';
  dlg.showModal();
  try {
    const keys = await PM.deriveKeys(token);
    const pd = await PM.api('play.get', { id: keys.id, auth: keys.auth });
    const model = await PM.decryptJSON(keys.key, pd.play);
    const ev = await PM.api('events.get', { id: keys.id, auth: keys.auth, since: 0 });
    const state = PM.emptyState();
    for (const e of ev.events) {
      try { PM.applyEvent(state, await PM.decryptJSON(keys.key, e.d)); } catch { /* fremd/defekt */ }
    }
    const hist = PM.activeHistory(state);

    let rows = '';
    for (const s of model.scenes) {
      const g = state.grades[s.n] ? state.grades[s.n].v : 1;
      const h = hist.filter(x => x.s === s.n);
      const last = h.length ? Math.max(...h.map(x => x.ts)) : 0;
      const cast = s.r.map(rn => {
        const r = model.roles.find(x => x.n === rn);
        return `${PM.esc(rn)} <span class="muted">(${r && r.a.length ? r.a.map(PM.esc).join(' / ') : '–'})</span>`;
      }).join(', ');
      rows += `<tr><td><b>${PM.esc(s.n)}</b></td><td><span class="grade g${g}">${g}</span></td>
        <td>${h.length}×</td><td>${PM.fmtDate(last)}</td><td class="small">${cast}</td></tr>`;
    }

    $('#detailBody').innerHTML = `
      <div class="token-box">
        <div class="muted small">Token</div>
        <div class="token">${PM.formatToken(token)}</div>
        <div class="row" style="margin-top:.6rem">
          <button class="small" id="dCopyToken">Token kopieren</button>
          <button class="small" id="dCopyLink">Direktlink kopieren</button>
          <a class="small" href="${appLink(token)}" target="_blank" rel="noopener">Handy-App öffnen ↗</a>
        </div>
      </div>
      <p class="muted small">${model.scenes.length} Szenen · ${model.roles.length} Rollen · ${model.actors.length} Darsteller ·
        eingelesen ${PM.fmtDate(model.imported, true)} aus „${PM.esc(model.file)}“ · ${hist.length} Proben eingetragen</p>
      <div class="scene-grid"><table>
        <thead><tr><th>Szene</th><th>Note</th><th>Geprobt</th><th>Zuletzt</th><th>Rollen (Darsteller)</th></tr></thead>
        <tbody>${rows}</tbody></table></div>
      <div class="row" style="margin-top:1rem">
        <button id="dRename">Umbenennen</button>
        <button id="dReimport">Neue Excel-Version einlesen</button>
        <span class="spacer"></span>
        <button class="danger" id="dDelete">Stück löschen</button>
      </div>
      <p class="muted small">Beim Neu-Einlesen bleiben Noten und Historie erhalten, solange die Szenennamen gleich bleiben.</p>`;
    $('#dCopyToken').onclick = () => copy(PM.formatToken(token));
    $('#dCopyLink').onclick = () => copy(appLink(token));
    $('#dDelete').onclick = () => deletePlay(keys.id, token, model.title);
    $('#dRename').onclick = async () => {
      const t = prompt('Neuer Titel:', model.title);
      if (!t || !t.trim()) return;
      model.title = t.trim();
      try {
        await PM.api('admin.update', { admin: admin.auth, id: keys.id, play: await PM.encryptJSON(keys.key, model) });
        upsertReg({ ...(reg || { token, created: Date.now() }), title: model.title, updated: Date.now() });
        $('#detailTitle').textContent = model.title;
        renderList();
        toast('Umbenannt');
      } catch (err) { alert(err.message); }
    };
    $('#dReimport').onclick = () => {
      const inp = $('#reimportInput');
      inp.onchange = e => {
        const f = e.target.files[0]; e.target.value = '';
        if (!f) return;
        dlg.close();
        handleFile(f, 'update', token).then(() => {
          if (pending) { pending.model.title = model.title; $('#titleInput').value = model.title; }
        });
      };
      inp.click();
    };
  } catch (err) {
    $('#detailBody').innerHTML = `<div class="msg error">${PM.esc(err.message)}</div>
      <div class="row"><span class="spacer"></span><button class="danger" id="dForget">Aus dieser Liste entfernen</button></div>`;
    $('#dForget').onclick = () => {
      if (!confirm('Token aus diesem Browser entfernen? (Daten auf dem Server bleiben unverändert.)')) return;
      saveReg(loadReg().filter(e => e.token !== token));
      dlg.close(); renderList();
    };
  }
}
$('#detailClose').addEventListener('click', () => $('#detailDialog').close());

// ---------- Sicherung ----------
$('#exportBtn').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify({ app: 'probenmanager', plays: loadReg() }, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'probenmanager-tokens-' + new Date().toISOString().slice(0, 10) + '.json';
  a.click();
  URL.revokeObjectURL(a.href);
});
$('#importBtn').addEventListener('click', () => $('#importInput').click());
$('#importInput').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    const list = loadReg();
    let n = 0;
    for (const p of data.plays || []) {
      if (!PM.isValidToken(p.token) || list.some(x => x.token === PM.normalizeToken(p.token))) continue;
      list.push({ ...p, token: PM.normalizeToken(p.token) }); n++;
    }
    saveReg(list);
    toast(`${n} Stück(e) übernommen`);
    renderList();
  } catch { alert('Datei ist keine gültige Sicherung.'); }
});
$('#addTokenBtn').addEventListener('click', async () => {
  const acc = PM.parseAccess(prompt('Zugangslink oder Token eingeben:') || '');
  if (!acc) return;
  const token = acc.token;
  try {
    const keys = await PM.deriveKeys(token);
    const pd = await PM.api('play.get', { id: keys.id, auth: keys.auth });
    const model = await PM.decryptJSON(keys.key, pd.play);
    upsertReg({ token, title: model.title, created: model.imported, updated: Date.now() });
    renderList();
  } catch (err) { alert(err.message); }
});

// ---------- Als Desktop-App installieren (Chrome/Edge) ----------
let installPrompt = null;
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  installPrompt = e;
  $('#installBtn').classList.remove('hidden');
});
$('#installBtn').addEventListener('click', async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  $('#installBtn').classList.add('hidden');
});
window.addEventListener('appinstalled', () => $('#installBtn').classList.add('hidden'));
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => { });
}
// Neue Version → neu laden, aber nie mitten im Einlesen eines Stücks
PM.autoUpdate(() => !$('#preview').classList.contains('hidden') || !$('#result').classList.contains('hidden'));

// ---------- Start ----------
{
  // Admin-Link: admin.html#a=CODE (Server + Admin-Token)
  let saved = sessionStorage.getItem(TOKEN_KEY) || localStorage.getItem(TOKEN_KEY);
  const encCode = PM.encryptedCode(location.hash);
  if (encCode) {
    history.replaceState(null, '', location.pathname);
    // Ist dieser Rechner schon angemeldet, braucht es kein Passwort.
    if (!saved) { askLinkPassword(encCode); saved = null; }
  }
  const fromLink = /[#&]a=/.test(location.hash);
  if (fromLink) {
    saved = location.hash;
    history.replaceState(null, '', location.pathname);
  }
  if (saved) login(saved, false).catch(err => {
    showMsg($('#loginMsg'), err.message);
    if (fromLink) return; // ein falscher Link löscht nicht die gespeicherte Anmeldung
    sessionStorage.removeItem(TOKEN_KEY);
    if (err.status === 403) localStorage.removeItem(TOKEN_KEY);
  });
}
