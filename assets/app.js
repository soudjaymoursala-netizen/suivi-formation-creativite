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
function setSync(kind, txt) { const b = $('#syncBtn'); b.className = 'chip ' + kind; $('#syncTxt').textContent = txt; }
function persistLocal() { localStorage.setItem(LS.cache, JSON.stringify(S)); localStorage.setItem(LS.dirty, dirty ? '1' : '0'); }
function updateBanner() {
  const ro = !cfg.token;
  $('#banner').hidden = !ro;
  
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
const C = 2 * Math.PI * 84;          // circonférence de l'anneau principal
const CB = 2 * Math.PI * 21;         // circonférence des petits anneaux
const icon = (id, cls = '') => `<svg class="${cls}"><use href="#i-${id}"/></svg>`;
const hFr = h => String(Math.round(h * 10) / 10).replace('.', ',');
let filter = 'all';

function currentStep(week) {
  return P.etapes.find(e => S.etapes[e.id]?.statut === 'en_cours')
    || P.etapes.find(e => !e.optionnel && week >= e.semDebut && week <= e.semFin && pctOf(e) < 100)
    || P.etapes.find(e => !e.optionnel && pctOf(e) < 100);
}

function render() {
  if (!P) return;
  const today = new Date();
  const week = weekOf(today);
  const totalH = S.sessions.reduce((a, s) => a + (+s.duree || 0), 0);
  const tp = totalPlanned();
  const g = globalPct(), exp = week < 1 ? 0 : expectedPct(Math.min(week, P.semaines));
  const cur = currentStep(week);

  // anneau
  $('#kPct').textContent = Math.round(g) + ' %';
  $('#ringFg').style.strokeDasharray = C;
  $('#ringFg').style.strokeDashoffset = C * (1 - g / 100);
  $('#ringExp').style.strokeDasharray = `${C * exp / 100} ${C}`;
  $('#ringExp').style.opacity = exp > 0 ? 1 : 0;

  // titre du héros
  const diff = g - exp;
  let when, title, lede;
  if (week < 1) {
    const days = Math.ceil((startDate() - today) / 864e5);
    when = `Départ le ${startDate().toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })}`;
    title = days <= 1 ? 'C\'est parti demain.' : `J-${days} avant le départ.`;
    lede = cur && S.etapes[cur.id]?.statut === 'en_cours' ? `Tu as déjà pris de l'avance avec ${cur.court}. Chaque heure faite maintenant allège les semaines à venir.` : `Le planning démarre bientôt. Commence par ${cur?.court || 'la première étape'}.`;
  } else if (week > P.semaines || g >= 100) {
    when = 'Parcours'; title = g >= 100 ? 'Parcours terminé. Bravo !' : 'Dernière ligne droite.';
    lede = g >= 100 ? 'Tous tes certificats sont réunis. Pense à les ajouter à LinkedIn et à présenter ton A3.' : `Il te reste ${Math.round(100 - g)} % du parcours à boucler.`;
  } else {
    when = `Semaine ${week} sur ${P.semaines}`;
    title = diff >= 3 ? 'Tu es en avance.' : diff <= -5 ? 'Un peu de retard à rattraper.' : 'Tu es dans les temps.';
    const due = P.etapes.filter(e => !e.optionnel && week >= e.semDebut && week <= e.semFin).map(e => e.court);
    lede = `Au programme cette semaine : ${due.join(' et ') || 'rien de prévu'}.`;
    const late = P.etapes.filter(e => isLate(e, week));
    if (late.length) lede += ` À rattraper : ${late.map(e => e.court).join(', ')}.`;
    else if (diff >= 3) lede += ` Tu as ${Math.round(diff)} points d'avance sur le planning.`;
  }
  $('#heroWhen').textContent = when; $('#heroTitle').textContent = title; $('#now').textContent = lede;

  const rb = $('#resumeBtn'), link = cur && cur.liens[0];
  rb.hidden = !link;
  if (link) { rb.href = safeUrl(link.url); rb.querySelector('span').textContent = S.etapes[cur.id]?.statut === 'en_cours' ? `Reprendre ${cur.court}` : `Commencer ${cur.court}`; }

  // statistiques
  $('#kH').textContent = hFr(totalH) + ' h';
  $('#kHtxt').textContent = `sur ${tp} h prévues`;
  $('#kHBar').style.width = Math.min(100, totalH / tp * 100) + '%';
  if (week < 1) { $('#kWeek').textContent = fd(startDate()); $('#kWeekTxt').textContent = 'début du planning'; $('#kWeekBar').style.width = '0%'; }
  else { const w = Math.min(week, P.semaines); $('#kWeek').textContent = `S${w}`; $('#kWeekTxt').textContent = `sur ${P.semaines} semaines`; $('#kWeekBar').style.width = w / P.semaines * 100 + '%'; }
  const mon = new Date(today.getFullYear(), today.getMonth(), today.getDate() - ((today.getDay() + 6) % 7));
  const thisH = S.sessions.filter(s => parseDay(s.date) >= mon).reduce((a, s) => a + (+s.duree || 0), 0);
  $('#kThis').textContent = hFr(thisH) + ' h';
  $('#kThisTxt').textContent = `cette semaine, objectif ${hFr(P.heuresParSemaine)} h`;
  $('#kThisBar').style.width = Math.min(100, thisH / P.heuresParSemaine * 100) + '%';
  const mains = main(), done = mains.filter(e => pctOf(e) >= 100).length;
  $('#kDone').textContent = `${done}/${mains.length}`;
  $('#kDoneBar').style.width = done / mains.length * 100 + '%';

  renderRoad(today, week);
  renderChart(today);
  renderHist();
  renderSteps(week);
  renderChecks();
}

function renderRoad(today, week) {
  const N = P.semaines;
  // bandeau des phases
  const ph = []; for (const e of P.etapes) { if (e.optionnel) continue; const l = ph[ph.length - 1]; if (l && l.n === e.phase) l.e = e.semFin; else ph.push({ n: e.phase, s: e.semDebut, e: e.semFin }); }
  $('#phases').innerHTML = ph.map(p => `<div class="ph" style="grid-column:${p.s} / ${p.e + 1}">${esc(p.n)}</div>`).join('');
  const tpos = ((today - startDate()) / 864e5 / 7) / N * 100;
  const showToday = tpos >= 0 && tpos <= 100;
  $('#tl').innerHTML = P.etapes.map(e => {
    const p = pctOf(e), cls = [e.optionnel ? 'opt' : '', p >= 100 ? 'done' : '', isLate(e, week) ? 'late' : '', p >= 40 ? 'has' : ''].join(' ');
    return `<div class="row"><span><i>${esc(e.id)}</i>${esc(e.court)}</span><div class="trk"><div class="seg ${cls}" style="left:${(e.semDebut - 1) / N * 100}%;width:${(e.semFin - e.semDebut + 1) / N * 100}%"><div style="width:${p}%"></div><span>S${e.semDebut}–${e.semFin}</span></div>${showToday ? `<div class="today" style="left:${tpos}%" title="Aujourd'hui"></div>` : ''}</div></div>`;
  }).join('') + `<div class="ax"><span>janv.</span><span>mars</span><span>mai</span><span>août 2027</span></div>`;
}

function renderChart(today) {
  const mon0 = new Date(today.getFullYear(), today.getMonth(), today.getDate() - ((today.getDay() + 6) % 7));
  const weeks = [];
  for (let i = 7; i >= 0; i--) { const d = new Date(mon0); d.setDate(d.getDate() - i * 7); weeks.push(d); }
  const vals = weeks.map(d => { const e = new Date(d); e.setDate(e.getDate() + 7); return S.sessions.filter(s => { const x = parseDay(s.date); return x >= d && x < e; }).reduce((a, s) => a + (+s.duree || 0), 0); });
  const max = Math.max(P.heuresParSemaine * 1.5, ...vals);
  const past = vals.slice(0, 7).filter(v => v > 0);
  $('#avgTxt').textContent = past.length ? `moy. ${hFr(past.reduce((a, b) => a + b, 0) / past.length)} h` : `objectif ${hFr(P.heuresParSemaine)} h`;
  $('#chart').innerHTML = weeks.map((d, i) => `<div class="c${i === 7 ? ' cur' : vals[i] >= P.heuresParSemaine ? ' hit' : ''}" title="Semaine du ${fd(d)} : ${hFr(vals[i])} h">${vals[i] ? `<b>${hFr(vals[i])}</b>` : ''}<div style="height:${vals[i] / max * 100}%"></div><small>${i === 7 ? 'auj.' : `${d.getDate()}/${d.getMonth() + 1}`}</small></div>`).join('') +
    `<div class="tgt" style="bottom:calc(22px + ${P.heuresParSemaine / max} * (100% - 22px))" title="Objectif ${hFr(P.heuresParSemaine)} h"></div>`;
}

function renderHist() {
  const list = [...S.sessions].sort((a, b) => (b.date + b.id).localeCompare(a.date + a.id)).slice(0, 25);
  const name = id => P.etapes.find(e => e.id === id)?.court || id;
  $('#hist').innerHTML = list.length ? list.map(s => { const d = parseDay(s.date); return `<li><div class="d"><b>${d.getDate()}</b>${esc(d.toLocaleDateString('fr-FR', { month: 'short' }))}</div><div class="t">${esc(name(s.etape))}${s.note ? `<small>${esc(s.note)}</small>` : ''}</div><div class="h">${hFr(+s.duree)} h<button type="button" data-del="${esc(s.id)}" title="Supprimer" aria-label="Supprimer cette session">${icon('x')}</button></div></li>`; }).join('') : '<li class="empty">Aucune session pour l\'instant. Ajoute ta première avec le bouton +.</li>';
}

function badge(e, pct, statut) {
  return `<div class="badge"><svg class="r" viewBox="0 0 48 48"><circle cx="24" cy="24" r="21" class="b0"/><circle cx="24" cy="24" r="21" class="b1" style="stroke-dasharray:${CB};stroke-dashoffset:${CB * (1 - pct / 100)}"/></svg><em>${statut === 'termine' ? icon('check') : esc(e.id)}</em></div>`;
}

function renderSteps(week) {
  const box = $('#steps');
  const active = document.activeElement;
  if (active && box.contains(active) && (active.tagName === 'TEXTAREA' || active.type === 'text' || active.type === 'url' || active.type === 'range')) { refreshStepHeaders(); return; }
  const list = P.etapes.filter(e => filter === 'all' || (S.etapes[e.id]?.statut || 'a_faire') === filter);
  box.innerHTML = list.length ? list.map(e => {
    const st = S.etapes[e.id] || {};
    const statut = st.statut || 'a_faire', pct = pctOf(e), h = hoursFor(e.id);
    const late = isLate(e, week);
    const cert = safeUrl(st.certificat);
    const label = late ? 'En retard' : STATUTS.find(s => s[0] === statut)[1];
    const open = openSteps.has(e.id);
    return `<article class="st${e.optionnel ? ' opt' : ''}${statut === 'termine' ? ' done' : ''}${open ? ' open' : ''}" data-id="${esc(e.id)}">
      <div class="hd" data-toggle role="button" tabindex="0" aria-expanded="${open}">
        ${badge(e, pct, statut)}
        <div><h3>${esc(e.titre)}</h3><div class="sub"><span>${esc(e.phase || '')} · S${e.semDebut}–${e.semFin}</span><span>${hFr(h)} / ${e.heures} h</span>${e.optionnel ? '<span>facultatif</span>' : ''}</div></div>
        <span class="pill ${late ? 'late' : statut}" data-pill>${label} · ${pct} %</span>
        ${icon('chev', 'chev')}
      </div>
      <div class="bd"><div><div class="bd-in">
        <p class="course"><b>${esc(e.cours)}</b></p>
        <div class="links">${e.liens.map((l, i) => `<a class="lnk${i ? ' alt' : ''}" href="${esc(safeUrl(l.url))}" target="_blank" rel="noopener">${esc(l.label)}${icon('ext')}</a>`).join('')}${cert ? `<a class="lnk cert" href="${esc(cert)}" target="_blank" rel="noopener">${icon('award')}Mon certificat</a>` : ''}</div>
        <div class="facts">
          <div><small>Quand</small>${fd(dateOfWeek(e.semDebut))} → ${fd(new Date(dateOfWeek(e.semFin).getTime() + 6 * 864e5))}</div>
          <div><small>Rythme</small>${e.heures} h · ${esc(e.rythme)}</div>
          <div><small>Preuve</small>${esc(e.preuve)}</div>
        </div>
        ${e.note ? `<p class="note">${esc(e.note)}</p>` : ''}
        <label class="mil${st.jalon ? ' ok' : ''}"><input type="checkbox" data-f="jalon" ${st.jalon ? 'checked' : ''}><span><b>Jalon</b> · ${esc(e.jalon)}</span></label>
        <div class="fields">
          <div><label>Statut</label><div class="seg-status">${STATUTS.map(([v, l]) => `<button type="button" data-statut="${v}" data-v="${v}" class="${statut === v ? 'on' : ''}">${l}</button>`).join('')}</div></div>
          <div><label>Avancement du cours</label><div class="range"><input type="range" min="0" max="100" step="5" value="${pct}" data-f="pct" aria-label="Avancement en pourcentage"><output>${pct} %</output></div></div>
          <div><label for="d${esc(e.id)}">Commencé le</label><input id="d${esc(e.id)}" type="date" data-f="debut" value="${esc(st.debut || '')}"></div>
          <div><label for="f${esc(e.id)}">Terminé le</label><input id="f${esc(e.id)}" type="date" data-f="fin" value="${esc(st.fin || '')}"></div>
          <div class="full"><label for="c${esc(e.id)}">Lien du certificat ou du badge</label><input id="c${esc(e.id)}" type="url" data-f="certificat" value="${esc(st.certificat || '')}" placeholder="https://…"></div>
          <div class="full"><label for="n${esc(e.id)}">Notes</label><textarea id="n${esc(e.id)}" data-f="notes" maxlength="4000" placeholder="Techniques retenues, idées à tester au travail, difficultés…">${esc(st.notes || '')}</textarea></div>
        </div>
      </div></div></div>
    </article>`;
  }).join('') : '<div class="card empty">Aucune étape dans ce filtre.</div>';
}

function refreshStepHeaders() {
  const week = weekOf(new Date());
  for (const el of document.querySelectorAll('.st')) {
    const e = P.etapes.find(x => x.id === el.dataset.id); if (!e) continue;
    const pct = pctOf(e), st = S.etapes[e.id] || {}, statut = st.statut || 'a_faire', late = isLate(e, week);
    el.querySelector('.b1').style.strokeDashoffset = CB * (1 - pct / 100);
    const pill = el.querySelector('[data-pill]');
    pill.className = 'pill ' + (late ? 'late' : statut);
    pill.textContent = `${late ? 'En retard' : STATUTS.find(s => s[0] === statut)[1]} · ${pct} %`;
    el.classList.toggle('done', statut === 'termine');
    el.querySelector('.badge em').innerHTML = statut === 'termine' ? icon('check') : esc(e.id);
    for (const b of el.querySelectorAll('[data-statut]')) b.classList.toggle('on', b.dataset.statut === statut);
  }
}

function renderChecks() {
  const n = P.verifications.filter(v => S.verifications[v.id]?.fait).length;
  $('#chkTxt').textContent = `${n}/${P.verifications.length}`;
  $('#checks').innerHTML = P.verifications.map(v => { const ok = !!S.verifications[v.id]?.fait; return `<li><label><input type="checkbox" data-check="${esc(v.id)}" ${ok ? 'checked' : ''}><span class="${ok ? 'ok' : ''}">${esc(v.texte)}</span></label></li>`; }).join('');
}

/* ---------- interactions ---------- */
function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('on'), 2400); }

