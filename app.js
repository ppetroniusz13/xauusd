{
const E = window.XauEngine, $ = (id) => document.getElementById(id);
const M5 = E.M5, DAY = E.DAY;
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fx = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : "—");
const pct = (v) => (Number.isFinite(v) ? Math.round(v * 100) + "%" : "—");
const sgn = (v) => (Number.isFinite(v) ? (v >= 0 ? "+" : "−") + Math.abs(v).toFixed(2) : "—");
const tm = (ms) => new Date(ms).toLocaleTimeString("pl-PL", { hour: "2-digit", minute: "2-digit" });
const dt = (ms) => new Date(ms).toLocaleString("pl-PL", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const DIR = { 1: "KUPNO", "-1": "SPRZEDAŻ" }, SESS = { all: "cała doba", ldn_ny: "Londyn + NY" };

// ---------- pamięć telefonu ----------
const store = {
  get(k, d) { try { const v = localStorage.getItem("xau." + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("xau." + k, JSON.stringify(v)); return true; } catch { return false; } },
  del(k) { try { localStorage.removeItem("xau." + k); } catch {} },
};
const S = Object.assign({ source: "demo", apikey: "", days: 60, reopt: 60, wake: false, sound: true,
  balance: E.DEFAULTS.balance, riskPct: E.DEFAULTS.riskPct, spread: E.DEFAULTS.spread, contractSize: E.DEFAULTS.contractSize },
  store.get("settings", {}));
const engineSettings = () => Object.assign({}, E.DEFAULTS, { spread: +S.spread, balance: +S.balance, riskPct: +S.riskPct, contractSize: +S.contractSize });

// ---------- notowania ----------
const isGoldClosed = (t) => { const d = new Date(t), wd = d.getUTCDay(), h = d.getUTCHours();
  return wd === 6 || (wd === 0 && h < 22) || (wd === 5 && h >= 21); };

async function getJSON(url) {
  const r = await fetch(url, { cache: "no-store" });
  let j; try { j = await r.json(); } catch { throw new Error(`Serwer danych odpowiedział ${r.status}`); }
  if (!r.ok && !Array.isArray(j)) throw new Error(j.message || j.msg || `Błąd ${r.status}`);
  return j;
}

async function tdPage(outputsize, endMs) {
  if (!S.apikey) throw new Error("Wpisz klucz Twelve Data w Ustawieniach albo wybierz PAXG / Demo.");
  let u = `https://api.twelvedata.com/time_series?symbol=XAU/USD&interval=5min&timezone=UTC&order=asc&outputsize=${outputsize}&apikey=${encodeURIComponent(S.apikey)}`;
  if (endMs) u += "&end_date=" + encodeURIComponent(new Date(endMs).toISOString().slice(0, 19).replace("T", " "));
  const j = await getJSON(u);
  if (j.status === "error") throw new Error(j.code === 429 ? "Limit zapytań Twelve Data – spróbuję za chwilę." : j.message);
  return (j.values || []).map((v) => [Date.parse(v.datetime.replace(" ", "T") + "Z"), +v.open, +v.high, +v.low, +v.close]);
}
async function bnPage(params) {
  const q = `symbol=PAXGUSDT&interval=5m&limit=1000${params}`;
  let j;
  try { j = await getJSON("https://data-api.binance.vision/api/v3/klines?" + q); }
  catch { j = await getJSON("https://api.binance.com/api/v3/klines?" + q); }
  return j.map((k) => [k[0], +k[1], +k[2], +k[3], +k[4]]).filter((r) => !isGoldClosed(r[0]));
}

async function fetchRows(have) { // zwraca nowe wiersze [t,o,h,l,c]
  const target = Math.round(S.days * 288 * 5 / 7), now = Date.now();
  if (S.source === "demo") {
    const b = E.demoBars(now, target);
    return b.t.map((t, i) => [t, b.o[i], b.h[i], b.l[i], b.c[i]]);
  }
  const last = have.length ? have[have.length - 1][0] : 0;
  let rows = [];
  if (S.source === "twelvedata") {
    if (last && now - last < 20 * DAY) return tdPage(Math.min(5000, Math.ceil((now - last) / M5) + 3));
    let end = 0;
    for (let p = 0; p < 6 && rows.length < target; p++) {
      const pg = await tdPage(5000, end);
      if (!pg.length) break;
      rows = pg.concat(rows); end = pg[0][0] - 1000;
      setStatus("busy", `Pobieranie historii… ${rows.length} świec`);
    }
    return rows;
  }
  if (last && now - last < 20 * DAY) {
    let start = last + 1;
    for (let p = 0; p < 30; p++) { const pg = await bnPage(`&startTime=${start}`); rows = rows.concat(pg); if (pg.length < 900) break; start = pg[pg.length - 1][0] + 1; }
    return rows;
  }
  let end = now;
  for (let p = 0; p < 40 && rows.length < target; p++) {
    const pg = await bnPage(`&endTime=${end}`);
    if (!pg.length) break;
    rows = pg.concat(rows); end = pg[0][0] - 1;
    setStatus("busy", `Pobieranie historii… ${rows.length} świec`);
  }
  return rows;
}

function mergeRows(have, add) {
  const now = Date.now(), m = new Map(have.map((r) => [r[0], r]));
  for (const r of add) if (r[0] + M5 <= now && r.every(Number.isFinite)) m.set(r[0], r); // tylko zamknięte świece
  const keep = Math.round(S.days * 288 * 5 / 7) + 300;
  return [...m.values()].sort((a, b) => a[0] - b[0]).slice(-keep);
}
const toBars = (rows) => ({ t: rows.map((r) => r[0]), o: Float64Array.from(rows, (r) => r[1]),
  h: Float64Array.from(rows, (r) => r[2]), l: Float64Array.from(rows, (r) => r[3]), c: Float64Array.from(rows, (r) => r[4]) });

// ---------- stan ----------
let rows = S.source === "demo" ? [] : store.get("bars." + S.source, []);
let journal = store.get("journal." + S.source, []);
let feat = null, opt = null, setups = [], lastBar = 0, lastOptH1 = 0, lastOptWall = 0, optMs = 0;
let busy = false, nextFetch = 0, chartTF = "M5", seen = new Set(store.get("seen", []));

function setStatus(kind, txt) { $("dot").className = "dot " + kind; $("stat").textContent = txt; }
function toast(msg) { const t = $("toast"); t.textContent = msg; t.classList.add("on"); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove("on"), 2200); }

async function cycle(forceOpt = false) {
  if (busy) return;
  busy = true;
  setStatus("busy", "Aktualizacja…");
  try {
    const add = await fetchRows(rows);
    rows = S.source === "demo" ? mergeRows([], add) : mergeRows(rows, add);
    if (S.source !== "demo" && !store.set("bars." + S.source, rows.map((r) => r.map((v, i) => (i ? +v.toFixed(3) : v)))))
      store.set("bars." + S.source, rows.slice(-9000));
    if (rows.length < 3000) throw new Error(`Za mało historii (${rows.length} świec M5) – potrzeba ok. 15 dni.`);
    const t = rows[rows.length - 1][0];
    if (t !== lastBar || forceOpt) compute(forceOpt);
    const age = (Date.now() - (t + M5)) / 60000;
    setStatus(age > 20 ? "" : "ok", age > 20 ? `Rynek zamknięty / brak nowych świec (od ${dt(t + M5)})` : `Na żywo · ${tm(Date.now())}`);
    $("banner").innerHTML = S.source === "demo"
      ? `<div class="warn">Tryb demo – dane syntetyczne. W Ustawieniach wybierz Twelve Data (XAU/USD spot) lub PAXG.</div>` : "";
  } catch (e) {
    setStatus("err", "Błąd danych");
    $("banner").innerHTML = `<div class="warn">${esc(e.message || e)}</div>`;
    if (!feat) $("setups").innerHTML = `<div class="card empty"><strong>Brak danych</strong>${esc(e.message || e)}</div>`;
  } finally {
    busy = false;
    nextFetch = (Math.floor(Date.now() / M5) + 1) * M5 + 20000; // 20 s po zamknięciu każdej świecy M5
  }
}

function compute(forceOpt) {
  const s = engineSettings(), b = toBars(rows);
  feat = E.buildFeatures(b);
  lastBar = b.t[b.t.length - 1];
  E.resolveJournal(journal, feat, s);
  const h1 = Math.floor(lastBar / E.HOUR);
  if (forceOpt || !opt || h1 !== lastOptH1 || Date.now() - lastOptWall > S.reopt * 60000) {
    const t0 = performance.now();
    opt = E.optimize(feat, s, E.liveOutcomes(journal));
    optMs = performance.now() - t0; lastOptH1 = h1; lastOptWall = Date.now();
  } else {
    for (const k of Object.keys(opt.signals)) { const [st, d, ss] = k.split("|"); opt.signals[k] = E.signalMask(feat, st, +d, ss, s); }
  }
  const busyKeys = {};
  for (const r of journal) if (r.status === "open") busyKeys[r.key] = r.signalTime;
  setups = E.currentSetups(feat, opt, s, busyKeys);
  let fresh = 0;
  for (const x of setups) {
    if (!journal.some((r) => r.key === x.key && r.signalTime === x.signalTime))
      journal.unshift({ key: x.key, strategy: x.strategy, name: x.name, dir: x.dir, signalTime: x.signalTime, entryTime: x.entryTime,
        entry: x.entry, sl: x.sl, tp: x.tp, rr: x.rr, prob: x.prob, status: "open" });
    const id = x.key + x.signalTime;
    if (!seen.has(id)) { seen.add(id); fresh++; alertSetup(x); }
  }
  journal = journal.slice(0, 500);
  store.set("journal." + S.source, journal);
  store.set("seen", [...seen].slice(-200));
  if (fresh) toast(`Nowy setup: ${DIR[setups[0].dir]} ${setups[0].entry}`);
  render();
}

// ---------- powiadomienia ----------
let audio;
function beep() {
  if (!S.sound) return;
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = 880; g.gain.setValueAtTime(0.15, audio.currentTime); g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.5);
    o.connect(g).connect(audio.destination); o.start(); o.stop(audio.currentTime + 0.5);
  } catch {}
}
async function alertSetup(x) {
  beep();
  try {
    if ("Notification" in window && Notification.permission === "granted") {
      const reg = await navigator.serviceWorker?.getRegistration();
      const body = `${x.name}\nWejście ${x.entry} · SL ${x.sl} · TP ${x.tp} · P(TP) ${pct(x.prob)}`;
      if (reg) reg.showNotification(`XAUUSD ${DIR[x.dir]}`, { body, tag: x.key, icon: "icons/icon-192.png" });
      else new Notification(`XAUUSD ${DIR[x.dir]}`, { body });
    }
  } catch {}
}

