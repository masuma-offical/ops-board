// Builds the dashboard page from GA4 + GSC. Runs in GitHub Actions.
// Plaintext output goes to dist/ inside the runner only; the workflow
// encrypts it with StatiCrypt and commits only the encrypted index.html.
// Never log metric values: this repo is public and Actions logs are visible.
import { mkdir, writeFile } from "node:fs/promises";

const MOCK = process.env.MOCK === "1";
const TOKEN = process.env.GOOGLE_ACCESS_TOKEN;
const GA4_PROPERTY = process.env.GA4_PROPERTY_ID;
const GSC_SITE = process.env.GSC_SITE; // e.g. sc-domain:example.com
// Manual weekly snapshot (外贸侠 keyword counts), stored as a repo secret
// so no plaintext data lands in this public repo. JSON shape:
// {"waimaoxia":{"date":"2026-12-16","global":12345,"us":6789}}
let MANUAL = {};
try { MANUAL = JSON.parse(process.env.MANUAL_SNAPSHOT || "{}"); } catch { MANUAL = {}; }

const fmt = (n) => Math.round(Number(n) || 0).toLocaleString("en-US");
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));

// Window: last 7 complete days ending 2 days ago (GSC lags ~2 days),
// compared with the 7 days before that. Dates in Asia/Shanghai.
function windowDates() {
  const now = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Shanghai" }));
  const end = new Date(now); end.setDate(end.getDate() - 2);
  const start = new Date(end); start.setDate(start.getDate() - 6);
  const prevEnd = new Date(start); prevEnd.setDate(prevEnd.getDate() - 1);
  const prevStart = new Date(prevEnd); prevStart.setDate(prevStart.getDate() - 6);
  const iso = (d) => d.toISOString().slice(0, 10);
  return { start: iso(start), end: iso(end), prevStart: iso(prevStart), prevEnd: iso(prevEnd) };
}

async function api(url, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`API ${res.status} for ${new URL(url).hostname}`);
  return res.json();
}

async function ga4(start, end) {
  const data = await api(
    `https://analyticsdata.googleapis.com/v1beta/properties/${GA4_PROPERTY}:runReport`,
    {
      dateRanges: [{ startDate: start, endDate: end }],
      dimensions: [{ name: "sessionDefaultChannelGroup" }],
      metrics: [{ name: "sessions" }, { name: "activeUsers" }],
      dimensionFilter: {
        filter: {
          fieldName: "sessionDefaultChannelGroup",
          stringFilter: { matchType: "EXACT", value: "Organic Search" },
        },
      },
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
      dimensionFilter: {
        filter: {
          fieldName: "sessionDefaultChannelGroup",
          stringFilter: { matchType: "EXACT", value: "Organic Search" },
        },
      },
      orderBys: [{ metric: { metricName: "sessions" }, desc: true }],
      limit: 8,
    },
  );
  return (data.rows ?? []).map((r) => ({
    page: r.dimensionValues[0].value,
    sessions: Number(r.metricValues[0].value),
    users: Number(r.metricValues[1].value),
  }));
}

async function gsc(start, end, dimensions = [], rowLimit = 1) {
  const data = await api(
    `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(GSC_SITE)}/searchAnalytics/query`,
    { startDate: start, endDate: end, dimensions, rowLimit },
  );
  return data.rows ?? [];
}

function delta(cur, prev) {
  if (!prev) return { text: "— 环比", cls: "" };
  const pct = ((cur - prev) / prev) * 100;
  const up = pct >= 0;
  return { text: `${up ? "▲" : "▼"} ${Math.abs(pct).toFixed(1)}% 环比`, cls: up ? "up" : "down" };
}

async function collect() {
  const w = windowDates();
  if (MOCK) {
    return {
      w,
      gscCur: { clicks: 852, impressions: 85291 },
      gscPrev: { clicks: 801, impressions: 64408 },
      ga4Cur: { sessions: 1936, users: 798 },
      ga4Prev: { sessions: 2011, users: 679 },
      queries: [
        { keys: ["ball joint"], clicks: 96, impressions: 5210, ctr: 0.018, position: 4.2 },
        { keys: ["ignition coil"], clicks: 41, impressions: 18930, ctr: 0.002, position: 9.6 },
      ],
      pages: [{ page: "/blog/ball-joint", sessions: 412, users: 260 }],
      mock: true,
    };
  }
  if (!TOKEN || !GA4_PROPERTY || !GSC_SITE) throw new Error("missing env");
  const [gCur, gPrev, aCur, aPrev, queries, pages] = await Promise.all([
    gsc(w.start, w.end), gsc(w.prevStart, w.prevEnd),
    ga4(w.start, w.end), ga4(w.prevStart, w.prevEnd),
    gsc(w.start, w.end, ["query"], 10),
    ga4Pages(w.start, w.end),
  ]);
  const pick = (rows) => ({
    clicks: rows[0]?.clicks ?? 0, impressions: rows[0]?.impressions ?? 0,
  });
  return { w, gscCur: pick(gCur), gscPrev: pick(gPrev), ga4Cur: aCur, ga4Prev: aPrev, queries, pages };
}

