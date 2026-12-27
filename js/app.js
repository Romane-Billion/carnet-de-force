import { EX, ALL, EXTRA, byId, TYPES, SANS_CARDIO, CARDIO, PAUSE_EXO, DUO_REPOS, ALT, FICHES } from "./data.js";
import { SCHEMAS, LEGENDES } from "./schemas.js";
import { initRepas, refreshRepas, REPAS_KEYS } from "./repas.js";

/* ---------- Stockage sur le téléphone ---------- */
const K = {seances: "carnet-seances-v2", encours: "carnet-encours-v2", tractions: "carnet-tractions-v2", marche: "carnet-marche-v1", perso: "carnet-perso-v1"};
const store = {
  get(k, d){ try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v){ try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
  del(k){ try { localStorage.removeItem(k); } catch {} }
};
const sortS = a => a.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : (x.createdAt || 0) - (y.createdAt || 0)));
let sessions = sortS(store.get(K.seances, []));
let tractions = store.get(K.tractions, []).sort((a, b) => a.date < b.date ? -1 : 1);
let cur = null; // séance en cours
// Vitesse de marche inclinée (pente maximale) : c'est Romane qui décide quand monter de 0,1 km/h.
let marche = store.get(K.marche, null) || [{date: "2026-11-09", v: 3.5}];
const vitesse = () => marche[marche.length - 1];
const PALIER_JOURS = 14;

const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const fmt = n => (Math.round(n * 10) / 10).toString().replace(".", ",");
const today = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const dateFr = (s, o = {weekday:"short", day:"numeric", month:"short"}) => new Date(s + "T12:00:00").toLocaleDateString("fr-FR", o);
const mmss = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
function monday(s){ const d = new Date(s + "T12:00:00"); d.setDate(d.getDate() - (d.getDay() + 6) % 7); return d.toISOString().slice(0, 10); }
function toast(msg){ const t = $("toast"); t.textContent = msg; t.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(() => t.hidden = true, 4200); }
const unitOf = ex => ex.mode === "assist" ? "kg d'assistance" : ex.mode === "charge" ? (ex.unite || "kg") : "";
const loadTxt = (ex, c) => ex.mode === "assist" ? `-${fmt(c)} kg` : ex.mode === "charge" ? `${fmt(c)} ${ex.unite || "kg"}` : "poids du corps";

/* ---------- Exercices ajoutés par Romane (« Autre ») ---------- */
let perso = store.get(K.perso, {}); // id -> définition
const persoDef = (id, nom, mode) => ({id, nom, sets: 3, min: 1, max: 60, mode, step: 0, repos: 90, unite: "kg", perso: true, tip: "Exercice que tu as ajouté toi-même."});
for (const d of Object.values(perso)) byId[d.id] = d;
const slug = t => t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
function ajoutables(exclure){ // exercices qu'on peut ajouter : ceux des autres séances, les extras et ceux déjà ajoutés à la main
  const vus = new Set(exclure.map(keyOf)), out = [];
  for (const e of [...EXTRA, ...ALL, ...Object.values(perso)]) if (!e.bloc && !vus.has(keyOf(e))){ vus.add(keyOf(e)); out.push(e); }
  return out;
}

/* ---------- Progression automatique ---------- */
const bw = ex => ex.mode === "reps" || ex.mode === "time"; // poids du corps
const altOf = ex => ALT[ex.fiche] || null;
const eff = (ex, st) => st?.alt && altOf(ex) ? {...ex, ...altOf(ex), id: ex.id} : ex; // exercice réellement fait (remplacement si machine prise)
const nextType = t => TYPES[(TYPES.indexOf(t) + 1) % TYPES.length] || "A";
const cardioOf = t => !SANS_CARDIO.includes(t);
const partnerOf = ex => ex.duo && EX[cur.type].includes(ex) ? EX[cur.type].find(x => x.duo === ex.duo && x.id !== ex.id && !(cur.skip || []).includes(x.id)) || null : null; // même machine, en alternance
const keyOf = ex => (ex.lie && ex.lie !== "presse") ? ex.lie : ex.id; // presse B garde sa propre progression (12 reps)
function lastOf(key){
  for (let i = sessions.length - 1; i >= 0; i--){
    for (const [id, e] of Object.entries(sessions[i].ex || {})){
      if (byId[id] && keyOf(byId[id]) === key && !e.alt && (e.sets || []).some(v => v)) return e;
    }
  }
  return null;
}
const listeCur = () => [...EX[cur.type], ...(cur.add || []).map(id => byId[id]).filter(Boolean)]; // programme + exercices ajoutés aujourd'hui
const actifs = () => listeCur().filter(x => !(cur.skip || []).includes(x.id));
const palier = (ex, c) => ex.mode === "assist" && c != null ? Math.max(0, Math.round(Math.round(c / ex.step) * ex.step * 10) / 10) : c;
const clone = L => L.map(d => ({c: d.c, r: d.r}));
const detOf = e => { const n = (e.sets || []).length; return Array.isArray(e.det) && e.det.length === n ? clone(e.det) : Array.from({length: n}, () => ({c: e.charge ?? null, r: e.reps ?? null})); };
const mieux = (ex, a, b) => ex.mode === "assist" ? (a ?? 0) <= (b ?? 0) : (a ?? 0) >= (b ?? 0); // a au moins aussi bien que b
const ajuste = (L, n) => { const out = clone(L.slice(0, n)); while (out.length < n) out.push({...(out[out.length - 1] || {c: null, r: 10})}); return out; };
// Plan série par série : on repart de ce que tu as fait la dernière fois (chaque série avec son poids).
// Une série plus légère qu'prévu (fatigue) ne fait pas baisser ton repère : on garde le prévu.
// Tu progresses quand toutes les séries sont cochées ✓ au moins au niveau prévu.
function plan(ex){
  const e = lastOf(keyOf(ex));
  const mk = (det, msg) => ({charge: det[0]?.c ?? null, reps: det[0]?.r ?? ex.min, det, msg});
  if (ex.perso) return mk(e ? detOf(e) : ajuste([], 3), ""); // pas de progression automatique : on reprend la dernière fois
  if (!e){
    let start = ex.start;
    if (ex.lie === "presse"){ const p = plan(byId.presse); start = p.charge != null ? Math.max(0, p.charge - 10) : null; }
    if (ex.lie && ex.lie !== "presse") start = byId[ex.lie].start;
    return mk(ajuste([{c: bw(ex) ? null : start, r: ex.min}], ex.sets), start == null && !bw(ex) ? "Première fois : choisis ta charge avec « Modifier »." : "");
  }
  const L = detOf(e), P = Array.isArray(e.plan) ? e.plan : null;
  const tout = e.sets.length >= ex.sets && e.sets.every(v => v === 1);
  const auNiveau = P ? L.every((d, k) => !P[k] || (mieux(ex, d.c, P[k].c) && (d.r ?? 0) >= (P[k].r ?? 0))) : L.every(d => (d.r ?? 0) >= ex.min);
  let det = L.map((d, k) => !P?.[k] ? d : {c: d.c == null || P[k].c == null ? (d.c ?? P[k].c) : mieux(ex, d.c, P[k].c) ? d.c : P[k].c, r: Math.max(d.r ?? 0, P[k].r ?? 0)});
  det = ajuste(det, ex.sets).map(d => ({c: palier(ex, d.c), r: Math.max(ex.min, Math.min(d.r ?? ex.min, ex.max))}));
  let msg = "";
  if (tout && auNiveau){
    if (det.some(d => d.r < ex.max)){ det.forEach(d => d.r = Math.min(d.r + 1, ex.max)); msg = `Progrès : ${Math.max(...det.map(d => d.r))}${ex.mode === "time" ? " s" : " reps"} cette fois.`; }
    else if (ex.mode === "assist"){ const c0 = det[0].c ?? 0; det.forEach(d => { d.c = palier(ex, Math.max(0, (d.c ?? 0) - ex.step)); d.r = ex.min; }); msg = det[0].c === 0 ? "Progrès : sans assistance !" : `Progrès : ${fmt(c0 - det[0].c)} kg d'assistance en moins.`; }
    else if (ex.mode === "charge" && det.every(d => d.c != null)){ det.forEach(d => { d.c += ex.step; d.r = ex.min; }); msg = `Progrès : +${fmt(ex.step)} kg${det.length > 1 ? " sur chaque série" : ""}.`; }
    else msg = "Tu es au maximum prévu, garde ce niveau.";
  } else msg = "Même objectif que la dernière fois.";
  return mk(det, msg);
}
const stDe = p => ({charge: p.charge, reps: p.reps, sets: Array(p.det.length).fill(0), det: clone(p.det), plan: clone(p.det)});
const uni = st => { st.det = st.sets.map(() => ({c: st.charge, r: st.reps})); };
const fixSt = st => { if (!Array.isArray(st.det) || st.det.length !== st.sets.length) st.det = st.sets.map((_, k) => st.det?.[k] || {c: st.charge, r: st.reps}); };
const uniforme = L => L.every(d => d.c === L[0].c && d.r === L[0].r);