// ---------- widoki ----------
function render() {
  if (!feat) return;
  const i = feat.n - 1, prev = feat.close[i - 1];
  $("price").textContent = fx(feat.close[i]);
  $("bar").innerHTML = `<span class="${feat.close[i] >= prev ? "up" : "down"}">${sgn(feat.close[i] - prev)}</span> · świeca ${tm(feat.t[i])}`;
  $("src").textContent = { twelvedata: "spot · Twelve Data", paxg: "PAXG · Binance", demo: "demo" }[S.source];
  const B = E.biasSummary(feat), lab = { 1: ["▲ wzrost", "up"], 0: ["◆ boczny", "flat"], "-1": ["▼ spadek", "down"] };
  $("bias").innerHTML = ["H1", "M15", "M5"].map((k) => `<div class="chip"><b>Trend ${k}</b><span class="${lab[B[k]][1]}">${lab[B[k]][0]}</span></div>`).join("");
  renderSetups(); renderWatch(); renderRank(); renderJournal(); drawChart();
}

function probBar(p, lo, hi, be) {
  const c = (v) => Math.max(0, Math.min(100, v * 100)).toFixed(1);
  return `<div class="bar"><i style="left:${c(lo)}%;width:${c(hi - lo)}%"></i><em style="left:calc(${c(p)}% - 1.5px)"></em><u style="left:${c(be)}%" title="próg rentowności"></u></div>`;
}

