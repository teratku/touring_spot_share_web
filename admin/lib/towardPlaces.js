/**
 * towardPlaces.js
 *
 * **一般道の曲がり角で言う「〜方面」を、経路から推定する**（純ロジック＋材料の読み込み）。
 *
 * 利用者の要望（2026-11-15・125cc の実走）:「青看板のように〜方面(例：所沢・新座方面)みたいな案内があると
 * 音声案内がさらにわかりやすくなるのでは無いか」。判断: 経路から推定する。
 *
 * 【なぜ推定か】Valhalla は一般道の曲がる指示に方面を返さない（実測 10区間・231件中0件）。
 *   OSM の青看板（`destination_sign`）は全国137か所しか無い。
 *
 * 【推定のしかた】看板が示すのは「その道の先にある町」。経路が曲がった先の道を長く走るなら、
 *   その間に通る町は看板の町とおおむね重なる。だから:
 *   1. 曲がった先で、同じ道（名前・番号が重なる）をまっすぐ走り続ける長さを測る
 *   2. それが `minStretchMeters` 未満なら言わない（すぐ曲がるなら看板の町とずれる）
 *   3. その間を 500m おきに見て、いちばん近い市町村・区（`toward-places.json`）を並べる
 *   4. 曲がり角のある町を除いて、最初に入る町と、いちばん遠くで入る市・区（あれば）を言う
 * ⚠️ **本物の看板と同じとは限らない。** 本物の方面（`towardNames`）があるときはそちらを使う（アプリ）
 * ⚠️ 町の境は持っていない。いちばん近い役所の点で決める（町の形のおおよそ）
 */
"use strict";
const fs = require("fs");
const path = require("path");

const TOWARD = {
  /** 曲がった先で同じ道を走る長さがこれ未満なら言わない（m） */
  minStretchMeters: 3000,
  /** 見る長さの上限（m）。遠すぎる町は看板に出ない */
  maxStretchMeters: 40000,
  /** 見る間隔（m） */
  sampleMeters: 500,
  /** 町に入ったとみなすには、続けてこれだけ走ること（点の数）。境のちらつきを拾わない */
  minSamplesInPlace: 2,
  /** いちばん近い町の点がこれより遠ければ、町が分からないとみなす（m） */
  maxPlaceMeters: 15000,
  /** 2つ目の町は、1つ目の町に入ってからこれ以上先で入ること（m） */
  minSecondGapMeters: 5000,
  /** 言う町の数 */
  maxNames: 2,
};

/** 方面を付ける操作（曲がる・分かれる）。まっすぐ・到着・Uターン・船は付けない */
const TURNS = new Set(["turnSlightRight", "turnRight", "turnSharpRight", "turnSharpLeft", "turnLeft",
                       "turnSlightLeft", "rampRight", "rampLeft", "ramp", "keepRight", "keepLeft"]);
/** 曲がった先の道を「走り続けている」とみなす操作 */
const CONTINUES = new Set(["straight", "keepRight", "keepLeft", "merge", "turnSlightRight", "turnSlightLeft"]);

