const $ = id => document.getElementById(id);
const token = document.querySelector('meta[name="webgrab-token"]').content;
const CATS = ["Images", "Vidéos", "Audio", "PDF", "Archives", "Documents", "JavaScript", "CSS", "Polices", "JSON", "XML", "HTML", "WebSocket", "Autres"];
const S = { res: new Map(), sel: new Set(), anchor: null, cats: new Set(), xhr: false, domain: "", search: "", sortKey: "time", sortDir: 1, status: null, fresh: new Set(), freshCount: 0, tabs: [], browsers: [], settings: {} };

async function api(route, body) {
  let r;
  try { r = await fetch("/api/" + route, { method: body === undefined ? "GET" : "POST", headers: { "x-webgrab-token": token, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }); }
  catch { throw new Error("WebGrab ne répond plus. Relancez-le."); }
  const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || `Erreur ${r.status}`); return d;
}
const el = (tag, attrs = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) { if (v == null || v === false) continue; if (k === "class") e.className = v; else if (k.startsWith("on")) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v === true ? "" : v); } for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c))); return e; };
const fmtSize = n => { if (n == null) return ""; const u = ["o", "Ko", "Mo", "Go"]; let i = 0, v = n; while (v >= 1024 && i < 3) { v /= 1024; i++; } return i ? `${v.toFixed(v < 10 ? 2 : 1)} ${u[i]}` : `${v} o`; };
const fmtTime = ms => new Date(ms).toLocaleTimeString("fr-FR");
const showMsg = (t, kind = "") => { const m = $("msg"); m.textContent = t; m.className = "msg " + kind; m.hidden = !t; };
const guard = fn => async (...a) => { try { await fn(...a); } catch (e) { showMsg(e.message); } };

// ----- connexion / onglets / capture -----
function renderStatus() {
  const st = S.status; if (!st) return;
  const c = st.connection; const p = $("conn"); p.className = "pill " + (c.connected ? "on" : "off"); p.textContent = c.connected ? `${c.name} ${c.version.replace(/^.*\//, "")} · port ${c.port}` : "Non connecté";
  $("capture").disabled = !c.connected || (!st.capturing && !$("tab").value); $("capture").textContent = st.capturing ? "Arrêter la capture" : "Activer la capture"; $("capture").classList.toggle("stop", st.capturing); $("capture").classList.toggle("primary", !st.capturing);
  $("reload").disabled = !st.capturing; $("rec").hidden = !st.capturing; $("tab").disabled = st.capturing;
  $("counter").textContent = `${S.res.size} ressource${S.res.size > 1 ? "s" : ""} détectée${S.res.size > 1 ? "s" : ""}`;
}
async function refreshTabs() {
  const sel = $("tab"); const keep = S.status?.target?.id || sel.value;
  try { S.tabs = await api("tabs"); } catch { S.tabs = []; }
  sel.replaceChildren(...(S.tabs.length ? S.tabs.map(t => el("option", { value: t.id }, `${(t.title || "(sans titre)").slice(0, 40)} — ${t.url.slice(0, 60)}`)) : [el("option", { value: "" }, "Aucun onglet (connectez un navigateur)")]));
  if (keep && S.tabs.some(t => t.id === keep)) sel.value = keep; renderStatus();
}
$("launch").onclick = guard(async () => { showMsg("Lancement du navigateur…", "info"); const path = $("exePath").value.trim(); S.status = await api("launch", { browserId: $("browser").value || undefined, path: path || undefined }); showMsg(""); renderStatus(); await refreshTabs(); });
$("connect").onclick = guard(async () => { S.status = await api("connect", { port: Number($("portIn").value) }); showMsg(""); renderStatus(); await refreshTabs(); });
$("tabsRefresh").onclick = guard(refreshTabs);
$("capture").onclick = guard(async () => { if (S.status.capturing) S.status = await api("capture/stop", {}); else { showMsg(""); S.status = await api("capture/start", { tabId: $("tab").value }); }
  renderStatus(); });
$("reload").onclick = guard(() => api("reload", {}));