function render(d) {
  const cards = [
    ["GSC 点击次数", d.gscCur.clicks, d.gscPrev.clicks],
    ["GSC 曝光次数", d.gscCur.impressions, d.gscPrev.impressions],
    ["GA4 访问次数（Organic）", d.ga4Cur.sessions, d.ga4Prev.sessions],
    ["GA4 有效访问次数（Organic）", d.ga4Cur.users, d.ga4Prev.users],
  ].map(([label, cur, prev]) => {
    const dl = delta(cur, prev);
    return `<div class="card"><div class="label">${label}</div><div class="num">${fmt(cur)}</div><div class="delta ${dl.cls}">${dl.text}</div></div>`;
  }).join("");

  const qrows = d.queries.map((q) =>
    `<tr><td>${esc(q.keys[0])}</td><td>${fmt(q.clicks)}</td><td>${fmt(q.impressions)}</td><td>${(q.ctr * 100).toFixed(1)}%</td><td>${q.position.toFixed(1)}</td></tr>`,
  ).join("");
  const prows = d.pages.map((p) =>
    `<tr><td>${esc(p.page)}</td><td>${fmt(p.sessions)}</td><td>${fmt(p.users)}</td></tr>`,
  ).join("");
  const today = new Date().toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" });
  const wx = MANUAL.waimaoxia;
  const wxPanel = wx
    ? `<div class="panel"><h2>外贸侠关键词数（SEMrush）</h2>
<div class="cards" style="grid-template-columns:repeat(2,1fr);margin-bottom:0">
<div class="card"><div class="label">全球关键词数</div><div class="num">${fmt(wx.global)}</div></div>
<div class="card"><div class="label">美国关键词数</div><div class="num">${fmt(wx.us)}</div></div></div>
<p class="note" style="margin-top:10px">数据日期：${esc(wx.date)} · 每周三手动同步</p></div>`
    : `<div class="panel"><h2>外贸侠关键词数（SEMrush）</h2>
<p class="note">待首次同步：每周三周报时更新全球 / 美国关键词数。</p></div>`;

  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="robots" content="noindex,nofollow">
<title>数据监控台</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;background:#faf7f2;color:#333;padding:20px 16px 40px}
.wrap{max-width:1080px;margin:0 auto}
header{display:flex;justify-content:space-between;align-items:flex-end;flex-wrap:wrap;gap:8px;margin-bottom:6px}
h1{font-size:24px;font-weight:600}h1 .dot{color:#e8762c}
.sub{color:#8a8178;font-size:13px;margin-bottom:18px}
.badge{display:inline-block;background:#fdf0e2;color:#c25e1a;border:1px solid #f3d9bd;border-radius:999px;padding:2px 10px;font-size:12px}
.cards{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-bottom:14px}
.card{background:#fff;border:1px solid #eee5da;border-radius:14px;padding:16px}
.card .label{font-size:13px;color:#8a8178;margin-bottom:6px}
.card .num{font-size:28px;font-weight:600;line-height:1.1}
.card .delta{font-size:12px;margin-top:6px}
.up{color:#2e9e5b}.down{color:#d64545}
.panel{background:#fff;border:1px solid #eee5da;border-radius:14px;padding:18px;margin-bottom:14px}
.panel h2{font-size:16px;font-weight:600;margin-bottom:14px}
table{width:100%;border-collapse:collapse;font-size:13px}
th{color:#8a8178;font-weight:500;text-align:right;padding:8px 6px;border-bottom:1px solid #eee5da;white-space:nowrap}
th:first-child,td:first-child{text-align:left}
td{padding:9px 6px;border-bottom:1px solid #f5efe6;text-align:right;white-space:nowrap}
.twrap{overflow-x:auto}
.note{color:#8a8178;font-size:13px;line-height:1.7}
footer{color:#b3a99c;font-size:12px;text-align:center;margin-top:8px}
@media(max-width:720px){.cards{grid-template-columns:repeat(2,1fr)}h1{font-size:20px}.card .num{font-size:23px}}
</style></head><body><div class="wrap">
<header><h1>数据监控台<span class="dot">.</span></h1>
<span class="badge">${d.mock ? "样板 · 演示数据" : "自动更新 · GA4 + GSC"}</span></header>
<div class="sub">统计周期：${d.w.start} 至 ${d.w.end}（近 7 天）· 环比前 7 天 · 更新于 ${today}</div>
<div class="cards">${cards}</div>
<div class="panel"><h2>GSC 关键词 Top 10（按点击）</h2>
<div class="twrap"><table><tr><th>关键词</th><th>点击</th><th>曝光</th><th>点击率</th><th>平均排名</th></tr>${qrows}</table></div></div>
<div class="panel"><h2>GA4 Organic 落地页 Top 8（按访问次数）</h2>
<div class="twrap"><table><tr><th>落地页</th><th>访问次数</th><th>有效访问次数</th></tr>${prows}</table></div></div>
${wxPanel}
<div class="panel"><h2>待接入</h2>
<p class="note">阿里国际站询盘 / 流量：手动快照，周更同步到本页。</p></div>
<footer>数据来源：Google Search Console / GA4（Organic Search）· GSC 数据延迟约 2 天</footer>
</div></body></html>`;
}

const data = await collect();
await mkdir("dist", { recursive: true });
await writeFile("dist/index.html", render(data));
console.log("built dist/index.html");