function renderSetups() {
  if (!setups.length) {
    const h = feat.utcH[feat.n - 1], late = h >= E.DEFAULTS.noNewAfter && h < 22;
    $("setups").innerHTML = `<div class="card empty"><strong>Brak aktywnego setupu</strong>${late
      ? "Koniec dnia handlowego – nowe wejścia od 22:00 UTC." : "Silnik sprawdza każdą nową świecę M5. Gdy warunki najlepszych konfiguracji się spełnią, setup pojawi się tutaj."}</div>`;
    return;
  }
  $("setups").innerHTML = setups.map((x) => `
  <article class="card setup ${x.dir === 1 ? "buy" : "sell"}">
    <div class="stop"><span class="side">${DIR[x.dir]}</span><span class="note num">ważny do ${tm(x.validUntil)}</span></div>
    <div class="sname">${esc(x.name)}</div>
    ${x.conflict ? `<div class="warn">Sygnały w przeciwnych kierunkach – rozważ pominięcie.</div>` : ""}
    <div class="lv">
      <button data-copy="${x.entry}"><small>Wejście</small><strong class="num">${fx(x.entry)}</strong></button>
      <button class="sl" data-copy="${x.sl}"><small>Stop Loss</small><strong class="num">${fx(x.sl)}</strong></button>
      <button class="tp" data-copy="${x.tp}"><small>Take Profit</small><strong class="num">${fx(x.tp)}</strong></button>
    </div>
    <div class="prob"><div class="row"><span>Prawdopodobieństwo TP</span><span class="big num">${pct(x.prob)}</span></div>
      ${probBar(x.prob, x.probLo, x.probHi, x.breakeven)}
      <div class="note">90% przedział ${pct(x.probLo)}–${pct(x.probHi)} · pionowa kreska = próg rentowności ${pct(x.breakeven)}</div></div>
    <div class="meta">
      <span>R:R <b class="num">1:${x.rr}</b></span><span>Oczekiwane <b class="num">${sgn(x.expPost)}R</b></span>
      <span>Wielkość <b class="num">${fx(x.lots)} lot</b></span><span>Ryzyko <b class="num">${fx(x.riskUsd, 0)} USD</b></span>
      <span>SL <b class="num">${fx(Math.abs(x.entry - x.sl))} USD</b> (${x.slAtr}×ATR)</span><span>Sesja <b>${SESS[x.session]}</b></span>
      <span>Transakcje <b class="num">${x.nIS}/${x.nOOS}/${x.nLive}</b></span><span>Sygnał <b class="num">${tm(x.signalTime)}</b></span>
    </div>
    <p class="note" style="margin:10px 0 0">Stuknij cenę, aby ją skopiować. Transakcje: historia / out-of-sample / na żywo.</p>
  </article>`).join("");
}