// ----- filtrage / tri -----
const sizeOf = e => e.transferred ?? e.contentLength ?? e.received ?? 0;
function matches(e) {
  if (S.domain && e.domain !== S.domain) return false;
  if (S.search) { const q = S.search.toLowerCase(); if (!e.url.toLowerCase().includes(q) && !e.name.toLowerCase().includes(q)) return false; }
  if (S.cats.size || S.xhr) { const inCat = S.cats.has(e.category), inXhr = S.xhr && (e.cdpType === "XHR" || e.cdpType === "Fetch"); if (!inCat && !inXhr) return false; }
  return true;
}
const SORTS = { name: e => e.name.toLowerCase(), url: e => e.url, type: e => e.category, status: e => e.status ?? 0, size: sizeOf, domain: e => e.domain, time: e => e.startedAt, state: e => e.state };
function visible() { const f = SORTS[S.sortKey]; return [...S.res.values()].filter(matches).sort((a, b) => (f(a) > f(b) ? 1 : f(a) < f(b) ? -1 : a.id - b.id) * S.sortDir); }

// ----- rendu -----
const COLS = [["", 28], ["name", "Nom", 190], ["url", "URL", 330], ["type", "Type", 92], ["status", "Statut", 66], ["size", "Taille", 84], ["domain", "Domaine", 140], ["time", "Heure", 78], ["state", "État", 260]];
function renderHead() {
  $("net").querySelector("thead").replaceChildren(el("tr", {}, ...COLS.map(c => c.length === 2 ? el("th", { style: `width:${c[1]}px` }) : el("th", { class: "s", style: `width:${c[2]}px`, onclick: () => { S.sortDir = S.sortKey === c[0] ? -S.sortDir : 1; S.sortKey = c[0]; render(); } }, c[1] + (S.sortKey === c[0] ? (S.sortDir > 0 ? " ▲" : " ▼") : "")))));
}
function stateCell(e) {
  const out = []; const L = { pending: "En attente", receiving: "Réception", finished: "Terminé", failed: "Échec", redirect: "Redirection", websocket: "WebSocket" };
  out.push(L[e.state] + (e.error ? ` : ${e.error}` : ""));
  if (e.fromCache) out.push(el("span", { class: "tag blue", title: "Servie depuis le cache du navigateur" }, "cache"));
  if (e.saved?.state === "saved") out.push(el("span", { class: "tag ok", title: e.saved.path }, "Enregistré"));
  else if (e.saved?.state === "duplicate") out.push(el("span", { class: "tag ok", title: e.saved.path }, "Doublon (déjà enregistré)"));
  else if (e.saved?.state === "exists") out.push(el("span", { class: "tag ok", title: e.saved.path }, "Déjà présent"));
  else if (e.saved?.state === "downloading") out.push(el("span", { class: "tag blue" }, "Téléchargement…"));
  else if (e.saved?.state === "error") out.push(el("span", { class: "tag bad", title: e.saved.error }, "Échec du téléchargement"));
  else if (e.bodyState === "captured") out.push(el("span", { class: "tag ok", title: e.bodyNote }, "Contenu conservé"));
  else if (e.bodyState === "pending") out.push(el("span", { class: "tag", title: "Récupération du corps en cours" }, "…"));
  else if (e.bodyState === "no-body") out.push(el("span", { class: "tag", title: e.bodyNote }, "Sans corps"));
  else if (e.state === "finished" || e.state === "websocket") out.push(el("span", { class: "tag warn", title: e.bodyNote || "Contenu non conservé : sera récupéré via le navigateur au téléchargement" }, e.category === "WebSocket" ? "Flux (non téléchargeable)" : "URL seule"));
  return out;
}
let renderQueued = false;
function render() { if (renderQueued) return; renderQueued = true; requestAnimationFrame(() => { renderQueued = false; draw(); }); }
function draw() {
  renderHead(); renderStatus();
  const rows = visible(), tb = $("net").querySelector("tbody"); const shown = rows.slice(0, 4000);
  tb.replaceChildren(...shown.map(e => { const tr = el("tr", { class: (S.sel.has(e.id) ? "sel " : "") + (e.state === "failed" ? "err " : "") + (S.fresh.has(e.id) ? "new" : ""), title: e.url, "data-id": e.id },
    el("td", {}, el("input", { type: "checkbox", ...(S.sel.has(e.id) ? { checked: "" } : {}) })), el("td", {}, e.name), el("td", {}, e.url), el("td", {}, e.category + (e.cdpType === "XHR" || e.cdpType === "Fetch" ? ` · ${e.cdpType}` : "")),
    el("td", {}, e.status == null ? "" : `${e.status}`), el("td", { class: "num" }, fmtSize(e.state === "websocket" ? e.received : sizeOf(e))), el("td", {}, e.domain), el("td", {}, fmtTime(e.startedAt)), el("td", {}, ...stateCell(e)));
    tr.querySelector("input").checked = S.sel.has(e.id); return tr; }));
  $("empty").hidden = S.res.size > 0 && rows.length > 0;
  if (!$("empty").hidden) $("empty").replaceChildren(S.res.size ? el("p", {}, "Aucune ressource ne correspond aux filtres.") : el("div", {}, el("h2", {}, "Aucune ressource capturée"), el("p", {}, "1. Lancez un navigateur  2. Choisissez l'onglet  3. Activez la capture, puis naviguez normalement."), el("p", {}, "Les requêtes réellement effectuées par l'onglet s'afficheront ici en direct.")));
  $("download").disabled = !S.sel.size; $("del").disabled = !S.sel.size; $("download").textContent = S.sel.size ? `Télécharger la sélection (${S.sel.size})` : "Télécharger la sélection";
  renderChips(); renderDomains();
}
function renderChips() {
  const counts = {}; let xhr = 0; for (const e of S.res.values()) { counts[e.category] = (counts[e.category] || 0) + 1; if (e.cdpType === "XHR" || e.cdpType === "Fetch") xhr++; }
  const chips = [el("button", { class: "chip" + (!S.cats.size && !S.xhr ? " on" : ""), onclick: () => { S.cats.clear(); S.xhr = false; render(); } }, `Tout ${S.res.size}`)];
  for (const c of CATS) if (counts[c]) chips.push(el("button", { class: "chip" + (S.cats.has(c) ? " on" : ""), onclick: () => { S.cats.has(c) ? S.cats.delete(c) : S.cats.add(c); render(); } }, `${c} ${counts[c]}`));
  if (xhr) chips.push(el("button", { class: "chip" + (S.xhr ? " on" : ""), onclick: () => { S.xhr = !S.xhr; render(); } }, `XHR/Fetch ${xhr}`));
  $("chips").replaceChildren(...chips);
}
function renderDomains() {
  const sel = $("domain"), set = [...new Set([...S.res.values()].map(e => e.domain))].sort(); const cur = S.domain;
  if (sel.options.length - 1 !== set.length) { sel.replaceChildren(el("option", { value: "" }, "Tous les domaines"), ...set.map(d => el("option", { value: d }, d))); sel.value = set.includes(cur) ? cur : ""; }
}
$("search").oninput = e => { S.search = e.target.value; render(); }; $("domain").onchange = e => { S.domain = e.target.value; render(); };

