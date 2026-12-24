// Builds the MASUMA boss-friendly dashboard page from GA4 + GSC.
// Runs in GitHub Actions; plaintext output goes to dist/ inside the runner
// only, the workflow encrypts it with StatiCrypt and commits only the
// encrypted index.html. Never log metric values: repo and logs are public.
// No external resources in the page (no CDN) so it loads fast in China.
import { collectSem, panel } from "./sem/index.mjs";
import { mkdir, writeFile } from "node:fs/promises";

const MOCK = process.env.MOCK === "1";
const TOKEN = process.env.GOOGLE_ACCESS_TOKEN;
const GA4_PROPERTY = process.env.GA4_PROPERTY_ID;
const GSC_SITE = process.env.GSC_SITE; // e.g. sc-domain:example.com
// Manual snapshot, stored as a repo secret so no plaintext data lands in
// this public repo. JSON shape:
// {"waimaoxia":{"date":"2026-12-16","global":866,"us":341,
//               "prevGlobal":750,"prevUs":294,
//               "history":[{"month":"2026-04","global":282,"us":54}]},
//  "geo":{"date":"2026-12-10","totalWords":1744,"platforms":6,
//         "articles":319,"published":1053,
//         "history":[{"date":"2026-12-09","totalWords":1700}]},
//  "inquiries":{"date":"2026-12-16","today":15,"whatsapp":9,"website":6,
//               "validB":3,"last7":[{"date":"2026-12-16","total":15}]},
//  "ads":{"date":"2026-12-16","spend":1234.5,"clicks":567,"cpc":2.18,
//         "conversions":42,"monthly":[{"month":"2026-12","spend":1234,"clicks":567}]}}
let MANUAL = {};
try { MANUAL = JSON.parse(process.env.MANUAL_SNAPSHOT || "{}"); } catch { MANUAL = {}; }

const fmt = (n) => Math.round(Number(n) || 0).toLocaleString("en-US");
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));

// ---- dates (Asia/Shanghai; window ends 2 days ago, GSC lags ~2 days) ----
const DAY = 86400000;
const iso = (d) => d.toISOString().slice(0, 10);
function shanghaiToday() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return new Date(Date.UTC(+p.year, +p.month - 1, +p.day));
}
const END = new Date(shanghaiToday().getTime() - 2 * DAY);
const DATA_START = new Date(Date.UTC(2026, 3, 1)); // custom range from 2026-04; monthly display from 2026-06
const START480 = DATA_START;
const DAYS = Math.floor((END.getTime() - DATA_START.getTime()) / DAY) + 1;
const START28 = new Date(END.getTime() - 27 * DAY);
const DATES480 = Array.from({ length: DAYS }, (_, i) => iso(new Date(START480.getTime() + i * DAY)));
// range -> [curStart, curEnd, prevStart, prevEnd]
function rangeDates(n) {
  const curStart = new Date(END.getTime() - (n - 1) * DAY);
  const prevEnd = new Date(curStart.getTime() - DAY);
  const prevStart = new Date(prevEnd.getTime() - (n - 1) * DAY);
  return [iso(curStart), iso(END), iso(prevStart), iso(prevEnd)];
}

// ---- API helpers ----
async function api(url, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`API ${res.status} for ${new URL(url).hostname}`);
  return res.json();
}
const ORGANIC_FILTER = {
  filter: {
    fieldName: "sessionDefaultChannelGroup",
    stringFilter: { matchType: "EXACT", value: "Organic Search" },
  },
};
async function ga4Daily(start, end) {
  const data = await api(
    `https://analyticsdata.googleapis.com/v1beta/properties/${GA4_PROPERTY}:runReport`,
    {
      dateRanges: [{ startDate: start, endDate: end }],
      dimensions: [{ name: "date" }],
      metrics: [{ name: "sessions" }, { name: "activeUsers" }],
      dimensionFilter: ORGANIC_FILTER,
      orderBys: [{ dimension: { dimensionName: "date" } }],
      limit: 500,
    },
  );
  const map = {};
  for (const r of data.rows ?? []) {
    const v = r.dimensionValues[0].value; // YYYYMMDD
    map[`${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}`] = {
      sessions: Number(r.metricValues[0].value),
      users: Number(r.metricValues[1].value),
    };
  }
  return map;
}
async function ga4Total(start, end) {
  const data = await api(
    `https://analyticsdata.googleapis.com/v1beta/properties/${GA4_PROPERTY}:runReport`,
    {
      dateRanges: [{ startDate: start, endDate: end }],
      metrics: [{ name: "sessions" }, { name: "activeUsers" }],
      dimensionFilter: ORGANIC_FILTER,
    },
  );
  const row = data.rows?.[0]?.metricValues ?? [];
  return { sessions: Number(row[0]?.value ?? 0), users: Number(row[1]?.value ?? 0) };
}
async function ga4Pages(start, end) {
  const data = await api(
    `https://analyticsdata.googleapis.com/v1beta/properties/${GA4_PROPERTY}:runReport`,
    {
      dateRanges: [{ startDate: start, endDate: end }],
      dimensions: [{ name: "landingPagePlusQueryString" }],
      metrics: [{ name: "sessions" }, { name: "activeUsers" }],
      dimensionFilter: ORGANIC_FILTER,
      orderBys: [{ metric: { metricName: "sessions" }, desc: true }],
      limit: 10,
    },
  );
  return (data.rows ?? []).map((r) => ({
    page: r.dimensionValues[0].value,
    sessions: Number(r.metricValues[0].value),
    users: Number(r.metricValues[1].value),
  }));
}
async function gscQuery(start, end, dimensions = [], rowLimit = 1) {
  const data = await api(
    `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(GSC_SITE)}/searchAnalytics/query`,
    { startDate: start, endDate: end, dimensions, rowLimit },
  );
  return data.rows ?? [];
}
async function gscTotal(start, end) {
  const rows = await gscQuery(start, end);
  return { clicks: rows[0]?.clicks ?? 0, impressions: rows[0]?.impressions ?? 0 };
}

