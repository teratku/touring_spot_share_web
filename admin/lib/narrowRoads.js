/**
 * narrowRoads.js
 *
 * **125cc で、名前のない県道・農道・生活道路を長く走る経路を避ける**ための判断（純ロジック）。
 * 経路を引く `valhallaRoute.js` が、大きな国道を避ける段（`bigTrunk.js`）の後で使う。
 *
 * 利用者の報告（2026-11-15・125cc で新座⇄カワサキプラザ宇都宮を実走）:「細い道に案内されすぎて
 * わかりづらくなってしまった」。帰りは国道4号の旧道（片側1車線）を走って「大丈夫だった」。
 * 判断（案A）: 片側1車線の国道（旧4号など）を、名前のない県道・農道より優先する。
 * 新4号のような片側2車線以上の国道は今までどおり避ける。
 *
 * 【なぜ塞ぐのか】motor_scooter の幹線の重み（`use_primary`）は 125cc ですでに 0.9。
 *   それでも大きな国道を塞ぐと、近道になる名前のない道を拾う（実測・宇都宮→新座の候補2本目:
 *   出だしの名前のない道 8.5km）。重みで寄せられないので、大きな国道と同じく点で塞いで引き直す。
 *
 * 【センサスの細い区間】（利用者の判断 2026-12-07「125cc の経路で避ける」・設計書 app repo
 *   `docs/census-narrow-winter-plan.md` 4.4）: 車道 5.5m 未満の国道・主要地方道（道路交通センサスの「1車線道路」。
 *   `admin/data/census-ways.json` の4つ目）も、格・名前に関係なく細い道に数える。名前のある国道でも
 *   すれ違いの難しい酷道は、名前のない県道と同じく避けたい
 *
 * ⚠️ **出発地・目的地のそばは塞がない。** 家の前の道は細くて当たり前（そこを塞ぐと引けない）。
 * ⚠️ **大きな国道へ戻る引き直しは採らない。** 塞いだ大きな国道の点は残したまま引くが、
 *    塞ぎきれていない所から乗り直すことがある（`acceptDetour` の `maxBigIncreaseMeters`）。
 */
"use strict";

const NARROW = {
  /** 細い道とみなす道路の格（名前があっても細い） */
  narrowClasses: ["unclassified", "residential", "service_other"],
  /** 名前が無いときだけ細い道とみなす格（一般県道は名前があれば案内で分かる） */
  unnamedNarrowClasses: ["tertiary"],
  /** 細い道が途切れても、これより短ければ同じ塊とみなす（m） */
  joinGapMeters: 150,
  /** これより短い塊は塞がない（曲がり角の先の少しだけ細い所は残す） */
  minRunMeters: 800,
  /** 細い道の塊の合計がこれより短ければ何もしない（引き直しの回数を増やさない） */
  minTriggerMeters: 1500,
  /** 塞ぐ点の間隔（m） */
  spacingMeters: 500,
  /** 出発地・目的地からこれより近い所は塞がない（m） */
  keepEndMeters: 1500,
  /** 経由地からこれより近い所は塞がない（m） */
  keepViaMeters: 800,
  /** 交差点を避けるため、これより短い線分には置かない（m） */
  minSegmentMeters: 30,
  /** 1回に使う点の上限 */
  maxPointsPerRound: 10,
  /** 採る条件: 元の経路と比べた所要時間・距離の上限（倍） */
  maxTimeRatio: 1.05,
  maxLengthRatio: 1.05,
  /** 採る条件: 細い道がこれだけ減ること（m と割合の両方） */
  minGainMeters: 1000,
  minGainRatio: 0.3,
  /** 採る条件: 曲がる回数の上限。元の回数 × 倍 + 足し。
   *  ⚠️ 細い道から出ると、出入りで数回は増える（実測・新座→宇都宮: 細い道 12.5→5.8km で 36→39回）*/
  maxManeuverRatio: 1.1,
  maxManeuverExtra: 3,
  /** 採る条件: 大きな国道（片側2車線以上）がこれ以上増えないこと（m） */
  maxBigIncreaseMeters: 1000,
  /** 採らなかった回でも、所要時間・距離がこれ以内なら点を残して次の回へ進む（倍） */
  maxExploreRatio: 1.1,
  /** 引き直しの回数 */
  maxRounds: 2,
};