function cfgLine(r) {
  return `<div class="it"><div><div class="t">${DIR[r.dir]} · ${esc(E.STRATEGIES[r.strategy][0])}</div>
    <div class="s num">SL ${r.slAtr}×ATR · R:R 1:${r.rr} · ${SESS[r.session]} · OOS ${r.nOOS} tr., ${sgn(r.expOOS)}R/tr.${r.nLive ? ` · live ${r.nLive}` : ""}</div></div>
    <div class="r"><div class="t num">${pct(r.prob)}</div><div class="s num">${pct(r.probLo)}–${pct(r.probHi)}</div>
    ${r.qualified ? `<span class="badge q">aktywna</span>` : `<span class="badge">odrzucona</span>`}</div></div>`;
}
function renderWatch() {
  $("watch").innerHTML = opt.selected.length ? opt.selected.map(cfgLine).join("")
    : `<div class="empty">Żadna konfiguracja nie przeszła teraz walidacji out-of-sample – aplikacja nie wyda sygnału, dopóki historia nie pokaże przewagi.</div>`;
}
function renderRank() {
  $("rankinfo").textContent = `Testy na ${feat.n} świecach M5 (od ${dt(feat.t[0])}). Out-of-sample od ${dt(opt.split)}. `
    + `Ostatnia optymalizacja: ${dt(lastOptWall)} (${Math.round(optMs)} ms), zakwalifikowane: ${opt.table.filter((r) => r.qualified).length} z ${opt.table.length}. Ranking wg dolnej granicy oczekiwanego R.`;
  $("rank").innerHTML = opt.table.slice(0, 40).map(cfgLine).join("");
}
function renderJournal() {
  const s = E.journalSummary(journal);
  $("kpis").innerHTML = s.closed
    ? `<div><small>Rozliczone</small><strong class="num">${s.closed}</strong></div><div><small>Otwarte</small><strong class="num">${s.open}</strong></div>
       <div><small>Trafione TP</small><strong class="num">${pct(s.tpRate)}</strong></div><div><small>Średnio prognoza</small><strong class="num">${pct(s.avgProb)}</strong></div>
       <div><small>Suma</small><strong class="num">${sgn(s.sumR)}R</strong></div><div><small>Brier (niżej = lepiej)</small><strong class="num">${fx(s.brier, 3)}</strong></div>`
    : `<div><small>Rozliczone</small><strong>0</strong></div><div><small>Otwarte</small><strong class="num">${s.open}</strong></div>`;
  const st = { open: ["otwarta", ""], tp: ["TP", "up"], sl: ["SL", "down"], time: ["czas", "flat"] };
  $("journal").innerHTML = journal.length ? journal.slice(0, 100).map((r) => `<div class="it"><div>
      <div class="t">${DIR[r.dir]} · ${esc(r.name || E.STRATEGIES[r.strategy][0])}</div>
      <div class="s num">${dt(r.signalTime)} · ${fx(r.entry)} → SL ${fx(r.sl)} / TP ${fx(r.tp)} · p ${pct(r.prob)}</div></div>
      <div class="r"><div class="t ${st[r.status][1]}">${st[r.status][0]}</div><div class="s num">${r.status === "open" ? "" : sgn(r.R) + "R"}</div></div></div>`).join("")
    : `<div class="empty">Tu pojawi się każdy wydany setup i jego wynik.</div>`;
  drawEquity();
}

