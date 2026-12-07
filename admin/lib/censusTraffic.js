/**
 * censusTraffic.js
 *
 * **ルート候補の「混みやすい区間」（平日の朝夕）を数える**純ロジック（通信はしない）。
 *
 * 利用者の要望（2026-12-05）「渋滞を避けて…ルートを提案・生成をさらに強化したい」。
 * 設計書 `docs/route-enhancement-plan.md`（app repo）の 1 章・段階A: 候補に「混みやすい区間 4.2km（平日の朝夕）」を
 * 出すだけで、避けない（利用者の判断 2026-12-06「段階Aの作り込みに進む」）。
 *
 * 【材料】道路交通センサス（令和3年度・国土交通省）の区間の数字を OSM の道に移したもの
 *   `admin/data/census-ways.json`（作り方は `admin/buildCensusTraffic.py`）。
 *   ⚠️ **出典の表示が要る**（公共データ利用規約 PDL1.0）: 「出典：令和3年度全国道路・街路交通情勢調査（国土交通省）を加工して作成」
 *   ⚠️ **平日の調べだけ**（2021年秋）。休日の観光地の混み方は入っていない
 *
 * 【数え方】経路の辺（`/trace_attributes` の `edge.way_id`）が混みやすい道なら、その長さを数える。
 *   混みやすい = 混雑度 1.25 以上 かつ 朝夕の旅行速度 20km/h 未満（設計書 1.3）。
 *   ⚠️ **向きは見ない。** 旅行速度は上り下りの平均（朝は上り・夕は下りが混む道を、どちらの向きでも数える）
 */
"use strict";

const fs = require("fs");
const path = require("path");

const FILE = path.join(__dirname, "..", "data", "census-ways.json");

const JAM = {
  //: 混雑度。1.25 以上は「ピーク時間を中心に混雑する時間帯が加速度的に増える」（センサスの目安）
  minKonz: 1.25,
  //: 朝夕（混雑時）の旅行速度の上限（km/h）
  maxPeakKmh: 20,
  //: 混む辺の間の短い途切れ（交差点の中の辺・数字の付いていない短い道）はつなぐ
  joinGapMeters: 150,
  //: これより短い塊は出さない（交差点ひとつぶんを「混みやすい区間」と言わない）
  minRunMeters: 300,
};

let cached = null;

/**
 * 道ごとの数字を読む（1回だけ）。無ければ空（混みやすい区間を出さないだけ。経路は止めない）
 * @returns {Map<string, {konz:number|null, peakKmh:number|null, dayKmh:number|null}>}
 */
function load(file = FILE) {
  if (cached && cached.file === file) return cached.ways;
  const ways = new Map();
  try {
    const doc = JSON.parse(fs.readFileSync(file, "utf8"));
    for (const [id, v] of Object.entries(doc.ways || {})) {
      if (!Array.isArray(v)) continue;
      ways.set(String(id), valuesOf(v));
    }
  } catch (e) {
    // 読めなければ空
  }
  cached = { file, ways };
  return ways;
}

/**
 * [混雑度×100, 朝夕×10, 昼間×10(, 細い区間の車道幅員×10)]（-1 は値なし）→ 数字。
 * 4つ目は**細い区間の道だけ**にある（車道 5.5m 未満。幅が分からなければ 0）。`narrow` が真
 */
function valuesOf(v) {
  const n = (x, scale) => (Number.isFinite(x) && x >= 0 ? x / scale : null);
  const narrow = v.length > 3 && Number.isFinite(v[3]) && v[3] >= 0;
  return { konz: n(v[0], 100), peakKmh: n(v[1], 10), dayKmh: n(v[2], 10),
           narrow, narrowWidth: narrow && v[3] > 0 ? v[3] / 10 : null };
}

/** 平日の朝夕に混みやすい道か */
function isJam(v, cfg = JAM) {
  return !!v && v.konz != null && v.konz >= cfg.minKonz
    && v.peakKmh != null && v.peakKmh > 0 && v.peakKmh < cfg.maxPeakKmh;
}

/**
 * `/trace_attributes` の辺 → 混みやすい区間の塊。
 * @param edges [{ way_id, length(km), speed(km/h), begin_shape_index, end_shape_index }]（番号は経路の線の番号）
 * @param ways  `load()` の結果
 * @returns [{ begin, end, meters, konz, peakKmh, normalSeconds, peakSeconds }]
 *   `konz` は塊の中の最大、`peakKmh` は長さで重みを付けた平均。
 *   `normalSeconds` は Valhalla の速さで走ったとき、`peakSeconds` は混む辺を朝夕の旅行速度で走ったとき
 */