/* ---------- Séance en cours ---------- */
function newSession(type){
  const ex = {};
  for (const e of EX[type]) ex[e.id] = stDe(plan(e));
  return {type, date: today(), cardio: null, ex, add: [], skip: [], startedAt: Date.now()};
}
function loadCurrent(){
  const c = store.get(K.encours, null);
  if (c && c.type && Date.now() - (c.startedAt || 0) < 14 * 3600e3){
    c.ex ||= {};
    c.add = (c.add || []).filter(id => byId[id]); c.skip ||= [];
    for (const e of [...(EX[c.type] || []), ...c.add.map(id => byId[id])]) if (!c.ex[e.id]) c.ex[e.id] = stDe(plan(e));
    for (const st of Object.values(c.ex)) fixSt(st);
    return c;
  }
  const last = sessions[sessions.length - 1];
  return newSession(last ? nextType(last.type) : "A");
}
const saveCurrent = () => store.set(K.encours, cur);
const started = () => cur.cardio || Object.values(cur.ex).some(e => e.sets.some(v => v));

function postes(type){ return new Set(EX[type].filter(e => !e.optionnel).map(e => e.bloc || e.duo || e.id)).size; }
function duree(type){
  const list = EX[type].filter(e => !e.optionnel && !e.bloc);
  let s = (cardioOf(type) ? CARDIO.min * 60 : 0) + (EX[type].some(e => e.bloc) ? 600 : 0);
  const postes = new Set();
  for (const e of list){
    postes.add(e.duo || e.id);
    if (e.duo){ const pair = list.filter(x => x.duo === e.duo); if (pair[0] !== e) continue; const n = pair.reduce((t, x) => t + x.sets, 0); s += n * 45 + (n - 1) * DUO_REPOS + 60; }
    else s += e.sets * 45 + (e.sets - 1) * e.repos + 60;
  }
  s += (postes.size - 1) * PAUSE_EXO;
  const m = Math.round(s / 60 / 5) * 5;
  return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}` : `${m} min`;
}

function renderSeance(){
  const list = listeCur();
  $("jour").innerHTML = `
    <div class="eyebrow">${dateFr(cur.date, {weekday:"long", day:"numeric", month:"long"})}</div>
    <h1>Séance ${cur.type}${cardioOf(cur.type) ? "" : " · midi"}</h1>
    <p class="big">${postes(cur.type)} postes · environ ${duree(cur.type)}</p>
    <p class="muted small" style="margin:0">Un poste = une machine (ou le bloc handstand). Sur certaines machines tu alternes deux exercices.</p>
    <p class="muted small">Touche le rond d'une série quand tu l'as finie : un grand compte à rebours de pause s'affiche en bas de l'écran et sonne à la fin. Touche le rond une deuxième fois s'il te manque des reps.</p>
    ${cardioOf(cur.type) ? "" : `<p class="muted small" style="margin:0">Séance calme, sans cardio : pauses tranquilles pour ne pas transpirer.</p>`}
    <div class="choices types" id="types">${TYPES.map(t => `<button type="button" class="choice" data-type="${t}" aria-pressed="${t === cur.type}">${t}${cardioOf(t) ? "" : " · midi"}</button>`).join("")}</div>
    <p class="small muted" id="typeConfirm" hidden style="margin:0">Tu as déjà commencé : touche encore pour changer.</p>`;
  $("cardio").hidden = !cardioOf(cur.type);
  const n0 = cardioOf(cur.type) ? 2 : 1;
  const c = cur.cardio;
  $("cardio").innerHTML = `<div class="ex-head"><h3>1. Cardio · ${CARDIO.min} min</h3>${c ? `<span class="okmark">✓ Fait</span>` : ""}</div>
    <div class="banner"><b>Marche inclinée : pente maximale, ${fmt(vitesse().v)} km/h,</b> sans te tenir aux barres.
      ${(() => { const d = new Date(vitesse().date + "T12:00:00"); d.setDate(d.getDate() + PALIER_JOURS); const pret = today() >= d.toISOString().slice(0, 10);
        return pret ? `<div style="margin-top:8px"><button type="button" class="primary" id="marchePlus">Je me sens prête : +0,1 km/h</button></div><span class="small">Seulement si ${fmt(vitesse().v)} km/h te paraît facile maintenant.</span>`
          : `<span class="small muted">Prochain palier (+0,1 km/h) proposé à partir du ${dateFr(d.toISOString().slice(0, 10), {day:"numeric", month:"long"})}, quand tu te sentiras prête.</span>`; })()}</div>
    <p class="muted small" style="margin:0">Pour démarrer. Touche ce que tu as fait.</p>
    <div class="choices">${CARDIO.choix.map(x => `<button type="button" class="choice" data-cardio="${esc(x)}" aria-pressed="${c === x}">${esc(x)}</button>`).join("")}</div>`;
  $("exList").innerHTML = list.map((ex, i) => {
    const st = cur.ex[ex.id], p = plan(ex), a = altOf(ex), fx = eff(ex, st), ajoute = (cur.add || []).includes(ex.id);
    if ((cur.skip || []).includes(ex.id)) return `<div class="card ex skipped"><div class="ex-head"><h3>${i + n0}. ${esc(ex.nom)}</h3><span class="tag soft">Pas fait aujourd'hui</span></div>
      <div class="row"><button type="button" class="ghost" data-skip="${ex.id}">Remettre</button></div></div>`;
    const fiche = FICHES.find(f => f.id === ex.fiche) || null;
    fixSt(st);
    const d0 = st.det[0] || {c: st.charge, r: st.reps}, uni1 = uniforme(st.det), uR = ex.mode === "time" ? " s" : " reps";
    const load = bw(fx) ? (fx.unite ? ` · ${fx.unite}` : "") : d0.c == null ? " · charge à choisir" : ` · ${loadTxt(fx, d0.c)}`;
    const unitCol = fx.mode === "assist" ? "kg d'assistance" : fx.unite || "kg";
    const labS = d => bw(fx) ? `${d.r}${ex.mode === "time" ? " s" : ""}` : `${d.c == null ? "?" : (fx.mode === "assist" && d.c ? "-" : "") + fmt(d.c)} × ${d.r}`;
    const ed = setEdit && setEdit.startsWith(ex.id + ":") ? +setEdit.split(":")[1] : -1, de = st.det[ed];
    const doneAll = st.sets.every(v => v);
    const prev = list[i - 1];
    const head = ex.bloc && prev?.bloc !== ex.bloc ? `<h2 class="bloc-title">${esc(ex.bloc)}</h2><p class="muted small" style="margin:0">Juste après le cardio, poignets échauffés. Pauses d'une minute.</p>`
      : !ex.bloc && prev?.bloc ? `<h2 class="bloc-title">Musculation</h2>` : "";
    const duo = partnerOf(ex), duoPrem = duo && list.indexOf(duo) > i;
    return `${head}${duoPrem ? `<p class="duo-title">🔁 Même machine : alterne 1 série de chaque</p>` : ""}<div class="card ex ${doneAll ? "done" : ""}${duo ? " duo" : ""}" id="ex-${ex.id}">
      <div class="ex-head"><h3>${i + n0}. ${esc(ex.nom)}</h3>${ex.nouveau ? `<span class="tag">Nouveau</span>` : ""}${ex.optionnel ? `<span class="tag soft">Optionnel</span>` : ""}${ajoute ? `<span class="tag soft">Ajouté</span>` : ""}</div>
      ${st.alt ? `<div class="banner alt"><b>Machine prise, à la place : ${esc(a.nom)}</b><br>${esc(a.comment)}${a.charge != null ? `<br><span class="small">Charge conseillée pour commencer : ${loadTxt(fx, a.charge)}, à ajuster.</span>` : ""}</div>` : ""}
      <div class="target num">${uni1 ? `${st.sets.length} × ${d0.r}${uR}${load}` : `${st.sets.length} séries${bw(fx) ? "" : ` · ${unitCol}`}`}</div>
      ${!st.alt && p.msg && p.msg.startsWith("Progrès") ? `<div class="tip up">${esc(p.msg)}</div>` : ""}
      ${st.alt ? "" : `<p class="muted small" style="margin:0">${esc(ex.tip)}</p>`}
      <div class="sets">${st.sets.map((v, k) => `<div class="setcol"><button type="button" class="set s${v}" data-set="${ex.id}:${k}" aria-label="Série ${k + 1} ${v === 1 ? "faite" : v === 2 ? "pas toutes les reps" : "à faire"}">${v === 1 ? "✓" : v === 2 ? "≈" : k + 1}</button><button type="button" class="setlab${k === ed ? " on" : ""}" data-setedit="${ex.id}:${k}">${labS(st.det[k])}</button></div>`).join("")}<div class="setcol"><button type="button" class="set add" data-setadd="${ex.id}" aria-label="Ajouter une série">+</button></div></div>
      ${de ? `<div class="setedit"><b>Série ${ed + 1}</b>
        ${bw(fx) ? "" : `<label class="f">${fx.mode === "assist" ? "Assistance (kg)" : `Poids (${fx.unite || "kg"})`}<input type="number" inputmode="decimal" step="0.5" min="0" max="400" data-sc="${ex.id}:${ed}" value="${de.c ?? ""}"></label>`}
        <label class="f">${ex.mode === "time" ? "Secondes" : "Reps"}<input type="number" inputmode="numeric" min="0" max="99" data-sr="${ex.id}:${ed}" value="${de.r ?? ""}"></label>
        <div class="row"><button type="button" class="ghost danger" data-setdel="${ex.id}:${ed}">Supprimer la série</button><button type="button" class="primary" data-setok>OK</button></div></div>` : ""}
      <div class="restinfo"><span>${duo ? `⏱ Pause : <b>${mmss(DUO_REPOS)}</b>, puis une série de ${esc(duo.nom.replace(/,.*$/, "").toLowerCase())}` : `⏱ Pause : <b>${mmss(ex.repos)}</b> entre les séries, <b>${mmss(ex.bloc ? ex.repos : PAUSE_EXO)}</b> avant l'exercice suivant`}</span><button type="button" class="ghost" data-pause="${ex.id}">Lancer la pause</button></div>
      <div class="row">
        ${fiche && !st.alt ? `<button type="button" class="ghost" data-fiche="${fiche.id}">Comment faire ?</button>` : ""}
        ${a ? `<button type="button" class="ghost" data-alt="${ex.id}">${st.alt ? "Revenir à l'exercice normal" : "Machine prise ?"}</button>` : ""}
        <button type="button" class="ghost" data-edit="${ex.id}">Modifier</button>
        ${ajoute ? `<button type="button" class="ghost" data-retirer="${ex.id}">Retirer</button>` : `<button type="button" class="ghost" data-skip="${ex.id}">Pas fait aujourd'hui</button>`}
      </div>
      <div class="edit" id="edit-${ex.id}" hidden>
        ${!bw(fx) ? `<label class="f">${fx.mode === "assist" ? "Assistance (kg)" : `Charge (${fx.unite || "kg"})`}, toutes les séries<input type="number" inputmode="decimal" step="0.5" min="0" max="400" data-charge="${ex.id}" value="${uni1 ? d0.c ?? "" : ""}"></label>` : ""}
        <label class="f">Reps, toutes les séries<input type="number" inputmode="numeric" min="1" max="60" data-reps="${ex.id}" value="${uni1 ? d0.r : ""}"></label>
        <p class="muted small" style="grid-column:1/-1;margin:0">Pour une seule série, touche son poids sous le rond.</p>
      </div>
    </div>`;
  }).join("") + ajoutHTML("cur", list);
}

/* ---------- Ajouter un exercice (séance du jour ou séance déjà terminée) ---------- */
let setEdit = null; // "idExo:indexSérie" de la série en cours de correction
let ajout = null; // {cible: "cur" | id de séance, id: null | "autre" | id d'exercice}
function ajoutHTML(cible, deja){
  if (!ajout || ajout.cible !== cible) return `<button type="button" class="ghost add-btn" data-ajout="${esc(cible)}">+ Ajouter un exercice</button>`;
  if (!ajout.id) return `<div class="card add-box"><div class="ex-head"><h3>Quel exercice ?</h3><button type="button" class="ghost" data-ajout-fermer>Annuler</button></div>
    <div class="choices">${ajoutables(deja).map(e => `<button type="button" class="choice" data-ajout-ex="${e.id}">${esc(e.nom.replace(/,.*$/, ""))}</button>`).join("")}<button type="button" class="choice" data-ajout-ex="autre">Autre…</button></div></div>`;
  const ex = byId[ajout.id], p = ex ? plan(ex) : {charge: null, reps: 10};
  const unite = ex ? (ex.mode === "assist" ? "Assistance (kg)" : `Charge (${ex.unite || "kg"})`) : "Charge (kg, vide si poids du corps)";
  return `<div class="card add-box"><div class="ex-head"><h3>${ex ? esc(ex.nom) : "Autre exercice"}</h3><button type="button" class="ghost" data-ajout-fermer>Annuler</button></div>
    <div class="edit">
      ${ex ? "" : `<label class="f" style="grid-column:1/-1">Nom<input type="text" id="ajNom" maxlength="50" placeholder="ex. Rowing assis"></label>`}
      ${ex && bw(ex) ? "" : `<label class="f">${unite}<input type="number" inputmode="decimal" step="0.5" min="0" max="400" id="ajCharge" value="${p.charge ?? ""}"></label>`}
      <label class="f">Séries<input type="number" inputmode="numeric" min="1" max="10" id="ajSeries" value="${ex ? ex.sets : 3}"></label>
      <label class="f">${ex?.mode === "time" ? "Secondes" : "Reps"} par série<input type="number" inputmode="numeric" min="1" max="60" id="ajReps" value="${p.reps}"></label>
    </div>
    <p class="muted small" style="margin:0">${cible === "cur" ? "Il s'ajoute à la séance avec ses ronds à cocher." : "Il s'ajoute à cette séance, toutes les séries comptées comme faites."}</p>
    <button type="button" class="primary" data-ajout-ok>Ajouter</button></div>`;
}
function validerAjout(){
  let ex = ajout.id === "autre" ? null : byId[ajout.id];
  const num = id => { const el = $(id); if (!el) return null; const v = parseFloat(String(el.value).replace(",", ".")); return isFinite(v) ? v : null; };
  const charge = num("ajCharge"), series = Math.max(1, Math.min(10, Math.round(num("ajSeries") || 3))), reps = Math.max(1, Math.round(num("ajReps") || 10));
  if (!ex){
    const nom = ($("ajNom").value || "").trim(); if (!nom){ toast("Donne un nom à l'exercice."); return; }
    const id = "p_" + (slug(nom) || Date.now().toString(36));
    ex = byId[id] && byId[id].perso ? byId[id] : persoDef(id, nom, charge == null ? "reps" : "charge");
    if (charge != null) ex.mode = "charge";
    perso[id] = ex; byId[id] = ex; store.set(K.perso, perso);
  }
  if (ajout.cible === "cur"){
    if (listeCur().some(x => x.id === ex.id)){ toast("Cet exercice est déjà dans ta séance."); return; }
    cur.add = [...(cur.add || []), ex.id];
    cur.ex[ex.id] = {charge: bw(ex) ? null : charge, reps, sets: Array(series).fill(0)}; uni(cur.ex[ex.id]); cur.ex[ex.id].plan = clone(cur.ex[ex.id].det);
    saveCurrent(); ajout = null; renderSeance();
    $("ex-" + ex.id)?.scrollIntoView({behavior: "smooth", block: "center"});
  } else {
    const s = sessions.find(x => x.id === ajout.cible); if (!s) return;
    s.ex = {...s.ex, [ex.id]: {charge: bw(ex) ? null : charge, reps, sets: Array(series).fill(1), ajoute: true}};
    store.set(K.seances, sessions); ajout = null; renderAll(); toast(`${ex.nom.replace(/,.*$/, "")} ajouté à la séance.`);
  }
}

document.addEventListener("click", e => {
  const t = e.target.closest("button"); if (!t) return;
  if (t.dataset.type){
    if (t.dataset.type === cur.type) return;
    if (started() && t.dataset.armed !== "1"){ t.dataset.armed = "1"; $("typeConfirm").hidden = false; return; }
    cur = newSession(t.dataset.type); saveCurrent(); renderSeance(); return;
  }
  if (t.id === "marchePlus"){ marche.push({date: today(), v: Math.round((vitesse().v + .1) * 10) / 10}); store.set(K.marche, marche); renderSeance(); renderProgres(); toast(`Nouvelle vitesse : ${fmt(vitesse().v)} km/h. Bravo !`); return; }
  if (t.dataset.cardio){ cur.cardio = cur.cardio === t.dataset.cardio ? null : t.dataset.cardio; saveCurrent(); renderSeance(); keepAwake(); return; }
  if (t.dataset.set){
    const [id, k] = t.dataset.set.split(":"); const st = cur.ex[id]; const ex = byId[id];
    st.sets[k] = (st.sets[k] + 1) % 3; saveCurrent();
    if (st.sets[k] === 1){
      keepAwake();
      const list = actifs(), idx = list.findIndex(x => x.id === id), duo = partnerOf(ex);
      const fait = x => cur.ex[x.id].sets.filter(v => v).length, reste = x => cur.ex[x.id].sets.some(v => !v);
      if (duo && reste(duo)){ // alternance sur la même machine
        const suiv = !reste(ex) || fait(duo) <= fait(ex) ? duo : ex;
        startRest(DUO_REPOS, `Pause, ensuite : ${suiv.nom.replace(/,.*$/, "")}, série ${fait(suiv) + 1}`);
      } else if (st.sets.every(v => v)){
        const next = list.slice(idx + 1).find(x => !cur.ex[x.id].sets.every(v => v));
        if (next) startRest(next.bloc && next.bloc === ex.bloc ? ex.repos : PAUSE_EXO, `Pause, ensuite : ${next.nom}`);
        else stopRest();
      } else startRest(ex.repos, `Repos, ensuite série ${st.sets.findIndex(v => !v) + 1}`);
    }
    renderSeance(); return;
  }
  if (t.dataset.pause){ const ex = byId[t.dataset.pause]; const st = cur.ex[ex.id]; const duo = partnerOf(ex); startRest(duo && cur.ex[duo.id].sets.some(v => !v) ? DUO_REPOS : st.sets.every(v => v) ? PAUSE_EXO : ex.repos, "Pause"); return; }
  if (t.dataset.alt){
    const ex = byId[t.dataset.alt], st = cur.ex[ex.id], a = altOf(ex);
    if (!st.alt){ st.normal = {charge: st.charge, reps: st.reps, det: clone(st.det)}; st.alt = true; st.charge = a.charge ?? null; st.reps = a.reps ?? st.reps; uni(st); }
    else { st.alt = false; const n = st.normal || plan(ex); st.charge = n.charge; st.reps = n.reps; if (n.det) st.det = ajuste(n.det, st.sets.length); else uni(st); delete st.normal; }
    if (!st.alt) delete st.alt;
    saveCurrent(); renderSeance(); return;
  }
  if (t.dataset.edit){ const el = $("edit-" + t.dataset.edit); el.hidden = !el.hidden; return; }
  if (t.dataset.setedit){ setEdit = setEdit === t.dataset.setedit ? null : t.dataset.setedit; renderSeance(); document.querySelector(`[data-sc="${setEdit}"], [data-sr="${setEdit}"]`)?.focus(); return; }
  if (t.dataset.setok !== undefined){ setEdit = null; renderSeance(); return; }
  if (t.dataset.setadd){ const st = cur.ex[t.dataset.setadd]; fixSt(st); st.sets.push(0); st.det.push({...st.det[st.det.length - 1]}); setEdit = null; saveCurrent(); renderSeance(); return; }
  if (t.dataset.setdel){ const [id, k] = t.dataset.setdel.split(":"); const st = cur.ex[id];
    if (st.sets.length <= 1){ toast("Il reste une seule série : utilise plutôt « Pas fait aujourd'hui »."); return; }
    st.sets.splice(+k, 1); st.det.splice(+k, 1); st.charge = st.det[0].c; st.reps = st.det[0].r; setEdit = null; saveCurrent(); renderSeance(); return; }
  if (t.dataset.skip){ const id = t.dataset.skip; cur.skip ||= [];
    if (cur.skip.includes(id)) cur.skip = cur.skip.filter(x => x !== id);
    else { cur.skip.push(id); cur.ex[id].sets = cur.ex[id].sets.map(() => 0); }
    saveCurrent(); renderSeance(); return; }
  if (t.dataset.retirer){ const id = t.dataset.retirer; cur.add = (cur.add || []).filter(x => x !== id); delete cur.ex[id]; saveCurrent(); renderSeance(); return; }
  if (t.dataset.ajout){ ajout = {cible: t.dataset.ajout, id: null}; t.dataset.ajout === "cur" ? renderSeance() : renderHist(); return; }
  if (t.dataset.ajoutEx){ ajout.id = t.dataset.ajoutEx; ajout.cible === "cur" ? renderSeance() : renderHist(); return; }
  if (t.dataset.ajoutFermer !== undefined){ const c = ajout?.cible; ajout = null; c === "cur" ? renderSeance() : renderHist(); return; }
  if (t.dataset.ajoutOk !== undefined){ validerAjout(); return; }
  if (t.dataset.fiche){ openFiche(t.dataset.fiche); return; }
  if (t.dataset.close !== undefined){ $("sheet").close(); return; }
});
document.addEventListener("change", e => {
  const i = e.target;
  if (i.dataset.sc || i.dataset.sr){ const [id, k] = (i.dataset.sc || i.dataset.sr).split(":"); const st = cur.ex[id]; const v = parseFloat(String(i.value).replace(",", "."));
    if (i.dataset.sc) st.det[k].c = isFinite(v) ? v : null; else if (v >= 0) st.det[k].r = Math.round(v);
    st.charge = st.det[0].c; st.reps = st.det[0].r; saveCurrent(); renderSeance(); return; }
  if (i.dataset.charge){ const v = parseFloat(String(i.value).replace(",", ".")); cur.ex[i.dataset.charge].charge = isFinite(v) ? v : null; uni(cur.ex[i.dataset.charge]); saveCurrent(); renderSeance(); $("edit-" + i.dataset.charge).hidden = false; }
  if (i.dataset.reps){ const v = parseInt(i.value, 10); if (v > 0){ cur.ex[i.dataset.reps].reps = v; uni(cur.ex[i.dataset.reps]); saveCurrent(); renderSeance(); $("edit-" + i.dataset.reps).hidden = false; } }
});
$("sheet").addEventListener("click", e => { if (e.target === $("sheet")) $("sheet").close(); });

$("finish").addEventListener("click", () => {
  const ex = {};
  for (const [id, st] of Object.entries(cur.ex)) if (st.sets.some(v => v)){
    fixSt(st); const e = byId[id] ? eff(byId[id], st) : {mode: "charge"};
    const faites = st.det.filter((_, k) => st.sets[k]); // meilleure série = repère de progression (Progrès, fin de séance)
    const best = faites.reduce((b, d) => !b ? d : bw(e) ? (d.r > b.r ? d : b) : d.c == null ? b : b.c == null || (e.mode === "assist" ? d.c < b.c : d.c > b.c || (d.c === b.c && d.r > b.r)) ? d : b, null) || st.det[0];
    ex[id] = {charge: best.c, reps: best.r, sets: st.sets, det: clone(st.det), plan: st.plan ? clone(st.plan) : undefined, ...(st.alt ? {alt: true} : {})};
  }
  if (!Object.keys(ex).length && !cur.cardio){ toast("Coche au moins une série ou ton cardio avant de terminer."); return; }
  const doc = {id: "s" + Date.now().toString(36), date: cur.date, type: cur.type, cardio: cur.cardio, vitesse: cur.cardio === CARDIO.choix[0] ? vitesse().v : undefined, ex, createdAt: Date.now()};
  sessions = sortS([...sessions, doc]);
  if (!store.set(K.seances, sessions)){ sessions = sessions.filter(s => s !== doc); toast("Le téléphone n'a pas pu enregistrer. Exporte une sauvegarde et réessaie."); return; }
  stopRest();
  const prochaine = newSession(nextType(cur.type));
  const ups = listeCur().filter(e => ex[e.id]).map(e => ({e, p: plan(e)})).filter(x => x.p.msg.startsWith("Progrès"));
  const fini = cur;
  ajout = null; setEdit = null; cur = prochaine; saveCurrent(); renderAll(); window.scrollTo({top: 0});
  celebrer(fini, doc, ups);
});

/* ---------- Fin de séance : confettis et « ta progression » ---------- */
function historique(key){ // toutes les fois où l'exercice a été fait (séries cochées), dans l'ordre
  const out = [];
  for (const s of sessions) for (const [id, e] of Object.entries(s.ex || {})) if (byId[id] && keyOf(byId[id]) === key && !e.alt && (e.sets || []).some(v => v)) out.push({s, e, ex: byId[id]});
  return out;
}
function ecart(ex, a, b){ // de a vers b, en clair
  if (!a) return "";
  if (ex.mode === "assist"){ const d = (a.charge ?? 0) - (b.charge ?? 0); if (d > 0) return `${fmt(d)} kg d'assistance en moins`; if (d < 0) return `${fmt(-d)} kg d'assistance en plus`; }
  else if (ex.mode === "charge"){ const d = (b.charge ?? 0) - (a.charge ?? 0); if (d) return `${d > 0 ? "+" : ""}${fmt(d)} kg`; }
  const dr = (b.reps ?? 0) - (a.reps ?? 0); if (dr) return `${dr > 0 ? "+" : ""}${dr}${ex.mode === "time" ? " s" : " rep" + (Math.abs(dr) > 1 ? "s" : "")}`;
  return "pareil";
}
function celebrer(fini, doc, ups){
  const mins = Math.round((doc.createdAt - (fini.startedAt || doc.createdAt)) / 60000);
  const wk = monday(today()), semaine = sessions.filter(s => monday(s.date) === wk).length;
  const lignes = EX[fini.type].filter(e => doc.ex[e.id] && !doc.ex[e.id].alt).map(e => {
    const h = historique(keyOf(e)), moi = h.findIndex(x => x.s === doc), now = doc.ex[e.id];
    const avant = moi > 0 ? h[moi - 1].e : null, debut = h[0] && h[0].s !== doc ? h[0].e : null;
    const ok = now.sets.filter(v => v === 1).length;
    const val = bw(e) ? `${now.reps}${e.mode === "time" ? " s" : " reps"}` : now.charge == null ? `charge non notée × ${now.reps}` : `${loadTxt(e, now.charge)} × ${now.reps}`;
    const v1 = avant ? ecart(e, avant, now) : "première fois", v2 = debut && debut !== avant ? ecart(e, debut, now) : "";
    const pos = s => /^\+|moins/.test(s);
    return `<li><b>${esc(e.nom.replace(/,.*$/, ""))}</b> · ${val} · ${ok}/${e.sets} séries
      <div class="small">vs dernière fois : <span class="${pos(v1) ? "pos" : ""}">${v1}</span>${v2 ? ` · depuis le début : <span class="${pos(v2) ? "pos" : ""}">${v2}</span>` : ""}</div></li>`;
  }).join("");
  const t0 = tractions[0], t1 = tractions[tractions.length - 1];
  $("celebBody").innerHTML = `<div class="celeb-top"><div class="big-emoji" aria-hidden="true">🎉</div><h2>Séance ${fini.type} terminée !</h2>
      <p class="muted" style="margin:0">${mins > 5 && mins < 300 ? `${mins} min · ` : ""}${fini.cardio ? "cardio fait · " : ""}bravo Romane</p></div>
    <div class="stats"><div class="stat"><span class="eyebrow">Cette semaine</span><b class="num">${semaine} / 3</b></div>
      <div class="stat"><span class="eyebrow">Au total</span><b class="num">${sessions.length}</b><span class="muted small">séance${sessions.length > 1 ? "s" : ""}</span></div>
      <div class="stat"><span class="eyebrow">Tractions strictes</span><b class="num">${t1 ? t1.n : "1-2"}</b><span class="muted small">${t0 && t1 && t1.n > t0.n ? `+${t1.n - t0.n} depuis le début` : "au dernier test"}</span></div></div>
    <h3>Ta progression</h3><ul class="prog">${lignes || "<li>Cardio fait.</li>"}</ul>
    ${ups.length ? `<div class="tip up"><b>La prochaine fois :</b> ${ups.map(u => `${esc(u.e.nom.replace(/,.*$/, ""))} (${u.p.msg.replace("Progrès : ", "").replace(/\.$/, "")})`).join(", ")}.</div>` : ""}
    <button type="button" class="primary big-btn" data-closeceleb>Fermer</button>`;
  const d = $("celeb"); d.showModal ? d.showModal() : d.setAttribute("open", "");
  confettis();
}
document.addEventListener("click", e => { if (e.target.closest("[data-closeceleb]")) $("celeb").close(); });
function confettis(){
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const cv = document.createElement("canvas"); cv.className = "confetti"; ($("celeb").open ? $("celeb") : document.body).append(cv);
  const W = cv.width = innerWidth * devicePixelRatio, H = cv.height = innerHeight * devicePixelRatio, ctx = cv.getContext("2d");
  const cols = ["#F2B705", "#1F5BD6", "#1E8A4C", "#C2352B", "#E5A23C", "#6E9BFF"];
  const ps = Array.from({length: 160}, () => ({x: W / 2 + (Math.random() - .5) * W * .3, y: H * .35, vx: (Math.random() - .5) * 18 * devicePixelRatio, vy: (-Math.random() * 18 - 6) * devicePixelRatio,
    s: (6 + Math.random() * 6) * devicePixelRatio, r: Math.random() * 6, vr: (Math.random() - .5) * .4, c: cols[Math.floor(Math.random() * cols.length)]}));
  const t0 = performance.now();
  (function frame(t){
    ctx.clearRect(0, 0, W, H);
    for (const p of ps){ p.vy += .5 * devicePixelRatio; p.vx *= .99; p.x += p.vx; p.y += p.vy; p.r += p.vr;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.c; ctx.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2); ctx.restore(); }
    if (t - t0 < 3500) requestAnimationFrame(frame); else cv.remove();
  })(t0);
}

/* ---------- Minuteur de pause ---------- */
let restT = null, audio = null, restEnd = 0, restDur = 0, wake = null;
// Son de fin de pause : un fichier audio fabriqué ici (3 bips), joué par un élément <audio>.
// Session audio « ambient » : les bips se mélangent à la musique ou aux podcasts au lieu de les couper (Romane, 19/11).
// Contrepartie : en mode silencieux, l'iPhone ne sonne pas (il reste le flash vert, le « Go ! » et le minuteur iPhone).
function wav(freqs, amp = 1){
  const sr = 22050, parts = freqs.map(([f, d, gap]) => ({f, n: Math.round(sr * d), g: Math.round(sr * gap)}));
  const n = parts.reduce((s, p) => s + p.n + p.g, 0), buf = new DataView(new ArrayBuffer(44 + n * 2));
  const w = (o, s) => [...s].forEach((c, i) => buf.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF"); buf.setUint32(4, 36 + n * 2, true); w(8, "WAVEfmt "); buf.setUint32(16, 16, true); buf.setUint16(20, 1, true); buf.setUint16(22, 1, true);
  buf.setUint32(24, sr, true); buf.setUint32(28, sr * 2, true); buf.setUint16(32, 2, true); buf.setUint16(34, 16, true); w(36, "data"); buf.setUint32(40, n * 2, true);
  let o = 44;
  for (const p of parts){ for (let i = 0; i < p.n; i++){ const env = Math.min(1, i / 200, (p.n - i) / 400); buf.setInt16(o, Math.sin(2 * Math.PI * p.f * i / sr) * 32000 * amp * env, true); o += 2; } o += p.g * 2; }
  return URL.createObjectURL(new Blob([buf], {type: "audio/wav"}));
}
// « TUUUT » : 3 longs bips forts (son saturé exprès pour porter), rejoués jusqu'à ce qu'elle touche l'écran (max ~30 s).
// Volume réglable (Romane : le son fort lui faisait mal aux oreilles). Sur iPhone le volume d'un <audio> ne se règle pas
// par le code : on fabrique donc le son directement plus ou moins fort. Par défaut : doux.
const VOLUMES = {coupe: 0, doux: .12, moyen: .3, fort: .65}, VOL_NOMS = {coupe: "Coupée", doux: "Douce", moyen: "Moyenne", fort: "Forte"};
const SON_FIN = new Audio(), SON_TIC = new Audio();
let volume = "doux"; try { volume = JSON.parse(localStorage.getItem("carnet-reglages-v1") || "{}").volume || "doux"; } catch {}
function setVolume(v){
  volume = VOLUMES[v] != null ? v : "doux"; const a = VOLUMES[volume] || .001;
  SON_FIN.src = wav([[740, .35, .2], [740, .35, .2], [988, .6, .5]], a); SON_TIC.src = wav([[660, .07, 0]], a * .7);
}
setVolume(volume);
let audioOk = false;
function unlockAudio(){
  try { if (navigator.audioSession) navigator.audioSession.type = "ambient"; } catch {}
  if (audioOk) return;
  for (const s of [SON_FIN, SON_TIC]){ s.muted = true; s.play().then(() => { s.pause(); s.currentTime = 0; s.muted = false; audioOk = true; }).catch(() => { s.muted = false; }); }
}
function play(s){ try { s.currentTime = 0; s.play().catch(() => {}); } catch {} }
let alarmT = null;
function stopAlarm(){ clearInterval(alarmT); alarmT = null; try { SON_FIN.pause(); } catch {} }
function beep(){ stopAlarm(); if (volume === "coupe") return; play(SON_FIN); let n = 1; alarmT = setInterval(() => { if (++n > 4) return stopAlarm(); play(SON_FIN); }, 3000); }
document.addEventListener("pointerdown", () => { if (alarmT) stopAlarm(); }, true);
async function keepAwake(){ try { if (!wake && navigator.wakeLock) { wake = await navigator.wakeLock.request("screen"); wake.addEventListener("release", () => wake = null); } } catch {} }
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && started()) keepAwake(); });
function startRest(sec, label, relance){
  unlockAudio(); clearInterval(restT);
  if (!relance && reglages.auto && reglages.racc) lancerRaccourci(sec);
  restDur = sec; restEnd = Date.now() + sec * 1000;
  const box = $("rest"); box.hidden = false; box.classList.remove("over");
  $("restLabel").textContent = label;
  const tick = () => {
    const left = Math.max(0, Math.round((restEnd - Date.now()) / 1000));
    $("restTime").textContent = mmss(left);
    box.querySelector(".bar i").style.width = (left / restDur * 100) + "%";
    if (left > 0 && left <= 3 && left !== tick.last && volume !== "coupe") play(SON_TIC);
    tick.last = left;
    if (left === 0){ clearInterval(restT); box.classList.add("over"); $("restTime").textContent = "Go !"; $("restLabel").textContent = "C'est reparti"; beep(); navigator.vibrate?.([250, 120, 250]);
      document.body.classList.add("flash"); setTimeout(() => document.body.classList.remove("flash"), 1600);
      setTimeout(() => { if (box.classList.contains("over") && !alarmT) box.hidden = true; }, 8000); }
  };
  tick(); restT = setInterval(tick, 250);
}
function stopRest(){ clearInterval(restT); stopAlarm(); $("rest").hidden = true; }
$("restPlus").addEventListener("click", () => { restEnd = Math.max(restEnd, Date.now()) + 30000; restDur += 30; $("rest").classList.remove("over"); clearInterval(restT); const l = $("restLabel").textContent; startRest(Math.round((restEnd - Date.now()) / 1000), l, true); });
$("restIphone").addEventListener("click", () => { const left = Math.max(1, Math.round((restEnd - Date.now()) / 1000)); reglages.racc ? lancerRaccourci(left) : guideRaccourci(); });
$("guideRacc").addEventListener("click", () => guideRaccourci());
$("restStop").addEventListener("click", stopRest);
function renderVol(){ $("volRow").innerHTML = Object.keys(VOLUMES).map(v => `<button type="button" class="choice" data-vol="${v}" aria-pressed="${v === volume}">${VOL_NOMS[v]}</button>`).join(""); }
renderVol();
$("volRow").addEventListener("click", e => { const b = e.target.closest("[data-vol]"); if (!b) return; e.stopPropagation(); unlockAudio(); stopAlarm(); setVolume(b.dataset.vol); reglages.volume = volume; store.set(KR, reglages); renderVol(); if (volume !== "coupe") setTimeout(() => play(SON_FIN), 80); else toast("Sonnerie coupée : il reste le flash vert et le grand « Go ! »."); });
$("testSon").addEventListener("click", e => { e.stopPropagation(); unlockAudio(); stopAlarm(); if (volume === "coupe") return toast("La sonnerie est coupée : choisis Douce, Moyenne ou Forte."); setTimeout(() => play(SON_FIN), 50); toast("C'est ce son qui sonnera à la fin de chaque pause. Trop fort ou pas assez ? Change le niveau juste en dessous."); });

/* ---------- Minuteur natif de l'iPhone (via un Raccourci) ---------- */
// Le raccourci « Pause carnet » reçoit une durée en secondes et lance le minuteur de l'app Horloge,
// qui sonne même si elle change d'appli ou verrouille l'écran.
const RACC = "Pause carnet", KR = "carnet-reglages-v1";
const reglages = Object.assign({racc: false, auto: false}, store.get(KR, {}));
function lancerRaccourci(sec){ location.href = `shortcuts://run-shortcut?name=${encodeURIComponent(RACC)}&input=text&text=${Math.round(sec)}`; }
function guideRaccourci(){
  $("sheetBody").innerHTML = `<button class="ghost close" type="button" data-close>Fermer</button><h2>Minuteur de l'iPhone</h2>
    <p style="margin:0">Le minuteur de l'appli sonne tant que l'appli est ouverte. Si tu veux pouvoir changer d'appli ou verrouiller l'écran, l'appli peut aussi lancer le <b>vrai minuteur de l'iPhone</b> (app Horloge). Il faut créer une fois un petit raccourci, 2 minutes.</p>
    <h3>Créer le raccourci (une seule fois)</h3>
    <ol>
      <li>Ouvre l'app <b>Raccourcis</b>, onglet <b>Raccourcis</b> en bas, puis <b>+</b> en haut à droite.</li>
      <li>Touche le nom en haut (« Nouveau raccourci »), choisis <b>Renommer</b> et écris exactement : <b>${RACC}</b></li>
      <li>En bas, dans <b>Rechercher des actions</b>, tape <b>minuteur</b>. Choisis <b>Démarrer le minuteur</b> : c'est celle de l'app <b>Horloge</b>, icône <b>orange</b>. (Pas une action avec une icône noire ni une durée « de 5 min à 14 j » : ce n'est pas la bonne.)</li>
      <li>L'action affiche « Démarrer le minuteur pour <b>30 minutes</b> ». Touche le <b>30</b> (en bleu). Au-dessus du clavier, touche <b>Entrée du raccourci</b>.</li>
      <li>Touche ensuite <b>minutes</b> et choisis <b>secondes</b>. L'action doit lire : « Démarrer le minuteur pour <b>Entrée du raccourci secondes</b> ».</li>
      <li>Touche <b>OK</b> en haut à droite. C'est fini.</li>
    </ol>
    <div class="banner">Si à l'étape 4 « Entrée du raccourci » n'apparaît pas, envoie-moi une capture dans le chat, on le fera ensemble.</div>
    <h3>Tester</h3>
    <p style="margin:0">Touche le bouton : l'iPhone ouvre Raccourcis une seconde et lance un minuteur de 10 s. Pour revenir, touche <b>◀</b> tout en haut à gauche de l'écran.</p>
    <button type="button" class="primary" id="raccTest">Tester avec 10 secondes</button>
    <label class="row"><input type="checkbox" id="raccOk" ${reglages.racc ? "checked" : ""}> Ça marche, j'ai le raccourci</label>
    <label class="row"><input type="checkbox" id="raccAuto" ${reglages.auto ? "checked" : ""}> Le lancer automatiquement à chaque pause</label>
    <p class="muted small" style="margin:0">Sans l'automatique : pendant une pause, touche <b>📱 iPhone</b> sur le minuteur quand tu veux poser le téléphone. Avec l'automatique, l'iPhone passe par Raccourcis à chaque série cochée (il faut revenir avec ◀ à chaque fois).</p>`;
  const d = $("sheet"); if (!d.open) d.showModal ? d.showModal() : d.setAttribute("open", "");
  $("raccTest").onclick = () => lancerRaccourci(10);
  $("raccOk").onchange = e => { reglages.racc = e.target.checked; if (!reglages.racc){ reglages.auto = false; $("raccAuto").checked = false; } store.set(KR, reglages); };
  $("raccAuto").onchange = e => { reglages.auto = e.target.checked; if (reglages.auto){ reglages.racc = true; $("raccOk").checked = true; } store.set(KR, reglages); };
}