// ---------- wykresy ----------
function canvasCtx(cv) {
  const r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
  const c = cv.getContext("2d"); c.setTransform(dpr, 0, 0, dpr, 0, 0);
  return [c, r.width, r.height];
}
const probe = document.createElement("i"); probe.style.display = "none"; document.body.append(probe);
const css = (v) => { probe.style.color = `var(${v})`; return getComputedStyle(probe).color; }; // rozwiązuje light-dark()

function drawChart() {
  if (!feat) return;
  const per = { M5: M5, M15: 3 * M5, H1: E.HOUR }[chartTF];
  const b = toBars(rows.slice(-Math.min(rows.length, chartTF === "M5" ? 400 : chartTF === "M15" ? 1200 : 4000)));
  const f = E.tfFeatures(per === M5 ? b : E.resample(b, per));
  const [c, W, H] = canvasCtx($("chart")), N = Math.min(W < 420 ? 70 : 110, f.close.length), s0 = f.close.length - N;
  const padR = 58, padT = 10, padB = 22, w = (W - padR) / N;
  let lo = Infinity, hi = -Infinity;
  for (let i = s0; i < f.close.length; i++) { lo = Math.min(lo, f.low[i]); hi = Math.max(hi, f.high[i]); }
  const lv = chartTF === "M5" ? setups.flatMap((x) => [x.entry, x.sl, x.tp]) : [];
  for (const v of lv) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  const m = (hi - lo) * 0.06; lo -= m; hi += m;
  const y = (v) => padT + (hi - v) / (hi - lo) * (H - padT - padB);
  c.clearRect(0, 0, W, H); c.font = "11px -apple-system,sans-serif"; c.textBaseline = "middle";
  c.strokeStyle = css("--line"); c.fillStyle = css("--mute"); c.lineWidth = 1;
  const step = Math.pow(10, Math.floor(Math.log10((hi - lo) / 4))), st = [1, 2, 5, 10].map((k) => k * step).find((k) => (hi - lo) / k <= 6);
  for (let v = Math.ceil(lo / st) * st; v <= hi; v += st) { c.beginPath(); c.moveTo(0, y(v)); c.lineTo(W - padR, y(v)); c.stroke(); c.fillText(v.toFixed(st < 1 ? 1 : 0), W - padR + 6, y(v)); }
  const up = css("--buy"), dn = css("--sell");
  for (let k = 0; k < N; k++) {
    const i = s0 + k, x = k * w + w / 2, col = f.close[i] >= f.open[i] ? up : dn;
    c.strokeStyle = c.fillStyle = col; c.beginPath(); c.moveTo(x, y(f.high[i])); c.lineTo(x, y(f.low[i])); c.stroke();
    const t = y(Math.max(f.open[i], f.close[i])), bt = y(Math.min(f.open[i], f.close[i]));
    c.fillRect(x - Math.max(1, w * 0.35), t, Math.max(2, w * 0.7), Math.max(1, bt - t));
  }
  for (const [key, col] of [["ema20", "#3d8fd6"], ["ema50", "#e08214"]]) {
    c.strokeStyle = col; c.lineWidth = 1.5; c.beginPath(); let st0 = false;
    for (let k = 0; k < N; k++) { const v = f[key][s0 + k]; if (!Number.isFinite(v)) continue; const x = k * w + w / 2;
      st0 ? c.lineTo(x, y(v)) : c.moveTo(x, y(v)); st0 = true; }
    c.stroke();
  }
  c.setLineDash([5, 4]); c.lineWidth = 1.2;
  for (const x of chartTF === "M5" ? setups : []) for (const [v, col, l] of [[x.entry, css("--ink"), "IN"], [x.sl, dn, "SL"], [x.tp, up, "TP"]]) {
    c.strokeStyle = c.fillStyle = col; c.beginPath(); c.moveTo(0, y(v)); c.lineTo(W - padR, y(v)); c.stroke();
    c.fillText(`${l} ${v.toFixed(1)}`, W - padR + 2, y(v) - 7);
  }
  c.setLineDash([]); c.fillStyle = css("--mute"); c.textBaseline = "alphabetic";
  for (let k = N - 1; k >= 0; k -= Math.ceil(N / (W < 420 ? 3 : 5))) c.fillText(tm(f.t[s0 + k]), Math.max(0, k * w - 14), H - 6);
}

