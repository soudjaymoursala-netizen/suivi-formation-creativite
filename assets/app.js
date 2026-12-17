/* Suivi de formation – synchronisé via l'API GitHub (fichier data/progress.json du dépôt). */
(() => {
'use strict';

const DEFAULT_OWNER = 'soudjaymoursala-netizen';
const DEFAULT_REPO = 'suivi-formation-creativite';
const BRANCH = 'main';
const PATH = 'data/progress.json';
const LS = { cfg: 'sf.cfg', cache: 'sf.cache', dirty: 'sf.dirty', open: 'sf.open' };
const STATUTS = [['a_faire', 'À faire'], ['en_cours', 'En cours'], ['termine', 'Terminé']];

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nowIso = () => new Date().toISOString();
const fmtH = h => (Math.round(h * 100) / 100).toLocaleString('fr-FR') + ' h';
const safeUrl = u => /^https?:\/\//i.test(u || '') ? u : '';

/* ---------- configuration ---------- */
function detectRepo() {
  const h = location.hostname;
  if (h.endsWith('.github.io')) {
    const owner = h.split('.')[0];
    const repo = location.pathname.split('/').filter(Boolean)[0];
    if (repo) return { owner, repo };
  }
  return { owner: DEFAULT_OWNER, repo: DEFAULT_REPO };
}
let cfg = Object.assign(detectRepo(), { token: '' }, JSON.parse(localStorage.getItem(LS.cfg) || '{}'));
const saveCfg = () => localStorage.setItem(LS.cfg, JSON.stringify(cfg));

/* ---------- état ---------- */
let P = null;              // parcours (data/parcours.json)
let S = emptyProgress();   // progression
let sha = null;            // sha du fichier distant
let dirty = localStorage.getItem(LS.dirty) === '1';
let saveTimer = null, saving = false, again = false;
let openSteps = new Set(JSON.parse(localStorage.getItem(LS.open) || '[]'));

function emptyProgress() { return { version: 1, updatedAt: '1970-01-01T00:00:00.000Z', etapes: {}, sessions: [], supprimees: [], verifications: {} }; }
function normalize(x) {
  const e = emptyProgress();
  if (!x || typeof x !== 'object') return e;
  return {
    version: 1,
    updatedAt: x.updatedAt || e.updatedAt,
    etapes: x.etapes && typeof x.etapes === 'object' ? x.etapes : {},
    sessions: Array.isArray(x.sessions) ? x.sessions : [],
    supprimees: Array.isArray(x.supprimees) ? x.supprimees : [],
    verifications: x.verifications && typeof x.verifications === 'object' ? x.verifications : {}
  };
}
const step = id => (S.etapes[id] ||= { statut: 'a_faire', pct: 0, debut: '', fin: '', certificat: '', notes: '', jalon: false, updatedAt: '1970-01-01T00:00:00.000Z' });

/* Fusion : pour chaque étape / vérification, la modification la plus récente gagne ; sessions = union moins suppressions. */
function merge(a, b) {
  a = normalize(a); b = normalize(b);
  const out = emptyProgress();
  const newer = (x, y) => (!x ? y : !y ? x : ((y.updatedAt || '') > (x.updatedAt || '') ? y : x));
  for (const k of new Set([...Object.keys(a.etapes), ...Object.keys(b.etapes)])) out.etapes[k] = newer(a.etapes[k], b.etapes[k]);
  for (const k of new Set([...Object.keys(a.verifications), ...Object.keys(b.verifications)])) out.verifications[k] = newer(a.verifications[k], b.verifications[k]);
  out.supprimees = [...new Set([...a.supprimees, ...b.supprimees])].slice(-500);
  const del = new Set(out.supprimees), seen = new Map();
  for (const s of [...a.sessions, ...b.sessions]) if (s && s.id && !del.has(s.id)) seen.set(s.id, s);
  out.sessions = [...seen.values()].sort((x, y) => (x.date + x.id).localeCompare(y.date + y.id));
  out.updatedAt = a.updatedAt > b.updatedAt ? a.updatedAt : b.updatedAt;
  return out;
}

/* ---------- API GitHub ---------- */
const b64enc = str => { const bytes = new TextEncoder().encode(str); let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(bin); };
const b64dec = b64 => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, '')), c => c.charCodeAt(0)));
const apiUrl = () => `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/${PATH}`;
function headers() {
  const h = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  if (cfg.token) h.Authorization = 'Bearer ' + cfg.token;
  return h;
}
async function fetchRemote() {
  const r = await fetch(`${apiUrl()}?ref=${BRANCH}&_=${Date.now()}`, { headers: headers(), cache: 'no-store' });
  if (r.status === 404) return { data: null, sha: null };
  if (!r.ok) throw httpErr(r);
  const j = await r.json();
  return { data: normalize(JSON.parse(b64dec(j.content))), sha: j.sha };
}
async function putRemote(data, prevSha) {
  const body = { message: `Progression mise à jour (${new Date().toLocaleString('fr-FR')})`, content: b64enc(JSON.stringify(data, null, 2) + '\n'), branch: BRANCH };
  if (prevSha) body.sha = prevSha;
  const r = await fetch(apiUrl(), { method: 'PUT', headers: { ...headers(), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw httpErr(r);
  return (await r.json()).content.sha;
}
function httpErr(r) { const e = new Error('HTTP ' + r.status); e.status = r.status; return e; }
function explain(e) {
  if (!navigator.onLine) return 'Hors ligne';
  switch (e.status) {
    case 401: return 'Jeton invalide ou expiré';
    case 403: return 'Accès refusé (droits du jeton ou limite d\'appels)';
    case 404: return 'Dépôt introuvable (ou privé sans jeton)';
    default: return 'Erreur de connexion';
  }
}

/* ---------- synchronisation ---------- */
function setSync(kind, txt) { const b = $('#syncBtn'); b.className = 'sync ' + kind; $('#syncTxt').textContent = txt; }
function persistLocal() { localStorage.setItem(LS.cache, JSON.stringify(S)); localStorage.setItem(LS.dirty, dirty ? '1' : '0'); }
function updateBanner() {
  const ro = !cfg.token;
  $('#banner').hidden = !ro;
  if (ro) $('#bannerTxt').textContent = 'Lecture seule sur cet appareil : connecte ton jeton GitHub pour enregistrer et synchroniser ta progression.';
}

async function pull({ quiet = false } = {}) {
  if (saving) return;
  if (!quiet) setSync('busy', 'Synchronisation…');
  try {
    const { data, sha: s } = await fetchRemote();
    sha = s;
    if (data) S = dirty ? merge(data, S) : data;
    persistLocal(); render();
    if (dirty && cfg.token) return push();
    setSync(cfg.token ? 'ok' : 'ro', cfg.token ? 'Synchronisé' : 'Lecture seule');
  } catch (e) {
    setSync('err', explain(e) + (dirty ? ' – gardé localement' : ''));
  }
}

function scheduleSave() {
  S.updatedAt = nowIso();
  dirty = true; persistLocal();
  if (!cfg.token) { setSync('ro', 'Non synchronisé'); updateBanner(); return; }
  setSync('busy', 'Modifié…');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(push, 1500);
}

async function push() {
  if (!cfg.token) return;
  if (saving) { again = true; return; }
  saving = true; setSync('busy', 'Enregistrement…');
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        sha = await putRemote(S, sha);
        dirty = false; persistLocal();
        setSync('ok', 'Synchronisé');
        break;
      } catch (e) {
        if ((e.status === 409 || e.status === 422) && attempt < 2) {
          // Le fichier a changé sur un autre appareil : on récupère, on fusionne et on réessaie.
          const { data, sha: s } = await fetchRemote();
          sha = s; if (data) S = merge(data, S);
          persistLocal(); render();
          continue;
        }
        throw e;
      }
    }
  } catch (e) {
    setSync('err', explain(e) + ' – gardé localement');
  } finally {
    saving = false;
    if (again) { again = false; push(); }
  }
}