/* ---------- Fiches ---------- */
function schemaPair(id){
  const s = SCHEMAS[id]; if (!s) return "";
  const lg = LEGENDES[id] || ["", ""];
  return `<div class="pair">${s.map((x, i) => `<figure><div class="svgbox">${x}</div><figcaption>${lg[i]}</figcaption></figure>`).join("")}</div>`;
}
function ficheHTML(f, full){
  const sch = (f.schemas || []).slice(0, full ? 9 : 1).map(schemaPair).join("");
  return `${sch}
    <p style="margin:0">${esc(f.quoi)}</p>
    <p style="margin:0"><b>Ce qui travaille :</b> ${esc(f.travaille)}</p>
    ${full ? `${f.reglage ? `<div class="banner"><b>Réglage et mise en place :</b> ${esc(f.reglage)}</div>` : ""}
    <h3>Le mouvement</h3><ol>${f.etapes.map(x => `<li>${esc(x)}</li>`).join("")}</ol>
    ${f.tempo ? `<p style="margin:0"><b>Tempo :</b> ${esc(f.tempo)}</p>` : ""}
    ${f.erreurs?.length ? `<div class="banner warn"><b>Erreurs à éviter</b><ul>${f.erreurs.map(x => `<li>${esc(x)}</li>`).join("")}</ul></div>` : ""}
    ${f.plus ? `<p class="muted" style="margin:0"><b>Pour progresser :</b> ${esc(f.plus)}</p>` : ""}` : ""}`;
}
function openFiche(id){
  const f = FICHES.find(x => x.id === id); if (!f) return;
  $("sheetBody").innerHTML = `<button class="ghost close" type="button" data-close>Fermer</button><h2>${esc(f.titre)}</h2>${ficheHTML(f, true)}`;
  const d = $("sheet"); d.showModal ? d.showModal() : d.setAttribute("open", "");
}
function renderFiches(){
  const card = f => `<div class="card stack"><div class="ex-head"><h2>${esc(f.titre)}</h2>${f.nouveau ? `<span class="tag">Nouveau</span>` : ""}${f.essai ? `<span class="tag soft">Pas dans tes séances</span>` : ""}</div>${ficheHTML(f, false)}<button type="button" class="primary" data-fiche="${f.id}">Voir la fiche complète</button></div>`;
  const inA = id => EX.A.some(e => e.fiche === id), inB = id => EX.B.some(e => e.fiche === id), inC = id => EX.C.some(e => e.fiche === id);
  const grp = (t, list) => list.length ? `<h2 class="sec">${t}</h2>${list.map(card).join("")}` : "";
  const hs = FICHES.filter(f => f.id.startsWith("hs_"));
  const A = FICHES.filter(f => !f.id.startsWith("hs_") && inA(f.id)), B = FICHES.filter(f => !f.id.startsWith("hs_") && !inA(f.id) && inB(f.id)), Cm = FICHES.filter(f => !f.id.startsWith("hs_") && !inA(f.id) && !inB(f.id) && inC(f.id));
  $("lib").innerHTML = `<p class="muted small" style="margin:0">Chaque fiche montre les positions en dessin, le réglage de la machine, le mouvement pas à pas, le tempo et les erreurs à éviter.</p>
    ${grp("Handstand (les deux séances)", hs)}${grp("Séance A", A)}${grp("Séance B", B)}${grp("Séance C · midi", Cm)}${grp("À réessayer un jour", FICHES.filter(f => f.essai))}`;
}