function metersBetween(a, b) {
  const R = 6_371_000, rad = (d) => (d * Math.PI) / 180;
  const p1 = rad(a[1]), p2 = rad(b[1]);
  const dp = p2 - p1, dl = rad(b[0] - a[0]);
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/**
 * その辺（`/trace_attributes` の edge）が細い道か。
 * @param census センサスの道ごとの数字（`censusTraffic.load()`）。細い区間の道（車道 5.5m 未満）は格・名前に関係なく細い。
 *               ⚠️ 辺に `way_id` が要る（`valhallaRoute.js` の `withNarrow` で頼む）
 */
function isNarrowEdge(e, cfg = NARROW, census = null) {
  if (!e || (e.use && e.use !== "road")) return false;
  if (census && e.way_id != null) {
    const v = census.get(String(e.way_id));
    if (v && v.narrow === true) return true;
  }
  if (cfg.narrowClasses.includes(e.road_class)) return true;
  const named = Array.isArray(e.names) && e.names.some((n) => typeof n === "string" && n.trim());
  return cfg.unnamedNarrowClasses.includes(e.road_class) && !named;
}

/**
 * 細い道の塊（`{ begin, end, meters }`。begin/end は線の点の番号）。
 * @param edges `/trace_attributes` の edges（begin/end_shape_index は経路の線の番号に直したもの）
 * @param census センサスの道ごとの数字（`censusTraffic.load()`。`isNarrowEdge` を参照）。無ければ道の格と名前だけで決める
 */
function narrowRunsOf(edges, cfg = NARROW, census = null) {
  cfg = cfg || NARROW;
  const runs = [];
  let gap = Infinity;   // 前の塊の終わりから、細くない道を走った距離
  for (const e of edges || []) {
    const m = Math.round((e.length || 0) * 1000);
    if (isNarrowEdge(e, cfg, census)) {
      const last = runs[runs.length - 1];
      if (last && gap < cfg.joinGapMeters) {
        last.end = e.end_shape_index;
        last.meters += m;
      } else {
        runs.push({ begin: e.begin_shape_index, end: e.end_shape_index, meters: m });
      }
      gap = 0;
    } else {
      gap += m;
    }
  }
  return runs;
}

/** 数える塊（`minRunMeters` 以上）の合計（m）。塞ぐかどうかはこれで決める。legs: [{ points, narrow }] */
function narrowMeters(legs, cfg = NARROW) {
  let total = 0;
  for (const leg of legs || []) {
    for (const r of leg.narrow || []) if (r.meters >= cfg.minRunMeters) total += r.meters;
  }
  return total;
}

/**
 * 短い塊も含めた細い道の合計（m）。採るかどうかはこれで比べる。
 * ⚠️ 長い塊だけで比べないこと。長い1本が短い細い道の継ぎはぎに変わっただけでも「減った」に見える
 *    （実測・福岡→阿蘇: 長い塊 15.8→10.0km だが、名前のある細い道が 0.4→6.0km に増えていた）
 */
function narrowTotalMeters(legs) {
  let total = 0;
  for (const leg of legs || []) for (const r of leg.narrow || []) total += r.meters;
  return total;
}

/**
 * 塞ぐ点（`{ lon, lat }`）を選ぶ。出発地・目的地・経由地のそばと、すでに塞いだ点のそばは外す。
 * @param legs   [{ points: [[経度, 緯度]…], narrow: narrowRunsOf の結果 }]（区間ごと）
 */
function blockPoints(legs, keep = [], already = [], limit = NARROW.maxPointsPerRound, cfg = NARROW) {
  if (limit <= 0) return [];
  let total = 0;
  for (const leg of legs || []) {
    const pts = leg.points || [];
    for (let i = 1; i < pts.length; i++) total += metersBetween(pts[i - 1], pts[i]);
  }
  const out = [];
  const near = (p, list, m) => list.some((q) => metersBetween(p, q) < m);
  const alreadyPts = (already || []).map((a) => [a.lon, a.lat]);
  let base = 0;
  let lastPicked = -Infinity;
  for (const leg of legs || []) {
    const pts = leg.points || [];
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + metersBetween(pts[i - 1], pts[i]));
    for (const run of leg.narrow || []) {
      if (run.meters < cfg.minRunMeters) continue;
      const from = Math.max(0, run.begin), to = Math.min(pts.length - 1, run.end);
      for (let i = from; i < to; i++) {
        const segMeters = cum[i + 1] - cum[i];
        if (segMeters < cfg.minSegmentMeters) continue;
        const at = base + (cum[i] + cum[i + 1]) / 2;
        if (at - lastPicked < cfg.spacingMeters) continue;
        if (at < cfg.keepEndMeters || total - at < cfg.keepEndMeters) continue;
        const mid = [(pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2];
        if (near(mid, keep, cfg.keepViaMeters)) continue;
        if (near(mid, alreadyPts, cfg.spacingMeters / 2)) continue;
        out.push({ lon: mid[0], lat: mid[1] });
        lastPicked = at;
      }
    }
    base += cum[cum.length - 1] || 0;
  }
  if (out.length <= limit) return out;
  // 上限を超えたら全体へ散らす（頭だけ塞ぐと後ろの細い道が残る）
  const step = out.length / limit;
  return Array.from({ length: limit }, (_, k) => out[Math.floor(k * step)]);
}

/**
 * 点の枠（Valhalla の上限）に `need` 個の空きを作る。足りなければ、先頭の `keepFirst` 個より後ろ
 * （大きな国道の段が置いた点）のうち、いまの経路から遠いものから外す。
 * ⚠️ 先頭の `keepFirst` 個（大きな国道の段より前に置かれた点）は外さない
 * @param points いまの経路の点（[経度, 緯度]）
 */
function freeUpPoints(existing, keepFirst, points, maxPoints, need) {
  const list = [...(existing || [])];
  const over = list.length + need - maxPoints;
  if (over <= 0) return list;
  // 経路の点は間引いて見る（長い経路で重くしない）
  const step = Math.max(1, Math.floor((points || []).length / 500));
  const sample = (points || []).filter((_, i) => i % step === 0);
  const distance = (p) => sample.reduce((m, q) => Math.min(m, metersBetween([p.lon, p.lat], q)), Infinity);
  const ranked = list.map((p, i) => ({ i, d: distance(p) }))
    .filter((x) => x.i >= keepFirst)
    .sort((a, b) => b.d - a.d);
  const drop = new Set(ranked.slice(0, over).map((x) => x.i));
  return list.filter((_, i) => !drop.has(i));
}

/**
 * 塞いで引き直した経路を採るか。
 * @param original 塞ぐ前の経路 `{ meters, seconds, narrowMeters, narrowTotal, bigMeters, maneuvers }`
 * @param current  いま採っている経路
 * @param next     塞いで引き直した経路
 */
function acceptDetour(original, current, next, cfg = NARROW) {
  if (!original || !current || !next) return false;
  const gain = current.narrowTotal - next.narrowTotal;
  if (gain < cfg.minGainMeters) return false;
  if (gain < current.narrowTotal * cfg.minGainRatio) return false;
  if (next.seconds > original.seconds * cfg.maxTimeRatio) return false;
  if (next.meters > original.meters * cfg.maxLengthRatio) return false;
  if (next.maneuvers > original.maneuvers * cfg.maxManeuverRatio + cfg.maxManeuverExtra) return false;
  if (next.bigMeters > original.bigMeters + cfg.maxBigIncreaseMeters) return false;
  return true;
}

/**
 * 採らなかった引き直しでも、塞いだ点を残して次の回へ進むか（`bigTrunk.worthAnotherRound` と同じ考え方）。
 * ⚠️ 1回目で大きな国道へ乗り直して弾かれても、次の回でそこを塞ぐと採れることがある
 */
function worthAnotherRound(original, next, cfg = NARROW) {
  if (!original || !next) return false;
  return next.seconds <= original.seconds * cfg.maxExploreRatio && next.meters <= original.meters * cfg.maxExploreRatio;
}

module.exports = { NARROW, isNarrowEdge, narrowRunsOf, narrowMeters, narrowTotalMeters, blockPoints, freeUpPoints, acceptDetour, worthAnotherRound };