/* ---------- calculs ---------- */
const startDate = () => { const [y, m, d] = P.debut.split('-').map(Number); return new Date(y, m - 1, d); };
function weekOf(date) { return Math.floor((date - startDate()) / 864e5 / 7) + 1; } // S1 = semaine du début
const dateOfWeek = w => { const d = startDate(); d.setDate(d.getDate() + (w - 1) * 7); return d; };
const fd = d => d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
const isoDay = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parseDay = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const hoursFor = id => S.sessions.filter(s => s.etape === id).reduce((a, s) => a + (+s.duree || 0), 0);
const pctOf = e => { const st = S.etapes[e.id]; return !st ? 0 : st.statut === 'termine' ? 100 : Math.max(0, Math.min(100, +st.pct || 0)); };
const main = () => P.etapes.filter(e => !e.optionnel);
const totalPlanned = () => main().reduce((a, e) => a + e.heures, 0);
function globalPct() { const t = totalPlanned(); return main().reduce((a, e) => a + pctOf(e) * e.heures, 0) / t; }
function expectedPct(week) {
  const t = totalPlanned();
  return main().reduce((a, e) => {
    const span = e.semFin - e.semDebut + 1;
    const f = Math.max(0, Math.min(1, (week - e.semDebut + 1) / span));
    return a + f * 100 * e.heures;
  }, 0) / t;
}
const isLate = (e, week) => week > e.semFin && pctOf(e) < 100 && !e.optionnel;