/* ---------- Progrès ---------- */
function renderProgres(){
  // Séances
  const n = sessions.length, wk = monday(today());
  const thisWeek = sessions.filter(s => monday(s.date) === wk).length;
  const weeks = []; for (let i = 7; i >= 0; i--){ const d = new Date(wk + "T12:00:00"); d.setDate(d.getDate() - 7 * i); const k = d.toISOString().slice(0, 10); weeks.push({k, n: sessions.filter(s => monday(s.date) === k).length}); }
  const first = sessions[0];
  $("pSeances").innerHTML = `<h2>Séances</h2>
    <div class="stats"><div class="stat"><span class="eyebrow">Cette semaine</span><b class="num">${thisWeek} / 3</b></div>
      <div class="stat"><span class="eyebrow">Au total</span><b class="num">${n}</b></div>
      <div class="stat"><span class="eyebrow">Depuis</span><b>${first ? dateFr(first.date, {day:"numeric", month:"short"}) : "–"}</b></div></div>
    <div class="weeks">${weeks.map(w => `<div class="wk"><div class="wbar"><i style="height:${Math.min(w.n, 3) / 3 * 100}%" class="${w.n >= 2 ? "ok" : ""}"></i></div><span>${dateFr(w.k, {day:"numeric", month:"numeric"})}</span><b class="num">${w.n}</b></div>`).join("")}</div>
    <p class="muted small" style="margin:0">Séances par semaine, sur les 8 dernières semaines. En vert : objectif de 2 atteint.</p>`;

  // Tractions strictes
  const best = tractions.length ? Math.max(...tractions.map(t => t.n)) : null;
  const lastT = tractions[tractions.length - 1];
  $("pTractions").innerHTML = `<h2>Tractions strictes</h2>
    <p class="muted small" style="margin:0">Sans assistance, bras tendus jusqu'au menton au-dessus de la barre. Teste-toi de temps en temps (une fois toutes les 2 à 4 semaines), en début de séance A, et note ici combien tu en as fait.</p>
    <div class="stats"><div class="stat"><span class="eyebrow">Au départ</span><b class="num">1 à 2</b><span class="muted small">nov. 2026</span></div>
      <div class="stat"><span class="eyebrow">Dernier test</span><b class="num">${lastT ? lastT.n : "–"}</b><span class="muted small">${lastT ? dateFr(lastT.date, {day:"numeric", month:"short"}) : "pas encore"}</span></div>
      <div class="stat"><span class="eyebrow">Record</span><b class="num">${best ?? "–"}</b></div></div>
    <div class="row"><label class="f" style="flex:1">Combien aujourd'hui ?<input type="number" inputmode="numeric" min="0" max="50" id="tNb"></label><button type="button" class="primary" id="tAdd">Noter</button></div>
    ${tractions.length > 1 ? chart(tractions.map(t => ({d: t.date, v: t.n})), v => String(v), "tractions strictes") : ""}
    ${tractions.length ? `<ul class="small">${[...tractions].reverse().slice(0, 6).map(t => `<li>${dateFr(t.date)} : <b>${t.n}</b> traction${t.n > 1 ? "s" : ""}</li>`).join("")}</ul>` : ""}`;

  // Marche inclinée
  $("pMarche").innerHTML = `<h2>Marche inclinée</h2>
    <div class="stats"><div class="stat"><span class="eyebrow">Au départ</span><b class="num">${fmt(marche[0].v)} km/h</b><span class="muted small">${dateFr(marche[0].date, {day:"numeric", month:"short"})}</span></div>
      <div class="stat"><span class="eyebrow">Aujourd'hui</span><b class="num">${fmt(vitesse().v)} km/h</b><span class="muted small">depuis le ${dateFr(vitesse().date, {day:"numeric", month:"short"})}</span></div>
      <div class="stat"><span class="eyebrow">Gagné</span><b class="num">+${fmt(vitesse().v - marche[0].v)} km/h</b></div></div>
    <p class="muted small" style="margin:0">Toujours à la pente maximale, sans te tenir aux barres.</p>
    ${marche.length > 1 ? `<ul class="small">${[...marche].reverse().map(m => `<li>${dateFr(m.date)} : <b>${fmt(m.v)} km/h</b></li>`).join("")}</ul>` : ""}`;

  // Charges
  const keys = [...new Map([...ALL, ...EXTRA, ...Object.values(perso)].map(e => [keyOf(e), e])).values()];
  const rows = keys.map(ex => {
    const pts = []; for (const s of sessions) for (const [id, e] of Object.entries(s.ex || {})) if (byId[id] && keyOf(byId[id]) === keyOf(ex) && !e.alt && (e.sets || []).some(v => v)) pts.push({d: s.date, c: e.charge, r: e.reps});
    return {ex, pts};
  }).filter(x => x.pts.length);
  if (!rows.length){ $("pCharges").innerHTML = `<h2>Charges</h2><p class="muted" style="margin:0">Termine ta première séance : tu verras ici, pour chaque exercice, la charge du départ, celle d'aujourd'hui et ce que tu as gagné.</p>`; return; }
  const sel = $("pCharges").dataset.sel || rows[0].ex.id;
  $("pCharges").innerHTML = `<h2>Charges</h2><p class="muted small" style="margin:0">Touche un exercice pour voir sa courbe.</p>
    <div class="clist">${rows.map(({ex, pts}) => {
      const a = pts[0], b = pts[pts.length - 1];
      let gain = "";
      if (ex.mode === "assist"){ const g = (a.c ?? 0) - (b.c ?? 0); gain = g > 0 ? `${fmt(g)} kg d'assistance en moins` : "pas encore de changement"; }
      else if (ex.mode === "charge"){ const g = (b.c ?? 0) - (a.c ?? 0); gain = g > 0 ? `+${fmt(g)} kg` : g < 0 ? `${fmt(g)} kg` : "pas encore de changement"; }
      else { const g = b.r - a.r; gain = g > 0 ? `+${g} rep${g > 1 ? "s" : ""}` : "pas encore de changement"; }
      const val = p => bw(ex) ? `${p.r}${ex.mode === "time" ? " s" : " reps"}` : `${loadTxt(ex, p.c ?? 0)} × ${p.r}`;
      return `<button type="button" class="crow" data-sel="${ex.id}" aria-pressed="${ex.id === sel}"><b>${esc(ex.nom.replace(/,.*$/, ""))}</b><span class="num">${val(a)} → ${val(b)}</span><span class="gain ${/^\+|moins/.test(gain) ? "pos" : ""}">${gain}</span></button>`;
    }).join("")}</div><div id="cchart"></div>`;
  const r = rows.find(x => x.ex.id === sel) || rows[0], ex = r.ex;
  const v = p => ex.mode === "assist" ? -(p.c ?? 0) : ex.mode === "charge" ? (p.c ?? 0) : p.r;
  $("cchart").innerHTML = r.pts.length > 1 ? chart(r.pts.map(p => ({d: p.d, v: v(p)})), x => ex.mode === "assist" ? (x === 0 ? "0" : "-" + fmt(-x)) : fmt(x), ex.mode === "assist" ? "kg d'assistance, plus c'est proche de 0, plus tu es forte" : ex.mode === "charge" ? (ex.unite || "kg") : "reps") : `<p class="muted small" style="margin:0">La courbe apparaît à partir de 2 séances.</p>`;
}
document.addEventListener("click", e => {
  const b = e.target.closest("[data-sel]"); if (b){ $("pCharges").dataset.sel = b.dataset.sel; renderProgres(); }
  if (e.target.id === "tAdd"){
    const n = parseInt($("tNb").value, 10); if (!(n >= 0)){ toast("Indique le nombre de tractions."); return; }
    tractions = tractions.filter(t => t.date !== today()); tractions.push({date: today(), n}); tractions.sort((a, b) => a.date < b.date ? -1 : 1);
    store.set(K.tractions, tractions); renderProgres(); toast(`Noté : ${n} traction${n > 1 ? "s" : ""} stricte${n > 1 ? "s" : ""} aujourd'hui.`);
  }
});
function chart(pts, lab, unitY){
  const W = 640, H = 220, L = 44, R = 16, T = 14, B = 30;
  let lo = Math.min(...pts.map(p => p.v)), hi = Math.max(...pts.map(p => p.v));
  if (lo === hi){ lo -= 2; hi += 2; }
  const stepRaw = (hi - lo) / 4, mag = Math.pow(10, Math.floor(Math.log10(stepRaw)));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= stepRaw) || 10 * mag;
  lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
  const x = i => pts.length === 1 ? (L + W - R) / 2 : L + i * (W - L - R) / (pts.length - 1);
  const y = v => T + (hi - v) / (hi - lo) * (H - T - B);
  let g = ""; for (let v = lo; v <= hi + 1e-9; v += step) g += `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${lab(v)}</text>`;
  const path = pts.map((p, i) => `${i ? "L" : "M"}${x(i)},${y(p.v)}`).join(" ");
  const every = Math.max(1, Math.ceil(pts.length / 6));
  const xl = pts.map((p, i) => (i % every === 0 || i === pts.length - 1) ? `<text x="${x(i)}" y="${H - 8}" text-anchor="middle">${dateFr(p.d, {day:"numeric", month:"short"})}</text>` : "").join("");
  const dots = pts.map((p, i) => `<circle class="dot ${i === pts.length - 1 ? "last" : ""}" cx="${x(i)}" cy="${y(p.v)}" r="${i === pts.length - 1 ? 6 : 4.5}"/>`).join("");
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Courbe : ${esc(unitY)}">${g}<path class="line" d="${path}"/>${dots}${xl}</svg><p class="muted small" style="margin:0">Axe vertical : ${esc(unitY)}.</p>`;
}

