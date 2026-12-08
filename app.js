/* MapTap League dashboard. Everything is computed client-side from data.json. */
"use strict";

const WORLD_URL =
  "https://cdn.jsdelivr.net/gh/nvkelso/natural-earth-vector@v5.1.2/geojson/ne_110m_admin_0_countries.geojson";
// Natural Earth units we fold into the country a player would name (mirrors maptap_geo.A3_MERGE).
const A3_ALIAS = { SOL: "SOM", CYN: "CYP", ESB: "CYP", WSB: "CYP", KAS: "IND", KAB: "KAZ", USG: "CUB", ALD: "FIN" };
const CONTINENTS = ["Europe", "Asia", "Africa", "North America", "South America", "Oceania", "Antarctica"];
const MIN = { continent: 8, country: 3, crownCountry: 2, h2hContinent: 4 };

const S = {
  tab: "leaderboard",
  arg: null,
  range: "all",          // guess-based views: all | 90 | 30
  lbPeriod: null,        // week-start ISO or "all"
  lbFill: true,
  day: null,
  mapPlayer: "",
  mapMetric: "avg",
  regMetric: "rel",
  player: null,
  h2hA: null,
  h2hB: null,
  locQuery: "",
  locCont: "",
  locSort: { key: "date", dir: -1 },
  locLimit: 60,
};
let M = null;       // model
let WORLD = null;   // world geojson (lazy)

/* ---------------- utils ---------------- */
const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const median = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const sd = (a) => { const m = mean(a); return a.length > 1 ? Math.sqrt(mean(a.map((x) => (x - m) ** 2))) : null; };
const f1 = (v) => (v == null || Number.isNaN(v) ? "–" : v.toFixed(1));
const f0 = (v) => (v == null || Number.isNaN(v) ? "–" : Math.round(v).toLocaleString("en-US"));
const sgn = (v, d = 1) => (v == null || Number.isNaN(v) ? "–" : (v > 0.05 ? "+" : v < -0.05 ? "−" : "±") + Math.abs(v).toFixed(d));
const relCls = (v) => (v == null ? "" : v > 0.05 ? "pos" : v < -0.05 ? "neg" : "");
const pct = (v) => (v == null ? "–" : Math.round(v * 100) + "%");

const DAY = 864e5;
const toD = (s) => new Date(s + "T00:00:00Z");
const iso = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => iso(new Date(toD(s).getTime() + n * DAY));
const daysBetween = (a, b) => Math.round((toD(b) - toD(a)) / DAY);
const weekStart = (s) => addDays(s, -((toD(s).getUTCDay() + 6) % 7));
const fd = (s, o = { month: "short", day: "numeric" }) => toD(s).toLocaleDateString("en-US", { ...o, timeZone: "UTC" });
const fdw = (s) => fd(s, { weekday: "short", month: "short", day: "numeric" });
const weekLabel = (ws) => `${fd(ws)} – ${fd(addDays(ws, 6))}`;
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function bin(v, thresholds) {
  let i = 0;
  while (i < thresholds.length && v >= thresholds[i]) i++;
  return i;
}
const ROUND_T = [50, 70, 80, 88, 94, 99];
const AVG_T = [70, 78, 84, 88, 91, 94];
const REL_T = [-6, -3, -1, 1, 3, 6];
// Round scores are whole numbers; averages always show one decimal.
const cellQ = (v, t = ROUND_T) => (v == null ? "" : `<span class="cell" style="background:var(--q${bin(v, t)});color:var(--qt${bin(v, t)})">${t === ROUND_T && Number.isInteger(v) ? v : v.toFixed(1)}</span>`);
const cellD = (v) => (v == null ? `<span class="dim">–</span>` : `<span class="cell" style="background:var(--d${bin(v, REL_T)});color:var(--dt${bin(v, REL_T)})">${sgn(v)}</span>`);

/* ---------------- tooltip ---------------- */
const tip = {
  el: null,
  show(html, ev) {
    const el = this.el || (this.el = $("#tip"));
    el.innerHTML = html;
    el.hidden = false;
    this.move(ev);
  },
  move(ev) {
    const el = this.el;
    if (!el || el.hidden || !ev) return;
    const pad = 12, w = el.offsetWidth, h = el.offsetHeight;
    let x = ev.clientX + 14, y = ev.clientY + 14;
    if (x + w + pad > innerWidth) x = Math.max(pad, ev.clientX - w - 14);
    if (y + h + pad > innerHeight) y = Math.max(pad, ev.clientY - h - 14);
    el.style.left = x + "px";
    el.style.top = y + "px";
  },
  hide() { if (this.el) this.el.hidden = true; },
};
// On touch, pointerleave fires right after the tap: keep the tooltip until the next tap or scroll.
const tipLeave = (ev) => { if (ev.pointerType !== "touch") tip.hide(); };
addEventListener("scroll", () => tip.hide(), { passive: true });
document.addEventListener("pointerdown", (e) => { if (!e.target.closest("[data-tip],svg")) tip.hide(); });

/* ---------------- model ---------------- */
function buildModel(raw) {
  const players = raw.players.filter((p) => p.first).map((p) => p.name);
  const first = Object.fromEntries(raw.players.map((p) => [p.name, p.first]));
  const pnames = raw.players.map((p) => p.name);
  const locs = raw.locs.map((l, i) => ({ ...l, i, scores: [] }));
  const games = raw.games.map(([pi, date, final, rounds]) => ({ p: pnames[pi], date, final, rounds }));
  const guesses = [];
  for (const g of games) {
    const li = raw.dayLocs[g.date];
    if (!g.rounds || !li) continue;
    g.rounds.forEach((s, k) => {
      const loc = locs[li[k]];
      const gu = { p: g.p, s, loc, date: g.date, round: k + 1, game: g };
      guesses.push(gu);
      loc.scores.push(gu);
    });
  }
  for (const loc of locs) {
    const n = loc.scores.length, sum = loc.scores.reduce((a, g) => a + g.s, 0);
    loc.n = n;
    loc.mean = n ? sum / n : null;
    loc.scores.sort((a, b) => b.s - a.s);
    // leave-one-out: your guess vs everyone else's on the same place
    for (const g of loc.scores) g.rel = n > 1 ? g.s - (sum - g.s) / (n - 1) : null;
  }
  const dates = [...new Set(games.map((g) => g.date))].sort();
  const lastDate = dates[dates.length - 1];
  const today = raw.generated.slice(0, 10);
  const byDate = d3.group(games, (g) => g.date);
  const byPlayer = d3.group(games, (g) => g.p);
  const locDates = Object.keys(raw.dayLocs).sort();
  return { raw, players, first, locs, games, guesses, dates, lastDate, today, byDate, byPlayer, locDates, dayLocs: raw.dayLocs, missed: raw.missedDayScore };
}

function rangeStart() {
  if (S.range === "all") return "0000-00-00";
  return addDays(M.lastDate, -(+S.range) + 1);
}
const inRange = (d) => d >= rangeStart();
const rangeGuesses = () => (S.range === "all" ? M.guesses : M.guesses.filter((g) => inRange(g.date)));
const rangeLabel = () => ({ all: "all time", 90: "last 90 days", 30: "last 30 days" })[S.range];

/** Aggregate guesses by key -> {n, avg, rel, relN, hundreds} */
function agg(guesses, keyFn) {
  const m = new Map();
  for (const g of guesses) {
    const k = keyFn(g);
    if (k == null) continue;
    let a = m.get(k);
    if (!a) m.set(k, (a = { key: k, n: 0, sum: 0, relSum: 0, relN: 0, hundreds: 0, zeros: 0 }));
    a.n++;
    a.sum += g.s;
    if (g.rel != null) { a.relSum += g.rel; a.relN++; }
    if (g.s === 100) a.hundreds++;
  }
  for (const a of m.values()) { a.avg = a.sum / a.n; a.rel = a.relN ? a.relSum / a.relN : null; }
  return m;
}

/** Standings for [start, end]: avg final with missed days filled (fill=true), like the weekly cards. */
function standings(start, end, fill = true) {
  const games = M.games.filter((g) => g.date >= start && g.date <= end);
  const fillEnd = end < M.today ? end : addDays(M.today, -1); // today isn't over: only real games count
  const rows = new Map();
  const row = (p) => rows.get(p) || rows.set(p, { p, finals: [], real: [], filled: 0, hundreds: 0, rel: [] }).get(p);
  for (const g of games) {
    const r = row(g.p);
    r.finals.push(g.final);
    r.real.push(g);
    if (g.rounds) r.hundreds += g.rounds.filter((s) => s === 100).length;
  }
  if (fill) {
    const have = new Set(games.map((g) => g.p + "|" + g.date));
    for (const p of M.players) {
      const f = M.first[p];
      if (!f || f > fillEnd) continue;
      for (let d = start > f ? start : f; d <= fillEnd; d = addDays(d, 1)) {
        if (!have.has(p + "|" + d)) { const r = row(p); r.finals.push(M.missed); r.filled++; }
      }
    }
  }
  const relBy = agg(M.guesses.filter((g) => g.date >= start && g.date <= end), (g) => g.p);
  const out = [...rows.values()].map((r) => ({
    p: r.p,
    games: r.real.length,
    filled: r.filled,
    avg: mean(r.finals),
    median: median(r.real.map((g) => g.final)),
    best: r.real.length ? Math.max(...r.real.map((g) => g.final)) : null,
    total: r.finals.reduce((a, b) => a + b, 0),
    hundreds: r.hundreds,
    rel: relBy.get(r.p)?.rel ?? null,
    sd: sd(r.real.map((g) => g.final)),
    realGames: r.real,
  }));
  out.sort((a, b) => b.avg - a.avg || b.games - a.games);
  return out;
}

function allWeeks() {
  const out = [];
  for (let w = weekStart(M.dates[0]); w <= M.lastDate; w = addDays(w, 7)) out.push(w);
  return out.reverse();
}
const weekComplete = (ws) => addDays(ws, 6) < M.today;

function weeklyCrowns() {
  return allWeeks().filter(weekComplete).map((ws) => {
    const st = standings(ws, addDays(ws, 6), true).filter((r) => r.games > 0);
    return { ws, top: st.slice(0, 3) };
  }).filter((w) => w.top.length);
}

function streaks(p) {
  const ds = [...new Set((M.byPlayer.get(p) || []).map((g) => g.date))].sort();
  let best = 0, cur = 0, prev = null, bestEnd = null;
  for (const d of ds) {
    cur = prev && daysBetween(prev, d) === 1 ? cur + 1 : 1;
    if (cur > best) { best = cur; bestEnd = d; }
    prev = d;
  }
  const last = ds[ds.length - 1];
  const live = last && daysBetween(last, M.today) <= 1 ? cur : 0;
  return { best, bestEnd, current: live };
}

