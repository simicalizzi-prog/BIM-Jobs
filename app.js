/* BIM Remote Jobs — v0.1 */
(() => {
const CFG = window.CFG || {};
const LS = { session: "bimjobs.session", cv: "bimjobs.cv", seen: "bimjobs.seen" };
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ls = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} }
};

let SK = null, SRC = null, DATA = { jobs: [] }, JOBS = [], CVSET = new Set();
let map, layer, markers = {}, selId = null;

/* ---------- LOGIN ---------- */
function decodeJwt(t) {
  const p = t.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(decodeURIComponent(atob(p).split("").map(c => "%" + ("00" + c.charCodeAt(0).toString(16)).slice(-2)).join("")));
}
function allowed(email) {
  const list = (CFG.ALLOWED_EMAILS || []).map(e => e.toLowerCase());
  return !list.length || list.includes(String(email).toLowerCase());
}
function onCredential(resp) {
  const p = decodeJwt(resp.credential);
  if (!allowed(p.email)) { $("#loginErr").textContent = `Account ${p.email} non autorizzato.`; return; }
  ls.set(LS.session, { email: p.email, name: p.given_name || p.name, exp: Date.now() + 30 * 864e5 });
  start();
}
function initLogin() {
  const s = ls.get(LS.session);
  if (!CFG.GOOGLE_CLIENT_ID) { ls.set(LS.session, { email: "sviluppo", name: "sviluppo", exp: Date.now() + 864e5 }); return start(); }
  if (s && s.exp > Date.now() && allowed(s.email)) return start();
  const tryInit = () => {
    if (!window.google?.accounts?.id) return setTimeout(tryInit, 150);
    google.accounts.id.initialize({ client_id: CFG.GOOGLE_CLIENT_ID, callback: onCredential, auto_select: true });
    google.accounts.id.renderButton($("#gbtn"), { theme: "filled_black", size: "large", text: "signin_with", shape: "pill", locale: "it" });
  };
  tryInit();
}
function logout() {
  ls.del(LS.session);
  window.google?.accounts?.id?.disableAutoSelect();
  location.reload();
}

/* ---------- MATCH ---------- */
function compileSkills(sk) {
  sk.skills.forEach(s => s.rx = new RegExp(s.re, "i"));
  sk.rolesRx = new RegExp(sk.roles, "i");
  sk.bimRx = new RegExp(sk.bimFilter, "i");
  return sk;
}
function skillsIn(text) { return SK.skills.filter(s => s.rx.test(text)).map(s => s.k); }
// Stessa formula di scripts/fetch_jobs.py → score()
function score(job) {
  if (!CVSET.size) return null;
  const text = `${job.title} ${job.description}`;
  const js = SK.skills.filter(s => s.rx.test(text));
  const wj = js.reduce((a, s) => a + s.w, 0);
  const wm = js.filter(s => CVSET.has(s.k)).reduce((a, s) => a + s.w, 0);
  const cov = (wj ? wm / wj : 0) * Math.min(1, wj / 6);   // annunci poveri di dettagli pesano meno
  const role = SK.rolesRx.test(job.title) ? 1 : (SK.bimRx.test(text) ? 0.5 : 0);
  return Math.round(100 * (0.7 * cov + 0.3 * role));
}
function color(p) {
  if (p == null) return "#555";
  const t = Math.max(0, Math.min(100, p)) / 100;
  const hue = CFG.INVERT_COLORS ? 120 * t : 120 * (1 - t);   // default: verde (basso) → rosso (alto)
  return `hsl(${hue},85%,50%)`;
}