/* ---------- Historique ---------- */
let histEdit = null; // séance de l'historique en cours de modification
function renderHist(){
  if (!sessions.length){ $("hist").innerHTML = `<div class="card empty"><h3>Pas encore de séance</h3><p class="muted" style="margin:0">Quand tu touches « Terminer la séance », elle apparaît ici.</p></div>`; return; }
  $("hist").innerHTML = [...sessions].reverse().map(s => {
    const items = Object.entries(s.ex || {}).filter(([id]) => byId[id]).map(([id, e]) => {
      const ex = eff(byId[id], e), ok = e.sets.filter(v => v === 1).length, part = e.sets.filter(v => v === 2).length;
      return `<li><b>${esc(ex.nom.replace(/,.*$/, ""))}</b> · ${bw(ex) ? "" : loadTxt(ex, e.charge ?? 0) + " · "}<span class="num">${ok}/${e.sets.length} séries ${Array.isArray(e.det) && !uniforme(e.det) ? ": " + e.det.map(d => bw(ex) ? d.r : `${fmt(d.c ?? 0)} × ${d.r}`).join(", ") : `de ${e.reps}`}${part ? `, ${part} incomplète${part > 1 ? "s" : ""}` : ""}</span>${histEdit === s.id ? ` <button type="button" class="ghost danger small-btn" data-hretirer="${esc(s.id)}:${esc(id)}">Retirer</button>` : ""}</li>`;
    }).join("");
    const edit = histEdit === s.id;
    return `<div class="card"><div class="row" style="justify-content:space-between"><h3>Séance ${esc(s.type)} · ${dateFr(s.date)}</h3><div class="row"><button class="ghost" data-hedit="${esc(s.id)}" type="button">${edit ? "OK" : "Modifier"}</button><button class="ghost" data-del="${esc(s.id)}" type="button">Supprimer</button></div></div>
      <ul>${s.cardio ? `<li>Cardio : ${esc(s.cardio)}${s.vitesse ? `, ${fmt(s.vitesse)} km/h` : ""}</li>` : ""}${items}</ul>
      ${edit ? ajoutHTML(s.id, Object.keys(s.ex || {}).map(id => byId[id]).filter(Boolean)) : ""}</div>`;
  }).join("");
}
$("hist").addEventListener("click", ev => {
  const he = ev.target.closest("[data-hedit]");
  if (he){ histEdit = histEdit === he.dataset.hedit ? null : he.dataset.hedit; ajout = null; renderHist(); return; }
  const hr = ev.target.closest("[data-hretirer]");
  if (hr){ const [sid, id] = hr.dataset.hretirer.split(":"); const s = sessions.find(x => x.id === sid); if (!s) return;
    const {[id]: _, ...rest} = s.ex; s.ex = rest; store.set(K.seances, sessions); renderAll(); toast("Exercice retiré de la séance."); return; }
  const btn = ev.target.closest("[data-del]"); if (!btn) return;
  if (btn.dataset.armed !== "1"){ btn.dataset.armed = "1"; btn.textContent = "Confirmer"; btn.classList.add("danger");
    setTimeout(() => { if (btn.isConnected){ btn.dataset.armed = ""; btn.textContent = "Supprimer"; btn.classList.remove("danger"); } }, 4000); return; }
  sessions = sessions.filter(s => s.id !== btn.dataset.del); store.set(K.seances, sessions); renderAll(); toast("Séance supprimée");
});