/* ---------------- shared controls ---------------- */
function seg(name, options, value) {
  return `<div class="seg" role="group" data-seg="${name}">${options
    .map(([v, l]) => `<button type="button" data-v="${esc(v)}" aria-pressed="${v === value}">${esc(l)}</button>`)
    .join("")}</div>`;
}
function playerSelect(id, value, { all = false, allLabel = "Everyone" } = {}) {
  return `<select id="${id}" aria-label="Player">${all ? `<option value="">${allLabel}</option>` : ""}${M.players
    .map((p) => `<option ${p === value ? "selected" : ""}>${esc(p)}</option>`).join("")}</select>`;
}
const rangeSeg = () => seg("range", [["all", "All time"], ["90", "90 days"], ["30", "30 days"]], S.range);
function bindSeg(root, name, fn) {
  root.querySelectorAll(`[data-seg="${name}"] button`).forEach((b) => b.addEventListener("click", () => fn(b.dataset.v)));
}

/** Sortable table. cols: {key,label,l?,html(row),val(row)}. */
function table(el, cols, rows, opt = {}) {
  const st = (el._sort ||= { key: opt.sortKey ?? null, dir: opt.sortDir ?? -1 });
  const sorted = st.key ? [...rows].sort((a, b) => {
    const c = cols.find((c) => c.key === st.key), va = c.val(a), vb = c.val(b);
    if (va == null && vb == null) return 0;
    if (va == null) return 1;
    if (vb == null) return -1;
    return (va < vb ? -1 : va > vb ? 1 : 0) * st.dir;
  }) : rows;
  const shown = opt.limit ? sorted.slice(0, opt.limit) : sorted;
  el.innerHTML = `<div class="tbl-wrap"><table class="${opt.sticky ? "sticky1" : ""}"><thead><tr>${cols.map((c) =>
    `<th class="${c.l ? "l" : ""} ${c.sm ? "sm-hide" : ""} ${c.val ? "sortable" : ""} ${st.key === c.key ? "sorted" + (st.dir > 0 ? " asc" : "") : ""}" data-k="${c.key}" ${c.title ? `title="${esc(c.title)}"` : ""}>${c.label}</th>`).join("")}</tr></thead>
    <tbody>${shown.map((r, i) => `<tr class="${opt.onRow ? "click" : ""}" data-i="${rows.indexOf(r)}">${cols.map((c) =>
      `<td class="${c.l ? "l" : ""} ${c.sm ? "sm-hide" : ""} ${c.cls || ""}">${c.html(r, i)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>
    ${opt.limit && sorted.length > opt.limit ? `<p class="muted small" style="text-align:center;margin:10px 0 0"><button class="more" type="button" style="border:1px solid var(--ring);background:var(--surface);border-radius:10px;padding:6px 14px;cursor:pointer">Show more (${sorted.length - opt.limit} left)</button></p>` : ""}
    ${!rows.length ? `<p class="empty">Nothing here yet.</p>` : ""}`;
  el.querySelectorAll("th.sortable").forEach((th) => th.addEventListener("click", () => {
    const k = th.dataset.k;
    st.dir = st.key === k ? -st.dir : (opt.ascDefault?.includes(k) ? 1 : -1);
    st.key = k;
    table(el, cols, rows, opt);
  }));
  if (opt.onRow) el.querySelectorAll("tbody tr").forEach((tr) => tr.addEventListener("click", (e) => opt.onRow(rows[+tr.dataset.i], e)));
  el.querySelector(".more")?.addEventListener("click", () => opt.onMore?.());
}

/* ---------------- chart primitives ---------------- */
function hbarPath(x0, x1, y, h, r) {
  const len = Math.abs(x1 - x0); r = Math.min(r, len, h / 2);
  return x1 >= x0
    ? `M${x0},${y}H${x1 - r}Q${x1},${y} ${x1},${y + r}V${y + h - r}Q${x1},${y + h} ${x1 - r},${y + h}H${x0}Z`
    : `M${x0},${y}H${x1 + r}Q${x1},${y} ${x1},${y + r}V${y + h - r}Q${x1},${y + h} ${x1 + r},${y + h}H${x0}Z`;
}
function vbarPath(x, w, y0, y1, r) {
  const len = Math.abs(y0 - y1); r = Math.min(r, len, w / 2);
  return y1 <= y0
    ? `M${x},${y0}V${y1 + r}Q${x},${y1} ${x + r},${y1}H${x + w - r}Q${x + w},${y1} ${x + w},${y1 + r}V${y0}Z`
    : `M${x},${y0}V${y1 - r}Q${x},${y1} ${x + r},${y1}H${x + w - r}Q${x + w},${y1} ${x + w},${y1 - r}V${y0}Z`;
}
const widthOf = (el) => Math.max(260, el.clientWidth || 600);

/** Horizontal bars. items: {label, value, tip?, color?}. diverging: zero-centered. */
function hbars(el, items, { diverging = false, fmt = f1, color = "var(--s1)", domain = null } = {}) {
  const W = widthOf(el), rowH = 30, barH = 16, labelW = Math.min(150, W * 0.34), valW = 52;
  const H = items.length * rowH + 4;
  const vals = items.map((d) => d.value);
  // diverging: leave a gutter left of the most negative bar for its value label
  const x = d3.scaleLinear().range([labelW + (diverging ? 46 : 0), W - valW]);
  if (diverging) { const m = Math.max(1, d3.max(vals, Math.abs)); x.domain(domain || [-m, m]); }
  else x.domain(domain || [0, d3.max(vals) || 1]);
  const svg = d3.create("svg").attr("viewBox", `0 0 ${W} ${H}`);
  if (diverging) svg.append("line").attr("x1", x(0)).attr("x2", x(0)).attr("y1", 0).attr("y2", H).style("stroke", "var(--axis)");
  const g = svg.selectAll("g").data(items).join("g").attr("transform", (d, i) => `translate(0,${i * rowH})`).attr("data-tip", 1);
  g.append("rect").attr("x", 0).attr("y", 0).attr("width", W).attr("height", rowH).style("fill", "transparent");
  g.append("text").attr("x", 0).attr("y", rowH / 2 + 4).text((d) => d.label).style("fill", "var(--ink)").style("font-size", "12.5px")
    .each(function () { const t = d3.select(this); let s = t.text(); while (this.getComputedTextLength?.() > labelW - 8 && s.length > 3) { s = s.slice(0, -2); t.text(s + "…"); } });
  const base = diverging ? x(0) : x.range()[0];
  g.append("path").attr("d", (d) => hbarPath(base, x(d.value), (rowH - barH) / 2, barH, 4))
    .style("fill", (d) => d.color || (diverging ? (d.value >= 0 ? "var(--d6)" : "var(--d0)") : color));
  g.append("text").attr("x", (d) => (diverging && d.value < 0 ? Math.min(x(d.value), base) - 6 : Math.max(x(d.value), base) + 6))
    .attr("text-anchor", (d) => (diverging && d.value < 0 ? "end" : "start"))
    .attr("y", rowH / 2 + 4).text((d) => (diverging ? sgn(d.value) : fmt(d.value))).style("fill", "var(--ink)")
    .style("font-variant-numeric", "tabular-nums");
  g.on("pointerenter pointermove", (ev, d) => d.tip && tip.show(d.tip, ev)).on("pointerleave", tipLeave);
  el.replaceChildren(svg.node());
}

/** Grouped columns. cats: [label]; series: [{name, color, values[]}] */
function columns(el, cats, series, { yDomain = null, fmt = f1, height = 200, tipFn = null } = {}) {
  const W = widthOf(el), H = height, m = { t: 12, r: 6, b: 24, l: 34 };
  const x0 = d3.scaleBand().domain(cats).range([m.l, W - m.r]).paddingInner(0.25).paddingOuter(0.1);
  const x1 = d3.scaleBand().domain(series.map((s) => s.name)).range([0, x0.bandwidth()]).padding(0.08);
  const all = series.flatMap((s) => s.values).filter((v) => v != null);
  const y = d3.scaleLinear().domain(yDomain || [0, d3.max(all) || 1]).nice().range([H - m.b, m.t]);
  const svg = d3.create("svg").attr("viewBox", `0 0 ${W} ${H}`);
  svg.append("g").attr("class", "gridline").attr("transform", `translate(${m.l},0)`)
    .call(d3.axisLeft(y).ticks(4).tickSize(-(W - m.l - m.r)).tickFormat(""));
  svg.append("g").attr("class", "axis").attr("transform", `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(4).tickSizeOuter(0)).call((g) => g.select(".domain").remove());
  svg.append("g").attr("class", "axis").attr("transform", `translate(0,${H - m.b})`).call(d3.axisBottom(x0).tickSizeOuter(0));
  const bw = Math.min(24, x1.bandwidth());
  const g = svg.append("g");
  cats.forEach((c, ci) => series.forEach((s) => {
    const v = s.values[ci];
    if (v == null) return;
    const xx = x0(c) + x1(s.name) + (x1.bandwidth() - bw) / 2;
    g.append("path").attr("d", vbarPath(xx, bw, y(y.domain()[0]), y(v), 4)).style("fill", s.color);
  }));
  // hover per category
  svg.append("g").selectAll("rect").data(cats).join("rect").attr("x", (c) => x0(c)).attr("y", m.t).attr("width", x0.bandwidth())
    .attr("height", H - m.t - m.b).style("fill", "transparent").attr("data-tip", 1)
    .on("pointerenter pointermove", (ev, c) => {
      const ci = cats.indexOf(c);
      tip.show(tipFn ? tipFn(ci) : `<div class="tt">${esc(c)}</div>${series.map((s) => `<div><i style="display:inline-block;width:9px;height:9px;border-radius:2px;background:${s.color};margin-right:6px"></i>${esc(s.name)}: <b>${fmt(s.values[ci])}</b></div>`).join("")}`, ev);
    }).on("pointerleave", tipLeave);
  el.replaceChildren(svg.node());
}

/** Line chart with crosshair. series: [{name, color, points:[{x:"YYYY-MM-DD", y}], width?}] */
function lineChart(el, series, { height = 220, fmt = f1, yLabel = "" } = {}) {
  const W = widthOf(el), H = height, m = { t: 12, r: 12, b: 24, l: 40 };
  const all = series.flatMap((s) => s.points);
  if (!all.length) { el.innerHTML = `<p class="empty">Not enough games yet.</p>`; return; }
  const x = d3.scaleUtc().domain(d3.extent(all, (p) => toD(p.x))).range([m.l, W - m.r]);
  const y = d3.scaleLinear().domain(d3.extent(all, (p) => p.y)).nice().range([H - m.b, m.t]);
  const svg = d3.create("svg").attr("viewBox", `0 0 ${W} ${H}`);
  svg.append("g").attr("class", "gridline").attr("transform", `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(4).tickSize(-(W - m.l - m.r)).tickFormat(""));
  svg.append("g").attr("class", "axis").attr("transform", `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(4).tickSizeOuter(0)).call((g) => g.select(".domain").remove());
  svg.append("g").attr("class", "axis").attr("transform", `translate(0,${H - m.b})`)
    .call(d3.axisBottom(x).ticks(Math.max(2, Math.floor(W / 110))).tickFormat(d3.utcFormat("%b %-d")).tickSizeOuter(0));
  const line = d3.line().x((p) => x(toD(p.x))).y((p) => y(p.y)).curve(d3.curveMonotoneX);
  for (const s of series) {
    svg.append("path").attr("d", line(s.points)).style("fill", "none").style("stroke", s.color)
      .style("stroke-width", s.width || 2).style("stroke-linejoin", "round").style("stroke-linecap", "round");
    const last = s.points[s.points.length - 1];
    if (last) svg.append("circle").attr("cx", x(toD(last.x))).attr("cy", y(last.y)).attr("r", 4).style("fill", s.color).style("stroke", "var(--surface)").style("stroke-width", 2);
  }
  const cross = svg.append("line").attr("y1", m.t).attr("y2", H - m.b).style("stroke", "var(--axis)").style("display", "none");
  const dots = series.map((s) => svg.append("circle").attr("r", 4).style("fill", s.color).style("stroke", "var(--surface)").style("stroke-width", 2).style("display", "none"));
  const lookup = series.map((s) => new Map(s.points.map((p) => [p.x, p])));
  const xs = [...new Set(all.map((p) => p.x))].sort();
  svg.append("rect").attr("x", m.l).attr("y", m.t).attr("width", W - m.l - m.r).attr("height", H - m.t - m.b).style("fill", "transparent").attr("data-tip", 1)
    .on("pointermove pointerenter", (ev) => {
      const [px] = d3.pointer(ev);
      const t = x.invert(px), ti = d3.bisectCenter(xs.map(toD), t), xv = xs[ti];
      cross.attr("x1", x(toD(xv))).attr("x2", x(toD(xv))).style("display", null);
      let html = `<div class="tt">${fdw(xv)}</div>`;
      series.forEach((s, i) => {
        const p = lookup[i].get(xv);
        dots[i].style("display", p ? null : "none");
        if (p) dots[i].attr("cx", x(toD(xv))).attr("cy", y(p.y));
        html += `<div><i style="display:inline-block;width:12px;height:3px;border-radius:2px;background:${s.color};margin-right:6px;vertical-align:3px"></i>${esc(s.name)}: <b>${p ? fmt(p.y) : "–"}</b></div>`;
      });
      tip.show(html, ev);
    })
    .on("pointerleave", (ev) => { if (ev.pointerType === "touch") return; cross.style("display", "none"); dots.forEach((d) => d.style("display", "none")); tip.hide(); });
  el.replaceChildren(svg.node());
}

function legend(items) {
  return `<div class="legend">${items.map(([name, color, line]) => `<span><i class="${line ? "line" : ""}" style="background:${color}"></i>${esc(name)}</span>`).join("")}</div>`;
}
function scaleLegend(kind) {
  const [t, v, labels] = kind === "rel"
    ? [REL_T, "d", ["worse than field", "better"]]
    : [AVG_T, "q", ["lower", "higher avg"]];
  return `<div class="scale"><span>${labels[0]}</span><span class="bins">${[...Array(t.length + 1).keys()].map((i) => `<span style="background:var(--${v}${i})" title="${i === 0 ? "< " + t[0] : i === t.length ? "≥ " + t[t.length - 1] : t[i - 1] + " to " + t[i]}"></span>`).join("")}</span><span>${labels[1]}</span></div>`;
}

/* ---------------- world map ---------------- */
async function loadWorld() {
  if (WORLD) return WORLD;
  const gj = await fetch(WORLD_URL).then((r) => r.json());
  for (const f of gj.features) {
    // d3 wants clockwise exterior rings; RFC 7946 files are counter-clockwise -> fix if inverted
    if (d3.geoArea(f) > 2 * Math.PI) {
      const g = f.geometry;
      if (g.type === "Polygon") g.coordinates.forEach((r) => r.reverse());
      else g.coordinates.forEach((p) => p.forEach((r) => r.reverse()));
    }
    const a3 = f.properties.ADM0_A3;
    f.a3 = A3_ALIAS[a3] || a3;
  }
  WORLD = gj;
  return gj;
}

/**
 * Draw a zoomable world map.
 * countryFill(a3) -> css color | null ; countryTip(a3, name) -> html
 * dots: [{lat,lng,color,r?,label?,tip}]
 */
function drawMap(el, opts) {
  const { countryFill = () => null, countryTip = null, dots = [], height = 0.5, numbered = false } = opts;
  if (!WORLD) {
    el.innerHTML = `<p class="empty">Loading map…</p>`;
    loadWorld().then(() => { if (el.isConnected) drawMap(el, opts); })
      .catch(() => { el.innerHTML = `<p class="empty">Couldn't load the world map.</p>`; });
    return;
  }
  const full = !!opts._full; // full-screen overlay: size the map to the screen instead of a fixed ratio
  const W = full ? Math.max(300, el.clientWidth || innerWidth) : 960;
  const H = full ? Math.max(300, el.clientHeight || innerHeight) : Math.round(W * height);
  const proj = d3.geoEqualEarth().fitExtent([[4, 4], [W - 4, H - 4]], { type: "Sphere" });
  const path = d3.geoPath(proj);
  const box = document.createElement("div");
  box.className = "mapbox";
  const svg = d3.select(box).append("svg").attr("viewBox", `0 0 ${W} ${H}`);
  const g = svg.append("g");
  g.append("path").attr("class", "sphere").attr("d", path({ type: "Sphere" }));
  g.append("g").selectAll("path").data(WORLD.features).join("path").attr("class", "country").attr("d", path)
    .style("fill", (f) => countryFill(f.a3) || "var(--nodata)")
    .on("pointerenter pointermove", (ev, f) => countryTip && tip.show(countryTip(f.a3, f.properties.NAME), ev))
    .on("pointerleave", tipLeave);
  const dg = g.append("g");
  const dotSel = dg.selectAll("circle").data(dots).join("circle").attr("class", "dot")
    .attr("cx", (d) => proj([d.lng, d.lat])[0]).attr("cy", (d) => proj([d.lng, d.lat])[1])
    .attr("r", (d) => d.r || 3.6).style("fill", (d) => d.color)
    .on("pointerenter pointermove", (ev, d) => { ev.stopPropagation(); tip.show(d.tip, ev); })
    .on("pointerleave", tipLeave);
  const labels = numbered ? dg.selectAll("text").data(dots).join("text")
    .attr("x", (d) => proj([d.lng, d.lat])[0]).attr("y", (d) => proj([d.lng, d.lat])[1] + 4)
    .attr("text-anchor", "middle").text((d) => d.label).style("fill", "#fff").style("font-size", "11px").style("font-weight", 700).style("pointer-events", "none") : null;
  const zoom = d3.zoom().scaleExtent([1, 14]).translateExtent([[0, 0], [W, H]]).on("zoom", (ev) => {
    const k = ev.transform.k;
    g.attr("transform", ev.transform);
    dotSel.attr("r", (d) => (d.r || 3.6) / Math.sqrt(k));
    labels?.style("font-size", 11 / Math.sqrt(k) + "px").attr("y", (d) => proj([d.lng, d.lat])[1] + 4 / Math.sqrt(k));
  });
  svg.call(zoom).on("dblclick.zoom", null);
  // Full screen starts zoomed in enough to use the screen (a portrait phone would otherwise
  // show a thin world strip), centered on Europe/Africa; pinch out to see everything.
  let home = d3.zoomIdentity;
  if (full) {
    const [[x0, y0], [x1, y1]] = path.bounds({ type: "Sphere" });
    const k = Math.min(2.5, Math.max(W / (x1 - x0), H / (y1 - y0)));
    const c = proj([15, 25]);
    home = d3.zoomIdentity.translate(W / 2, H / 2).scale(k).translate(-c[0], -c[1]);
    svg.call(zoom.transform, home);
  }
  const ctrl = document.createElement("div");
  ctrl.className = "map-ctrl";
  ctrl.innerHTML = `<button type="button" aria-label="Zoom in">+</button><button type="button" aria-label="Zoom out">−</button><button type="button" aria-label="Reset zoom">⟲</button>${full ? "" : `<button type="button" aria-label="Full screen" title="Full screen">⛶</button>`}`;
  const [bi, bo, br, bf] = ctrl.querySelectorAll("button");
  bi.onclick = () => svg.transition().duration(250).call(zoom.scaleBy, 1.8);
  bo.onclick = () => svg.transition().duration(250).call(zoom.scaleBy, 1 / 1.8);
  br.onclick = () => svg.transition().duration(250).call(zoom.transform, home);
  if (bf) bf.onclick = () => openFullMap(opts);
  box.appendChild(ctrl);
  el.replaceChildren(box);
}

/** Open the same map in a full-screen overlay. ✕ or Esc closes it. */
function openFullMap(opts) {
  tip.hide();
  const ov = document.createElement("div");
  ov.className = "mapfull";
  ov.setAttribute("role", "dialog");
  ov.setAttribute("aria-label", "Full screen map");
  ov.innerHTML = `<div class="mapfull-body"></div><button type="button" class="mapfull-close" aria-label="Close full screen map">✕</button>`;
  document.body.appendChild(ov);
  document.documentElement.classList.add("noscroll");
  const body = ov.querySelector(".mapfull-body");
  const draw = () => drawMap(body, { ...opts, _full: true });
  draw();
  // Redraw on rotation only (width change); height-only resizes are the mobile URL bar.
  let w = innerWidth;
  const onResize = () => { if (innerWidth !== w) { w = innerWidth; draw(); } };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  function close() {
    tip.hide();
    ov.remove();
    document.documentElement.classList.remove("noscroll");
    removeEventListener("resize", onResize);
    removeEventListener("keydown", onKey);
  }
  ov.querySelector(".mapfull-close").onclick = close;
  addEventListener("resize", onResize);
  addEventListener("keydown", onKey);
  ov.querySelector(".mapfull-close").focus();
}

function locTip(loc, highlight) {
  const rows = loc.scores.map((g) => `<tr${g.p === highlight ? ' style="font-weight:700"' : ""}><td class="l">${esc(g.p)}</td><td>${g.s}</td></tr>`).join("");
  return `<div class="tt">${esc(loc.name)}</div><div class="muted small">${esc(loc.country)}${loc.region && loc.region !== loc.country ? " · " + esc(loc.region) : ""} · ${esc(loc.continent)}</div>
  <div class="muted small">${fdw(loc.date)} · round ${loc.round} · field avg <b>${f1(loc.mean)}</b></div>
  ${rows ? `<table style="margin-top:4px">${rows}</table>` : ""}`;
}

/* ================= views ================= */

/* ---------- Leaderboard ---------- */
function viewLeaderboard(root) {
  const weeks = allWeeks();
  if (!S.lbPeriod) {
    const cur = weekStart(M.lastDate);
    const curDays = new Set(M.games.filter((g) => g.date >= cur).map((g) => g.date)).size;
    S.lbPeriod = curDays >= 2 || weeks.length < 2 ? cur : weeks[1];
  }
  const isAll = S.lbPeriod === "all";
  const start = isAll ? M.dates[0] : S.lbPeriod;
  const end = isAll ? M.lastDate : addDays(S.lbPeriod, 6);
  const fill = !isAll && S.lbFill;
  const rows = standings(start, end, fill).filter((r) => r.games > 0 || r.filled > 0);
  const live = !isAll && !weekComplete(S.lbPeriod);

  const opts = weeks.map((w, i) => `<option value="${w}" ${w === S.lbPeriod ? "selected" : ""}>${i === 0 ? "This week" : i === 1 ? "Last week" : "Week of " + fd(w)} · ${weekLabel(w)}</option>`).join("");
  root.innerHTML = `
  <div class="filters">
    <select id="lbPeriod" aria-label="Period">${opts}<option value="all" ${isAll ? "selected" : ""}>All-time</option></select>
    ${isAll ? "" : `<label class="label"><input type="checkbox" id="lbFill" ${S.lbFill ? "checked" : ""}> Missed days count as ${M.missed}</label>`}
    ${live ? `<span class="badge">in progress</span>` : ""}
  </div>
  <div class="grid cols-2">
    <div class="card">
      <header><h2>${isAll ? "All-time standings" : weekLabel(S.lbPeriod)}</h2><span class="muted small">avg final score${fill ? ", missed days = " + M.missed : ""}</span></header>
      <div id="podium"></div>
      <div id="lbTable"></div>
    </div>
    <div class="stack">
      <div class="card"><header><h2>${isAll ? "All-time awards" : "This period's awards"}</h2></header><div class="chips" id="awards"></div></div>
      <div class="card"><header><h2>Weekly crowns</h2><span class="muted small">completed weeks won</span></header><div class="chart" id="crownChart"></div><div id="crownList" style="margin-top:10px"></div></div>
    </div>
  </div>`;

  $("#lbPeriod", root).onchange = (e) => { S.lbPeriod = e.target.value; render(); };
  $("#lbFill", root)?.addEventListener("change", (e) => { S.lbFill = e.target.checked; render(); });

  const top = rows.slice(0, 3);
  $("#podium", root).innerHTML = top.length === 3 ? `<div class="podium">${[1, 0, 2].map((i) => `
    <div class="pod p${i + 1}">${i === 0 ? '<div class="crown">👑</div>' : ""}<div class="who">${esc(top[i].p)}</div><div class="avg num">${f1(top[i].avg)} avg</div><div class="block">${i + 1}</div></div>`).join("")}</div>` : "";

  table($("#lbTable", root), [
    { key: "rank", label: "#", html: (r) => `<span class="rank r${rows.indexOf(r) + 1}">${rows.indexOf(r) + 1}</span>`, cls: "rank" },
    { key: "p", label: "Player", l: 1, html: (r) => `<span class="pname">${esc(r.p)}</span>`, val: (r) => r.p.toLowerCase() },
    { key: "games", label: "Games", html: (r) => r.games + (r.filled ? `<span class="dim small"> +${r.filled}</span>` : ""), val: (r) => r.games, title: "real games (+ missed days filled)" },
    { key: "avg", label: "Avg", html: (r) => `<b>${f1(r.avg)}</b>`, val: (r) => r.avg },
    { key: "median", label: "Median", sm: 1, html: (r) => f1(r.median), val: (r) => r.median },
    { key: "best", label: "Best", sm: 1, html: (r) => f0(r.best), val: (r) => r.best },
    { key: "hundreds", label: "100s", html: (r) => r.hundreds || `<span class="dim">–</span>`, val: (r) => r.hundreds },
    { key: "rel", label: "vs field", html: (r) => `<span class="${relCls(r.rel)}">${sgn(r.rel)}</span>`, val: (r) => r.rel, title: "avg points per guess above/below everyone else on the same locations" },
  ], rows, { onRow: (r) => go("players", r.p) });

  // awards
  const pg = M.guesses.filter((g) => g.date >= start && g.date <= end);
  const real = rows.filter((r) => r.games > 0);
  const aw = [];
  const bestDay = d3.greatest(M.games.filter((g) => g.date >= start && g.date <= end), (g) => g.final);
  if (bestDay) aw.push(["🏆", "Best day", `${bestDay.p} · ${bestDay.final}`, fdw(bestDay.date)]);
  const mh = d3.greatest(real, (r) => r.hundreds);
  if (mh?.hundreds) aw.push(["🎯", "Most 100s", `${mh.p} · ${mh.hundreds}`, `${pct(mh.hundreds / (mh.games * 5))} of guesses`]);
  const cold = d3.least(pg, (g) => g.s);
  if (cold) aw.push(["🥶", "Coldest guess", `${cold.p} · ${cold.s}`, `${cold.loc.name} · ${fd(cold.date)}`]);
  const minG = isAll ? 20 : 3;
  const brain = d3.greatest(real.filter((r) => r.games >= minG && r.rel != null), (r) => r.rel);
  if (brain) aw.push(["🧠", "Beat the field", `${brain.p} · ${sgn(brain.rel)}`, "pts per guess vs everyone"]);
  const steady = d3.least(real.filter((r) => r.games >= (isAll ? 20 : 4) && r.sd != null), (r) => r.sd);
  if (steady) aw.push(["🧊", "Mr. Consistent", `${steady.p} · ±${f0(steady.sd)}`, "smallest day-to-day swing"]);
  const locs = [...new Set(pg.map((g) => g.loc))].filter((l) => l.n >= 3);
  const hard = d3.least(locs, (l) => l.mean);
  if (hard) aw.push(["💀", "Toughest round", hard.name, `field avg ${f1(hard.mean)} · ${fd(hard.date)}`]);
  const easy = d3.greatest(locs, (l) => l.mean);
  if (easy && !isAll) aw.push(["🍰", "Freebie", easy.name, `field avg ${f1(easy.mean)} · ${fd(easy.date)}`]);
  $("#awards", root).innerHTML = aw.map(([e, k, v, s]) => `<div class="chip"><span class="e">${e}</span><div style="min-width:0"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div><div class="s">${esc(s)}</div></div></div>`).join("") || `<p class="empty">No games yet.</p>`;

  // crowns
  const crowns = weeklyCrowns();
  const counts = d3.rollups(crowns, (v) => v.length, (w) => w.top[0].p).sort((a, b) => b[1] - a[1]);
  hbars($("#crownChart", root), counts.map(([p, n]) => ({
    label: p, value: n,
    tip: `<div class="tt">${esc(p)}: ${n} weekly win${n > 1 ? "s" : ""}</div>${crowns.filter((w) => w.top[0].p === p).map((w) => `<div class="small">${weekLabel(w.ws)} · ${f1(w.top[0].avg)}</div>`).join("")}`,
  })), { fmt: (v) => v, color: "var(--gold)" });
  const recent = crowns.slice(0, 8);
  table($("#crownList", root), [
    { key: "w", label: "Week", l: 1, html: (w) => weekLabel(w.ws) },
    { key: "1", label: "🥇", l: 1, html: (w) => `<b>${esc(w.top[0].p)}</b> <span class="dim small">${f1(w.top[0].avg)}</span>` },
    { key: "2", label: "🥈", l: 1, html: (w) => (w.top[1] ? `${esc(w.top[1].p)} <span class="dim small">${f1(w.top[1].avg)}</span>` : "") },
  ], recent, { onRow: (w) => { S.lbPeriod = w.ws; render(); scrollTo({ top: 0, behavior: "smooth" }); } });
}

/* ---------- Daily ---------- */
function viewDaily(root) {
  const days = M.locDates.filter((d) => M.byDate.has(d));
  if (!S.day || !days.includes(S.day)) S.day = days[days.length - 1];
  const i = days.indexOf(S.day);
  const li = M.dayLocs[S.day] || [];
  const locs = li.map((k) => M.locs[k]);
  const games = [...(M.byDate.get(S.day) || [])].sort((a, b) => b.final - a.final);
  root.innerHTML = `
  <div class="filters daynav">
    <button type="button" id="dPrev" ${i <= 0 ? "disabled" : ""} aria-label="Previous day">‹</button>
    <select id="dSel" aria-label="Day">${[...days].reverse().map((d) => `<option value="${d}" ${d === S.day ? "selected" : ""}>${fdw(d)}, ${d.slice(0, 4)}</option>`).join("")}</select>
    <button type="button" id="dNext" ${i >= days.length - 1 ? "disabled" : ""} aria-label="Next day">›</button>
  </div>
  <div class="card">
    <header><h2>${fd(S.day, { weekday: "long", month: "long", day: "numeric" })}</h2><span class="muted small">${games.length} player${games.length === 1 ? "" : "s"}</span></header>
    <div class="rounds-head">${locs.map((l, k) => `<div class="rh" data-tip="1" data-loc="${l.i}"><div class="n">Round ${k + 1} · ${esc(l.continent)}</div><div class="t">${esc(l.name)}</div><div class="a">field avg <b>${f1(l.mean)}</b></div></div>`).join("")}</div>
    <div id="dayTable"></div>
  </div>
  <div class="card" style="margin-top:14px"><header><h2>Where they were</h2><span class="muted small">numbers = round · hover for scores</span></header><div id="dayMap"></div></div>`;
  $("#dPrev", root).onclick = () => { S.day = days[i - 1]; render(); };
  $("#dNext", root).onclick = () => { S.day = days[i + 1]; render(); };
  $("#dSel", root).onchange = (e) => { S.day = e.target.value; render(); };
  root.querySelectorAll(".rh").forEach((el) => {
    el.addEventListener("pointerenter", (ev) => tip.show(locTip(M.locs[+el.dataset.loc]), ev));
    el.addEventListener("pointermove", (ev) => tip.move(ev));
    el.addEventListener("pointerleave", tipLeave);
  });
  const rows = games.map((g, k) => ({ ...g, rank: k + 1 }));
  const cols = [
    { key: "rank", label: "#", html: (r) => `<span class="rank r${r.rank}">${r.rank}</span>`, val: (r) => r.rank },
    { key: "p", label: "Player", l: 1, html: (r) => `<span class="pname">${esc(r.p)}</span>`, val: (r) => r.p.toLowerCase() },
    ...[0, 1, 2, 3, 4].map((k) => ({ key: "r" + k, label: `R${k + 1}`, cls: "heat", html: (r) => (r.rounds ? cellQ(r.rounds[k]) : "–"), val: (r) => r.rounds?.[k] })),
    { key: "final", label: "Final", html: (r) => `<b>${r.final}</b>`, val: (r) => r.final },
  ];
  table($("#dayTable", root), cols, rows, { sortKey: "final", onRow: (r) => go("players", r.p) });
  const tb = $("#dayTable tbody", root);
  if (tb && rows.length) tb.insertAdjacentHTML("beforeend", `<tr><td></td><td class="l muted">Field avg</td>${locs.map((l) => `<td class="heat">${cellQ(l.mean == null ? null : +l.mean.toFixed(1))}</td>`).join("")}<td class="muted">${f1(mean(games.map((g) => g.final)))}</td></tr>`);
  drawMap($("#dayMap", root), {
    height: 0.5, numbered: true,
    dots: locs.map((l, k) => ({ lat: l.lat, lng: l.lng, r: 8, label: k + 1, color: "var(--s1)", tip: locTip(l) })),
  });
}

/* ---------- Map ---------- */
function viewMap(root) {
  const P = S.mapPlayer;
  const metric = P ? S.mapMetric : "avg";
  const gs = rangeGuesses();
  const mine = P ? gs.filter((g) => g.p === P) : gs;
  const byC = agg(mine, (g) => g.loc.a3);
  const lead = new Map(); // a3 -> leader name (by rel, min 2 guesses)
  const byCP = agg(gs, (g) => g.loc.a3 + "|" + g.p);
  for (const a of byCP.values()) {
    if (a.n < MIN.crownCountry || a.rel == null) continue;
    const [c, p] = a.key.split("|");
    const cur = lead.get(c);
    if (!cur || a.rel > cur.rel) lead.set(c, { p, rel: a.rel, n: a.n });
  }
  const val = (a) => (metric === "rel" ? a.rel : a.avg);
  const fillFor = (a) => (a == null || val(a) == null ? null : metric === "rel" ? `var(--d${bin(val(a), REL_T)})` : `var(--q${bin(val(a), AVG_T)})`);
  const names = new Map(M.locs.map((l) => [l.a3, l.country]));
  root.innerHTML = `
  <div class="filters">
    ${playerSelect("mapP", P, { all: true, allLabel: "Everyone (field avg)" })}
    ${P ? seg("mmetric", [["avg", "Avg score"], ["rel", "vs field"]], metric) : ""}
    ${rangeSeg()}
  </div>
  <div class="card">
    <header><h2>${P ? esc(P) + (metric === "rel" ? " vs the field" : "'s avg per guess") : "Field avg per guess"}, by country</h2>${scaleLegend(metric)}</header>
    <p class="desc">Each dot is one round location. Countries are shaded by every guess made there. Zoom in for small islands, and hover or tap anything for scores.</p>
    <div id="worldMap"></div>
  </div>
  <div class="card" style="margin-top:14px"><header><h2>Countries</h2><span class="muted small">${rangeLabel()}</span></header><div id="ctyTable"></div></div>`;
  $("#mapP", root).onchange = (e) => { S.mapPlayer = e.target.value; render(); };
  bindSeg(root, "mmetric", (v) => { S.mapMetric = v; render(); });
  bindSeg(root, "range", (v) => { S.range = v; render(); });

  const locSet = new Map();
  for (const g of mine) locSet.set(g.loc, (locSet.get(g.loc) || []).concat(g));
  const dots = [...locSet.entries()].map(([loc, arr]) => {
    const v = metric === "rel" ? mean(arr.map((g) => g.rel).filter((x) => x != null)) : P ? arr[0].s : loc.mean;
    return {
      lat: loc.lat, lng: loc.lng,
      color: v == null ? "var(--field)" : metric === "rel" ? `var(--d${bin(v, REL_T)})` : `var(--q${bin(v, P ? ROUND_T : AVG_T)})`,
      tip: locTip(loc, P), v,
    };
  }).sort((a, b) => (b.v ?? 0) - (a.v ?? 0)); // best first, worst last: misses draw on top
  drawMap($("#worldMap", root), {
    countryFill: (a3) => fillFor(byC.get(a3)),
    countryTip: (a3, name) => {
      const a = byC.get(a3), L = lead.get(a3);
      if (!a) return `<div class="tt">${esc(names.get(a3) || name)}</div><div class="muted small">No rounds here yet</div>`;
      return `<div class="tt">${esc(names.get(a3) || name)}</div><div>${a.n} guess${a.n > 1 ? "es" : ""} · avg <b>${f1(a.avg)}</b>${P ? ` · vs field <b>${sgn(a.rel)}</b>` : ""}</div>${L ? `<div class="small muted">👑 ${esc(L.p)} (${sgn(L.rel)} over ${L.n})</div>` : ""}`;
    },
    dots,
  });

  const locsByC = d3.rollup(mine, (v) => new Set(v.map((g) => g.loc)).size, (g) => g.loc.a3);
  const contOf = new Map(M.locs.map((l) => [l.a3, l.continent]));
  const rows = [...byC.values()].map((a) => ({ ...a, name: names.get(a.key) || a.key, cont: contOf.get(a.key), lead: lead.get(a.key), locN: locsByC.get(a.key) }));
  const ctyCols = [
    { key: "name", label: "Country", l: 1, html: (r) => `<span class="pname">${esc(r.name)}</span>`, val: (r) => r.name },
    { key: "cont", label: "Continent", l: 1, sm: 1, html: (r) => `<span class="muted">${esc(r.cont)}</span>`, val: (r) => r.cont },
    { key: "locN", label: "Rounds", html: (r) => r.locN, val: (r) => r.locN },
    { key: "avg", label: P ? "Avg" : "Field avg", cls: "heat", html: (r) => cellQ(+r.avg.toFixed(1), AVG_T), val: (r) => r.avg },
    ...(P ? [{ key: "rel", label: "vs field", cls: "heat", html: (r) => cellD(r.rel), val: (r) => r.rel }] : []),
    { key: "lead", label: "👑 Best here", l: 1, html: (r) => (r.lead ? `${esc(r.lead.p)} <span class="dim small">${sgn(r.lead.rel)}</span>` : `<span class="dim">–</span>`), val: (r) => r.lead?.p },
  ];
  const el = $("#ctyTable", root);
  const draw = (limit) => table(el, ctyCols, rows, { sortKey: "locN", limit, onMore: () => draw(limit + 60) });
  draw(30);
}

/* ---------- Regions ---------- */
function viewRegions(root) {
  const metric = S.regMetric;
  const gs = rangeGuesses();
  const byPC = agg(gs, (g) => g.p + "|" + g.loc.continent);
  const byP = agg(gs, (g) => g.p);
  const locCount = d3.rollup(M.locs.filter((l) => l.n && inRange(l.date)), (v) => v.length, (l) => l.continent);
  const conts = CONTINENTS.filter((c) => (locCount.get(c) || 0) >= 3);
  const v = (a) => (a ? (metric === "rel" ? a.rel : a.avg) : null);
  const fmtV = (x) => (metric === "rel" ? sgn(x) : f1(x));
  root.innerHTML = `
  <div class="filters">${seg("rmetric", [["rel", "vs field"], ["avg", "Avg score"]], metric)} ${rangeSeg()}</div>
  <p class="muted small" style="margin:-4px 0 12px">${metric === "rel" ? "<b>vs field</b> = how many points per guess you beat everyone else by on the same locations, so it isn't skewed by which days you happened to play." : "Raw average points per guess (0–100)."} You need at least ${MIN.continent} guesses in a continent to qualify.</p>
  <div class="crowns" id="crowns"></div>
  <div class="card" style="margin-top:14px"><header><h2>Player × continent</h2>${scaleLegend(metric)}</header><div id="heat"></div></div>
  <div class="grid cols-2" style="margin-top:14px">
    <div class="card"><header><h2>Country kings</h2><span class="muted small">countries with ${MIN.country}+ rounds · leader needs ${MIN.crownCountry}+ guesses there</span></header><div id="kings"></div></div>
    <div class="card"><header><h2>US states</h2><span class="muted small">every state that's come up</span></header><div id="states"></div></div>
  </div>`;
  bindSeg(root, "rmetric", (x) => { S.regMetric = x; render(); });
  bindSeg(root, "range", (x) => { S.range = x; render(); });

  const EMO = { Europe: "🏰", Asia: "🏯", Africa: "🦁", "North America": "🗽", "South America": "🦜", Oceania: "🦘", Antarctica: "🐧" };
  $("#crowns", root).innerHTML = conts.map((c) => {
    const ranked = M.players.map((p) => ({ p, a: byPC.get(p + "|" + c) })).filter((x) => x.a && x.a.n >= MIN.continent && v(x.a) != null)
      .sort((a, b) => v(b.a) - v(a.a));
    const w = ranked[0];
    return `<div class="crowncard"><div class="c"><span>${EMO[c] || "🌐"} ${esc(c)}</span><span>${locCount.get(c)} rounds</span></div>
      <div class="w">${w ? "👑 " + esc(w.p) : '<span class="muted">No qualifier yet</span>'}</div>
      ${w ? `<div class="muted small">${fmtV(v(w.a))} ${metric === "rel" ? "pts/guess vs field" : "avg"} · ${w.a.n} guesses</div>` : ""}
      ${ranked.length > 1 ? `<ol start="2">${ranked.slice(1, 4).map((x) => `<li>${esc(x.p)} <span class="num">${fmtV(v(x.a))}</span></li>`).join("")}</ol>` : ""}</div>`;
  }).join("");

  const prow = M.players.filter((p) => byP.has(p)).map((p) => ({ p, all: byP.get(p), ...Object.fromEntries(conts.map((c) => [c, byPC.get(p + "|" + c)])) }));
  table($("#heat", root), [
    { key: "p", label: "Player", l: 1, html: (r) => `<span class="pname">${esc(r.p)}</span>`, val: (r) => r.p.toLowerCase() },
    { key: "all", label: "Overall", cls: "heat", html: (r) => (metric === "rel" ? cellD(r.all.rel) : cellQ(+r.all.avg.toFixed(1), AVG_T)), val: (r) => v(r.all) },
    ...conts.map((c) => ({
      key: c, label: c.replace("North America", "N. America").replace("South America", "S. America"), cls: "heat",
      html: (r) => { const a = r[c]; if (!a || a.n < MIN.continent) return `<span class="dim" title="${a ? a.n : 0} guesses">–</span>`; return metric === "rel" ? cellD(a.rel) : cellQ(+a.avg.toFixed(1), AVG_T); },
      val: (r) => (r[c] && r[c].n >= MIN.continent ? v(r[c]) : null),
    })),
  ], prow, { sortKey: "all", sticky: 1, onRow: (r) => go("players", r.p) });

  // country kings
  const byCP = agg(gs, (g) => g.loc.a3 + "|" + g.p);
  const ctyLocs = d3.group(M.locs.filter((l) => l.n && inRange(l.date)), (l) => l.a3);
  const kings = [...ctyLocs.entries()].filter(([, ls]) => ls.length >= MIN.country).map(([a3, ls]) => {
    const ranked = M.players.map((p) => ({ p, a: byCP.get(a3 + "|" + p) })).filter((x) => x.a && x.a.n >= MIN.crownCountry && v(x.a) != null).sort((a, b) => v(b.a) - v(a.a));
    return { a3, name: ls[0].country, n: ls.length, fieldAvg: mean(ls.flatMap((l) => l.scores.map((g) => g.s))), k: ranked[0], r2: ranked[1] };
  });
  table($("#kings", root), [
    { key: "name", label: "Country", l: 1, html: (r) => `<span class="pname">${esc(r.name)}</span>`, val: (r) => r.name },
    { key: "n", label: "Rounds", html: (r) => r.n, val: (r) => r.n },
    { key: "fieldAvg", label: "Field", html: (r) => f1(r.fieldAvg), val: (r) => r.fieldAvg },
    { key: "k", label: "👑", l: 1, html: (r) => (r.k ? `<b>${esc(r.k.p)}</b> <span class="dim small">${fmtV(v(r.k.a))}</span>` : "–"), val: (r) => r.k?.p },
    { key: "r2", label: "2nd", l: 1, sm: 1, html: (r) => (r.r2 ? `${esc(r.r2.p)} <span class="dim small">${fmtV(v(r.r2.a))}</span>` : ""), val: (r) => r.r2?.p },
  ], kings, { sortKey: "n" });

  // US states
  const us = gs.filter((g) => g.loc.a3 === "USA");
  const byS = agg(us, (g) => g.loc.region);
  const bySP = agg(us, (g) => g.loc.region + "|" + g.p);
  const srows = [...byS.values()].map((a) => {
    const ranked = M.players.map((p) => ({ p, a: bySP.get(a.key + "|" + p) })).filter((x) => x.a && v(x.a) != null).sort((x, y) => v(y.a) - v(x.a) || y.a.n - x.a.n);
    return { st: a.key, n: new Set(us.filter((g) => g.loc.region === a.key).map((g) => g.loc)).size, avg: a.avg, k: ranked[0] };
  });
  table($("#states", root), [
    { key: "st", label: "State", l: 1, html: (r) => `<span class="pname">${esc(r.st)}</span>`, val: (r) => r.st },
    { key: "n", label: "Rounds", html: (r) => r.n, val: (r) => r.n },
    { key: "avg", label: "Field", html: (r) => f1(r.avg), val: (r) => r.avg },
    { key: "k", label: "👑", l: 1, html: (r) => (r.k ? `<b>${esc(r.k.p)}</b> <span class="dim small">${fmtV(v(r.k.a))}</span>` : "–"), val: (r) => r.k?.p },
  ], srows, { sortKey: "n" });
}

/* ---------- Players ---------- */
function viewPlayers(root) {
  if (S.arg && M.players.includes(S.arg)) S.player = S.arg;
  if (!S.player) S.player = standings(M.dates[0], M.lastDate, false)[0]?.p || M.players[0];
  const P = S.player;
  const games = (M.byPlayer.get(P) || []).slice().sort((a, b) => (a.date < b.date ? -1 : 1));
  const gsAll = rangeGuesses();
  const mine = gsAll.filter((g) => g.p === P);
  const myGames = games.filter((g) => inRange(g.date));
  const st = streaks(P);
  const span = daysBetween(M.first[P], M.lastDate) + 1;
  const allRank = standings(M.dates[0], M.lastDate, false);
  const rk = allRank.findIndex((r) => r.p === P) + 1;
  const me = agg(mine, () => 1).get(1);
  const field = agg(gsAll, () => 1).get(1);
  const crowns = weeklyCrowns().filter((w) => w.top[0].p === P).length;
  const best = d3.greatest(myGames, (g) => g.final);

  root.innerHTML = `
  <div class="filters">${playerSelect("pSel", P)} ${rangeSeg()}</div>
  <div class="tiles">
    <div class="tile"><div class="k">Avg final</div><div class="v">${f1(mean(myGames.map((g) => g.final)))}</div><div class="s">#${rk} all-time of ${allRank.length}</div></div>
    <div class="tile"><div class="k">Per guess</div><div class="v">${f1(me?.avg)}</div><div class="s">field ${f1(field?.avg)}</div></div>
    <div class="tile"><div class="k">vs field</div><div class="v ${relCls(me?.rel)}">${sgn(me?.rel)}</div><div class="s">pts per guess</div></div>
    <div class="tile"><div class="k">Games</div><div class="v">${myGames.length}</div><div class="s">${pct(games.length / span)} attendance since ${fd(M.first[P])}</div></div>
    <div class="tile"><div class="k">100s</div><div class="v">${me?.hundreds ?? 0}</div><div class="s">${pct(me ? me.hundreds / me.n : null)} of guesses</div></div>
    <div class="tile"><div class="k">Best day</div><div class="v">${best ? best.final : "–"}</div><div class="s">${best ? fdw(best.date) : ""}</div></div>
    <div class="tile"><div class="k">Streak</div><div class="v">${st.current} 🔥</div><div class="s">longest ${st.best} days</div></div>
    <div class="tile"><div class="k">Weekly crowns</div><div class="v">${crowns} 👑</div><div class="s">completed weeks won</div></div>
  </div>
  <div class="grid cols-2" style="margin-top:14px">
    <div class="card"><header><h2>Form</h2><span class="muted small">7-game rolling avg final</span></header>${legend([[P, "var(--s1)", 1], ["Field", "var(--field)", 1]])}<div class="chart" id="form"></div></div>
    <div class="card"><header><h2>By continent</h2><span class="muted small">pts per guess vs field</span></header><div class="chart" id="pcont"></div></div>
    <div class="card"><header><h2>Best countries</h2><span class="muted small">vs field · ${MIN.country}+ guesses</span></header><div id="pbest"></div></div>
    <div class="card"><header><h2>Worst countries</h2><span class="muted small">vs field · ${MIN.country}+ guesses</span></header><div id="pworst"></div></div>
    <div class="card"><header><h2>By round</h2><span class="muted small">avg points per guess, rounds 1 to 5</span></header>${legend([[P, "var(--s1)"], ["Field", "var(--field)"]])}<div class="chart" id="pround"></div></div>
    <div class="card"><header><h2>Guess distribution</h2><span class="muted small">how many guesses landed in each band</span></header><div class="chart" id="phist"></div></div>
    <div class="card"><header><h2>Signature 100s</h2><span class="muted small">nailed it where the field struggled</span></header><div id="pnail"></div></div>
    <div class="card"><header><h2>Worst misses</h2><span class="muted small">furthest below the field</span></header><div id="pmiss"></div></div>
  </div>`;
  $("#pSel", root).onchange = (e) => go("players", e.target.value);
  bindSeg(root, "range", (x) => { S.range = x; render(); });

  // form
  const roll = (arr, k = 7) => arr.map((d, i) => ({ x: d.x, y: mean(arr.slice(Math.max(0, i - k + 1), i + 1).map((z) => z.y)) }));
  const mineF = roll(myGames.map((g) => ({ x: g.date, y: g.final })));
  const fieldDays = M.dates.filter(inRange).map((d) => ({ x: d, y: mean((M.byDate.get(d) || []).map((g) => g.final)) }));
  lineChart($("#form", root), [{ name: "Field", color: "var(--field)", points: roll(fieldDays) }, { name: P, color: "var(--s1)", points: mineF }]);

  // continents
  const byCont = agg(mine, (g) => g.loc.continent);
  hbars($("#pcont", root), CONTINENTS.filter((c) => byCont.get(c)?.n >= 3 && byCont.get(c).rel != null).map((c) => {
    const a = byCont.get(c);
    return { label: c, value: a.rel, tip: `<div class="tt">${esc(c)}</div>${a.n} guesses · avg <b>${f1(a.avg)}</b> · vs field <b>${sgn(a.rel)}</b>` };
  }), { diverging: true });

  const byCty = [...agg(mine, (g) => g.loc.a3).values()].filter((a) => a.n >= MIN.country && a.rel != null)
    .map((a) => ({ ...a, name: M.locs.find((l) => l.a3 === a.key).country }));
  const ctyCols = [
    { key: "name", label: "Country", l: 1, html: (r) => esc(r.name) },
    { key: "n", label: "Guesses", html: (r) => r.n },
    { key: "avg", label: "Avg", html: (r) => f1(r.avg) },
    { key: "rel", label: "vs field", cls: "heat", html: (r) => cellD(r.rel) },
  ];
  table($("#pbest", root), ctyCols, [...byCty].sort((a, b) => b.rel - a.rel).slice(0, 6));
  table($("#pworst", root), ctyCols, [...byCty].sort((a, b) => a.rel - b.rel).slice(0, 6));

  // by round
  const myR = agg(mine, (g) => g.round), fR = agg(gsAll, (g) => g.round);
  columns($("#pround", root), ["R1", "R2", "R3", "R4", "R5"], [
    { name: P, color: "var(--s1)", values: [1, 2, 3, 4, 5].map((r) => myR.get(r)?.avg ?? null) },
    { name: "Field", color: "var(--field)", values: [1, 2, 3, 4, 5].map((r) => fR.get(r)?.avg ?? null) },
  ], { yDomain: [Math.max(0, Math.floor((d3.min([...myR.values(), ...fR.values()], (a) => a.avg) || 50) / 10) * 10 - 10), 100] });

  // histogram
  const bands = [["0–49", 0, 49], ["50–69", 50, 69], ["70–79", 70, 79], ["80–89", 80, 89], ["90–94", 90, 94], ["95–99", 95, 99], ["100", 100, 100]];
  const counts = bands.map(([, lo, hi]) => mine.filter((g) => g.s >= lo && g.s <= hi).length);
  columns($("#phist", root), bands.map((b) => b[0]), [{ name: P, color: "var(--s1)", values: counts }], {
    fmt: (v) => v, tipFn: (i) => `<div class="tt">${bands[i][0]} points</div>${counts[i]} guesses (${pct(counts[i] / (mine.length || 1))})`,
  });

  const nails = mine.filter((g) => g.s === 100 && g.loc.n > 1).sort((a, b) => b.rel - a.rel).slice(0, 6);
  const gcols = [
    { key: "loc", label: "Location", l: 1, html: (g) => `<span class="loc-name">${esc(g.loc.name)}</span>`, cls: "loc-name" },
    { key: "d", label: "Date", html: (g) => fd(g.date) },
    { key: "s", label: "You", html: (g) => `<b>${g.s}</b>` },
    { key: "f", label: "Field", html: (g) => f1(g.loc.mean) },
  ];
  table($("#pnail", root), gcols, nails, { onRow: (g) => { S.day = g.date; go("daily"); } });
  table($("#pmiss", root), gcols, mine.filter((g) => g.rel != null).sort((a, b) => a.rel - b.rel).slice(0, 6), { onRow: (g) => { S.day = g.date; go("daily"); } });
}

/* ---------- Head-to-head ---------- */
function viewH2H(root) {
  const ranked = standings(M.dates[0], M.lastDate, false).map((r) => r.p);
  S.h2hA ||= ranked[0];
  S.h2hB ||= ranked[1];
  if (S.h2hA === S.h2hB) S.h2hB = ranked.find((p) => p !== S.h2hA);
  const A = S.h2hA, B = S.h2hB;
  const ga = new Map((M.byPlayer.get(A) || []).filter((g) => inRange(g.date)).map((g) => [g.date, g]));
  const shared = (M.byPlayer.get(B) || []).filter((g) => ga.has(g.date)).map((gb) => ({ date: gb.date, a: ga.get(gb.date), b: gb })).sort((x, y) => (x.date < y.date ? -1 : 1));
  const wa = shared.filter((d) => d.a.final > d.b.final).length, wb = shared.filter((d) => d.b.final > d.a.final).length, ties = shared.length - wa - wb;
  const margin = mean(shared.map((d) => d.a.final - d.b.final));
  // guess-level on shared locations
  const sg = rangeGuesses();
  const gA = new Map(sg.filter((g) => g.p === A).map((g) => [g.loc, g]));
  const pairs = sg.filter((g) => g.p === B && gA.has(g.loc)).map((g) => ({ loc: g.loc, a: gA.get(g.loc).s, b: g.s }));
  const ra = pairs.filter((p) => p.a > p.b).length, rb = pairs.filter((p) => p.b > p.a).length;
  let streak = 0, who = null;
  for (let i = shared.length - 1; i >= 0; i--) {
    const w = shared[i].a.final > shared[i].b.final ? A : shared[i].b.final > shared[i].a.final ? B : null;
    if (!w) break;
    if (!who) who = w;
    if (w !== who) break;
    streak++;
  }
  root.innerHTML = `
  <div class="filters">${playerSelect("hA", A)} <span class="muted">vs</span> ${playerSelect("hB", B)} ${rangeSeg()}</div>
  <div class="tiles">
    <div class="tile"><div class="k">Daily record</div><div class="v">${wa}–${wb}${ties ? "–" + ties : ""}</div><div class="s">${esc(A)} first · ${shared.length} shared days</div></div>
    <div class="tile"><div class="k">Avg margin</div><div class="v ${relCls(margin)}">${sgn(margin)}</div><div class="s">${esc(A)}'s final minus ${esc(B)}'s</div></div>
    <div class="tile"><div class="k">Round-by-round</div><div class="v">${ra}–${rb}</div><div class="s">closer guess on the same location</div></div>
    <div class="tile"><div class="k">Current streak</div><div class="v">${streak ? streak : "–"}</div><div class="s">${who ? esc(who) + " in a row" : "tied last time"}</div></div>
  </div>
  <div class="grid cols-2" style="margin-top:14px">
    <div class="card"><header><h2>Daily margin</h2><span class="muted small">bar = who won the day, and by how much</span></header>${legend([[A + " won", "var(--s1)"], [B + " won", "var(--s2)"]])}<div class="chart" id="hTimeline"></div></div>
    <div class="card"><header><h2>By continent</h2><span class="muted small">avg pts per guess on shared locations</span></header>${legend([[A, "var(--s1)"], [B, "var(--s2)"]])}<div class="chart" id="hCont"></div></div>
    <div class="card"><header><h2>${esc(A)}'s biggest wins</h2></header><div id="hBigA"></div></div>
    <div class="card"><header><h2>${esc(B)}'s biggest wins</h2></header><div id="hBigB"></div></div>
  </div>`;
  $("#hA", root).onchange = (e) => { S.h2hA = e.target.value; render(); };
  $("#hB", root).onchange = (e) => { S.h2hB = e.target.value; render(); };
  bindSeg(root, "range", (x) => { S.range = x; render(); });

  // timeline (diverging columns)
  const el = $("#hTimeline", root);
  if (!shared.length) el.innerHTML = `<p class="empty">No shared days yet.</p>`;
  else {
    const W = widthOf(el), H = 200, m = { t: 10, r: 6, b: 22, l: 38 };
    const x = d3.scaleBand().domain(shared.map((d) => d.date)).range([m.l, W - m.r]).paddingInner(0.2);
    const ext = d3.max(shared, (d) => Math.abs(d.a.final - d.b.final)) || 1;
    const y = d3.scaleLinear().domain([-ext, ext]).nice().range([H - m.b, m.t]);
    const svg = d3.create("svg").attr("viewBox", `0 0 ${W} ${H}`);
    svg.append("g").attr("class", "gridline").attr("transform", `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(4).tickSize(-(W - m.l - m.r)).tickFormat(""));
    svg.append("g").attr("class", "axis").attr("transform", `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(4).tickFormat((v) => Math.abs(v))).call((g) => g.select(".domain").remove());
    svg.append("line").attr("x1", m.l).attr("x2", W - m.r).attr("y1", y(0)).attr("y2", y(0)).style("stroke", "var(--axis)");
    const bw = Math.min(24, x.bandwidth());
    svg.append("g").selectAll("path").data(shared).join("path")
      .attr("d", (d) => vbarPath(x(d.date) + (x.bandwidth() - bw) / 2, bw, y(0), y(d.a.final - d.b.final), Math.min(4, bw / 2)))
      .style("fill", (d) => (d.a.final >= d.b.final ? "var(--s1)" : "var(--s2)"));
    const ticks = shared.filter((d, i) => i % Math.ceil(shared.length / Math.max(2, Math.floor(W / 90))) === 0).map((d) => d.date);
    svg.append("g").attr("class", "axis").attr("transform", `translate(0,${H - m.b})`).call(d3.axisBottom(x).tickValues(ticks).tickFormat((d) => fd(d)).tickSize(0)).call((g) => g.select(".domain").remove());
    svg.append("g").selectAll("rect").data(shared).join("rect").attr("x", (d) => x(d.date)).attr("width", x.step()).attr("y", m.t).attr("height", H - m.t - m.b).style("fill", "transparent").attr("data-tip", 1)
      .on("pointerenter pointermove", (ev, d) => tip.show(`<div class="tt">${fdw(d.date)}</div><div>${esc(A)}: <b>${d.a.final}</b></div><div>${esc(B)}: <b>${d.b.final}</b></div>`, ev))
      .on("pointerleave", tipLeave)
      .on("click", (ev, d) => { S.day = d.date; go("daily"); });
    el.replaceChildren(svg.node());
  }

  const byC = d3.rollup(pairs, (v) => ({ n: v.length, a: mean(v.map((p) => p.a)), b: mean(v.map((p) => p.b)) }), (p) => p.loc.continent);
  const cs = CONTINENTS.filter((c) => byC.get(c)?.n >= MIN.h2hContinent);
  columns($("#hCont", root), cs.map((c) => c.replace("North America", "N. Am.").replace("South America", "S. Am.")), [
    { name: A, color: "var(--s1)", values: cs.map((c) => byC.get(c).a) },
    { name: B, color: "var(--s2)", values: cs.map((c) => byC.get(c).b) },
  ], { yDomain: [Math.max(0, Math.floor(d3.min(cs.flatMap((c) => [byC.get(c).a, byC.get(c).b])) / 10) * 10 - 10 || 0), 100],
    tipFn: (i) => { const d = byC.get(cs[i]); return `<div class="tt">${esc(cs[i])}</div>${d.n} shared guesses<div>${esc(A)}: <b>${f1(d.a)}</b></div><div>${esc(B)}: <b>${f1(d.b)}</b></div>`; } });

  const bigCols = (X) => [
    { key: "d", label: "Day", l: 1, html: (d) => fdw(d.date) },
    { key: "m", label: "Margin", html: (d) => `<b>${Math.abs(d.a.final - d.b.final)}</b>` },
    { key: "s", label: "Score", html: (d) => (X === A ? `${d.a.final}–${d.b.final}` : `${d.b.final}–${d.a.final}`) },
  ];
  table($("#hBigA", root), bigCols(A), shared.filter((d) => d.a.final > d.b.final).sort((x, y) => (y.a.final - y.b.final) - (x.a.final - x.b.final)).slice(0, 5), { onRow: (d) => { S.day = d.date; go("daily"); } });
  table($("#hBigB", root), bigCols(B), shared.filter((d) => d.b.final > d.a.final).sort((x, y) => (y.b.final - y.a.final) - (x.b.final - x.a.final)).slice(0, 5), { onRow: (d) => { S.day = d.date; go("daily"); } });
}

/* ---------- Locations ---------- */
function viewLocations(root) {
  const all = M.locs.filter((l) => l.n && inRange(l.date));
  const q = S.locQuery.trim().toLowerCase();
  const rows = all.filter((l) => (!S.locCont || l.continent === S.locCont) &&
    (!q || (l.name + " " + l.country + " " + l.region).toLowerCase().includes(q)));
  const minN = Math.min(5, M.players.length);
  const enough = all.filter((l) => l.n >= minN);
  root.innerHTML = `
  <div class="grid cols-2">
    <div class="card"><header><h2>💀 Hardest ever</h2><span class="muted small">lowest field avg · ${minN}+ players</span></header><div id="hardest"></div></div>
    <div class="card"><header><h2>🍰 Easiest ever</h2><span class="muted small">highest field avg · ${minN}+ players</span></header><div id="easiest"></div></div>
  </div>
  <div class="card" style="margin-top:14px">
    <header><h2>Every round</h2><span class="muted small">${rows.length} of ${all.length} locations · tap a row for that day</span></header>
    <div class="filters">
      <input type="search" id="lq" placeholder="Search places, countries…" value="${esc(S.locQuery)}" aria-label="Search locations">
      <select id="lc" aria-label="Continent"><option value="">All continents</option>${CONTINENTS.concat("Ocean").filter((c) => all.some((l) => l.continent === c)).map((c) => `<option ${c === S.locCont ? "selected" : ""}>${c}</option>`).join("")}</select>
      ${rangeSeg()}
    </div>
    <div id="locTable"></div>
  </div>`;
  const lq = $("#lq", root);
  lq.oninput = () => { S.locQuery = lq.value; S.locLimit = 60; drawTable(); };
  $("#lc", root).onchange = (e) => { S.locCont = e.target.value; S.locLimit = 60; render(); };
  bindSeg(root, "range", (x) => { S.range = x; render(); });
  const mini = [
    { key: "n", label: "Location", l: 1, cls: "loc-name", html: (l) => `<span class="pname">${esc(l.name)}</span><div class="muted small">${fd(l.date)} · R${l.round}</div>` },
    { key: "m", label: "Field", cls: "heat", html: (l) => cellQ(+l.mean.toFixed(1), AVG_T) },
    { key: "b", label: "Best", l: 1, html: (l) => `${esc(l.scores[0].p)} <span class="dim small">${l.scores[0].s}</span>` },
  ];
  const toDay = (l) => { S.day = l.date; go("daily"); };
  table($("#hardest", root), mini, [...enough].sort((a, b) => a.mean - b.mean).slice(0, 8), { onRow: toDay });
  table($("#easiest", root), mini, [...enough].sort((a, b) => b.mean - a.mean).slice(0, 8), { onRow: toDay });

  function drawTable() {
    const q2 = S.locQuery.trim().toLowerCase();
    const rs = all.filter((l) => (!S.locCont || l.continent === S.locCont) && (!q2 || (l.name + " " + l.country + " " + l.region).toLowerCase().includes(q2)));
    const el = $("#locTable", root);
    if (el._sort) S.locSort = { ...el._sort }; // keep a header-click sort across searches
    el._sort = { key: S.locSort.key, dir: S.locSort.dir };
    table(el, [
      { key: "date", label: "Date", l: 1, html: (l) => `${fd(l.date)} <span class="dim small">R${l.round}</span>`, val: (l) => l.date + l.round },
      { key: "name", label: "Location", l: 1, cls: "loc-name", html: (l) => `<span class="pname">${esc(l.name)}</span><div class="muted small">${esc(l.country)} · ${esc(l.continent)}</div>`, val: (l) => l.name.toLowerCase() },
      { key: "n", label: "Players", sm: 1, html: (l) => l.n, val: (l) => l.n },
      { key: "mean", label: "Field", cls: "heat", html: (l) => cellQ(+l.mean.toFixed(1), AVG_T), val: (l) => l.mean },
      { key: "best", label: "Best", l: 1, html: (l) => `${esc(l.scores[0].p)} <span class="dim small">${l.scores[0].s}</span>`, val: (l) => l.scores[0].s },
      { key: "worst", label: "Worst", l: 1, sm: 1, html: (l) => { const w = l.scores[l.scores.length - 1]; return `${esc(w.p)} <span class="dim small">${w.s}</span>`; }, val: (l) => l.scores[l.scores.length - 1].s },
    ], rs, {
      limit: S.locLimit, onRow: toDay, ascDefault: ["name"],
      onMore: () => { S.locLimit += 100; drawTable(); },
    });
  }
  drawTable();
}

/* ---------- Records ---------- */
function viewRecords(root) {
  const g = M.games;
  const topDays = [...g].sort((a, b) => b.final - a.final || (a.date < b.date ? -1 : 1)).slice(0, 10);
  const cold = [...M.guesses].sort((a, b) => a.s - b.s || (a.date < b.date ? 1 : -1)).slice(0, 10);
  const minDay = Math.min(4, M.players.length);
  const clutch = M.guesses.filter((x) => x.s === 100 && x.loc.n >= minDay).sort((a, b) => a.loc.mean - b.loc.mean).slice(0, 10);
  const byP = agg(M.guesses, (x) => x.p);
  const hund = [...byP.values()].sort((a, b) => b.hundreds - a.hundreds);
  const zeroes = d3.rollups(M.guesses.filter((x) => x.s <= 10), (v) => v.length, (x) => x.p).sort((a, b) => b[1] - a[1]);
  const st = M.players.map((p) => ({ p, ...streaks(p) })).sort((a, b) => b.best - a.best);
  const weeks = allWeeks().filter(weekComplete);
  const bestWeeks = weeks.flatMap((ws) => standings(ws, addDays(ws, 6), true).filter((r) => r.games >= 5).map((r) => ({ ...r, ws }))).sort((a, b) => b.avg - a.avg).slice(0, 8);
  const blowouts = [...M.byDate.entries()].filter(([, v]) => v.length >= minDay).map(([d, v]) => {
    const s = [...v].sort((a, b) => b.final - a.final);
    return { date: d, w: s[0], r: s[1], m: s[0].final - s[1].final, n: v.length };
  }).sort((a, b) => b.m - a.m).slice(0, 8);
  const daysPlayed = new Set(M.games.map((x) => x.date)).size;

  root.innerHTML = `
  <div class="tiles">
    <div class="tile"><div class="k">Days played</div><div class="v">${daysPlayed}</div><div class="s">since ${fd(M.dates[0], { month: "short", day: "numeric", year: "numeric" })}</div></div>
    <div class="tile"><div class="k">Games posted</div><div class="v">${M.games.length.toLocaleString()}</div><div class="s">${M.players.length} players</div></div>
    <div class="tile"><div class="k">Guesses</div><div class="v">${M.guesses.length.toLocaleString()}</div><div class="s">${M.locs.filter((l) => l.n).length} places</div></div>
    <div class="tile"><div class="k">Countries visited</div><div class="v">${new Set(M.locs.filter((l) => l.a3 !== "OCN").map((l) => l.a3)).size}</div><div class="s">${new Set(M.locs.filter((l) => CONTINENTS.includes(l.continent)).map((l) => l.continent)).size} continents${M.locs.some((l) => l.a3 === "OCN") ? " + open ocean" : ""}</div></div>
  </div>
  <div class="grid cols-2" style="margin-top:14px">
    <div class="card"><header><h2>🏆 Highest days ever</h2></header><div id="rTop"></div></div>
    <div class="card"><header><h2>📈 Best weeks ever</h2><span class="muted small">5+ games, missed days = ${M.missed}</span></header><div id="rWeeks"></div></div>
    <div class="card"><header><h2>🎯 Clutch 100s</h2><span class="muted small">perfect guesses on the hardest places</span></header><div id="rClutch"></div></div>
    <div class="card"><header><h2>🥶 Coldest guesses</h2></header><div id="rCold"></div></div>
    <div class="card"><header><h2>💯 Most 100s</h2></header><div class="chart" id="rHund"></div></div>
    <div class="card"><header><h2>🔥 Longest daily streaks</h2></header><div id="rStreak"></div></div>
    <div class="card"><header><h2>💥 Biggest blowouts</h2><span class="muted small">largest winning margin on a day with ${minDay}+ players</span></header><div id="rBlow"></div></div>
    <div class="card"><header><h2>🧊 Guesses of 10 or less</h2></header><div class="chart" id="rZero"></div></div>
  </div>`;
  const toDay = (d) => { S.day = d; go("daily"); };
  table($("#rTop", root), [
    { key: "i", label: "#", html: (x, i) => `<span class="rank r${i + 1}">${i + 1}</span>` },
    { key: "p", label: "Player", l: 1, html: (x) => `<span class="pname">${esc(x.p)}</span>` },
    { key: "f", label: "Score", html: (x) => `<b>${x.final}</b>` },
    { key: "d", label: "Day", html: (x) => fd(x.date, { month: "short", day: "numeric", year: "2-digit" }) },
    { key: "r", label: "Rounds", sm: 1, html: (x) => (x.rounds ? `<span class="dim small">${x.rounds.join(" · ")}</span>` : "") },
  ], topDays, { onRow: (x) => toDay(x.date) });
  table($("#rWeeks", root), [
    { key: "p", label: "Player", l: 1, html: (x) => `<span class="pname">${esc(x.p)}</span>` },
    { key: "a", label: "Avg", html: (x) => `<b>${f1(x.avg)}</b>` },
    { key: "w", label: "Week", html: (x) => weekLabel(x.ws) },
  ], bestWeeks, { onRow: (x) => { S.lbPeriod = x.ws; go("leaderboard"); } });
  const gcols = [
    { key: "p", label: "Player", l: 1, html: (x) => `<span class="pname">${esc(x.p)}</span>` },
    { key: "s", label: "Pts", html: (x) => `<b>${x.s}</b>` },
    { key: "l", label: "Location", l: 1, cls: "loc-name", html: (x) => `${esc(x.loc.name)}<div class="muted small">${fd(x.date)} · field ${f1(x.loc.mean)}</div>` },
  ];
  table($("#rClutch", root), gcols, clutch, { onRow: (x) => toDay(x.date) });
  table($("#rCold", root), gcols, cold, { onRow: (x) => toDay(x.date) });
  hbars($("#rHund", root), hund.filter((a) => a.hundreds).map((a) => ({ label: a.key, value: a.hundreds, tip: `<div class="tt">${esc(a.key)}</div>${a.hundreds} perfect guesses · ${pct(a.hundreds / a.n)} of ${a.n}` })), { fmt: (v) => v });
  table($("#rStreak", root), [
    { key: "p", label: "Player", l: 1, html: (x) => `<span class="pname">${esc(x.p)}</span>` },
    { key: "b", label: "Longest", html: (x) => `<b>${x.best}</b> days` },
    { key: "e", label: "Ended", sm: 1, html: (x) => (x.bestEnd ? fd(x.bestEnd) : "") },
    { key: "c", label: "Current", html: (x) => (x.current ? x.current + " 🔥" : `<span class="dim">–</span>`) },
  ], st);
  table($("#rBlow", root), [
    { key: "d", label: "Day", l: 1, html: (x) => fd(x.date) },
    { key: "w", label: "Winner", l: 1, html: (x) => `<span class="pname">${esc(x.w.p)}</span> <span class="dim small">${x.w.final}</span>` },
    { key: "m", label: "Margin", html: (x) => `<b>+${x.m}</b>` },
    { key: "r", label: "2nd", l: 1, html: (x) => `${esc(x.r.p)} <span class="dim small">${x.r.final}</span>` },
  ], blowouts, { onRow: (x) => toDay(x.date) });
  hbars($("#rZero", root), zeroes.map(([p, n]) => ({ label: p, value: n, tip: `<div class="tt">${esc(p)}</div>${n} guesses scoring 10 or less` })), { fmt: (v) => v, color: "var(--d0)" });
}

/* ================= shell ================= */
const VIEWS = { leaderboard: viewLeaderboard, daily: viewDaily, map: viewMap, regions: viewRegions, players: viewPlayers, h2h: viewH2H, locations: viewLocations, records: viewRecords };

function go(tab, arg = null) {
  const h = "#" + tab + (arg ? "/" + encodeURIComponent(arg) : "");
  if (location.hash !== h) location.hash = h;
  else route();
}
function route() {
  const [t, a] = location.hash.slice(1).split("/");
  S.tab = VIEWS[t] ? t : "leaderboard";
  S.arg = a ? decodeURIComponent(a) : null;
  if (S.tab === "players" && S.arg) S.player = S.arg;
  render();
  scrollTo({ top: 0 });
}
function render() {
  if (!M) return;
  tip.hide();
  document.querySelectorAll("#tabs button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === S.tab)));
  document.querySelectorAll(".view").forEach((v) => v.classList.toggle("active", v.dataset.view === S.tab));
  const root = document.getElementById("view-" + S.tab);
  try { VIEWS[S.tab](root); }
  catch (e) { console.error(e); root.innerHTML = `<p class="empty">Something went wrong drawing this view.</p>`; }
  $("#tabs [aria-selected=true]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function initTheme() {
  let t = null;
  try { t = localStorage.getItem("mt-theme"); } catch (e) { /* storage blocked */ }
  if (t) document.documentElement.dataset.theme = t;
  $("#themeBtn").onclick = () => {
    const dark = document.documentElement.dataset.theme
      ? document.documentElement.dataset.theme === "dark"
      : matchMedia("(prefers-color-scheme: dark)").matches;
    const next = dark ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("mt-theme", next); } catch (e) { /* ignore */ }
    render();
  };
}

async function main() {
  initTheme();
  document.querySelectorAll("#tabs button").forEach((b) => b.addEventListener("click", () => go(b.dataset.tab)));
  let raw;
  try {
    raw = await fetch("data.json", { cache: "no-cache" }).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); });
  } catch (e) {
    $("#updated").textContent = "Couldn't load data.json";
    return;
  }
  M = buildModel(raw);
  if (raw.title) {
    document.title = raw.title;
    $(".top h1").textContent = raw.title;
  }
  const gen = new Date(raw.generated);
  $("#updated").textContent = `Updated ${gen.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })} · ${M.games.length.toLocaleString()} games · ${M.players.length} players`;
  $("#missedScore").textContent = M.missed;
  loadWorld().catch(() => {});
  addEventListener("hashchange", route);
  // Charts are sized to their container; redraw on width changes only (mobile URL-bar
  // show/hide fires height-only resizes while scrolling).
  let rt, lastW = innerWidth;
  addEventListener("resize", () => {
    if (innerWidth === lastW) return;
    lastW = innerWidth;
    clearTimeout(rt);
    rt = setTimeout(render, 150);
  });
  route();
}
main();