function metersBetween(a, b) {
  const R = 6_371_000, rad = (d) => (d * Math.PI) / 180;
  const p1 = rad(a[1]), p2 = rad(b[1]);
  const dp = p2 - p1, dl = rad(b[0] - a[0]);
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** 町の点の探し場（0.1度の升目） */
function makeIndex(places) {
  const cells = new Map();
  for (const p of places || []) {
    const key = `${Math.floor(p[0] * 10)}:${Math.floor(p[1] * 10)}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(p);
  }
  return {
    /** いちばん近い町（[緯度, 経度, 種類, 名前, 英語]）。遠ければ null。pt は [経度, 緯度] */
    nearest(pt, maxMeters = TOWARD.maxPlaceMeters) {
      const cy = Math.floor(pt[1] * 10), cx = Math.floor(pt[0] * 10);
      let best = null, bestD = Infinity;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          for (const p of cells.get(`${cy + dy}:${cx + dx}`) || []) {
            const d = metersBetween(pt, [p[1], p[0]]);
            if (d < bestD) { bestD = d; best = p; }
          }
        }
      }
      return bestD <= maxMeters ? best : null;
    },
  };
}

let loaded = null;
/** 材料（`admin/data/toward-places.json`）。無ければ空（方面を言わないだけ） */
function defaultIndex() {
  if (loaded) return loaded;
  let places = [];
  try {
    const file = path.join(__dirname, "..", "data", "toward-places.json");
    places = JSON.parse(fs.readFileSync(file, "utf8")).places || [];
  } catch (e) {
    console.error(`方面の材料が読めません（方面を言わないだけ）: ${e.message}`);
  }
  loaded = makeIndex(places);
  return loaded;
}

/** 同じ道か（名前・番号のどれかが重なる）。名前が無い同士は同じとみなさない */
function sameRoad(a, b) {
  const x = new Set((a.roadNames || []).filter(Boolean));
  return (b.roadNames || []).some((n) => x.has(n));
}

/**
 * 曲がる指示ごとに、推定した方面（`towardPlaces`: 日本語の名前…, 英語の名前…）を付ける。
 * 付けないときは空の配列。
 * @param steps  指示（`maneuver`・`roadNames`・`roadKind`・`towardNames`・`beginIndex`・`endIndex`・`distanceMeters`・`isLegEnd`）
 * @param points 経路の線（[経度, 緯度]）
 */
function attachTowardPlaces(steps, points, index = defaultIndex(), cfg = TOWARD) {
  const cum = [0];
  for (let i = 1; i < (points || []).length; i++) cum.push(cum[i - 1] + metersBetween(points[i - 1], points[i]));
  for (let i = 0; i < steps.length; i++) {
    const st = steps[i];
    st.towardPlaces = [];
    if (!TURNS.has(st.maneuver)) continue;
    // ⚠️ 高速は本物の看板（`towardNames`）がある。推定で上書きしない
    if (st.roadKind === "expressway") continue;
    if ((st.towardNames || []).length) continue;
    // 1. 同じ道を走り続ける長さ
    let last = i;
    let stretch = st.distanceMeters || 0;
    while (!steps[last].isLegEnd && last + 1 < steps.length && stretch < cfg.maxStretchMeters) {
      const nx = steps[last + 1];
      if (!CONTINUES.has(nx.maneuver) || !sameRoad(st, nx)) break;
      last++;
      stretch += nx.distanceMeters || 0;
    }
    if (stretch < cfg.minStretchMeters) continue;
    // 2. 500m おきに町を見る
    const from = st.beginIndex, to = Math.min(steps[last].endIndex, points.length - 1);
    if (!(from >= 0 && to > from)) continue;
    const here = index.nearest(points[from]);
    const seq = [];   // { place, at（曲がり角からの距離）, count }
    let next = cum[from];
    for (let k = from; k <= to; k++) {
      if (cum[k] < next) continue;
      if (cum[k] - cum[from] > cfg.maxStretchMeters) break;
      next = cum[k] + cfg.sampleMeters;
      const p = index.nearest(points[k]);
      if (!p) continue;
      const tail = seq[seq.length - 1];
      if (tail && tail.place === p) tail.count++;
      else seq.push({ place: p, at: cum[k] - cum[from], count: 1 });
    }
    // 3. 曲がり角の町と、すぐ抜けた町（境のちらつき）を除く
    const entered = [];
    for (const s of seq) {
      if (s.place === here) continue;
      if (s.count < cfg.minSamplesInPlace && s !== seq[seq.length - 1]) continue;
      if (entered.some((e) => e.place === s.place)) continue;
      entered.push(s);
    }
    if (!entered.length) continue;
    // 4. 最初に入る町と、いちばん遠くで入る市・区
    const picked = [entered[0]];
    const far = [...entered].reverse().find((e) => e !== entered[0]
      && (e.place[2] === "city" || e.place[2] === "ward")
      && e.at - entered[0].at >= cfg.minSecondGapMeters);
    if (far && picked.length < cfg.maxNames) picked.push(far);
    st.towardPlaces = [...picked.map((e) => e.place[3]), ...picked.map((e) => e.place[4]).filter(Boolean)];
  }
  return steps;
}

module.exports = { TOWARD, makeIndex, attachTowardPlaces, sameRoad };