function jamRunsOf(edges, ways, cfg = JAM) {
  const runs = [];
  let cur = null;
  let gap = null;   // 混む辺のあとの、まだ塊に入れていない辺
  const flushGap = () => {
    if (!cur || !gap) return;
    cur.end = gap.end;
    cur.meters += gap.meters;
    cur.normalSeconds += gap.normalSeconds;
    cur.peakSeconds += gap.normalSeconds;
    gap = null;
  };
  const close = () => {
    if (cur && cur.meters >= cfg.minRunMeters) {
      runs.push({
        begin: cur.begin, end: cur.end, meters: Math.round(cur.meters),
        konz: Math.round(cur.konz * 100) / 100,
        peakKmh: Math.round((cur.jamMeters > 0 ? cur.peakWeighted / cur.jamMeters : 0) * 10) / 10,
        normalSeconds: Math.round(cur.normalSeconds),
        peakSeconds: Math.round(cur.peakSeconds),
      });
    }
    cur = null;
    gap = null;
  };
  for (const e of edges || []) {
    const meters = (Number(e.length) || 0) * 1000;
    const speed = Number(e.speed) > 0 ? Number(e.speed) : null;
    const normalSeconds = speed ? meters / (speed / 3.6) : 0;
    const v = e.way_id != null ? ways.get(String(e.way_id)) : null;
    if (isJam(v, cfg)) {
      if (cur && gap && gap.meters <= cfg.joinGapMeters) flushGap();
      else if (cur && gap) close();
      if (!cur) {
        cur = { begin: e.begin_shape_index, end: e.end_shape_index, meters: 0, jamMeters: 0, konz: 0,
                peakWeighted: 0, normalSeconds: 0, peakSeconds: 0 };
      }
      cur.end = e.end_shape_index;
      cur.meters += meters;
      cur.jamMeters += meters;
      cur.konz = Math.max(cur.konz, v.konz);
      cur.peakWeighted += v.peakKmh * meters;
      cur.normalSeconds += normalSeconds;
      // ⚠️ 混む辺は朝夕の旅行速度で走る。Valhalla の速さのほうが遅ければそちら（遅く見積もりすぎない）
      cur.peakSeconds += Math.max(normalSeconds, meters / (v.peakKmh / 3.6));
    } else if (cur) {
      if (!gap) gap = { end: e.end_shape_index, meters: 0, normalSeconds: 0 };
      gap.end = e.end_shape_index;
      gap.meters += meters;
      gap.normalSeconds += normalSeconds;
      if (gap.meters > cfg.joinGapMeters) close();
    }
  }
  close();
  return runs;
}

/**
 * **細い区間**（車道 5.5m 未満＝センサスの「1車線道路」の国道・主要地方道）の決めごと。
 * 利用者の判断（2026-12-07）「センサスの1の道で細い区間の目印として使いたい」（設計書 app repo
 * `docs/census-narrow-winter-plan.md`）。ルート候補の札と地図・ナビの音声に使う。**避けない**（避けるのは 125cc の
 * `narrowRoads.js` だけ）
 */
const NARROW = {
  //: 細い辺の間の短い途切れ（交差点の中の辺・数字の付いていない短い道）はつなぐ
  joinGapMeters: 150,
  //: これより短い塊は出さない（橋の手前だけ少し狭い、のような所まで言わない）
  minRunMeters: 300,
};

/** 細い区間の道か（`load()` の値） */
function isNarrow(v) {
  return !!v && v.narrow === true;
}

/**
 * `/trace_attributes` の辺 → 細い区間の塊。
 * @param edges [{ way_id, length(km), begin_shape_index, end_shape_index }]（番号は経路の線の番号）
 * @param ways  `load()` の結果
 * @returns [{ begin, end, meters, widthM }]。`widthM` は塊の中の車道幅員の最小（分からなければ null）
 */
function narrowRunsOf(edges, ways, cfg = NARROW) {
  const runs = [];
  let cur = null;
  let gap = null;
  const close = () => {
    if (cur && cur.narrowMeters >= cfg.minRunMeters) {
      runs.push({ begin: cur.begin, end: cur.end, meters: Math.round(cur.meters), widthM: cur.widthM });
    }
    cur = null;
    gap = null;
  };
  for (const e of edges || []) {
    const meters = (Number(e.length) || 0) * 1000;
    const v = e.way_id != null ? ways.get(String(e.way_id)) : null;
    if (isNarrow(v)) {
      if (cur && gap && gap.meters <= cfg.joinGapMeters) {
        cur.end = gap.end;
        cur.meters += gap.meters;
        gap = null;
      } else if (cur && gap) {
        close();
      }
      if (!cur) cur = { begin: e.begin_shape_index, end: e.end_shape_index, meters: 0, narrowMeters: 0, widthM: null };
      cur.end = e.end_shape_index;
      cur.meters += meters;
      cur.narrowMeters += meters;
      if (v.narrowWidth != null) cur.widthM = cur.widthM == null ? v.narrowWidth : Math.min(cur.widthM, v.narrowWidth);
    } else if (cur) {
      if (!gap) gap = { end: e.end_shape_index, meters: 0 };
      gap.end = e.end_shape_index;
      gap.meters += meters;
      if (gap.meters > cfg.joinGapMeters) close();
    }
  }
  close();
  return runs;
}

/** 経路全体の細い区間の合計（m） */
function narrowSummary(spans) {
  return { meters: Math.round((spans || []).reduce((m, sp) => m + (sp.meters || 0), 0)) };
}

/** 経路全体の合計（混みやすい区間の長さと、平日の朝夕に余計にかかりそうな秒） */
function jamSummary(spans) {
  let meters = 0;
  let extraSeconds = 0;
  for (const sp of spans || []) {
    meters += sp.meters || 0;
    extraSeconds += Math.max(0, (sp.peakSeconds || 0) - (sp.normalSeconds || 0));
  }
  return { meters: Math.round(meters), extraSeconds: Math.round(extraSeconds) };
}

module.exports = { JAM, NARROW, FILE, load, valuesOf, isJam, jamRunsOf, jamSummary, isNarrow, narrowRunsOf, narrowSummary };