const THEMES = [['auto', 'automatique', 'auto'], ['light', 'clair', 'sun'], ['dark', 'sombre', 'moon']];
function applyTheme(t) {
  if (t === 'auto') { delete document.documentElement.dataset.theme; localStorage.removeItem('sf.theme'); }
  else { document.documentElement.dataset.theme = t; localStorage.setItem('sf.theme', t); }
  const th = THEMES.find(x => x[0] === t);
  $('#themeBtn').innerHTML = icon(th[2]);
  $('#themeBtn').title = 'Thème : ' + th[1];
  const dark = t === 'dark' || (t === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelector('meta[name=theme-color]').content = dark ? '#0c0d12' : '#3346ff';
}

function openSession(stepId) {
  const d = $('#dlgSession');
  $('#sDate').value = isoDay(new Date());
  const cur = stepId || currentStep(weekOf(new Date()))?.id;
  if (cur) $('#sEtape').value = cur;
  syncPct();
  $('#sPctOn').checked = false; $('#sPctWrap').hidden = true;
  d.showModal();
}
function syncPct() { const p = pctOf(P.etapes.find(e => e.id === $('#sEtape').value) || {}); $('#sPct').value = p; $('#sPctOut').textContent = p + ' %'; }

function bind() {
  applyTheme(localStorage.getItem('sf.theme') || 'auto');
  $('#themeBtn').addEventListener('click', () => {
    const t = localStorage.getItem('sf.theme') || 'auto';
    const next = THEMES[(THEMES.findIndex(x => x[0] === t) + 1) % 3][0];
    applyTheme(next); toast('Thème ' + THEMES.find(x => x[0] === next)[1]);
  });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme(localStorage.getItem('sf.theme') || 'auto'));

  // session
  $('#sEtape').innerHTML = P.etapes.map(e => `<option value="${esc(e.id)}">${esc(e.id)}. ${esc(e.court)} · ${esc(e.titre)}</option>`).join('');
  for (const b of ['#fab', '#addBtn', '#addBtn2']) $(b).addEventListener('click', () => openSession());
  $('#sEtape').addEventListener('change', syncPct);
  $('#presets').addEventListener('click', ev => { const b = ev.target.closest('[data-h]'); if (!b) return; $('#sDuree').value = b.dataset.h; for (const x of $('#presets').children) x.classList.toggle('on', x === b); });
  $('#sDuree').addEventListener('input', () => { for (const x of $('#presets').children) x.classList.toggle('on', +x.dataset.h === +$('#sDuree').value); });
  $('#sPctOn').addEventListener('change', () => { $('#sPctWrap').hidden = !$('#sPctOn').checked; });
  $('#sPct').addEventListener('input', () => { $('#sPctOut').textContent = $('#sPct').value + ' %'; });
  $('#fSession').addEventListener('submit', ev => {
    if (ev.submitter && ev.submitter.value === 'cancel') return;
    ev.preventDefault();
    const duree = parseFloat(String($('#sDuree').value).replace(',', '.'));
    if (!(duree > 0)) return toast('Indique une durée');
    const id = $('#sEtape').value, date = $('#sDate').value || isoDay(new Date());
    S.sessions.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), date, etape: id, duree, note: $('#sNote').value.trim().slice(0, 200) });
    const st = step(id);
    if (st.statut === 'a_faire') { st.statut = 'en_cours'; st.debut ||= date; }
    let msg = `${hFr(duree)} h ajoutée${duree >= 2 ? 's' : ''}`;
    if ($('#sPctOn').checked) {
      st.pct = +$('#sPct').value;
      if (st.pct >= 100) { st.statut = 'termine'; st.fin ||= date; msg = 'Étape terminée, bravo !'; }
      else if (st.statut === 'termine') st.statut = 'en_cours';
    }
    st.updatedAt = nowIso();
    $('#sNote').value = '';
    $('#dlgSession').close();
    scheduleSave(); render(); toast(msg);
  });

  $('#hist').addEventListener('click', ev => {
    const id = ev.target.closest('[data-del]')?.dataset.del; if (!id) return;
    const s = S.sessions.find(x => x.id === id);
    S.sessions = S.sessions.filter(x => x.id !== id);
    S.supprimees.push(id);
    scheduleSave(); render(); toast(`Session supprimée (${hFr(+s.duree)} h)`);
  });

  $('#filters').addEventListener('click', ev => {
    const b = ev.target.closest('[data-f]'); if (!b) return;
    filter = b.dataset.f;
    for (const x of $('#filters').children) x.classList.toggle('on', x === b);
    renderSteps(weekOf(new Date()));
  });

  const steps = $('#steps');
  const toggle = el => {
    const art = el.closest('.st'), id = art.dataset.id;
    const open = art.classList.toggle('open');
    open ? openSteps.add(id) : openSteps.delete(id);
    el.setAttribute('aria-expanded', open);
    localStorage.setItem(LS.open, JSON.stringify([...openSteps]));
  };
  steps.addEventListener('click', ev => {
    const hd = ev.target.closest('[data-toggle]'); if (hd) return toggle(hd);
    const b = ev.target.closest('[data-statut]'); if (!b) return;
    const id = b.closest('.st').dataset.id, st = step(id), v = b.dataset.statut;
    if (st.statut === v) return;
    st.statut = v;
    if (v === 'termine') { st.pct = 100; st.fin ||= isoDay(new Date()); }
    if (v === 'en_cours') { st.debut ||= isoDay(new Date()); if (st.pct >= 100) st.pct = 90; }
    if (v === 'a_faire') st.pct = 0;
    st.updatedAt = nowIso();
    scheduleSave(); render();
    if (v === 'termine') toast('Étape terminée, bravo !');
  });
  steps.addEventListener('keydown', ev => { const hd = ev.target.closest('[data-toggle]'); if (hd && ev.target === hd && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); toggle(hd); } });
  steps.addEventListener('input', ev => {
    const f = ev.target.dataset.f; if (!f) return;
    const art = ev.target.closest('.st'), id = art.dataset.id, st = step(id);
    if (f === 'pct') {
      st.pct = +ev.target.value; ev.target.nextElementSibling.textContent = st.pct + ' %';
      if (st.pct > 0 && st.statut === 'a_faire') { st.statut = 'en_cours'; st.debut ||= isoDay(new Date()); }
      if (st.pct === 100) { st.statut = 'termine'; st.fin ||= isoDay(new Date()); }
      else if (st.statut === 'termine') st.statut = 'en_cours';
      if (st.pct === 0 && st.statut === 'en_cours' && !hoursFor(id)) st.statut = 'a_faire';
    } else if (f === 'jalon') { st.jalon = ev.target.checked; ev.target.closest('.mil').classList.toggle('ok', st.jalon); if (st.jalon) toast('Jalon atteint'); }
    else st[f] = ev.target.value;
    st.updatedAt = nowIso();
    scheduleSave();
    if (f === 'pct') refreshStepHeaders();
  });
  steps.addEventListener('change', ev => { const f = ev.target.dataset.f; if (f === 'pct' || f === 'certificat') { ev.target.blur?.(); render(); } });

  $('#checks').addEventListener('change', ev => {
    const id = ev.target.dataset.check; if (!id) return;
    S.verifications[id] = { fait: ev.target.checked, updatedAt: nowIso() };
    scheduleSave(); render();
  });

  // réglages
  const dlg = $('#dlg');
  const openCfg = () => { $('#cToken').value = cfg.token; $('#cOwner').value = cfg.owner; $('#cRepo').value = cfg.repo; $('#cMsg').hidden = true; dlg.showModal(); };
  for (const b of ['#syncBtn', '#cfgBtn', '#bannerBtn']) $(b).addEventListener('click', openCfg);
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
      msg(cfg.token ? 'Connecté. Ta progression se synchronise sur cet appareil.' : 'Enregistré en lecture seule.', 'ok');
      await pull();
      setTimeout(() => dlg.close(), 900);
    } catch (e) { cfg = prev; msg(explain(e) + '. Vérifie le jeton et le nom du dépôt.', 'err'); }
  });
  $('#cForget').addEventListener('click', () => { cfg.token = ''; saveCfg(); $('#cToken').value = ''; updateBanner(); setSync('ro', 'Lecture seule'); msg('Jeton supprimé de cet appareil.', 'ok'); });
  $('#cExport').addEventListener('click', () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(S, null, 2)], { type: 'application/json' }));
    a.download = `declic-progression-${isoDay(new Date())}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  // fermer une feuille en touchant le fond
  for (const d of document.querySelectorAll('dialog')) d.addEventListener('click', ev => { if (ev.target === d) d.close(); });

  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') pull({ quiet: true }); });
  window.addEventListener('online', () => pull());
}

function updateRepoLink() { $('#repoLink').href = `https://github.com/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}`; }

/* ---------- démarrage ---------- */
async function init() {
  try { S = normalize(JSON.parse(localStorage.getItem(LS.cache) || 'null')); } catch { S = emptyProgress(); }
  try {
    const r = await fetch('data/parcours.json', { cache: 'no-cache' });
    P = await r.json();
  } catch { setSync('err', 'Parcours introuvable'); return; }
  updateRepoLink(); updateBanner();
  bind(); render();
  await pull();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}
init();
})();