// ----- sélection -----
$("net").querySelector("tbody").addEventListener("click", ev => {
  const tr = ev.target.closest("tr"); if (!tr) return; const id = Number(tr.dataset.id), rows = visible();
  if (ev.shiftKey && S.anchor != null) { const a = rows.findIndex(r => r.id === S.anchor), b = rows.findIndex(r => r.id === id); rows.slice(Math.min(a, b), Math.max(a, b) + 1).forEach(r => S.sel.add(r.id)); }
  else if (ev.ctrlKey || ev.metaKey || ev.target.type === "checkbox") { S.sel.has(id) ? S.sel.delete(id) : S.sel.add(id); S.anchor = id; }
  else { S.sel.clear(); S.sel.add(id); S.anchor = id; }
  render();
});
$("net").querySelector("tbody").addEventListener("dblclick", ev => { const tr = ev.target.closest("tr"); if (tr) showDetail(S.res.get(Number(tr.dataset.id))); });
$("selAll").onclick = () => { const rows = visible(), full = rows.every(r => S.sel.has(r.id)); S.sel.clear(); if (!full) rows.forEach(r => S.sel.add(r.id)); render(); };
$("del").onclick = guard(async () => { await api("remove", { ids: [...S.sel] }); S.sel.clear(); });
$("clear").onclick = guard(async () => { await api("clear", {}); S.sel.clear(); });
document.addEventListener("keydown", e => { if ((e.ctrlKey || e.metaKey) && e.key === "a" && !/INPUT|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); $("selAll").click(); } if (e.key === "Delete" && !/INPUT|SELECT/.test(document.activeElement.tagName) && S.sel.size) $("del").click(); });
function showDetail(e) {
  if (!e) return; const rows = [["URL", e.url], ["Méthode", e.method], ["Statut", `${e.status ?? ""} ${e.statusText}`], ["Type MIME", e.mime], ["Catégorie", e.category + " (CDP : " + e.cdpType + ")"], ["Content-Length", e.contentLength ?? "—"], ["Transféré", fmtSize(e.transferred)],
    ["Protocole", e.protocol], ["Durée", e.durationMs != null ? e.durationMs + " ms" : ""], ["Corps", `${e.bodyState} — ${e.bodyNote}`], ["Empreinte SHA-256", e.sha256 || ""], ["Enregistré", e.saved?.path ? `${e.saved.path} (${e.saved.source})` : ""], ...Object.entries(e.headers).map(([k, v]) => ["en-tête " + k, v])];
  $("detailBody").replaceChildren(el("dl", {}, ...rows.flatMap(([k, v]) => [el("dt", {}, k), el("dd", {}, String(v))]))); $("detail").showModal();
}
$("detailClose").onclick = () => $("detail").close();