/* ---------- rendu ---------- */
function render() {
  if (!P) return;
  const today = new Date();
  const week = weekOf(today);
  const totalH = S.sessions.reduce((a, s) => a + (+s.duree || 0), 0);
  const tp = totalPlanned();
  const g = globalPct(), exp = week < 1 ? 0 : expectedPct(week);

  $('#kPct').textContent = Math.round(g) + ' %';
  $('#kPctBar').style.width = g + '%';
  $('#kPctExp').style.left = `calc(${Math.min(100, exp)}% - 1px)`;
  $('#kH').textContent = fmtH(totalH);
  $('#kHtxt').textContent = `sur ${tp} h prévues`;
  $('#kHBar').style.width = Math.min(100, totalH / tp * 100) + '%';

  if (week < 1) {
    const days = Math.ceil((startDate() - today) / 864e5);
    $('#kWeek').textContent = 'J-' + days;
    $('#kWeekTxt').textContent = `avant le début du planning (${fd(startDate())})`;
  } else if (week > P.semaines) {
    $('#kWeek').textContent = 'Fini';
    $('#kWeekTxt').textContent = `planning de ${P.semaines} semaines dépassé`;
  } else {
    $('#kWeek').textContent = `S${week}/${P.semaines}`;
    $('#kWeekTxt').textContent = `semaine du ${fd(dateOfWeek(week))}`;
  }

  // heures de la semaine civile en cours (lundi → dimanche)
  const mon = new Date(today.getFullYear(), today.getMonth(), today.getDate() - ((today.getDay() + 6) % 7));
  const thisH = S.sessions.filter(s => parseDay(s.date) >= mon).reduce((a, s) => a + (+s.duree || 0), 0);
  $('#kThis').textContent = fmtH(thisH);
  $('#kThisTxt').textContent = `cette semaine (objectif ${String(P.heuresParSemaine).replace('.', ',')} h)`;
  $('#kThisBar').style.width = Math.min(100, thisH / P.heuresParSemaine * 100) + '%';

  // phrase de situation
  let now;
  if (week < 1) {
    const cur = P.etapes.find(e => S.etapes[e.id]?.statut === 'en_cours');
    now = `Le planning démarre le ${startDate().toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })}.` + (cur ? ` Tu as déjà commencé : ${cur.court}.` : '');
  } else {
    const due = P.etapes.filter(e => !e.optionnel && week >= e.semDebut && week <= e.semFin);
    const diff = g - exp;
    const etat = diff >= 3 ? `en avance de ${Math.round(diff)} points` : diff <= -5 ? `en retard de ${Math.round(-diff)} points` : 'dans les temps';
    now = `Cette semaine, le planning prévoit : ${due.map(e => e.court).join(' et ') || '—'}. Tu es ${etat}.`;
    const late = P.etapes.filter(e => isLate(e, week));
    if (late.length) now += ` Étape${late.length > 1 ? 's' : ''} à rattraper : ${late.map(e => e.court).join(', ')}.`;
  }
  $('#now').textContent = now;

  // frise
  const N = P.semaines, tpos = week < 1 ? 0 : Math.min(100, ((today - startDate()) / 864e5 / 7) / N * 100);
  $('#tl').innerHTML = P.etapes.map(e => `<div class="row"><span>${esc(e.id)}. ${esc(e.court)}</span><div class="trk"><div class="seg${e.optionnel ? ' opt' : ''}" style="left:${(e.semDebut - 1) / N * 100}%;width:${(e.semFin - e.semDebut + 1) / N * 100}%"><div style="width:${pctOf(e)}%"></div><span>S${e.semDebut}–${e.semFin}</span></div>${week >= 1 && week <= N ? `<div class="today" style="left:${tpos}%"></div>` : ''}</div></div>`).join('');

  renderChart(today);
  renderHist();
  renderSteps(week);
  renderChecks();
}