/* ---------- CV ---------- */
async function readCv(file) {
  const ext = file.name.split(".").pop().toLowerCase();
  if (ext === "txt") return file.text();
  const buf = await file.arrayBuffer();
  if (ext === "docx") return (await mammoth.extractRawText({ arrayBuffer: buf })).value;
  if (ext === "pdf") {
    pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
    const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
    let out = "";
    for (let i = 1; i <= pdf.numPages; i++) {
      const c = await (await pdf.getPage(i)).getTextContent();
      // ricompone le parole dalla posizione dei caratteri (PDF da Canva/InDesign salvano spesso una lettera per volta)
      let line = "", lastY = null, lastEnd = null;
      for (const it of c.items) {
        if (!it.str) { if (it.hasEOL) { out += line + "\n"; line = ""; lastY = lastEnd = null; } continue; }
        const x = it.transform[4], y = it.transform[5], h = Math.abs(it.transform[3]) || it.height || 10;
        if (lastY !== null && Math.abs(y - lastY) > h * 0.5) { out += line + "\n"; line = ""; }
        else if (lastEnd !== null && x - lastEnd > h * 0.2) line += " ";
        line += it.str; lastY = y; lastEnd = x + (it.width || 0);
        if (it.hasEOL) { out += line + "\n"; line = ""; lastY = lastEnd = null; }
      }
      out += line + "\n";
    }
    if (garbled(out) || /[?&]ocr=1/.test(location.search)) out = await ocrPdf(pdf);
    return out;
  }
  throw new Error("Formato non supportato");
}
// Testo illeggibile: PDF con font senza mappatura Unicode (Canva, InDesign…) → poche lettere, molti simboli
function garbled(t) {
  const s = t.replace(/\s/g, "");
  if (s.length < 40) return true;
  return (s.match(/\p{L}/gu) || []).length / s.length < 0.6;
}
function loadScript(src) {
  return new Promise((ok, ko) => { const e = document.createElement("script"); e.src = src; e.onload = ok; e.onerror = () => ko(new Error("Impossibile caricare " + src)); document.head.appendChild(e); });
}
async function ocrPdf(pdf) {
  const info = t => { $("#cvInfo").innerHTML = `<p class="note">${esc(t)}</p>`; };
  info("Testo del PDF illeggibile: avvio lettura OCR (circa 10-20 s)…");
  if (!window.Tesseract) await loadScript("https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js");
  const worker = await Tesseract.createWorker("eng");
  let out = "";
  try {
    const n = Math.min(pdf.numPages, 4);
    for (let i = 1; i <= n; i++) {
      info(`Lettura OCR pagina ${i} di ${n}…`);
      const page = await pdf.getPage(i), vp = page.getViewport({ scale: 2 });
      const cv = document.createElement("canvas"); cv.width = vp.width; cv.height = vp.height;
      await page.render({ canvasContext: cv.getContext("2d"), viewport: vp }).promise;
      out += (await worker.recognize(cv)).data.text + "\n";
    }
  } finally { await worker.terminate(); }
  return out;
}
function loadCv() {
  const cv = ls.get(LS.cv);
  CVSET = new Set(cv ? skillsIn(cv.text) : []);
  return cv;
}
function renderCvDialog() {
  const cv = ls.get(LS.cv);
  $("#cvInfo").innerHTML = cv
    ? `<p><b>CV salvato:</b> ${esc(cv.name)} · ${new Date(cv.date).toLocaleDateString("it-IT")} · ${cv.text.length.toLocaleString("it-IT")} caratteri</p>` +
      (CVSET.size ? "" : `<p class="err">Nessuna competenza riconosciuta. Controlla l'anteprima: se è illeggibile, carica il CV in DOCX o in un PDF esportato da Word.</p>`) +
      `<p class="note">Anteprima testo letto: «${esc(cv.text.slice(0, 220))}…»</p>`
    : `<p><b>Nessun CV salvato.</b></p>`;
  $("#cvPick").textContent = cv ? "Sostituisci CV" : "Carica CV";
  $("#cvDel").classList.toggle("hidden", !cv);
  $("#cvSkills").innerHTML = [...CVSET].map(k => `<span class="chip">${esc(k)}</span>`).join("") || `<span class="note">—</span>`;
  $("#cvKeyBox").classList.toggle("hidden", !(CFG.VAPID_PUBLIC_KEY && CVSET.size));
  $("#cvKeys").value = [...CVSET].join(",");
}

/* ---------- DATI ---------- */
async function loadData() {
  const get = u => fetch(u + "?t=" + Date.now()).then(r => r.json());
  [SK, SRC, DATA] = await Promise.all([get("skills.json"), get("sources.json"), get("data/jobs.json").catch(() => ({ jobs: [] }))]);
  compileSkills(SK);
}
function srcInfo(id) { return SRC.sources.find(s => s.id === id) || { name: id, trustpilot: null }; }
function tpLabel(v) { return v == null ? "Trustpilot n.d." : `Trustpilot ${v.toFixed(1)}`; }