function drawEquity() {
  const done = journal.filter((r) => r.status !== "open").sort((a, b) => a.exitTime - b.exitTime);
  const [c, W, H] = canvasCtx($("eq"));
  c.clearRect(0, 0, W, H);
  c.fillStyle = css("--mute"); c.font = "12px -apple-system,sans-serif";
  if (done.length < 2) { c.fillText("Krzywa wyniku pojawi się po 2 rozliczonych setupach.", 4, H / 2); return; }
  let s = 0; const eq = [0, ...done.map((r) => (s += r.R))];
  const lo = Math.min(...eq), hi = Math.max(...eq, lo + 1), y = (v) => 8 + (hi - v) / (hi - lo) * (H - 16), x = (i) => i / (eq.length - 1) * (W - 4) + 2;
  c.strokeStyle = css("--line"); c.beginPath(); c.moveTo(0, y(0)); c.lineTo(W, y(0)); c.stroke();
  c.strokeStyle = css("--gold"); c.lineWidth = 2; c.beginPath(); eq.forEach((v, i) => (i ? c.lineTo(x(i), y(v)) : c.moveTo(x(i), y(v)))); c.stroke();
}

// ---------- sterowanie ----------
function showTab(t) {
  for (const b of document.querySelectorAll("nav button")) b.dataset.tab === t ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current");
  for (const s of document.querySelectorAll("main section")) s.hidden = s.id !== "t-" + t;
  if (location.hash.slice(1) !== t) history.replaceState(null, "", t === "setups" ? location.pathname : "#" + t);
  window.scrollTo(0, 0);
  if (t === "setups") drawChart(); if (t === "journal") drawEquity();
}
document.querySelector("nav").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) showTab(b.dataset.tab); });
window.addEventListener("hashchange", () => showTab(["rank", "journal", "set"].includes(location.hash.slice(1)) ? location.hash.slice(1) : "setups"));
$("tfseg").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; chartTF = b.dataset.tf;
  for (const x of $("tfseg").children) x.setAttribute("aria-pressed", x === b); drawChart(); });
