"use strict";
/**
 * roadStats.js — 「数字」のページに出す、おすすめ道路の集計（県ごと・全国の分かれ方・上位の道）。
 *
 * 中身は `data/road-recommend/*.json`（配信と同じ生成物）と、道の環境（`lib/roadEnv.js`・道路交通センサス）。
 * ⚠️ 道の環境は調整ツールだけのもの（2026-12-24 の判断）。公開サイトに出さない
 * ⚠️ 平均でなく中央値で出す（1本だけ飛び抜けた道に引っぱられない）
 * ⚠️ 環境の数字は、位置まで合った道（basis が "section"）だけで数える。路線の平均しか無い道を混ぜると、並べ替えが狂う
 */
const fs = require("fs");
const path = require("path");
const roadEnv = require("./roadEnv");

const DIR = path.join(__dirname, "..", "data", "road-recommend");
const ONE_LANE_KM = 0.3;   // 1車線の区間があると言う長さ（公開サイトの車線の札と同じ。roads-lib.js の LANES.oneKm）
const TOP = 15;

/** 分かれ方のグラフ。edges は階級の境目（最後は「それ以上」） */
const HISTOGRAMS = [
  { id: "curviness", label: "曲がり具合", unit: "度/km", edges: [0, 200, 300, 400, 500, 600, 700, 800], digits: 0 },
  { id: "width", label: "車道の幅", unit: "m", edges: [0, 4, 5, 5.5, 6, 6.5, 7], digits: 1 },
  { id: "vol24", label: "平日1日の台数", unit: "台", edges: [0, 200, 500, 1000, 2000, 5000, 10000], digits: 0 },
  { id: "signals", label: "信号の数", unit: "か所/km", edges: [0, 0.01, 0.1, 0.3, 0.5, 1], digits: 2 },
];

const median = (list) => {
  const v = list.filter((x) => x != null && Number.isFinite(x)).sort((a, b) => a - b);
  return v.length ? (v[(v.length - 1) >> 1] + v[v.length >> 1]) / 2 : null;
};
const round = (x, digits) => (x == null ? null : Number(x.toFixed(digits)));

/** 1本の道から、集計に使う数字だけを取り出す。@param env measureRoad の答え（無ければ null） */
function rowOf(seg, doc, env) {
  const s = env && env.summary, own = s && s.basis === "section" ? s : null;
  return {
    id: seg.id, prefecture: doc.prefecture, romaji: doc.romaji, name: seg.title || seg.name || "名前なし", ref: seg.ref || "", km: Number(seg.lengthKm) || 0, score: seg.score,
    curviness: seg.curviness == null ? null : Number(seg.curviness),
    width: own && own.width, vol24: own && own.vol24, signals: own && own.signals,
    flags: own ? own.flags : [], levels: own && env.levels ? env.levels : null, known: !!own,
    lanes: seg.lanes || null, toll: !!seg.toll,
  };
}

/** 集まりの数字（全国・1県） */
function summarize(rows) {
  const lanes = rows.filter((r) => r.lanes), known = rows.filter((r) => r.known);
  const has = (flag) => known.filter((r) => r.flags.includes(flag)).length;
  return {
    count: rows.length, km: round(rows.reduce((a, r) => a + r.km, 0), 0),
    score: round(median(rows.map((r) => r.score)), 1), curviness: round(median(rows.map((r) => r.curviness)), 0),
    width: round(median(known.map((r) => r.width)), 1), vol24: round(median(known.map((r) => r.vol24)), 0),
    laneKnown: lanes.length, oneLane: lanes.filter((r) => r.lanes.one >= ONE_LANE_KM).length,
    known: known.length, busy: has("busy"), signals: has("signals"), trucks: has("trucks"), narrow: has("narrow"),
    toll: rows.filter((r) => r.toll).length,
  };
}

function histogram({ id, edges, ...rest }, rows) {
  const counts = edges.map(() => 0);
  let total = 0;
  for (const r of rows) {
    if (r[id] == null || !Number.isFinite(r[id])) continue;
    total++;
    counts[edges.findLastIndex((e) => r[id] >= e)]++;
  }
  return { id, edges, ...rest, counts, total };
}

/** 空いていて・信号が少なくて・よく曲がる道（3つとも5段階のいちばん上）を、点数の順に */
function bestRoads(rows) {
  const all = rows.filter((r) => r.levels && ["empty", "flow", "curve"].every((k) => r.levels[k] && r.levels[k].level === 5));
  return { count: all.length, roads: all.sort((a, b) => b.score - a.score).slice(0, TOP).map((r) => ({
    id: r.id, prefecture: r.prefecture, romaji: r.romaji, name: r.name, ref: r.ref, km: round(r.km, 1), score: r.score,
    curviness: round(r.curviness, 0), vol24: round(r.vol24, 0), width: round(r.width, 1), signals: round(r.signals, 2),
  })) };
}

/** 集計の全部。@param docs 県ごとの生成物 @param measure 道の環境を測る関数 */
async function build(docs, measure) {
  const rows = [];
  for (const doc of docs) {
    for (const seg of doc.segments || []) rows.push(rowOf(seg, doc, measure({ ...seg, prefecture: doc.prefecture })));
    await new Promise((r) => setImmediate(r));   // 全県で8秒ほど。県ごとに手を離し、ほかの画面を待たせない
  }
  const by = new Map(docs.map((d) => [d.romaji, []]));
  for (const r of rows) by.get(r.romaji).push(r);
  return {
    total: summarize(rows),
    prefectures: docs.map((d) => ({ romaji: d.romaji, name: d.prefecture, builtAt: d.builtAt, ...summarize(by.get(d.romaji)) })),
    histograms: HISTOGRAMS.map((h) => histogram(h, rows)), best: bestRoads(rows),
    builtAt: docs.map((d) => d.builtAt).filter(Boolean).sort().at(-1) || null, source: roadEnv.SOURCE,
  };
}

let cache = null;
/** 生成物が変わるまで覚えておく。⚠️ 計算中に2回目が来ても、同じ計算を待たせる（8秒を重ねない） */
function load(dir = DIR) {
  const files = fs.readdirSync(dir).filter((f) => /^[a-z]+\.json$/.test(f)).sort();
  const stamp = (f) => { try { return fs.statSync(f).mtimeMs; } catch (e) { return 0; } };
  const key = [dir, ...files.map((f) => `${f}:${stamp(path.join(dir, f))}`), stamp(roadEnv.LEVELS_FILE), stamp(path.join(roadEnv.DATA_DIR, "index.json"))].join("|");
  if (cache && cache.key === key) return cache.value;
  const docs = files.map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"))).filter((d) => d.romaji && Array.isArray(d.segments));
  const store = new roadEnv.RoadEnvStore(), levels = roadEnv.loadLevels();
  const value = build(docs, (seg) => (store.codes().length ? roadEnv.measureRoad(seg, store, levels) : null));
  cache = { key, value };
  value.catch(() => { if (cache && cache.value === value) cache = null; });
  return value;
}

module.exports = { load, build, summarize, histogram, bestRoads, rowOf, median, HISTOGRAMS, ONE_LANE_KM };
