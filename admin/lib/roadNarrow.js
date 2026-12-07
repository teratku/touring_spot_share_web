"use strict";
/**
 * roadNarrow.js — おすすめ道路の「狭い区間」（車道 5.5m 未満の国道・主要地方道を通る長さ）。
 *
 * 利用者の判断（2026-12-07）「センサスの1の道で細い区間の目印として使いたい」→ おすすめ道路の札にも出す
 * （設計書 app repo `docs/census-narrow-winter-plan.md` 4.2）。
 *
 * 材料: 道路交通センサス（令和3年度）の「1車線道路」を OSM の道に移したもの（`data/census-ways.json` の4つ目。
 *   作り方は `buildCensusTraffic.py`）。⚠️ 当てているのは一般国道と主要地方道だけ（一般県道・市道は入らない）。
 *   ⚠️ **出典の表示が要る**（公共データ利用規約 PDL1.0）。アプリの説明に出す。
 *
 * 測り方: グリッド CSV の断片のうち、OSM の道 ID が細い区間の道のものを集めて線の格子にし、
 *   おすすめ道路の線と重ねる（有料の測り方 `roadToll.measureToll` と同じ。近さ 15m・向きの差 30° 以内）。
 *   ⚠️ **調整を当てたあとの線で測る**（手で形を直した道も同じ物差しで）。手で足した道も線が重なれば数える
 */
const { encode } = require("./polyline");
const { buildTollIndex, measureToll } = require("./roadToll");

/** これより短ければ付けない（m）。橋の手前だけ少し狭い、のような所まで札にしない（ルート候補の細い区間と同じ） */
const MIN_METERS = 300;

/** 細い区間の道の ID（文字列）の集まり。`census.load()` の結果から */
function narrowWayIds(census) {
  const ids = new Set();
  for (const [id, v] of census || []) if (v && v.narrow === true) ids.add(String(id));
  return ids;
}

/**
 * 県の断片から、細い区間の道の線の格子を作る。細い道が1本も無ければ null。
 * @param fragments [{ osmId, name, ref, highway, points: [[経度, 緯度]…] }]（`buildRoadRecommend.js` の断片）
 */
function buildNarrowIndex(fragments, ids) {
  if (!ids || !ids.size) return null;
  const ways = [];
  for (const f of fragments || []) {
    if (!f || f.osmId == null || !ids.has(String(f.osmId)) || !f.points || f.points.length < 2) continue;
    // ⚠️ 高速の札（motorway）にしないこと。`measureToll` は高速を名前が同じときだけ数える
    ways.push({ n: f.name || "", r: f.ref || "", h: "narrow", p: encode(f.points) });
  }
  return ways.length ? buildTollIndex(ways) : null;
}

/**
 * 区間に「狭い区間」の長さを付ける（`narrowKm`。300m 未満は付けない）。格子が無ければそのまま返す
 * @param segments 調整を当てたあとの区間（`polyline` を持つ形）
 */
function applyNarrow(segments, index, decode) {
  if (!index) return segments;
  return segments.map((segment) => {
    const { narrowKm, ...rest } = segment;   // 前の値は捨てて測り直す
    const measured = measureToll(decode(rest.polyline || ""), index, {});
    if (measured.tollMeters < MIN_METERS) return rest;
    return { ...rest, narrowKm: Number((measured.tollMeters / 1000).toFixed(2)) };
  });
}

module.exports = { MIN_METERS, narrowWayIds, buildNarrowIndex, applyNarrow };