function computeJobs() {
  JOBS = DATA.jobs.map(j => ({ ...j, score: score(j) }));
  JOBS.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || String(b.published).localeCompare(String(a.published)));
}
function filtered() {
  const q = $("#q").value.trim().toLowerCase(), r = $("#fRegion").value, s = $("#fSource").value, m = +$("#fMin").value;
  return JOBS.filter(j =>
    (!q || `${j.title} ${j.company} ${j.description} ${j.location}`.toLowerCase().includes(q)) &&
    (!r || j.region === r) && (!s || j.source === s) &&
    (!m || (j.score ?? 0) >= m));
}

/* ---------- UI ---------- */
const ICON = `<svg viewBox="0 0 24 24" fill="#000"><path d="M9 3h6a2 2 0 0 1 2 2v2h3a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h3V5a2 2 0 0 1 2-2zm0 4h6V5H9v2z"/></svg>`;
function card(j) {
  const si = srcInfo(j.source);
  const d = j.published ? new Date(j.published).toLocaleDateString("it-IT") : "";
  const pct = j.score == null ? "–" : `${j.score}%`;
  return `<article class="card${j.id === selId ? " sel" : ""}" data-id="${esc(j.id)}">
    <div class="badge"><div class="dot" style="background:${color(j.score)}">${ICON}</div><div class="pct">${pct}</div></div>
    <div class="body">
      <div class="title">${esc(j.title)}</div>
      <div class="meta">${esc(j.company || "—")} · ${esc(j.location || "Remoto")} · ${d}</div>
      <div class="desc">${esc(j.description)}</div>
      <div class="foot">
        <span class="src">${esc(si.name)}</span><span class="tp">${tpLabel(si.trustpilot)}</span>
        <a href="${esc(j.url)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">Apri su ${esc(si.name)} ↗</a>
      </div>
    </div></article>`;
}
function renderList() {
  const list = filtered();
  const reco = JOBS.filter(j => (j.score ?? 0) >= (CFG.MATCH_MIN ?? 60)).slice(0, 5);
  $("#recoBox").classList.toggle("hidden", !CVSET.size);
  $("#reco").innerHTML = reco.length ? reco.map(card).join("") : `<p class="empty">Nessuna offerta sopra il ${CFG.MATCH_MIN}% di match.</p>`;
  $("#allTitle").textContent = `Tutte le offerte (${list.length})`;
  $("#list").innerHTML = list.map(card).join("") || `<p class="empty">Nessuna offerta con questi filtri.</p>`;
  renderMap(list);
}
const RN = (() => { try { return new Intl.DisplayNames(["it"], { type: "region" }); } catch { return null; } })();
const cName = c => !c || c === "?" ? "Altro" : (RN ? RN.of(c) : c);
const GROUP_ZOOM = 5;                                   // sotto questo zoom: una bolla per nazione
let LAST = [], mapMode = null;
function renderMap(list) {
  if (!map) return;
  LAST = list; layer.clearLayers(); markers = {};
  let noPos = 0;
  const pts = list.filter(j => (j.lat == null || j.lon == null) ? (noPos++, false) : true);
  mapMode = map.getZoom() < GROUP_ZOOM ? "country" : "job";
  if (mapMode === "country") {
    const g = {};
    pts.forEach(j => (g[j.country || "?"] = g[j.country || "?"] || []).push(j));
    Object.entries(g).forEach(([c, js]) => {
      const lat = js.reduce((a, j) => a + j.lat, 0) / js.length, lon = js.reduce((a, j) => a + j.lon, 0) / js.length;
      const best = js.some(j => j.score != null) ? Math.max(...js.map(j => j.score ?? 0)) : null;
      const sz = Math.round(Math.min(70, 34 + 7 * Math.sqrt(js.length)));
      const icon = L.divIcon({ className: "", iconSize: [sz, sz], iconAnchor: [sz / 2, sz / 2],
        html: `<div class="mk grp" style="width:${sz}px;height:${sz}px;background:${color(best)}"><b>${js.length}</b><small>${esc(c === "?" ? "Altro" : c)}</small></div>` });
      const m = L.marker([lat, lon], { icon }).addTo(layer);
      m.bindTooltip(`${esc(cName(c))}: ${js.length} offert${js.length === 1 ? "a" : "e"}${best == null ? "" : " · miglior match " + best + "%"}`);
      m.on("click", () => map.fitBounds(L.latLngBounds(js.map(j => [j.lat, j.lon])).pad(0.4), { maxZoom: 7 }));
    });
  } else {
    const seen = {};
    pts.forEach(j => {
      const key = `${j.lat.toFixed(2)},${j.lon.toFixed(2)}`, n = (seen[key] = (seen[key] || 0) + 1) - 1;
      const a = n * 2.399, r = n ? 0.06 * Math.sqrt(n) : 0;           // spirale per offerte sullo stesso punto
      const ll = [j.lat + r * Math.sin(a), j.lon + r * Math.cos(a)];
      const sz = 34;
      const icon = L.divIcon({ className: "", iconSize: [sz, sz], iconAnchor: [sz / 2, sz / 2],
        html: `<div class="mk${j.id === selId ? " sel" : ""}" style="width:${sz}px;height:${sz}px;background:${color(j.score)}">${j.score == null ? "–" : j.score + "%"}</div>` });
      const m = L.marker(ll, { icon }).addTo(layer);
      m.bindPopup(`<b>${esc(j.title)}</b><br>${esc(j.company || "")}<br>${j.score == null ? "" : j.score + "% · "}<a href="${esc(j.url)}" target="_blank" rel="noopener">${esc(srcInfo(j.source).name)} ↗</a>`);
      m.on("click", () => select(j.id, "map"));
      markers[j.id] = m;
    });
  }
  $("#mapNote").textContent = noPos ? `${noPos} offerte senza località (es. "Worldwide") non sono in mappa.` : "";
}
function select(id, from) {
  selId = id;
  document.querySelectorAll(".card").forEach(c => c.classList.toggle("sel", c.dataset.id === id));
  const j = JOBS.find(x => x.id === id);
  if (from !== "map" && j && j.lat != null) {
    const go = () => { const m = markers[id]; if (m) { map.panTo(m.getLatLng()); m.openPopup(); } };
    if (map.getZoom() < GROUP_ZOOM + 1) { map.once("zoomend", () => setTimeout(go, 50)); map.setView([j.lat, j.lon], GROUP_ZOOM + 1); }
    else go();
  }
  if (from === "map") document.querySelector(`#list .card[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
}
function initMap() {
  map = L.map("map", { worldCopyJump: true }).setView([48, 10], 4);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {          // OSM gratuito, scurito via CSS
    maxZoom: 18,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
  }).addTo(map);
  layer = L.layerGroup().addTo(map);
  map.on("zoomend", () => { if ((map.getZoom() < GROUP_ZOOM ? "country" : "job") !== mapMode) renderMap(LAST); });
}
function setTab(t) {
  document.querySelectorAll(".tabs button").forEach(b => b.classList.toggle("on", b.dataset.tab === t));
  $("#listPane").classList.toggle("on", t === "list");
  $("#mapPane").classList.toggle("on", t === "map");
  if (t === "map") setTimeout(() => map.invalidateSize(), 50);
}
function banner() {
  const msgs = [];
  if (DATA.demo) msgs.push("Dati dimostrativi: le offerte reali arrivano dopo la prima esecuzione del job GitHub (README, passo 3).");
  if (!ls.get(LS.cv)) msgs.push("Carica il CV per calcolare la percentuale di match.");
  else if (!CVSET.size) msgs.push("CV salvato, ma nessuna competenza riconosciuta: apri CV per i dettagli.");
  const seen = new Set(ls.get(LS.seen) || []);
  const fresh = DATA.jobs.filter(j => !seen.has(j.id));
  if (seen.size && fresh.length) msgs.push(`${fresh.length} nuove offerte dall'ultimo accesso.`);
  ls.set(LS.seen, DATA.jobs.map(j => j.id));
  $("#banner").innerHTML = msgs.map(esc).join("<br>");
  $("#banner").classList.toggle("hidden", !msgs.length);
}

/* ---------- PUSH ---------- */
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
function b64ToU8(b) { const p = "=".repeat((4 - b.length % 4) % 4); const r = atob((b + p).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from(r, c => c.charCodeAt(0)); }
async function pushStatus() {
  let st = "";
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) st = isIOS && !standalone
    ? "Su iPhone le notifiche funzionano solo dall'app installata: Safari → Condividi → Aggiungi alla schermata Home, poi riaprila da lì."
    : "Questo browser non supporta le notifiche push.";
  else if (!CFG.VAPID_PUBLIC_KEY) st = "Manca VAPID_PUBLIC_KEY in config.js (README, passo 4).";
  else {
    const reg = await navigator.serviceWorker.ready, sub = await reg.pushManager.getSubscription();
    st = sub ? "Notifiche attive su questo dispositivo." : `Permesso: ${Notification.permission}.`;
    $("#pushSub").value = sub ? JSON.stringify(sub) : "";
  }
  $("#pushState").textContent = st;
}
async function pushOn() {
  try {
    if (await Notification.requestPermission() !== "granted") return pushStatus();
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToU8(CFG.VAPID_PUBLIC_KEY) });
    $("#pushSub").value = JSON.stringify(sub);
    pushStatus();
  } catch (e) { $("#pushState").textContent = "Errore: " + e.message; }
}