/* ---------- Sauvegarde ---------- */
$("export").addEventListener("click", async () => {
  const name = `carnet-de-force-${today()}.json`;
  const blob = new Blob([JSON.stringify({app: "carnet-de-force", version: 2, seances: sessions, tractions, marche, perso, repas: Object.fromEntries(Object.entries(REPAS_KEYS).map(([k, key]) => [k, store.get(key, null)]))}, null, 1)], {type: "application/json"});
  const file = new File([blob], name, {type: "application/json"});
  try { if (navigator.canShare?.({files: [file]})){ await navigator.share({files: [file], title: "Sauvegarde carnet de force"}); return; } } catch (e) { if (e?.name === "AbortError") return; }
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});
$("importBtn").addEventListener("click", () => $("importFile").click());
$("importFile").addEventListener("change", async ev => {
  const f = ev.target.files[0]; ev.target.value = ""; if (!f) return;
  try {
    const data = JSON.parse(await f.text()); if (!Array.isArray(data.seances)) throw 0;
    const ids = new Set(sessions.map(s => s.id)); let n = 0;
    for (const s of data.seances) if (s?.date && s.ex && !ids.has(s.id) && Object.values(s.ex).every(e => Array.isArray(e.sets))){ sessions.push(s); ids.add(s.id); n++; }
    if (Array.isArray(data.tractions)) for (const t of data.tractions) if (t?.date && !tractions.some(x => x.date === t.date)) tractions.push({date: t.date, n: +t.n || 0});
    if (data.perso && typeof data.perso === "object") for (const [id, d] of Object.entries(data.perso)) if (!perso[id] && d?.nom){ perso[id] = d; byId[id] = d; }
    store.set(K.perso, perso);
    sortS(sessions); tractions.sort((a, b) => a.date < b.date ? -1 : 1);
    if (Array.isArray(data.marche) && data.marche.length > marche.length){ marche = data.marche; store.set(K.marche, marche); }
    store.set(K.seances, sessions); store.set(K.tractions, tractions);
    if (data.repas){
      const jr = store.get(REPAS_KEYS.jours, {}); for (const [d, j] of Object.entries(data.repas.jours || {})) if (!jr[d]) jr[d] = j; store.set(REPAS_KEYS.jours, jr);
      const fv = store.get(REPAS_KEYS.favoris, []); for (const f of data.repas.favoris || []) if (!fv.some(x => x.nom === f.nom)) fv.push(f); store.set(REPAS_KEYS.favoris, fv);
      const cp = store.get(REPAS_KEYS.corps, []); for (const c of data.repas.corps || []) if (!cp.some(x => x.date === c.date)) cp.push(c); cp.sort((x, y) => x.date < y.date ? -1 : 1); store.set(REPAS_KEYS.corps, cp);
      if (data.repas.objectifs && !localStorage.getItem(REPAS_KEYS.objectifs)) store.set(REPAS_KEYS.objectifs, data.repas.objectifs);
      refreshRepas();
    }
    renderAll();
    toast(n ? `${n} séance${n > 1 ? "s" : ""} importée${n > 1 ? "s" : ""}` : "Rien de nouveau dans ce fichier");
  } catch { toast("Ce fichier n'est pas une sauvegarde de cette version du carnet."); }
});

/* ---------- Onglets ---------- */
const TABS = ["seance", "repas", "exos", "progres", "histo"];
document.querySelectorAll(".tabs button").forEach(b => b.addEventListener("click", () => {
  document.querySelectorAll(".tabs button").forEach(x => x.setAttribute("aria-selected", x === b));
  TABS.forEach(t => $("p-" + t).hidden = t !== b.dataset.tab);
  window.scrollTo({top: 0});
}));

if (window.matchMedia("(display-mode: standalone)").matches || navigator.standalone) $("install").hidden = true;
// Mise à jour : dès qu'une nouvelle version est installée, l'appli se recharge toute seule.
if ("serviceWorker" in navigator){
  const hadCtrl = !!navigator.serviceWorker.controller; let reloaded = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (hadCtrl && !reloaded){ reloaded = true; location.reload(); } });
  navigator.serviceWorker.register("sw.js").then(r => { r.update?.(); document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") r.update?.().catch(() => {}); }); }).catch(() => {});
}

function renderAll(){ renderSeance(); renderFiches(); renderProgres(); renderHist(); }
cur = loadCurrent(); saveCurrent();
renderAll();
initRepas();
