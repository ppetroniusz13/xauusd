/* Silnik XAUUSD: wskaźniki M5/M15/H1, setupy, backtest, walk-forward, prawdopodobieństwo (Beta).
   Port 1:1 z wersji Python (xau/*.py). Działa w przeglądarce i w Node (testy). */
(function (root) {
  "use strict";
  const MIN = 60000, M5 = 5 * MIN, HOUR = 60 * MIN, DAY = 24 * HOUR;

  const DEFAULTS = {
    spread: 0.25, contractSize: 100, balance: 10000, riskPct: 1,
    maxHold: 48, noNewAfter: 20.5, forceExit: 21.5,
    oosFraction: 0.3, minIS: 15, minOOS: 6, priorCap: 20, halfLife: 20,
    validBars: 2, maxChaseR: 0.3,
    grid: { slAtr: [1, 1.5, 2, 3], rr: [1, 1.5, 2, 3], session: ["all", "ldn_ny"] },
  };

  // ---------- wskaźniki ----------
  function ema(x, n) {
    const a = 2 / (n + 1), out = new Float64Array(x.length);
    let e = NaN, cnt = 0;
    for (let i = 0; i < x.length; i++) {
      const v = x[i];
      if (Number.isNaN(v)) { out[i] = cnt >= n ? e : NaN; continue; }
      e = cnt === 0 ? v : a * v + (1 - a) * e; cnt++;
      out[i] = cnt >= n ? e : NaN;
    }
    return out;
  }
  function wilder(x, n) { // ewm(alpha=1/n, adjust=False, min_periods=n)
    const a = 1 / n, out = new Float64Array(x.length);
    let e = NaN, cnt = 0;
    for (let i = 0; i < x.length; i++) {
      const v = x[i];
      if (Number.isNaN(v)) { out[i] = cnt >= n ? e : NaN; continue; }
      e = cnt === 0 ? v : a * v + (1 - a) * e; cnt++;
      out[i] = cnt >= n ? e : NaN;
    }
    return out;
  }
  function rolling(x, n, fn) {
    const out = new Float64Array(x.length).fill(NaN);
    for (let i = n - 1; i < x.length; i++) out[i] = fn(x, i - n + 1, i + 1);
    return out;
  }
  const rMax = (x, a, b) => { let m = -Infinity; for (let i = a; i < b; i++) if (x[i] > m) m = x[i]; return m; };
  const rMin = (x, a, b) => { let m = Infinity; for (let i = a; i < b; i++) if (x[i] < m) m = x[i]; return m; };

  function tfFeatures(b) { // b: {t,o,h,l,c}
    const n = b.c.length, c = b.c;
    const tr = new Float64Array(n), up = new Float64Array(n), dn = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      tr[i] = i === 0 ? b.h[i] - b.l[i]
        : Math.max(b.h[i] - b.l[i], Math.abs(b.h[i] - c[i - 1]), Math.abs(b.l[i] - c[i - 1]));
      if (i === 0) { up[i] = NaN; dn[i] = NaN; } else { const d = c[i] - c[i - 1]; up[i] = Math.max(d, 0); dn[i] = Math.max(-d, 0); }
    }
    const au = wilder(up, 14), ad = wilder(dn, 14), rsi = new Float64Array(n);
    for (let i = 0; i < n; i++) rsi[i] = Number.isNaN(au[i]) ? NaN : ad[i] === 0 ? 100 : 100 - 100 / (1 + au[i] / ad[i]);
    const bbUp = new Float64Array(n).fill(NaN), bbLo = new Float64Array(n).fill(NaN);
    for (let i = 19; i < n; i++) {
      let s = 0, s2 = 0;
      for (let k = i - 19; k <= i; k++) s += c[k];
      const m = s / 20;
      for (let k = i - 19; k <= i; k++) s2 += (c[k] - m) ** 2;
      const sd = Math.sqrt(s2 / 20);
      bbUp[i] = m + 2 * sd; bbLo[i] = m - 2 * sd;
    }
    const f = {
      t: b.t, open: b.o, high: b.h, low: b.l, close: c,
      ema20: ema(c, 20), ema50: ema(c, 50), ema200: ema(c, 200), atr: wilder(tr, 14), rsi,
      bb_up: bbUp, bb_lo: bbLo, don_hi: rolling(b.h, 20, rMax), don_lo: rolling(b.l, 20, rMin),
    };
    const bias = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const u = c[i] > f.ema50[i] && f.ema20[i] > f.ema50[i], d = c[i] < f.ema50[i] && f.ema20[i] < f.ema50[i];
      bias[i] = u ? 1 : d ? -1 : 0;
    }
    f.bias = bias;
    return f;
  }

  function resample(b, period) {
    const t = [], o = [], h = [], l = [], c = [];
    for (let i = 0; i < b.t.length; i++) {
      const k = Math.floor(b.t[i] / period) * period, j = t.length - 1;
      if (j >= 0 && t[j] === k) { h[j] = Math.max(h[j], b.h[i]); l[j] = Math.min(l[j], b.l[i]); c[j] = b.c[i]; }
      else { t.push(k); o.push(b.o[i]); h.push(b.h[i]); l.push(b.l[i]); c.push(b.c[i]); }
    }
    return { t, o: Float64Array.from(o), h: Float64Array.from(h), l: Float64Array.from(l), c: Float64Array.from(c) };
  }

  const HTF_COLS = ["close", "ema50", "ema200", "atr", "rsi", "don_hi", "don_lo", "bias"];
  function buildFeatures(b) {
    const f = tfFeatures(b), n = b.t.length;
    for (const [name, per] of [["m15", 15 * MIN], ["h1", HOUR]]) {
      const hf = tfFeatures(resample(b, per));
      for (const col of HTF_COLS) f[name + "_" + col] = new Float64Array(n).fill(NaN);
      let j = -1;
      for (let i = 0; i < n; i++) { // tylko ZAMKNIĘTE świece wyższego interwału
        const ct = b.t[i] + M5;
        while (j + 1 < hf.t.length && hf.t[j + 1] + per <= ct) j++;
        if (j >= 0) for (const col of HTF_COLS) f[name + "_" + col][i] = hf[col][j];
      }
    }
    f.tday = new Int32Array(n); f.utcH = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      f.tday[i] = Math.floor((b.t[i] + 2 * HOUR) / DAY);
      const d = new Date(b.t[i]); f.utcH[i] = d.getUTCHours() + d.getUTCMinutes() / 60;
    }
    f.n = n;
    return f;
  }

  function biasSummary(f) {
    const i = f.n - 1, v = (x) => (Number.isNaN(x) ? 0 : x);
    return { H1: v(f.h1_bias[i]), M15: v(f.m15_bias[i]), M5: v(f.bias[i]) };
  }

  // ---------- setupy ----------
  const between = (x, a, b) => x >= a && x <= b;
  const STRATEGIES = {
    trend_pullback: ["Pullback w trendzie (H1→M15→M5)", (f, i, d) => d === 1
      ? f.h1_bias[i] === 1 && f.m15_bias[i] >= 0 && f.low[i] <= f.ema20[i] && f.close[i] > f.ema20[i] && f.close[i] > f.open[i] && between(f.rsi[i], 45, 70)
      : f.h1_bias[i] === -1 && f.m15_bias[i] <= 0 && f.high[i] >= f.ema20[i] && f.close[i] < f.ema20[i] && f.close[i] < f.open[i] && between(f.rsi[i], 30, 55)],
    breakout: ["Wybicie zakresu M15", (f, i, d) => {
      if (i < 1) return false;
      const body = (f.close[i] - f.open[i]) * d;
      return d === 1
        ? f.h1_bias[i] === 1 && f.close[i] > f.m15_don_hi[i] && f.close[i - 1] <= f.m15_don_hi[i - 1] && body > 0.3 * f.atr[i]
        : f.h1_bias[i] === -1 && f.close[i] < f.m15_don_lo[i] && f.close[i - 1] >= f.m15_don_lo[i - 1] && body > 0.3 * f.atr[i];
    }],
    liquidity_sweep: ["Sweep płynności M15", (f, i, d) => d === 1
      ? f.low[i] < f.m15_don_lo[i] && f.close[i] > f.m15_don_lo[i] && f.close[i] > f.open[i] && f.h1_bias[i] >= 0
      : f.high[i] > f.m15_don_hi[i] && f.close[i] < f.m15_don_hi[i] && f.close[i] < f.open[i] && f.h1_bias[i] <= 0],
    mean_reversion: ["Powrót do średniej (konsolidacja H1)", (f, i, d) => {
      if (i < 1) return false;
      const rng = Math.abs(f.h1_close[i] - f.h1_ema50[i]) < 1.5 * f.h1_atr[i];
      return d === 1
        ? rng && f.low[i - 1] < f.bb_lo[i - 1] && f.rsi[i - 1] < 30 && f.close[i] > f.open[i] && f.close[i] > f.bb_lo[i]
        : rng && f.high[i - 1] > f.bb_up[i - 1] && f.rsi[i - 1] > 70 && f.close[i] < f.open[i] && f.close[i] < f.bb_up[i];
    }],
  };
  const SESSIONS = { all: [0, 24], ldn_ny: [7, 20] };

  function signalMask(f, strat, d, sess, s) {
    const fn = STRATEGIES[strat][1], [lo, hi] = SESSIONS[sess], out = new Uint8Array(f.n);
    for (let i = 0; i < f.n; i++) {
      const h = f.utcH[i];
      if (h < lo || h >= hi || (h >= s.noNewAfter && h < 22)) continue;
      if (Number.isNaN(f.atr[i]) || Number.isNaN(f.h1_ema200[i])) continue;
      if (fn(f, i, d)) out[i] = 1;
    }
    return out;
  }

  // ---------- backtest ----------
  function simulate(f, sig, d, slAtr, rr, s) {
    const n = f.n, H = s.maxHold, trades = [];
    let lastExit = -1;
    for (let si = 0; si < n - 1; si++) {
      if (!sig[si]) continue;
      const e = si + 1;
      if (e <= lastExit || Number.isNaN(f.atr[si])) continue;
      const entry = f.open[e] + d * s.spread, risk = slAtr * f.atr[si];
      const sl = entry - d * risk, tp = entry + d * rr * risk;
      let alive = 0, outcome = null, k = 0, cutData = false;
      for (k = 0; k < H; k++) {
        const j = e + k;
        if (j >= n) { cutData = true; break; }
        if (f.tday[j] !== f.tday[e] || (f.utcH[j] >= s.forceExit && f.utcH[j] < 22)) break;
        alive++;
        const hitSl = d === 1 ? f.low[j] <= sl : f.high[j] >= sl;
        const hitTp = d === 1 ? f.high[j] >= tp : f.low[j] <= tp;
        if (hitSl) { outcome = "sl"; break; } // ta sama świeca SL+TP => SL (konserwatywnie)
        if (hitTp) { outcome = "tp"; break; }
      }
      if (alive === 0) continue;
      let xi, px, R;
      if (outcome === "sl") { xi = e + k; px = sl; R = -1; }
      else if (outcome === "tp") { xi = e + k; px = tp; R = rr; }
      else {
        if (cutData && alive < H) continue; // pozycja jeszcze otwarta
        xi = e + alive - 1; px = f.close[xi]; R = d * (px - entry) / risk; outcome = "time";
      }
      trades.push({ sig: si, e, x: xi, time: f.t[e], dir: d, entry, sl, tp, risk, exit: px, R, outcome });
      lastExit = xi;
    }
    return trades;
  }

  function stats(tr) {
    const n = tr.length;
    if (!n) return { n: 0, tpRate: NaN, exp: NaN, pf: NaN, sum: 0, dd: 0 };
    let g = 0, l = 0, sum = 0, peak = 0, dd = 0, tp = 0;
    for (const t of tr) {
      if (t.R > 0) g += t.R; else l -= t.R;
      sum += t.R; peak = Math.max(peak, sum); dd = Math.max(dd, peak - sum);
      if (t.outcome === "tp") tp++;
    }
    return { n, tpRate: tp / n, exp: sum / n, pf: l > 0 ? g / l : Infinity, sum, dd };
  }

  // ---------- optymalizacja ----------
  const configKey = (st, d, sl, rr, sess) => `${st}|${d === 1 ? "L" : "S"}|sl${sl}|rr${rr}|${sess}`;
  function betaPosterior(a, b, z = 1.645) {
    const p = a / (a + b), sd = Math.sqrt((a * b) / ((a + b) ** 2 * (a + b + 1)));
    return [p, Math.max(0, p - z * sd), Math.min(1, p + z * sd)];
  }
  const weight = (time, now, hl) => 0.5 ** (Math.max(0, (now - time) / DAY) / hl);

  function optimize(f, s, live = {}) {
    const split = f.t[Math.floor(f.n * (1 - s.oosFraction))], now = f.t[f.n - 1];
    const rows = [], trades = {}, signals = {};
    for (const st of Object.keys(STRATEGIES)) for (const d of [1, -1]) for (const sess of s.grid.session) {
      const sig = signalMask(f, st, d, sess, s);
      signals[`${st}|${d}|${sess}`] = sig;
      for (const sl of s.grid.slAtr) for (const rr of s.grid.rr) {
        const key = configKey(st, d, sl, rr, sess), tr = simulate(f, sig, d, sl, rr, s);
        trades[key] = tr;
        const is = tr.filter((t) => t.time < split), oos = tr.filter((t) => t.time >= split);
        const si = stats(is), so = stats(oos);
        const k = Math.min(si.n, s.priorCap), pIs = si.n ? si.tpRate : 0.5;
        let a = 1 + k * pIs, b = 1 + k * (1 - pIs);
        for (const t of oos) { const w = weight(t.time, now, s.halfLife); if (t.outcome === "tp") a += w; else b += w; }
        const lv = live[key] || [];
        for (const t of lv) { const w = weight(t.time, now, s.halfLife); if (t.outcome === "tp") a += w; else b += w; }
        const [p, lo, hi] = betaPosterior(a, b);
        rows.push({
          key, strategy: st, dir: d, session: sess, slAtr: sl, rr,
          nIS: si.n, tpIS: si.tpRate, expIS: si.exp, nOOS: so.n, tpOOS: so.tpRate, expOOS: so.exp,
          pfOOS: so.pf, ddOOS: so.dd, nLive: lv.length, prob: p, probLo: lo, probHi: hi,
          breakeven: 1 / (1 + rr), expPost: p * rr - (1 - p), expLo: lo * rr - (1 - lo),
        });
      }
    }
    for (const r of rows) r.qualified = r.nIS >= s.minIS && r.nOOS >= s.minOOS && r.expIS > 0 && r.expOOS > 0 && r.expPost > 0;
    const nz = (x) => (Number.isNaN(x) ? -Infinity : x);
    rows.sort((x, y) => (y.qualified - x.qualified) || (nz(y.expLo) - nz(x.expLo)) || (nz(y.expOOS) - nz(x.expOOS)));
    const seen = new Set(), selected = [];
    for (const r of rows) if (r.qualified && !seen.has(r.strategy + r.dir)) { seen.add(r.strategy + r.dir); selected.push(r); }
    return { table: rows, trades, signals, split, selected, at: now };
  }

  function lotSize(s, riskPerOz) {
    const riskUsd = (s.balance * s.riskPct) / 100;
    const lots = Math.floor((riskUsd / (riskPerOz * s.contractSize)) * 1000 + 1e-9) / 1000; // krok 0.001 lota
    return [lots, lots * riskPerOz * s.contractSize];
  }

  function currentSetups(f, opt, s, busy = {}) {
    const i = f.n - 1, h = f.utcH[i], out = [];
    if (h >= s.noNewAfter && h < 22) return out;
    for (const c of opt.selected) {
      const sig = opt.signals[`${c.strategy}|${c.dir}|${c.session}`];
      for (let lag = 0; lag < s.validBars; lag++) {
        const j = i - lag;
        if (j < 0 || !sig[j]) continue;
        const d = c.dir, risk = c.slAtr * f.atr[j], ref = f.close[j] + d * s.spread;
        if (lag) {
          let mx = -Infinity, mn = Infinity;
          for (let k = j + 1; k <= i; k++) { mx = Math.max(mx, f.high[k]); mn = Math.min(mn, f.low[k]); }
          const chased = d * (f.close[i] - f.close[j]) > s.maxChaseR * risk;
          const touched = d === 1 ? mn <= ref - risk || mx >= ref + c.rr * risk : mx >= ref + risk || mn <= ref - c.rr * risk;
          if (chased || touched) break;
        }
        if (busy[c.key] !== undefined && busy[c.key] !== f.t[j]) break; // jedna pozycja naraz
        const entry = f.close[i] + d * s.spread, [lots, riskUsd] = lotSize(s, risk);
        out.push({
          key: c.key, strategy: c.strategy, name: STRATEGIES[c.strategy][0], dir: d,
          signalTime: f.t[j], entryTime: f.t[i] + M5, validUntil: f.t[j] + M5 * (s.validBars + 1),
          entry: +entry.toFixed(2), sl: +(entry - d * risk).toFixed(2), tp: +(entry + d * c.rr * risk).toFixed(2),
          rr: c.rr, slAtr: c.slAtr, session: c.session, prob: c.prob, probLo: c.probLo, probHi: c.probHi,
          breakeven: c.breakeven, expPost: c.expPost, expOOS: c.expOOS, nIS: c.nIS, nOOS: c.nOOS, nLive: c.nLive,
          lots, riskUsd,
        });
        break;
      }
    }
    const dirs = new Set(out.map((x) => x.dir));
    for (const x of out) x.conflict = dirs.size > 1;
    return out.sort((a, b) => b.expPost - a.expPost);
  }

  // ---------- dziennik forward-testu ----------
  function resolveJournal(journal, f, s) {
    for (const r of journal) {
      if (r.status !== "open") continue;
      let i0 = 0; while (i0 < f.n && f.t[i0] < r.entryTime) i0++;
      if (i0 >= f.n) continue;
      let res = null, j;
      for (j = i0; j < Math.min(i0 + s.maxHold, f.n); j++) {
        if (f.tday[j] !== f.tday[i0] || (f.utcH[j] >= s.forceExit && f.utcH[j] < 22)) {
          const jj = Math.max(j - 1, i0); res = ["time", f.t[jj], f.close[jj]]; break;
        }
        const slHit = r.dir === 1 ? f.low[j] <= r.sl : f.high[j] >= r.sl;
        const tpHit = r.dir === 1 ? f.high[j] >= r.tp : f.low[j] <= r.tp;
        if (slHit) { res = ["sl", f.t[j], r.sl]; break; }
        if (tpHit) { res = ["tp", f.t[j], r.tp]; break; }
      }
      if (!res && i0 + s.maxHold <= f.n) { j = i0 + s.maxHold - 1; res = ["time", f.t[j], f.close[j]]; }
      if (res) {
        [r.status, r.exitTime, r.exit] = res;
        r.R = (r.dir * (r.exit - r.entry)) / Math.abs(r.entry - r.sl);
      }
    }
    return journal;
  }

  function journalSummary(journal) {
    const done = journal.filter((r) => r.status !== "open"), open = journal.length - done.length;
    if (!done.length) return { closed: 0, open };
    const tp = done.filter((r) => r.status === "tp").length;
    let sumR = 0, brier = 0, avgP = 0;
    for (const r of done) { sumR += r.R; avgP += r.prob; brier += (r.prob - (r.status === "tp" ? 1 : 0)) ** 2; }
    return { closed: done.length, open, tpRate: tp / done.length, avgProb: avgP / done.length,
      sumR, expR: sumR / done.length, brier: brier / done.length };
  }

  function liveOutcomes(journal) {
    const out = {};
    for (const r of journal) if (r.status !== "open") (out[r.key] = out[r.key] || []).push({ time: r.exitTime, outcome: r.status });
    return out;
  }

  // ---------- dane demo (deterministyczne) ----------
  function demoBars(nowMs, maxBars) {
    const origin = Date.UTC(2026, 5, 1), end = Math.floor(nowMs / M5) * M5;
    let seed = 7 >>> 0;
    const rnd = () => { seed = (seed + 0x6D2B79F5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
    const t = [], o = [], h = [], l = [], c = [];
    let p = 3300, mu = 0;
    for (let ts = origin; ts < end; ts += M5) {
      const d = new Date(ts), hr = d.getUTCHours(), wd = d.getUTCDay();
      const vol = 0.00045 * (1 + 0.9 * [7, 8, 9, 13, 14, 15].includes(hr) - 0.4 * (hr <= 4));
      mu = 0.997 * mu + 0.0000025 * gauss();
      const op = p; p = p * Math.exp(mu + vol * gauss());
      const hi = Math.max(op, p) * (1 + Math.abs(gauss()) * vol * 0.6), lo = Math.min(op, p) * (1 - Math.abs(gauss()) * vol * 0.6);
      if (wd === 6 || (wd === 0 && hr < 22) || (wd === 5 && hr >= 21)) continue;
      t.push(ts); o.push(op); h.push(hi); l.push(lo); c.push(p);
    }
    const k = Math.max(0, t.length - maxBars);
    return { t: t.slice(k), o: Float64Array.from(o.slice(k)), h: Float64Array.from(h.slice(k)), l: Float64Array.from(l.slice(k)), c: Float64Array.from(c.slice(k)) };
  }

  const API = { tfFeatures, resample, ema, DEFAULTS, STRATEGIES, SESSIONS, M5, HOUR, DAY, buildFeatures, biasSummary, signalMask, simulate,
    stats, optimize, currentSetups, resolveJournal, journalSummary, liveOutcomes, demoBars, lotSize, configKey };
  if (typeof module !== "undefined" && module.exports) module.exports = API; else root.XauEngine = API;
})(typeof self !== "undefined" ? self : this);