function renderChart(today) {
  const mon0 = new Date(today.getFullYear(), today.getMonth(), today.getDate() - ((today.getDay() + 6) % 7));
  const weeks = [];
  for (let i = 9; i >= 0; i--) { const d = new Date(mon0); d.setDate(d.getDate() - i * 7); weeks.push(d); }
  const vals = weeks.map(d => { const e = new Date(d); e.setDate(e.getDate() + 7); return S.sessions.filter(s => { const x = parseDay(s.date); return x >= d && x < e; }).reduce((a, s) => a + (+s.duree || 0), 0); });
  const max = Math.max(P.heuresParSemaine * 1.4, ...vals);
  $('#chart').innerHTML = weeks.map((d, i) => `<div class="c${i === 9 ? ' cur' : ''}" title="Semaine du ${fd(d)} : ${fmtH(vals[i])}">${vals[i] ? `<b>${String(Math.round(vals[i] * 10) / 10).replace('.', ',')}</b>` : ''}<div style="height:${vals[i] / max * 100}%"></div><small>${fd(d)}</small></div>`).join('') +
    `<div class="tgt" style="bottom:${P.heuresParSemaine / max * 100}%"><span>objectif ${String(P.heuresParSemaine).replace('.', ',')} h</span></div>`;
}

function renderHist() {
  const list = [...S.sessions].sort((a, b) => (b.date + b.id).localeCompare(a.date + a.id)).slice(0, 30);
  const name = id => P.etapes.find(e => e.id === id)?.court || id;
  $('#hist').innerHTML = list.length ? list.map(s => `<li><span><b>${esc(parseDay(s.date).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }))}</b> · ${esc(name(s.etape))} · ${fmtH(+s.duree)}${s.note ? ` <span class="muted">– ${esc(s.note)}</span>` : ''}</span><button type="button" data-del="${esc(s.id)}" title="Supprimer cette session" aria-label="Supprimer">×</button></li>`).join('') : '<li class="muted">Aucune session enregistrée pour l\'instant.</li>';
}

function renderSteps(week) {
  const box = $('#steps');
  // conserve la saisie en cours : on ne redessine pas un champ qui a le focus
  const active = document.activeElement;
  if (active && box.contains(active) && (active.tagName === 'TEXTAREA' || active.type === 'text' || active.type === 'url')) { refreshStepHeaders(week); return; }
  box.innerHTML = P.etapes.map(e => {
    const st = S.etapes[e.id] || {};
    const statut = st.statut || 'a_faire', pct = pctOf(e), h = hoursFor(e.id);
    const late = isLate(e, week);
    const cert = safeUrl(st.certificat);
    return `<article class="st${e.optionnel ? ' opt' : ''}${statut === 'termine' ? ' done' : statut === 'en_cours' ? ' doing' : ''}${openSteps.has(e.id) ? ' open' : ''}" data-id="${esc(e.id)}">
      <div class="hd" data-toggle role="button" tabindex="0" aria-expanded="${openSteps.has(e.id)}">
        <div class="num">${statut === 'termine' ? '✓' : esc(e.id)}</div>
        <div><h3>${esc(e.titre)}</h3><div class="sub">S${e.semDebut}–S${e.semFin} · ${fd(dateOfWeek(e.semDebut))} → ${fd(new Date(dateOfWeek(e.semFin).getTime() + 6 * 864e5))} · ${fmtH(h)} / ${e.heures} h${e.optionnel ? ' · facultatif' : ''}</div><div class="prog"><div style="width:${pct}%"></div></div></div>
        <span class="pill ${statut}${late ? ' late' : ''}">${late ? 'En retard' : STATUTS.find(s => s[0] === statut)[1]} · ${pct} %</span>
      </div>
      <div class="bd">
        <div class="info"><span><b>Cours</b> ${esc(e.cours)}</span></div>
        <div class="links">${e.liens.map(l => `<a href="${esc(safeUrl(l.url))}" target="_blank" rel="noopener">${esc(l.label)} ↗</a>`).join('')}${cert ? `<a href="${esc(cert)}" target="_blank" rel="noopener" style="background:var(--ink);color:var(--bg)">Mon certificat ↗</a>` : ''}</div>
        <div class="info"><span><b>Durée</b> ${e.heures} h</span><span><b>Rythme</b> ${esc(e.rythme)}</span><span><b>Preuve</b> ${esc(e.preuve)}</span></div>
        ${e.note ? `<div class="info">${esc(e.note)}</div>` : ''}
        <label class="mil"><input type="checkbox" data-f="jalon" ${st.jalon ? 'checked' : ''}><span><b>Jalon :</b> ${esc(e.jalon)}</span></label>
        <div class="fields">
          <div class="w2"><label>Statut</label><div class="seg-status">${STATUTS.map(([v, l]) => `<button type="button" data-statut="${v}" class="${statut === v ? 'on' : ''}" data-v="${v}">${l}</button>`).join('')}</div></div>
          <div class="w2"><label>Avancement du cours</label><div class="range"><input type="range" min="0" max="100" step="5" value="${pct}" data-f="pct" aria-label="Avancement en pourcentage"><output>${pct} %</output></div></div>
          <div><label>Commencé le</label><input type="date" data-f="debut" value="${esc(st.debut || '')}"></div>
          <div><label>Terminé le</label><input type="date" data-f="fin" value="${esc(st.fin || '')}"></div>
          <div class="w2"><label>Lien du certificat / badge</label><input type="url" data-f="certificat" value="${esc(st.certificat || '')}" placeholder="https://…"></div>
          <div class="full"><label>Notes (techniques retenues, idées, difficultés…)</label><textarea data-f="notes" maxlength="4000">${esc(st.notes || '')}</textarea></div>
        </div>
      </div>
    </article>`;
  }).join('');
}