// ---- mock data (deterministic, realistic shape) ----
function mockData() {
  let seed = 20261216;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const clicks = [], impressions = [], sessions = [], users = [];
  DATES480.forEach((d, i) => {
    const dow = new Date(d + "T00:00:00Z").getUTCDay();
    const weekend = dow === 0 || dow === 6 ? 0.62 : 1;
    const growth = 0.62 + (i / (DAYS - 1)) * 0.58;
    const c = Math.round((118 + rnd() * 46) * weekend * growth);
    clicks.push(c);
    impressions.push(Math.round(c * (58 + rnd() * 22)));
    const s = Math.round(c * (2.05 + rnd() * 0.5));
    sessions.push(s);
    users.push(Math.round(s * (0.4 + rnd() * 0.07)));
  });
  const sum = (arr, n, back = 0) =>
    arr.slice(DAYS - back - n, DAYS - back).reduce((a, b) => a + b, 0);
  const totals = {};
  for (const n of [28, 90, 180]) {
    totals[n] = {
      cur: {
        clicks: sum(clicks, n), impressions: sum(impressions, n),
        sessions: sum(sessions, n), users: Math.round(sum(users, n) * 0.84),
      },
      prev: {
        clicks: sum(clicks, n, n),
        impressions: sum(impressions, n, n),
        sessions: sum(sessions, n, n),
        users: Math.round(sum(users, n, n) * 0.84),
      },
    };
  }
  const idxOf = (isoDate) => DATES480.indexOf(isoDate);
  const mStartIso = (off) => iso(new Date(Date.UTC(END.getUTCFullYear(), END.getUTCMonth() - off, 1)));
  const mEndIso = (off) => iso(new Date(Date.UTC(END.getUTCFullYear(), END.getUTCMonth() - off + 1, 0)));
  const sliceTotals = (a, b) => {
    const i0 = idxOf(a), i1 = idxOf(b);
    const sm = (arr) => arr.slice(i0, i1 + 1).reduce((x, y) => x + y, 0);
    return { clicks: sm(clicks), impressions: sm(impressions),
             sessions: sm(sessions), users: Math.round(sm(users) * 0.84) };
  };
  totals.lastMonth = { cur: sliceTotals(mStartIso(1), mEndIso(1)),
    prev: sliceTotals(mStartIso(2), mEndIso(2)),
    start: mStartIso(1), end: mEndIso(1), prevStart: mStartIso(2), prevEnd: mEndIso(2) };
  const mtdPrevEnd = iso(new Date(Math.min(
    new Date(mEndIso(1) + "T00:00:00Z").getTime(),
    Date.UTC(END.getUTCFullYear(), END.getUTCMonth() - 1, END.getUTCDate()))));
  totals.monthToDate = { cur: sliceTotals(mStartIso(0), iso(END)),
    prev: sliceTotals(mStartIso(1), mtdPrevEnd),
    start: mStartIso(0), end: iso(END), prevStart: mStartIso(1), prevEnd: mtdPrevEnd };
  const kw = [
    "ball joint", "ignition coil", "brake pads", "shock absorber", "cv joint",
    "valve cover gasket", "oil filter", "spark plug", "control arm", "tie rod end",
    "wheel bearing", "timing belt", "air filter", "fuel filter", "stabilizer link",
    "brake disc", "clutch kit", "water pump", "alternator", "starter motor",
  ];
  const queries = kw.map((k, i) => {
    const c = Math.round(420 * Math.pow(0.86, i) * (0.8 + rnd() * 0.4));
    const imp = Math.round(c * (22 + rnd() * 60));
    return { keys: [k], clicks: c, impressions: imp, ctr: c / imp, position: 3.2 + i * 0.55 + rnd() };
  });
  const pg = [
    "/blog/how-long-do-brake-pads-last", "/blog/valve-cover-gasket-leak-symptoms-replacement-guide",
    "/", "/blog/cv-joint-symptoms", "/product_category/brake-pads",
    "/blog/ball-joint-symptoms", "/blog/ignition-coil-symptoms", "/product_category/shock-absorber",
    "/blog/oil-filter-change-interval", "/about-us",
  ];
  const pages = pg.map((p, i) => {
    const s = Math.round(980 * Math.pow(0.82, i) * (0.85 + rnd() * 0.3));
    return { page: p, sessions: s, users: Math.round(s * 0.43) };
  });
  return { dates: DATES480, clicks, impressions, sessions, users, totals, queries, pages, mock: true };
}

// ---- collect real data ----
async function collect() {
  if (MOCK) return mockData();
  if (!TOKEN || !GA4_PROPERTY || !GSC_SITE) throw new Error("missing env");
  const ranges = [28, 90, 180];
  const jobs = [
    gscQuery(iso(START480), iso(END), ["date"], 500),
    ga4Daily(iso(START480), iso(END)),
    gscQuery(iso(START28), iso(END), ["query"], 20),
    ga4Pages(iso(START28), iso(END)),
  ];
  for (const n of ranges) {
    const [cs, ce, ps, pe] = rangeDates(n);
    jobs.push(gscTotal(cs, ce), gscTotal(ps, pe), ga4Total(cs, ce), ga4Total(ps, pe));
  }
  // 有效访问按整月查询（去重），与月报口径一致；按天相加会重复计人
  const monthJobs = [];
  for (let dt = new Date(Date.UTC(2026, 5, 1));
       dt < new Date(Date.UTC(END.getUTCFullYear(), END.getUTCMonth(), 1));
       dt = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 1))) {
    const mStart = iso(dt);
    const mEnd = iso(new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)));
    monthJobs.push(ga4Total(mStart, mEnd).then((t) => [mStart.slice(0, 7), t.users]));
  }
  const monthlyUsers = Object.fromEntries(await Promise.all(monthJobs));
  // 上个月 / 本月至今预设：整段查询，口径与 GA4 选日期对比一致
  const mStart = (off) => new Date(Date.UTC(END.getUTCFullYear(), END.getUTCMonth() - off, 1));
  const mEnd = (off) => new Date(Date.UTC(END.getUTCFullYear(), END.getUTCMonth() - off + 1, 0));
  const presetRanges = {
    lastMonth: [iso(mStart(1)), iso(mEnd(1)), iso(mStart(2)), iso(mEnd(2))],
    monthToDate: [iso(mStart(0)), iso(END), iso(mStart(1)),
      iso(new Date(Math.min(mEnd(1).getTime(),
        Date.UTC(END.getUTCFullYear(), END.getUTCMonth() - 1, END.getUTCDate()))))],
  };
  const presetTotals = {};
  await Promise.all(Object.entries(presetRanges).map(async ([k, [cs, ce, ps, pe]]) => {
    const [gCur, gPrev, aCur, aPrev] = await Promise.all(
      [gscTotal(cs, ce), gscTotal(ps, pe), ga4Total(cs, ce), ga4Total(ps, pe)]);
    presetTotals[k] = { cur: { ...gCur, ...aCur }, prev: { ...gPrev, ...aPrev },
      start: cs, end: ce, prevStart: ps, prevEnd: pe };
  }));
  const res = await Promise.all(jobs);
  const [gscDailyRows, ga4DailyMap, queries, pages] = res;
  const gscMap = {};
  for (const r of gscDailyRows) gscMap[r.keys[0]] = r;
  const totals = {};
  ranges.forEach((n, i) => {
    const [gCur, gPrev, aCur, aPrev] = res.slice(4 + i * 4, 8 + i * 4);
    totals[n] = {
      cur: { ...gCur, ...aCur },
      prev: { ...gPrev, ...aPrev },
    };
  });
  Object.assign(totals, presetTotals);
  return {
    dates: DATES480,
    clicks: DATES480.map((d) => Math.round(gscMap[d]?.clicks ?? 0)),
    impressions: DATES480.map((d) => Math.round(gscMap[d]?.impressions ?? 0)),
    sessions: DATES480.map((d) => ga4DailyMap[d]?.sessions ?? 0),
    users: DATES480.map((d) => ga4DailyMap[d]?.users ?? 0),
    totals, queries, pages, monthlyUsers, mock: false,
  };
}