/* ---------- AVVIO ---------- */
async function start() {
  $("#login").classList.add("hidden"); $("#app").classList.remove("hidden");
  const s = ls.get(LS.session); $("#user").textContent = s?.email || "";
  await loadData();
  loadCv();
  const used = [...new Set(DATA.jobs.map(j => j.source))];
  $("#fSource").innerHTML += used.map(id => `<option value="${esc(id)}">${esc(srcInfo(id).name)}</option>`).join("");
  $("#links").innerHTML = SRC.deepLinks.map(l => `<a href="${esc(l.url)}" target="_blank" rel="noopener"><span>${esc(l.name)} ↗</span><span class="tp">${tpLabel(l.trustpilot)}</span></a>`).join("");
  const upd = DATA.updated ? new Date(DATA.updated).toLocaleString("it-IT") : "—";
  $("#foot").innerHTML = `Aggiornato: ${upd} · ${DATA.jobs.length} offerte · Fonti: ${used.map(id => `<a href="${esc(srcInfo(id).site)}" target="_blank" rel="noopener">${esc(srcInfo(id).name)}</a>`).join(", ")}`;
  initMap(); computeJobs(); banner(); renderList();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
}
function bind() {
  ["#q", "#fRegion", "#fSource", "#fMin"].forEach(s => $(s).addEventListener("input", () => { $("#minVal").textContent = $("#fMin").value; renderList(); }));
  document.addEventListener("click", e => {
    const c = e.target.closest(".card"); if (c) select(c.dataset.id, "list");
    if (e.target.matches("[data-close]")) e.target.closest("dialog").close();
  });
  document.querySelectorAll(".tabs button").forEach(b => b.onclick = () => setTab(b.dataset.tab));
  $("#user").onclick = () => confirm("Uscire?") && logout();
  $("#btnCv").onclick = () => { renderCvDialog(); $("#dlgCv").showModal(); };
  $("#btnPush").onclick = () => { pushStatus(); $("#dlgPush").showModal(); };
  $("#btnLinks").onclick = () => $("#dlgLinks").showModal();
  $("#pushOn").onclick = pushOn;
  $("#pushCopy").onclick = () => navigator.clipboard.writeText($("#pushSub").value);
  $("#cvCopy").onclick = () => navigator.clipboard.writeText($("#cvKeys").value);
  $("#cvDel").onclick = () => { ls.del(LS.cv); loadCv(); renderCvDialog(); computeJobs(); banner(); renderList(); };
  $("#cvPick").onclick = () => $("#cvFile").click();
  $("#cvFile").onchange = async e => {
    const f = e.target.files[0]; e.target.value = ""; if (!f) return;
    $("#cvInfo").innerHTML = `<p class="note">Lettura in corso…</p>`;
    try {
      const text = (await readCv(f)).replace(/\s+/g, " ").trim();
      ls.set(LS.cv, { name: f.name, text, date: Date.now() });
      loadCv(); renderCvDialog(); computeJobs(); banner(); renderList();
    } catch (err) { $("#cvInfo").innerHTML = `<p class="err">${esc(err.message)}</p>`; }
  };
}
bind(); initLogin();
})();