function refreshStepHeaders(week) {
  for (const el of document.querySelectorAll('.st')) {
    const e = P.etapes.find(x => x.id === el.dataset.id); if (!e) continue;
    const pct = pctOf(e);
    el.querySelector('.prog > div').style.width = pct + '%';
  }
}

function renderChecks() {
  $('#checks').innerHTML = P.verifications.map(v => { const ok = !!S.verifications[v.id]?.fait; return `<li><label><input type="checkbox" data-check="${esc(v.id)}" ${ok ? 'checked' : ''}><span class="${ok ? 'ok' : ''}">${esc(v.texte)}</span></label></li>`; }).join('');
}

/* ---------- interactions ---------- */
function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('on'), 2200); }

function bind() {
  $('#sDate').value = isoDay(new Date());
  $('#sEtape').innerHTML = P.etapes.map(e => `<option value="${esc(e.id)}">${esc(e.id)}. ${esc(e.court)} – ${esc(e.titre)}</option>`).join('');
  const cur = P.etapes.find(e => S.etapes[e.id]?.statut === 'en_cours') || P.etapes.find(e => pctOf(e) < 100);
  if (cur) $('#sEtape').value = cur.id;

  $('#fSession').addEventListener('submit', ev => {
    ev.preventDefault();
    const duree = parseFloat(String($('#sDuree').value).replace(',', '.'));
    if (!(duree > 0)) return toast('Indique une durée');
    const id = $('#sEtape').value;
    S.sessions.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), date: $('#sDate').value || isoDay(new Date()), etape: id, duree, note: $('#sNote').value.trim().slice(0, 200) });
    const st = step(id);
    if (st.statut === 'a_faire') { st.statut = 'en_cours'; st.debut ||= $('#sDate').value; st.updatedAt = nowIso(); }
    $('#sNote').value = '';
    scheduleSave(); render(); toast('Session enregistrée');
  });

  $('#hist').addEventListener('click', ev => {
    const id = ev.target.closest('[data-del]')?.dataset.del; if (!id) return;
    S.sessions = S.sessions.filter(s => s.id !== id);
    S.supprimees.push(id);
    scheduleSave(); render();
  });

  const steps = $('#steps');
  const toggle = el => {
    const art = el.closest('.st'), id = art.dataset.id;
    art.classList.toggle('open');
    art.classList.contains('open') ? openSteps.add(id) : openSteps.delete(id);
    el.setAttribute('aria-expanded', art.classList.contains('open'));
    localStorage.setItem(LS.open, JSON.stringify([...openSteps]));
  };
  steps.addEventListener('click', ev => {
    const hd = ev.target.closest('[data-toggle]'); if (hd) return toggle(hd);
    const b = ev.target.closest('[data-statut]'); if (!b) return;
    const id = b.closest('.st').dataset.id, st = step(id), v = b.dataset.statut;
    st.statut = v;
    if (v === 'termine') { st.pct = 100; st.fin ||= isoDay(new Date()); }
    if (v === 'en_cours') { st.debut ||= isoDay(new Date()); if (st.pct >= 100) st.pct = 90; }
    if (v === 'a_faire') st.pct = 0;
    st.updatedAt = nowIso();
    scheduleSave(); render();
  });
  steps.addEventListener('keydown', ev => { const hd = ev.target.closest('[data-toggle]'); if (hd && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); toggle(hd); } });
  steps.addEventListener('input', ev => {
    const f = ev.target.dataset.f; if (!f) return;
    const id = ev.target.closest('.st').dataset.id, st = step(id);
    if (f === 'pct') {
      st.pct = +ev.target.value; ev.target.nextElementSibling.textContent = st.pct + ' %';
      if (st.pct > 0 && st.statut === 'a_faire') st.statut = 'en_cours';
      if (st.pct === 100) { st.statut = 'termine'; st.fin ||= isoDay(new Date()); }
      else if (st.statut === 'termine') st.statut = 'en_cours';
    } else if (f === 'jalon') st.jalon = ev.target.checked;
    else st[f] = ev.target.value;
    st.updatedAt = nowIso();
    scheduleSave();
    if (f === 'pct' || f === 'jalon' || f === 'debut' || f === 'fin') { /* rendu léger pendant le glissement */ refreshStepHeaders(); }
  });
  steps.addEventListener('change', ev => { const f = ev.target.dataset.f; if (f === 'pct' || f === 'certificat' || f === 'jalon') { ev.target.blur?.(); render(); } });

  $('#checks').addEventListener('change', ev => {
    const id = ev.target.dataset.check; if (!id) return;
    S.verifications[id] = { fait: ev.target.checked, updatedAt: nowIso() };
    scheduleSave(); render();
  });

  // réglages
  const dlg = $('#dlg');
  const openCfg = () => { $('#cToken').value = cfg.token; $('#cOwner').value = cfg.owner; $('#cRepo').value = cfg.repo; $('#cMsg').hidden = true; dlg.showModal(); };
  $('#syncBtn').addEventListener('click', openCfg);
  $('#bannerBtn').addEventListener('click', openCfg);
  const msg = (t, k) => { const m = $('#cMsg'); m.hidden = false; m.className = 'msg ' + (k || ''); m.textContent = t; };
  $('#cSave').addEventListener('click', async () => {
    const prev = { ...cfg };
    cfg.token = $('#cToken').value.trim(); cfg.owner = $('#cOwner').value.trim() || prev.owner; cfg.repo = $('#cRepo').value.trim() || prev.repo;
    msg('Test de la connexion…');
    try {
      if (cfg.token) {
        const r = await fetch(`https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}`, { headers: headers() });
        if (!r.ok) throw httpErr(r);
        const j = await r.json();
        if (!j.permissions?.push) { msg('Le jeton peut lire le dépôt mais pas écrire. Donne-lui la permission Contents : Read and write.', 'err'); cfg = prev; return; }
      }
      saveCfg(); updateBanner(); updateRepoLink();
      msg(cfg.token ? 'Connecté. Ta progression se synchronise maintenant sur cet appareil.' : 'Enregistré (lecture seule, sans jeton).', 'ok');
      await pull();
      setTimeout(() => dlg.close(), 900);
    } catch (e) { cfg = prev; msg(explain(e) + '. Vérifie le jeton, le propriétaire et le nom du dépôt.', 'err'); }
  });
  $('#cForget').addEventListener('click', () => { cfg.token = ''; saveCfg(); $('#cToken').value = ''; updateBanner(); setSync('ro', 'Lecture seule'); msg('Jeton supprimé de cet appareil.', 'ok'); });
  $('#cExport').addEventListener('click', () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(S, null, 2)], { type: 'application/json' }));
    a.download = `progression-${isoDay(new Date())}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  // resynchronise quand on revient sur l'onglet / l'appli, et quand le réseau revient
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') pull({ quiet: true }); });
  window.addEventListener('online', () => pull());
  window.addEventListener('beforeunload', ev => { if (dirty && cfg.token && (saving || saveTimer)) { push(); } });
}

function updateRepoLink() { $('#repoLink').href = `https://github.com/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}`; }

/* ---------- démarrage ---------- */
async function init() {
  try { S = normalize(JSON.parse(localStorage.getItem(LS.cache) || 'null')); } catch { S = emptyProgress(); }
  try {
    const r = await fetch('data/parcours.json', { cache: 'no-cache' });
    P = await r.json();
  } catch { setSync('err', 'Parcours introuvable'); return; }
  document.title = 'Suivi – ' + P.titre;
  updateRepoLink(); updateBanner();
  bind(); render();
  await pull();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}
init();
})();