// ---- server-side SVG helpers (no external resources) ----
function donut(parts, centerLabel) {
  // parts: [{value,color,label}]
  const total = parts.reduce((a, p) => a + (Number(p.value) || 0), 0);
  const R = 84, C = 2 * Math.PI * R;
  let off = 0, segs = "";
  if (total > 0) {
    for (const p of parts) {
      const frac = (Number(p.value) || 0) / total;
      segs += `<circle cx="110" cy="110" r="${R}" fill="none" stroke="${p.color}" stroke-width="30" stroke-dasharray="${(frac * C).toFixed(1)} ${C.toFixed(1)}" stroke-dashoffset="${(-off * C).toFixed(1)}" transform="rotate(-90 110 110)"><title>${esc(p.label)} ${fmt(p.value)}</title></circle>`;
      off += frac;
    }
  } else {
    segs = `<circle cx="110" cy="110" r="${R}" fill="none" stroke="#e6e1d8" stroke-width="30"/>`;
  }
  const legend = parts.map((p) =>
    `<div class="donut-legend-row"><i style="background:${p.color}"></i>${esc(p.label)}<b>${total ? fmt(p.value) : "待接入"}</b></div>`).join("");
  return `<div class="donut-wrap"><svg viewBox="0 0 220 220" class="donut-svg" role="img">${segs}` +
    `<text x="110" y="108" text-anchor="middle" font-size="40" font-weight="800" fill="#2b2f36">${total ? fmt(total) : "—"}</text>` +
    `<text x="110" y="136" text-anchor="middle" font-size="14" fill="#8a929f">${esc(centerLabel)}</text></svg>` +
    `<div class="donut-legend">${legend}</div></div>`;
}
function barChart(items, color, unit = "") {
  // items: [{label,value}]
  if (!items.length) return `<p class="hint">待接入</p>`;
  const W = 920, H = 340, pl = 30, pr = 16, pt = 26, pb = 36;
  const max = Math.max(...items.map((x) => Number(x.value) || 0)) * 1.18 || 1;
  const bw = (W - pl - pr) / items.length;
  let s = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img">`;
  for (let i = 0; i <= 3; i++) {
    const v = max * i / 3, y = pt + (H - pt - pb) * (1 - i / 3);
    s += `<line x1="${pl}" y1="${y}" x2="${W - pr}" y2="${y}" stroke="#f0ece3"/>`;
  }
  items.forEach((x, i) => {
    const v = Number(x.value) || 0, h = (H - pt - pb) * v / max;
    const bx = pl + i * bw + bw * 0.22, by = H - pb - h;
    s += `<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${(bw * 0.56).toFixed(1)}" height="${h.toFixed(1)}" rx="6" fill="${color}"><title>${esc(x.label)} ${fmt(v)}${unit}</title></rect>` +
      `<text x="${(bx + bw * 0.28).toFixed(1)}" y="${(by - 8).toFixed(1)}" font-size="15" font-weight="700" fill="#2b2f36" text-anchor="middle">${fmt(v)}</text>` +
      `<text x="${(bx + bw * 0.28).toFixed(1)}" y="${H - 12}" font-size="14" fill="#9aa2ae" text-anchor="middle">${esc(x.label)}</text>`;
  });
  return s + "</svg>";
}
function sparkLine(items, color) {
  // items: [{label,value}]
  if (items.length < 2) return "";
  const W = 920, H = 220, pl = 64, pr = 20, pt = 24, pb = 34;
  const vals = items.map((x) => Number(x.value) || 0);
  let mn = Math.min(...vals), mx = Math.max(...vals);
  const pad = (mx - mn) * 0.3 || mx * 0.1 || 1; mn = Math.max(0, mn - pad); mx += pad;
  const X = (k) => pl + (W - pl - pr) * k / (items.length - 1);
  const Y = (v) => pt + (H - pt - pb) * (1 - (v - mn) / (mx - mn));
  let s = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img">`;
  for (let i = 0; i <= 3; i++) {
    const v = mn + (mx - mn) * i / 3, y = Y(v);
    s += `<line x1="${pl}" y1="${y}" x2="${W - pr}" y2="${y}" stroke="#f0ece3"/>` +
      `<text x="${pl - 8}" y="${y + 5}" font-size="14" fill="#9aa2ae" text-anchor="end">${fmt(v)}</text>`;
  }
  const pts = items.map((x, i) => `${i ? "L" : "M"}${X(i).toFixed(1)} ${Y(vals[i]).toFixed(1)}`).join(" ");
  s += `<path d="${pts} L${X(items.length - 1)} ${H - pb} L${X(0)} ${H - pb} Z" fill="${color}" opacity="0.09"/>`;
  s += `<path d="${pts}" fill="none" stroke="${color}" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round"/>`;
  items.forEach((x, i) => {
    s += `<circle cx="${X(i)}" cy="${Y(vals[i])}" r="5" fill="${color}"><title>${esc(x.label)} ${fmt(vals[i])}</title></circle>` +
      `<text x="${X(i)}" y="${H - 10}" font-size="14" fill="#9aa2ae" text-anchor="middle">${esc(x.label)}</text>`;
  });
  return s + "</svg>";
}
function kwHistoryChart(history) {
  // history: [{month:"2026-04",global,us}] monthly keyword counts
  if (!history || history.length < 2) return "";
  history = history.filter((x) => String(x.month) >= "2026-06").slice(-LINE_MONTHS);
  const W = 920, H = 430, pl = 110, pr = 36, pt = 30, pb = 36;
  const max = Math.max(...history.map((x) => Math.max(Number(x.global) || 0, Number(x.us) || 0))) * 1.15 || 1;
  const X = (k) => pl + (W - pl - pr) * k / (history.length - 1);
  const Y = (v) => pt + (H - pt - pb) * (1 - v / max);
  let s = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img">`;
  for (let i = 0; i <= 3; i++) {
    const v = max * i / 3, y = Y(v);
    s += `<line x1="${pl}" y1="${y}" x2="${W - pr}" y2="${y}" stroke="#f0ece3"/>` +
      `<text x="${pl - 8}" y="${y + 5}" font-size="14" fill="#9aa2ae" text-anchor="end">${fmt(v)}</text>`;
  }
  for (const [field, color, name] of [["global", "#f07818", "全球"], ["us", "#2563eb", "英语市场"]]) {
    const pts = history.map((x, i) => `${i ? "L" : "M"}${X(i).toFixed(1)} ${Y(Number(x[field]) || 0).toFixed(1)}`).join(" ");
    s += `<path d="${pts}" fill="none" stroke="${color}" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round"/>`;
    history.forEach((x, i) => {
      const v = Number(x[field]) || 0;
      s += `<circle cx="${X(i)}" cy="${Y(v)}" r="5" fill="${color}"><title>${esc(x.month)} ${name} ${fmt(v)} 个</title></circle>` +
        `<text x="${X(i) + (i === 0 ? 24 : 0)}" y="${Y(v) - 10}" font-size="15" font-weight="700" fill="${color}" text-anchor="middle">${fmt(v)}</text>`;
    });
  }
  history.forEach((x, i) => {
    const m = Number(String(x.month).slice(5, 7));
    s += `<text x="${X(i)}" y="${H - 10}" font-size="14" fill="#5b636f" text-anchor="middle">${m}月</text>`;
  });
  return s + "</svg>";
}
const money = (n) => "$" + (Number(n) || 0).toLocaleString("en-US", { maximumFractionDigits: 0 });
const money2 = (n) => "$" + (Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// 图表滚动窗口标准（Lin 2026-12-18 定）：柱状图最近 8 个月、折线图最近 12 个月、
// 历史表格最近 12 行；更早的数据不在图/表上显示，但保留在数据里可查。
const BAR_MONTHS = 8, LINE_MONTHS = 12, TABLE_ROWS = 12;

// ---- render (boss-friendly: four sections, plain labels, big numbers) ----
function render(d) {
  const updated = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(new Date());
  const wx = MANUAL.waimaoxia || (d.mock
    ? { date: "2026-12-16", global: 998, us: 367, prevGlobal: 750, prevUs: 294,
        history: [
          { month: "2026-04", global: 282, us: 54 }, { month: "2026-05", global: 145, us: 28 },
          { month: "2026-06", global: 166, us: 22 }, { month: "2026-07", global: 189, us: 21 },
          { month: "2026-08", global: 188, us: 39 }, { month: "2026-09", global: 351, us: 147 },
          { month: "2026-10", global: 537, us: 244 }, { month: "2026-11", global: 750, us: 294 },
          { month: "2026-12", global: 998, us: 367 },
        ] } : null);
  const wxMonth = wx?.date ? Number(String(wx.date).slice(5, 7)) : null;
  const wxPrevMonth = wxMonth ? (wxMonth === 1 ? 12 : wxMonth - 1) : null;
  const wxChange = (cur, prev) => {
    if (cur == null || prev == null) return "—";
    const diff = Number(cur) - Number(prev);
    const up = diff >= 0;
    return `<span class="${up ? "up" : "down"}">${up ? "↑" : "↓"} ${up ? "+" : ""}${fmt(diff)} 个</span>`;
  };
  const wxCard = `<div class="panel"><h2>关键词排名</h2>
<div class="hint">官网已上榜谷歌排名关键词总量${wx ? `（${wxMonth} 月最新 vs ${wxPrevMonth} 月）· ${esc(wx.date)} 同步 · 每周更新一次` : " · 每周更新一次"}</div>
<div class="twrap"><table class="report-table">
<tr><th>范围</th><th>${wxMonth ? wxMonth + " 月最新" : "最新"}</th><th>${wxPrevMonth ? wxPrevMonth + " 月" : "上月"}</th><th>变化</th></tr>
<tr><td>全球</td><td>${wx ? fmt(wx.global) + " 个" : "待同步"}</td><td>${wx?.prevGlobal != null ? fmt(wx.prevGlobal) + " 个" : "—"}</td><td>${wx ? wxChange(wx.global, wx.prevGlobal) : "—"}</td></tr>
<tr><td>英语市场</td><td>${wx ? fmt(wx.us) + " 个" : "待同步"}</td><td>${wx?.prevUs != null ? fmt(wx.prevUs) + " 个" : "—"}</td><td>${wx ? wxChange(wx.us, wx.prevUs) : "—"}</td></tr>
</table></div>
${wx?.history?.length >= 2 ? `<h3 class="qchart-title">关键词数历史（最近 12 个月）</h3>
<div class="legend"><span><i style="background:#f07818"></i>全球</span><span><i style="background:#2563eb"></i>英语市场</span></div>
${kwHistoryChart(wx.history)}` : ""}
</div>`;
  // 询盘统计 (workbench template)
  const inq = MANUAL.inquiries || (d.mock ? {
    date: iso(END), today: 15, whatsapp: 9, website: 6, validB: 3,
    last7: [28, 20, 15, 5, 23, 33, 15].map((t, i) => ({
      date: iso(new Date(END.getTime() - (6 - i) * DAY)), total: t })),
  } : null);
  const inqNum = (v) => inq ? fmt(v) : `<span class="pending-num">待接入</span>`;
  const inqSection = sem.inq ? panel('inq', sem.inq) : `
<div class="inq-grid">
<div>
<div class="cards two" style="margin-bottom:16px">
<div class="card hero-card"><div class="label">今日询盘</div><div class="num">${inqNum(inq?.today)}</div><div class="delta">${inq ? esc(inq.date) + " · 只显示汇总数" : "接入后显示汇总数"}</div></div>
<div class="card"><div class="label">有效 B 端</div><div class="num">${inqNum(inq?.validB)}</div><div class="delta">今日</div></div>
<div class="card"><div class="label">WhatsApp 询盘</div><div class="num">${inqNum(inq?.whatsapp)}</div><div class="delta">今日</div></div>
<div class="card"><div class="label">网站询盘</div><div class="num">${inqNum(inq?.website)}</div><div class="delta">今日</div></div>
</div>
</div>
<div class="panel" style="margin-bottom:16px"><h2>今日询盘来源</h2><div class="hint">WhatsApp 与网站表单占比</div>
${donut([
    { value: inq?.whatsapp ?? 0, color: "#1d9e57", label: "WhatsApp" },
    { value: inq?.website ?? 0, color: "#2563eb", label: "网站表单" },
  ], "条询盘")}
</div>
</div>
<div class="panel"><h2>近 7 天询盘趋势</h2><div class="hint">每天询盘总数</div>
${inq?.last7?.length
    ? barChart(inq.last7.map((x) => ({ label: String(x.date).slice(5), value: x.total })), "#2563eb")
    : `<p class="hint">待接入 · 同事推送汇总数后显示</p>`}
</div>`;

  // 谷歌广告数据 (投放 template)
  const ads = MANUAL.ads || (d.mock ? {
    date: iso(END), spend: 8420, clicks: 3915, cpc: 2.15, conversions: 186,
    monthly: [6120, 6890, 7340, 7980, 8120, 8420].map((sp, i) => {
      const dt = new Date(END.getTime()); dt.setUTCMonth(dt.getUTCMonth() - (5 - i));
      return { month: iso(dt).slice(0, 7), spend: sp, clicks: Math.round(sp / 2.15) };
    }),
  } : null);
  const adsSection = sem.ads ? panel('ads', sem.ads) : `
<div class="cards" style="margin-top:16px">
<div class="card"><div class="label">广告花费</div><div class="num">${ads ? money(ads.spend) : `<span class="pending-num">待接入</span>`}</div><div class="delta">${ads ? esc(ads.date) + " 同步" : "接入 Ads API 后自动更新"}</div></div>
<div class="card"><div class="label">广告点击</div><div class="num">${ads ? fmt(ads.clicks) : `<span class="pending-num">待接入</span>`}</div><div class="delta">付费流量，与 SEO 分开看</div></div>
<div class="card"><div class="label">平均 CPC</div><div class="num">${ads ? money2(ads.cpc) : `<span class="pending-num">待接入</span>`}</div><div class="delta">每次点击平均花费</div></div>
<div class="card"><div class="label">转化</div><div class="num">${ads ? fmt(ads.conversions) : `<span class="pending-num">待接入</span>`}</div><div class="delta">广告带来的转化次数</div></div>
</div>
<div class="panel"><h2>按月广告花费</h2><div class="hint">接入 Ads API 后自动更新 · 现在为${ads ? "同步数据" : "待接入"}</div>
${ads?.monthly?.length
    ? barChart(ads.monthly.map((x) => ({ label: x.month, value: x.spend })), "#f07818", " 美元")
    : `<p class="hint">待接入</p>`}
</div>`;

  // GEO (报告式指标表)
  const geo = MANUAL.geo || (d.mock ? {
    date: "2026-12-15", totalWords: 1863, platforms: 6, articles: 331, published: 1089,
    platformDist: [
      { name: "Bing Copilot", value: 428 }, { name: "ChatGPT", value: 414 },
      { name: "Google Gemini", value: 315 }, { name: "Perplexity", value: 306 },
      { name: "Google AIM", value: 207 }, { name: "Google AIO", value: 193 },
    ],
    history: [
      { label: "2026 年 7 月", value: 101, cumulative: 101 },
      { label: "2026 年 8 月", value: 446, cumulative: 547 },
      { label: "2026 年 9 月", value: 607, cumulative: 1154 },
      { label: "2026 年 10 月", value: 237, cumulative: 1391 },
      { label: "2026 年 11 月", value: 268, cumulative: 1659 },
      { label: "2026 年 12 月（截至 15 日）", value: 204, cumulative: 1863 },
    ],
  } : null);
  const geoHistory = geo?.history?.length ? `
<div class="panel"><h2>历史数据</h2>
<div class="hint">平台月报只有当月新增上词，累计为逐月累加；12 月为平台累计数</div>
<div class="twrap"><table class="report-table">
<tr><th>时间</th><th>新增上词</th><th>累计上词</th></tr>
${[...geo.history].reverse().slice(0, TABLE_ROWS).map((x) => `<tr><td>${esc(x.label).replace('（','<br>（')}</td><td>${x.value != null ? `<span class="report-num">${fmt(x.value)}</span> 条` : "—"}</td><td><span class="report-num">${fmt(x.cumulative)}</span> 条</td></tr>`).join("\n")}
</table></div></div>` : "";
  const geoPlatforms = geo?.platformDist?.length ? `
<div class="panel"><h2>各平台上词分布</h2>
<div class="hint">累计上词分布${geo?.date ? ` · 数据截至 ${esc(geo.date)}` : ""}</div>
${geo.platformDist.map((x) => {
    const pctv = geo.totalWords ? (Number(x.value) / geo.totalWords * 100).toFixed(1) : "0.0";
    const w = geo.totalWords ? (Number(x.value) / geo.totalWords * 100).toFixed(1) : 0;
    return `<div class="qrow"><div class="qlabel" style="text-align:left;font-size:16px">${esc(x.name)}</div>
<div class="qbar-line"><div style="flex:1;background:#f3ede2;border-radius:999px;height:22px;overflow:hidden"><div style="width:${w}%;background:#e8762c;height:100%;border-radius:999px"></div></div>
<span class="qval"><b>${fmt(x.value)}</b> · ${pctv}%</span></div></div>`;
  }).join("\n")}
</div>` : "";
  const geoVal = (v) => v != null ? `<span class="report-num">${fmt(v)}</span>` : "待同步";
  const geoSection = `
<div class="panel"><h2>GEO 效果报告</h2>
<div class="hint">平台批次更新${geo?.date ? ` · 数据截至 ${esc(geo.date)}` : ""}</div>
<div class="hint">${geo?.totalWords != null && geo?.platforms != null && geo?.articles != null && geo?.published != null ? `统计周期内，MASUMA 内容累计上词 ${fmt(geo.totalWords)} 条，共覆盖 ${fmt(geo.platforms)} 个主流 AI 平台，创作文章 ${fmt(geo.articles)} 篇、内容发布 ${fmt(geo.published)} 条。` : "待同步"}</div>
<div class="twrap"><table class="report-table">
<tr><th>指标</th><th>数量</th></tr>
<tr><td>累计上词（总收录条数）</td><td>${geoVal(geo?.totalWords)}</td></tr>
<tr><td>覆盖 AI 平台数量</td><td>${geoVal(geo?.platforms)}</td></tr>
<tr><td>创作文章</td><td>${geoVal(geo?.articles)}</td></tr>
<tr><td>内容发布</td><td>${geoVal(geo?.published)}</td></tr>
</table></div></div>
${geoPlatforms}
${geoHistory}`;

  // 官网核心指标：上个完整自然月 vs 上上月（每日数据按月求和）
  const monthKey = (offset) => {
    const dt = new Date(Date.UTC(END.getUTCFullYear(), END.getUTCMonth() - offset, 1));
    return { key: iso(dt).slice(0, 7), label: (dt.getUTCMonth() + 1) + " 月" };
  };
  const lastM = monthKey(1), prevM = monthKey(2);
  const monthSum = (arr, key) => d.dates.reduce((a, dt, i) => dt.startsWith(key) ? a + (arr[i] || 0) : a, 0);
  const monthlyUsers = d.monthlyUsers || {};
  const monthUsers = (key) => monthlyUsers[key] ?? monthSum(d.users, key);
  const coreRows = [
    ["点击次数", d.clicks], ["曝光次数", d.impressions],
    ["访问次数", d.sessions], ["有效访问次数", d.users],
  ].map(([label, arr]) => {
    const cur = label === "有效访问次数" ? monthUsers(lastM.key) : monthSum(arr, lastM.key);
    const prev = label === "有效访问次数" ? monthUsers(prevM.key) : monthSum(arr, prevM.key);
    const pctv = prev ? (cur - prev) / prev * 100 : null;
    const delta = pctv === null ? "—"
      : `<span class="${pctv >= 0 ? "up" : "down"}">${pctv >= 0 ? "↑" : "↓"} ${pctv >= 0 ? "+" : ""}${pctv.toFixed(1)}%</span>`;
    return `<tr><td>${label}</td><td>${fmt(cur)}</td><td>${fmt(prev)}</td><td>${delta}</td></tr>`;
  }).join("");
  const coreTable = `<div class="panel"><h2>官网核心指标（${lastM.label} vs ${prevM.label}）</h2>
<div class="hint">完整自然月对比 · 点击/曝光来自 GSC，访问/有效访问来自 GA4 自然搜索</div>
<div class="twrap"><table class="report-table">
<tr><th>指标</th><th>${lastM.label}</th><th>${prevM.label}</th><th>环比</th></tr>
${coreRows}
</table></div></div>`;

  // 每月数据：2026年4月起至上个完整自然月（每日数据按自然月求和）
  const monthCount = (END.getUTCFullYear() - 2026) * 12 + END.getUTCMonth() - 5;
  const months12 = Array.from({ length: monthCount }, (_, i) => {
    const mk = monthKey(monthCount - i);
    const dt = new Date(Date.UTC(END.getUTCFullYear(), END.getUTCMonth() - (monthCount - i), 1));
    return {
      ...mk, y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1,
      clicks: monthSum(d.clicks, mk.key),
      impressions: monthSum(d.impressions, mk.key),
      sessions: monthSum(d.sessions, mk.key),
      users: monthUsers(mk.key),
    };
  });
  const monthsBar = months12.slice(-BAR_MONTHS);
  const monthChart = (field, label, color) => {
    const W = 920, H = 300, pl = 24, pr = 16, pt = 36, pb = 38;
    const max = Math.max(...monthsBar.map((x) => x[field])) * 1.18 || 1;
    const bw = (W - pl - pr) / monthsBar.length;
    let s = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img">`;
    for (let i = 0; i <= 4; i++) {
      const v = max * i / 4, y = pt + (H - pt - pb) * (1 - i / 4);
      s += `<line x1="${pl}" y1="${y}" x2="${W - pr}" y2="${y}" stroke="#f0ece3"/>`;
    }
    monthsBar.forEach((x, i) => {
      const h = (H - pt - pb) * x[field] / max;
      const bx = pl + i * bw + bw * 0.22, by = H - pb - h;
      const lab = (i === 0 || x.m === 1) ? x.y + "年" + x.m + "月" : x.m + "月";
      s += `<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${(bw * 0.56).toFixed(1)}" height="${h.toFixed(1)}" rx="4" fill="${color}"><title>${x.key} ${label} ${fmt(x[field])}</title></rect>` +
        `<text x="${(bx + bw * 0.28).toFixed(1)}" y="${(by - 8).toFixed(1)}" font-size="15" font-weight="700" fill="${color}" text-anchor="middle">${fmt(x[field])}</text>` +
        `<text x="${(bx + bw * 0.28).toFixed(1)}" y="${H - 12}" font-size="14" fill="#5b636f" text-anchor="middle">${lab}</text>`;
    });
    return s + "</svg>";
  };
  const monthlyPanel = `<div class="panel"><h2>每月数据</h2>
<div class="range" id="monthly-toggle" style="margin:14px 0 22px;width:fit-content">
<button data-monthly="impressions" class="active">曝光次数</button><button data-monthly="clicks">点击次数</button><button data-monthly="sessions">访问次数</button><button data-monthly="users">有效访问次数</button>
</div>
<div id="monthly-impressions">${monthChart("impressions", "曝光", "#f07818")}</div>
<div id="monthly-clicks" style="display:none">${monthChart("clicks", "点击", "#f07818")}</div>
<div id="monthly-sessions" style="display:none">${monthChart("sessions", "访问", "#f07818")}</div>
<div id="monthly-users" style="display:none">${monthChart("users", "有效访问", "#f07818")}</div>
</div>`;

  const qrows = d.queries.map((q, i) =>
    `<tr><td class="rank">${i + 1}</td><td>${esc(q.keys[0])}</td><td>${fmt(q.clicks)}</td><td>${fmt(q.impressions)}</td><td>${(q.ctr * 100).toFixed(1)}%</td><td>${Number(q.position).toFixed(1)}</td></tr>`,
  ).join("");
  const prows = d.pages.map((p, i) =>
    `<tr><td class="rank">${i + 1}</td><td class="page">${esc(p.page)}</td><td>${fmt(p.sessions)}</td><td>${fmt(p.users)}</td></tr>`,
  ).join("");

  const payload = JSON.stringify({
    dates: d.dates, clicks: d.clicks, impressions: d.impressions,
    sessions: d.sessions, users: d.users, totals: d.totals,
  }).replace(/</g, "\\u003c");

  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="robots" content="noindex,nofollow">
<title>MASUMA 数据台</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@fontsource/noto-sans-sc@5.2.5/index.css">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@fontsource/noto-sans-sc@5.2.5/500.css">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@fontsource/noto-sans-sc@5.2.5/700.css">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@fontsource/noto-sans-sc@5.2.5/900.css">
<style>
*{box-sizing:border-box;margin:0;padding:0}
html{scroll-behavior:smooth}
body{font-family:-apple-system,"PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif;background:#faf8f5;color:#26221d;font-size:16px;line-height:1.55;-webkit-font-smoothing:antialiased}
a{color:inherit;text-decoration:none}
.layout{display:flex;min-height:100vh}
.side{width:208px;flex:0 0 208px;background:#fffdfa;border-right:1px solid #f0e9df;color:#6b6257;position:sticky;top:0;height:100vh;padding:30px 18px;display:flex;flex-direction:column;gap:4px}
.brand{padding:0 12px 28px}
.brand .name{font-size:24px;font-weight:800;letter-spacing:2px;color:#e8762c}
.brand .sub{font-size:13px;color:#a89c8c;margin-top:4px;letter-spacing:4px}
.nav{display:flex;flex-direction:column;gap:8px}
.nav a{display:block;padding:12px 14px;border-radius:12px;font-size:16px;color:#6b6257;transition:background .15s,color .15s}
.nav a:hover{background:#faf3ea;color:#26221d}
.nav a.active{background:#fdeee0;color:#d96a1e;font-weight:700}
.side .foot{margin-top:auto;padding:12px;font-size:12px;color:#b3a893;line-height:1.8;border-top:1px solid #f0e9df}
.main{flex:1;min-width:0;max-width:1120px;padding:34px 36px 56px;margin:0 auto;width:100%}
.top{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:22px}
.top h1{font-size:26px;font-weight:800;letter-spacing:.5px}
.badge{background:#fdf0e2;color:#c25e1a;border:1px solid #f6ddc2;border-radius:999px;padding:4px 14px;font-size:13px}
.status{margin-left:auto;color:#a89c8c;font-size:13px}
.range-row{display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin:18px 0 14px}
.range-row .period{color:#a89c8c;font-size:14px}
.range{margin-left:auto;display:flex;gap:6px;flex-wrap:wrap}
.range button{border:1px solid #e5ddd0;background:#fff;padding:6px 14px;border-radius:8px;font-size:14px;color:#4a4238;cursor:pointer;white-space:nowrap;transition:background .15s,color .15s}
.range button:hover{color:#26221d}
.range button.active{background:#1f2a44;border-color:#1f2a44;color:#fff;font-weight:700}
.custom-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 0 14px}
.custom-row label{color:#8a7f6f;font-size:14px}
.custom-row input[type=date]{font:inherit;font-size:14px;padding:6px 10px;border:1px solid #e5ddd0;border-radius:8px;background:#fff;color:#26221d}
.custom-row button{border:0;background:#e8762c;color:#fff;font-size:14px;font-weight:700;padding:7px 20px;border-radius:8px;cursor:pointer}
.custom-row button:hover{background:#d96a1e}
.custom-row .hint2{color:#b3a893;font-size:13px}
.custom-row .err{color:#d64545;font-size:14px;font-weight:600}
.card .note-small{font-size:12px;color:#b3a893;margin-top:6px}
.cards{display:grid;grid-template-columns:repeat(4,1fr);gap:16px;margin-bottom:18px}
.card{background:#fff;border:1px solid #f0e9df;border-radius:20px;padding:24px;box-shadow:0 2px 14px rgba(120,90,50,.05)}
.card .label{font-size:15px;color:#8a7f6f;margin-bottom:10px}
.card .label .src{font-size:12px;color:#c2b6a4;margin-left:6px}
.card .num{font-size:40px;font-weight:800;line-height:1.1;letter-spacing:-.5px}
.card .delta{font-size:14px;margin-top:10px;color:#a89c8c}
.up{color:#1d9e57;font-weight:700}.down{color:#d64545;font-weight:700}
.group-frame{background:#f6f0e6;border:1px solid #ead9c3;border-radius:24px;padding:18px 18px 2px;margin-bottom:22px}
.group-frame .panel{margin-bottom:16px}
.panel{background:#fff;border:1px solid #f0e9df;border-radius:20px;padding:28px;margin-bottom:18px;box-shadow:0 2px 14px rgba(120,90,50,.05)}
.panel h2{font-size:20px;font-weight:800;margin-bottom:6px;letter-spacing:.3px}
.panel .hint{color:#a89c8c;font-size:14px;margin-bottom:16px}
.legend{display:flex;gap:24px;font-size:15px;color:#8a7f6f;margin:6px 0 8px;flex-wrap:wrap}
.legend i{display:inline-block;width:22px;height:4px;border-radius:2px;vertical-align:middle;margin-right:8px}
.chart{width:100%;height:auto;display:block}
.mini-row{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin-bottom:18px}
.card.mini .num{font-size:34px}
.pending-num{color:#d8cfbf;font-size:28px!important;padding:4px 0}
details.panel{padding:0;overflow:hidden}
details.panel summary{cursor:pointer;list-style:none;padding:22px 26px;font-size:18px;font-weight:700;display:flex;justify-content:space-between;align-items:center}
details.panel summary::-webkit-details-marker{display:none}
details.panel summary .arrow{color:#e8762c;font-size:15px;font-weight:600}
details.panel[open ] summary .arrow{transform:rotate(180deg)}
details .body{padding:0 26px 26px}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:28px}
.grid2 h3{font-size:16px;margin-bottom:10px}
.twrap{overflow-x:auto}
table{width:100%;border-collapse:collapse;font-size:14px}
th{color:#a89c8c;font-weight:500;text-align:right;padding:8px 6px;border-bottom:1px solid #f0e9df;white-space:nowrap}
th:first-child,td:first-child,th:nth-child(2),td:nth-child(2){text-align:left}
td{padding:9px 6px;border-bottom:1px solid #f7f2ea;text-align:right;white-space:nowrap}
td.rank{color:#c2b6a4;width:28px}
td.page{max-width:260px;overflow:hidden;text-overflow:ellipsis}
.report-table{font-size:17px}
.report-table th,.report-table td{border:0;border-bottom:1px solid #f3ede2;text-align:center;padding:16px 12px;white-space:nowrap}
.report-table th{background:#fbf7f0;color:#8a7f6f;font-weight:600;font-size:15px;border-bottom:1px solid #ece3d5}
.report-table th:first-child{border-radius:12px 0 0 0}
.report-table th:last-child{border-radius:0 12px 0 0}
.report-table tr:last-child td{border-bottom:0}
.report-table td:first-child{text-align:center;color:#4a4238}
.report-num{color:#26221d;font-weight:800}
.qrow{display:grid;grid-template-columns:128px 1fr;gap:14px;align-items:center;padding:12px 0;border-bottom:1px solid #f7f2ea}
.qrow:last-of-type{border-bottom:0}
.qlabel{font-size:17px;font-weight:700;text-align:right}
.qbars{display:flex;flex-direction:column;gap:5px;min-width:0}
.qbar-line{display:flex;align-items:center;gap:10px;min-width:0}
.qbar{height:20px;border-radius:3px;min-width:3px;flex:0 0 auto}
.qbar.grey{background:#c2b6a4}
.qbar.orange{background:#e8762c}
.qval{font-size:16px;color:#8a7f6f;white-space:nowrap}
.qval b{color:#26221d}
.qchart-title{font-size:17px;font-weight:700;margin:22px 0 8px}
footer{color:#c2b6a4;font-size:13px;text-align:center;margin-top:10px;line-height:1.8}
section{scroll-margin-top:24px;margin-bottom:34px}
.main:has(#inquiries:not([style*="display: none"]),#ads:not([style*="display: none"])) > footer{display:none}
.section-head{display:flex;align-items:baseline;gap:12px;flex-wrap:wrap;margin-bottom:14px}
.section-head h2{font-size:23px;font-weight:800;letter-spacing:.5px}
.section-head .hint{color:#a89c8c;font-size:14px}
.section-head .freq{color:#4a4238;font-weight:800}
#seo,#geo{font-size:14px}
#seo .panel h2,#geo .panel h2{font-size:17px}
#seo .section-head h2,#geo .section-head h2{font-size:19px}
#seo .card .num,#geo .card .num{font-size:24px}
#seo .card .label,#geo .card .label{font-size:13px}
#seo .card .delta,#geo .card .delta{font-size:12px}
#seo .card,#geo .card{padding:18px}
#seo .report-table,#geo .report-table{font-size:15px}
#seo .qlabel,#geo .qlabel{font-size:15px}
#seo .qval,#geo .qval{font-size:14px}
.cards.two{grid-template-columns:repeat(2,1fr)}
.hero-card{background:linear-gradient(135deg,#f0832f,#e8762c);border-color:#e8762c;color:#fff}
.hero-card .label{color:#ffe3cc}.hero-card .delta{color:#ffe3cc}
.inq-grid{display:grid;grid-template-columns:1.35fr 1fr;gap:16px;margin-top:16px}
.inq-grid .cards{margin-bottom:0}
.donut-wrap{display:flex;align-items:center;gap:18px;flex-wrap:wrap}
.donut-svg{width:190px;height:190px;flex:0 0 auto}
.donut-legend{flex:1;min-width:140px}
.donut-legend-row{display:flex;align-items:center;gap:8px;font-size:16px;color:#8a7f6f;padding:7px 0}
.donut-legend-row i{width:12px;height:12px;border-radius:3px;flex:0 0 auto}
.donut-legend-row b{margin-left:auto;color:#26221d;font-size:19px}
.geo-grid{display:grid;grid-template-columns:1.6fr 1fr;gap:16px;margin:16px 0 18px}
.geo-hero{background:#e8762c;border-color:#e8762c}
.geo-hero .label{color:#ffe3cc}.geo-hero .delta{color:#ffe3cc}
.geo-hero .num{font-size:64px}
.cards.three{grid-template-columns:repeat(3,1fr)}
@media(max-width:960px){.cards,.cards.three{grid-template-columns:repeat(2,1fr)}.inq-grid,.geo-grid{grid-template-columns:1fr}.grid2{grid-template-columns:1fr}.mini-row{grid-template-columns:1fr}}
@media(max-width:720px){
.layout{flex-direction:column}
.side{width:100%;flex:none;height:auto;position:sticky;top:0;z-index:10;padding:12px 14px;flex-direction:row;align-items:center;overflow-x:auto;border-right:0;border-bottom:1px solid #f0e9df}
.brand{display:none}.top h1{color:#e8762c}
.nav{display:flex;flex-direction:row;gap:2px;background:#f5f0e8;border-radius:999px;padding:4px;flex:1}.nav a{flex:1;padding:7px 4px;white-space:nowrap;font-size:14px;border-radius:999px;text-align:center}.nav a.active{background:#e8762c;color:#fff}
.side .foot{display:none}
.main{padding:18px 14px 36px}
.status{margin-left:0;width:100%}
.cards,.cards.two,.cards.three{grid-template-columns:repeat(2,1fr);gap:10px}
.card,#seo .card,#geo .card{padding:16px}.card .num,#seo .card .num,#geo .card .num{font-size:24px}.card .label{font-size:13px}.card .delta{font-size:12px}
.report-table{font-size:13px;table-layout:fixed;width:100%}.report-table th,.report-table td{padding:10px 3px;white-space:normal;word-break:break-all}
.group-frame{padding:12px 12px 0}.geo-hero .num{font-size:52px}
.range{margin-left:0;flex-wrap:wrap;gap:4px;width:100%}#custom-toggle{flex:0 0 auto;padding:6px 14px}
.range button{flex:1 1 0;padding:6px 2px;font-size:12px;text-align:center}
.custom-row{flex-wrap:wrap;gap:6px}.custom-row label{display:flex;align-items:center;gap:4px;flex:1 1 0;min-width:0;white-space:nowrap}.custom-row input[type=date]{min-width:0;width:0;flex:1 1 0;padding:6px 4px;font-size:12px}.custom-row button{flex:0 0 auto;padding:7px 16px}.custom-row .hint2{flex-basis:100%}
.panel{padding:20px}
details.panel summary{padding:20px}
details .body{padding:0 20px 20px}
.qrow{grid-template-columns:86px 1fr;gap:10px}
.qlabel{font-size:15px}
.qval{font-size:14px;white-space:normal}
.qbar{height:16px}
}
</style></head><body>
<div class="layout">
<aside class="side">
<div class="brand"><div class="name">MASUMA</div><div class="sub">数据台</div></div>
<nav class="nav" id="nav">
<a href="#inquiries" class="active">询盘统计</a>
<a href="#ads">谷歌广告数据</a>
<a href="#seo">SEO</a>
<a href="#geo">GEO</a>
</nav>
<div class="foot">官网数据每天自动更新<br>数据截至 ${iso(END)}</div>
</aside>
<div class="main">
<div class="top">
<h1>MASUMA 数据台</h1>
<span class="badge">${d.mock ? "预览 · 演示数据" : "每天自动更新"}</span>
<div class="status">更新于 ${updated} · 搜索数据延迟约 2 天</div>
</div>

<section id="inquiries">
${sem.inq ? '' : `<div class="section-head"><h2>询盘统计</h2><span class="hint">只显示汇总数，不含客户明细 · <span class="freq">数据接入后更新</span></span></div>`}
${inqSection}
</section>

<section id="ads">
${sem.ads ? '' : `<div class="section-head"><h2>谷歌广告数据</h2><span class="hint">广告投放效果 · <span class="freq">接入后每天自动更新</span></span></div>`}
${adsSection}
</section>

<section id="seo">
<div class="section-head"><h2>SEO</h2><span class="hint">官网在 Google 搜索里的表现 · <span class="freq">官网数据每天自动更新，关键词每周更新一次</span></span></div>
<div class="group-frame">
<div class="panel"><h2>官网数据总览</h2>
<div class="hint">选时间段看点击 / 曝光 / 访问 / 有效访问，自动与紧邻的前一等长周期对比</div>
<div class="range-row">
<span class="period" id="period-label"></span>
<div class="range" id="range">
<button data-range="monthToDate">本月至今</button><button data-range="28" class="active">近 28 天</button><button data-range="lastMonth">上个月</button><button data-range="90">近 90 天</button><button data-range="180">近半年</button><button id="custom-toggle" type="button">自定义</button>
</div></div>
<div class="custom-row" id="custom-row" style="display:none">
<label><input type="date" id="custom-start" min="${iso(START480)}" max="${iso(END)}" value="${iso(START28)}"></label>
<span style="flex:0 0 auto;color:#8a7f6f">至</span><label><input type="date" id="custom-end" min="${iso(START480)}" max="${iso(END)}" value="${iso(END)}"></label>
<button id="custom-btn" type="button">对比</button>
<span class="hint2">可选 2026 年 4 月 1 日起任意日期</span>
<span class="err" id="custom-err"></span>
</div>
<div class="cards" style="margin-bottom:0">
<div class="card"><div class="label">搜索点击<span class="src">来源 GSC</span></div><div class="num" id="k-clicks">—</div><div class="delta" id="d-clicks"></div></div>
<div class="card"><div class="label">搜索曝光<span class="src">来源 GSC</span></div><div class="num" id="k-impressions">—</div><div class="delta" id="d-impressions"></div></div>
<div class="card"><div class="label">官网访问<span class="src">来源 GA4</span></div><div class="num" id="k-sessions">—</div><div class="delta" id="d-sessions"></div></div>
<div class="card"><div class="label">有效访问<span class="src">来源 GA4</span></div><div class="num" id="k-users">—</div><div class="delta" id="d-users"></div><div class="note-small" id="note-users"></div></div>
</div></div>
${coreTable}
${monthlyPanel}
</div>
<div class="group-frame">
${wxCard}
</div>

</section>

<section id="geo">
<div class="section-head"><h2>GEO</h2><span class="hint">AI 搜索里的上词情况 · <span class="freq">平台批次更新，无固定周期</span></span></div>
${geoSection}
</section>

<footer>数据来源：Google 搜索（GSC）/ 官网统计（GA4），只统计自然搜索流量 · 环比为紧邻的前一周期</footer>
</div></div>
<script>
var DATA = ${payload};
function fmtN(n){return Math.round(n||0).toLocaleString("en-US");}
function pct(cur,prev){return prev?(cur-prev)/prev*100:null;}
function deltaHtml(cur,prev){
  var p=pct(cur,prev);
  if(p===null) return "比上一周期 —";
  var up=p>=0;
  return '<span class="'+(up?"up":"down")+'">'+(up?"↑ ":"↓ ")+Math.abs(p).toFixed(1)+'%</span> 比上一周期';
}
var KEYS=["clicks","impressions","sessions","users"];
function showCards(cur,prev){
  for(var i=0;i<KEYS.length;i++){
    document.getElementById("k-"+KEYS[i]).textContent=fmtN(cur[KEYS[i]]);
    document.getElementById("d-"+KEYS[i]).innerHTML=
      prev?deltaHtml(cur[KEYS[i]],prev[KEYS[i]]):"比上一周期 —";
  }
}
function sumSlice(arr,i0,i1){
  var t=0;for(var i=i0;i<=i1;i++)t+=arr[i]||0;return t;
}
function customTotals(i0,i1){
  var len=i1-i0+1,cur={},prev=null,i;
  for(i=0;i<KEYS.length;i++)cur[KEYS[i]]=sumSlice(DATA[KEYS[i]],i0,i1);
  if(i0-len>=0){
    prev={};
    for(i=0;i<KEYS.length;i++)prev[KEYS[i]]=sumSlice(DATA[KEYS[i]],i0-len,i0-1);
  }
  return {cur:cur,prev:prev,len:len};
}
function renderRange(n){
  var t=DATA.totals[n];
  showCards(t.cur,t.prev);
  document.getElementById("note-users").textContent="";
  document.getElementById("custom-err").textContent="";
  if(t.start){
    document.getElementById("period-label").textContent=
      t.start+" 至 "+t.end;
  }else{
    var i1=DATA.dates.length-1,i0=i1-n+1;
    document.getElementById("period-label").textContent=
      DATA.dates[i0]+" 至 "+DATA.dates[i1];
  }
}
var lastValid={start:DATA.dates[DATA.dates.length-28],end:DATA.dates[DATA.dates.length-1]};
function renderCustom(){
  var startEl=document.getElementById("custom-start");
  var endEl=document.getElementById("custom-end");
  var errEl=document.getElementById("custom-err");
  var i0=DATA.dates.indexOf(startEl.value);
  var i1=DATA.dates.indexOf(endEl.value);
  if(i0<0||i1<0||i0>i1){
    errEl.textContent="日期不合法：请选择 2026 年 4 月 1 日起、且开始不晚于结束的日期";
    startEl.value=lastValid.start;endEl.value=lastValid.end;
    return;
  }
  errEl.textContent="";
  lastValid={start:startEl.value,end:endEl.value};
  btns.forEach(function(x){x.classList.remove("active");});
  var t=customTotals(i0,i1);
  showCards(t.cur,t.prev);
  document.getElementById("note-users").textContent="自定义周期为日数据合计";
  document.getElementById("period-label").textContent=
    DATA.dates[i0]+" 至 "+DATA.dates[i1];
}
var btns=document.querySelectorAll("#range button[data-range]");
document.getElementById("custom-toggle").addEventListener("click",function(){
  var r=document.getElementById("custom-row");
  var open=r.style.display!=="none";
  r.style.display=open?"none":"flex";
  this.classList.toggle("active",!open);
});
btns.forEach(function(b){
  b.addEventListener("click",function(){
    btns.forEach(function(x){x.classList.remove("active");});
    b.classList.add("active");
    var v=b.getAttribute("data-range");renderRange(isNaN(+v)?v:+v);
  });
});
document.getElementById("custom-btn").addEventListener("click",renderCustom);
document.querySelectorAll("#monthly-toggle button").forEach(function(b){
  b.addEventListener("click",function(){
    document.querySelectorAll("#monthly-toggle button").forEach(function(x){x.classList.remove("active");});
    b.classList.add("active");
    var k=b.getAttribute("data-monthly");
    ["impressions","clicks","sessions","users"].forEach(function(f){
      document.getElementById("monthly-"+f).style.display=(k===f?"":"none");
    });
  });
});
var navLinks=document.querySelectorAll("#nav a");
var SECTIONS=["inquiries","ads","seo","geo"];
function showSection(id){
  SECTIONS.forEach(function(x){
    document.getElementById(x).style.display=(x===id?"":"none");
  });
  navLinks.forEach(function(x){
    x.classList.toggle("active",x.getAttribute("href")==="#"+id);
  });
  window.scrollTo(0,0);
  if(history.replaceState)history.replaceState(null,"","#"+id);
}
navLinks.forEach(function(a){
  a.addEventListener("click",function(e){
    e.preventDefault();
    var id=a.getAttribute("href").slice(1);
    showSection(id);
  });
});
showSection(SECTIONS.indexOf(location.hash.slice(1))>=0?location.hash.slice(1):"inquiries");
renderRange(28);
</script>
</body></html>`;
}


const sem = await collectSem(MOCK);
const data = await collect();
await mkdir("dist", { recursive: true });
await writeFile("dist/index.html", render(data));
console.log("built dist/index.html");