// ----- téléchargement -----
$("dest").onchange = guard(() => api("settings", { destDir: $("dest").value.trim() })); $("byDomain").onchange = guard(() => api("settings", { byDomain: $("byDomain").checked }));
$("autoBodies").onchange = guard(() => api("settings", { autoBodies: $("autoBodies").checked })); $("maxMb").onchange = guard(() => api("settings", { maxBodyMb: Number($("maxMb").value) }));
if (window.webgrabShell) { $("browse").hidden = false; $("browse").onclick = guard(async () => { const d = await window.webgrabShell.chooseDir(); if (d) { $("dest").value = d; await api("settings", { destDir: d }); } }); }
$("open").onclick = guard(() => api("open-dest", {}));
$("download").onclick = guard(async () => {
  const ids = [...S.sel]; if (!ids.length) return; $("dlinfo").textContent = `Téléchargement de ${ids.length} élément(s)…`; showMsg("");
  await api("settings", { destDir: $("dest").value.trim() }); await api("download", { ids, destDir: $("dest").value.trim(), byDomain: $("byDomain").checked });
});
function onDownloadDone(m) {
  if (m.error) { showMsg(m.error); return; }
  const c = { saved: 0, duplicate: 0, exists: 0, skipped: 0, error: 0 }; for (const r of m.results) c[r.state] = (c[r.state] || 0) + 1;
  $("dlinfo").textContent = `${c.saved} enregistré(s) · ${c.duplicate + c.exists} doublon(s)/déjà présent(s) · ${c.skipped} redirection(s) ignorée(s) · ${c.error} erreur(s)`;
  const errs = m.results.filter(r => r.state === "error").map(r => `${S.res.get(r.id)?.name || r.id} : ${r.error}`);
  showMsg(errs.slice(0, 6).join("\n") + (errs.length > 6 ? `\n… et ${errs.length - 6} autre(s)` : ""));
}

// ----- flux temps réel -----
function applyItems(items, removed) {
  let added = 0; for (const e of items) { if (!S.res.has(e.id)) { added++; S.fresh.add(e.id); setTimeout(() => { S.fresh.delete(e.id); }, 1700); } S.res.set(e.id, e); }
  for (const id of removed || []) { S.res.delete(id); S.sel.delete(id); }
  if (added) { S.freshCount += added; $("fresh").hidden = false; $("fresh").textContent = `● +${added} nouvelle${added > 1 ? "s" : ""}`; clearTimeout(applyItems.t); applyItems.t = setTimeout(() => { $("fresh").hidden = true; }, 2500); }
}
function connectEvents() {
  const es = new EventSource(`/api/events?token=${encodeURIComponent(token)}`);
  es.onmessage = ev => { const m = JSON.parse(ev.data);
    if (m.type === "resources") { applyItems(m.items, m.removed); S.status = m.status; render(); }
    else if (m.type === "status") { S.status = m.status; render(); if (m.status.connection.connected && !S.tabs.length) refreshTabs(); }
    else if (m.type === "download") { if (m.state === "downloading") $("dlinfo").textContent = `Téléchargement… ${fmtSize(m.bytes)}`; }
    else if (m.type === "downloadDone") onDownloadDone(m); };
  es.onerror = () => showMsg("Connexion à WebGrab perdue.");
}
(async function init() {
  const st = await api("state"); S.status = st; S.settings = st.settings;
  $("browser").replaceChildren(...(st.browsers.length ? st.browsers.map(b => el("option", { value: b.id }, b.name)) : [el("option", { value: "" }, "Aucun navigateur détecté")]));
  $("dest").value = st.settings.destDir; $("byDomain").checked = st.settings.byDomain; $("autoBodies").checked = st.settings.autoBodies; $("maxMb").value = st.settings.maxBodyMb;
  const { items } = await api("resources"); applyItems(items, []); S.fresh.clear();
  connectEvents(); if (st.connection.connected) await refreshTabs(); else $("tab").replaceChildren(el("option", { value: "" }, "Connectez d'abord un navigateur")); render();
  if (!st.browsers.length) showMsg("Aucun navigateur Chrome, Brave ou Edge détecté : indiquez son chemin dans « Autre ».", "info");
})();