$("setups").addEventListener("click", async (e) => { const b = e.target.closest("[data-copy]"); if (!b) return;
  try { await navigator.clipboard.writeText(b.dataset.copy); toast(`Skopiowano ${b.dataset.copy}`); } catch { toast("Nie udało się skopiować"); } });
$("reopt").addEventListener("click", () => cycle(true));

const FIELDS = ["source", "apikey", "balance", "riskPct", "spread", "days", "reopt", "contractSize"];
function fillForm() {
  for (const k of FIELDS) $(k).value = S[k];
  $("wake").checked = !!S.wake; $("sound").checked = !!S.sound;
  $("keyrow").hidden = $("source").value !== "twelvedata";
}
$("source").addEventListener("change", () => ($("keyrow").hidden = $("source").value !== "twelvedata"));
$("save").addEventListener("click", () => {
  const old = S.source;
  for (const k of FIELDS) S[k] = k === "source" || k === "apikey" ? $(k).value.trim() : Math.max(0, +$(k).value || S[k]);
  S.days = Math.min(90, Math.max(15, S.days)); S.wake = $("wake").checked; S.sound = $("sound").checked;
  store.set("settings", S); wake();
  if (S.source !== old) { rows = S.source === "demo" ? [] : store.get("bars." + S.source, []); journal = store.get("journal." + S.source, []); opt = null; feat = null; lastBar = 0; }
  toast("Zapisano"); showTab("setups"); cycle(true);
});
$("notif").addEventListener("click", async () => {
  beep();
  if (!("Notification" in window)) { toast("Najpierw dodaj aplikację do ekranu początkowego"); return; }
  const p = await Notification.requestPermission();
  toast(p === "granted" ? "Powiadomienia włączone" : "Powiadomienia zablokowane w ustawieniach iOS");
});
$("wipe").addEventListener("click", () => ($("confirm").hidden = false));
$("wipeNo").addEventListener("click", () => ($("confirm").hidden = true));
$("wipeYes").addEventListener("click", () => {
  for (const s of ["twelvedata", "paxg", "demo"]) { store.del("bars." + s); store.del("journal." + s); }
  store.del("seen"); seen = new Set(); rows = []; journal = []; opt = null; feat = null; lastBar = 0;
  $("confirm").hidden = true; toast("Wyczyszczono"); cycle(true);
});

let lock = null;
async function wake() {
  try { if (S.wake && document.visibilityState === "visible" && "wakeLock" in navigator) lock = await navigator.wakeLock.request("screen");
    else if (!S.wake && lock) { await lock.release(); lock = null; } } catch {}
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { wake(); cycle(); } });
document.addEventListener("pointerdown", () => { if (S.sound && !audio) try { audio = new (window.AudioContext || window.webkitAudioContext)(); } catch {} }, { once: true });
const ro = new ResizeObserver(() => { drawChart(); drawEquity(); }); ro.observe($("chart"));
setInterval(() => { if (Date.now() >= nextFetch && document.visibilityState === "visible") cycle(); }, 5000);
if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});

fillForm(); wake();
showTab(["rank", "journal", "set"].includes(location.hash.slice(1)) ? location.hash.slice(1) : "setups");
cycle();
}
