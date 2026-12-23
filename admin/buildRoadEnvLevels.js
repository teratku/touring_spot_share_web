#!/usr/bin/env node
"use strict";
/**
 * admin/buildRoadEnvLevels.js
 *
 * 「道の環境」の段（1〜5）と「全国で上から何%」の物差しを作る → `data/road-env-levels.json`。
 * 配信中のおすすめ道路（`data/road-recommend`）すべてを測り、分布の下から20%ずつを段にする（`lib/roadEnv.js` の `buildLevels`）。
 *
 * ⚠️ `buildRoadEnv.py`（センサスの焼き直し）のあとに作り直すこと。おすすめ道路を足しただけなら、急がなくてよい。
 *
 * 使い方: node buildRoadEnvLevels.js
 */
const fs = require("fs");
const path = require("path");
const env = require("./lib/roadEnv");

const dir = path.join(__dirname, "data", "road-recommend");
const store = new env.RoadEnvStore();
if (!store.codes().length) {
  console.error(`${env.DATA_DIR} が無い（先に buildRoadEnv.py を動かす）`);
  process.exit(1);
}
const summaries = [];
const sum = { total: 0, section: 0, route: 0 };
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
  const doc = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
  for (const seg of doc.segments || []) {
    const m = env.measureRoad({ ...seg, prefecture: doc.prefecture }, store, null);
    if (!m) continue;
    summaries.push(m.summary);
    sum.total += m.summary.totalKm; sum.section += m.summary.sectionKm; sum.route += m.summary.routeKm;
  }
}
const levels = env.buildLevels(summaries);
fs.writeFileSync(env.LEVELS_FILE, JSON.stringify({
  source: env.SOURCE, built: new Date().toISOString().slice(0, 10), roads: summaries.length,
  coverage: { totalKm: Math.round(sum.total), sectionKm: Math.round(sum.section), routeKm: Math.round(sum.route) },
  levels,
}) + "\n");
const pct = (v) => `${(v / sum.total * 100).toFixed(1)}%`;
console.log(`道 ${summaries.length}本・${Math.round(sum.total)}km: 位置まで合った ${pct(sum.section)}・路線の平均 ${pct(sum.route)}・データなし ${pct(sum.total - sum.section - sum.route)}`);
for (const [id, l] of Object.entries(levels)) {
  const b = env.ITEMS[id].better;
  console.log(`  ${env.ITEMS[id].label}: ${l.count}本・段の境目 ${[20, 40, 60, 80].map((p) => l.percentiles[p] * b).join(" / ")}`);
}
const flags = {};
for (const s of summaries) for (const f of s.flags) flags[f] = (flags[f] || 0) + 1;
console.log("  目印:", Object.entries(flags).map(([k, n]) => `${env.FLAGS[k].label} ${n}本`).join("・"));
