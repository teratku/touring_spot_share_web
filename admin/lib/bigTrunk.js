/**
 * bigTrunk.js
 *
 * **125cc以下で、片側2車線以上の国道（新4号国道のようなバイパス）を避ける**ための判断（純ロジック）。
 * 経路を引く `valhallaRoute.js` が、引いた経路の道の種別（`roadClassSpans`）を見て使う。
 *
 * 利用者の報告（2026-11-14・新座→カワサキプラザ宇都宮・125cc）:「国道4号線をメインで通る道が
 * ルート生成されている。国道4号線は125ccではかなりきついのでは」「125cc以下で国道4号線を回避できる道を
 * 最初からルート生成されるようにしたい」。判断: 大きな国道を避ける（重みを下げるだけの案は採らない）。
 *
 * 【なぜ塞ぐのか】Valhalla の motor_scooter には車線数で重みを変えるつまみが無い。
 *   幹線の重み（`use_primary`）を 0 にしても国道4号を 20km 走った（0.9 だと 71.5km）。
 *   なので、経路が通った片側2車線以上の国道の上に点を置いて塞ぎ（`exclude_locations`）、引き直す。
 *
 * 【塞いだ方が悪くなる所がある】大きな国道しか道が無い所では、塞ぐと大回りになる。
 *   実測（手元の Valhalla・125cc・14区間）: 東京→水戸 123分→165分（大きな国道は減らない）、
 *   札幌→小樽 47分→81分。だから**所要時間・距離・曲がる回数が少ししか増えず、
 *   大きな国道がはっきり減ったときだけ**採る（`acceptDetour`）。採らなければ元の経路のまま。
 *
 * ⚠️ **点は経路の端と経由地から離すこと。** 出発地・目的地が乗る道を塞ぐと引けなくなる。
 *    おすすめ道路の出入口（経由地）のそばを塞ぐと、その道へ入れなくなる。
 * ⚠️ **点は線の頂点ではなく、線分のまんなかに置くこと。** 頂点は交差点のことがあり、
 *    交わる別の道を塞いでしまう。
 * ⚠️ Valhalla の `max_exclude_locations` は 50（`valhalla.json`）。それを超えると経路ごと失敗する。
 */
"use strict";

const BIG_TRUNK = {
  /** 大きな国道とみなす: 国道（trunk）で、片側の車線が2以上 */
  roadClass: "trunk",
  minLanes: 2,
  /** 塞ぐ点の間隔（m）の下限。広げすぎると点と点の間だけ国道を走る */
  spacingMeters: 1000,
  /** 1回目に使う点の割合（残りは2回目へ。塞いだ先で乗った別の大きな国道を塞ぐ） */
  firstRoundShare: 0.6,
  /** 出発地・目的地からこれより近い所は塞がない（m） */
  keepEndMeters: 1500,
  /** 経由地（立ち寄り先・おすすめ道路の出入口）からこれより近い所は塞がない（m） */
  keepViaMeters: 800,
  /** 交差点を避けるため、これより短い線分には置かない（m） */
  minSegmentMeters: 30,
  /** 塞ぐ点の上限（Valhalla の max_exclude_locations） */
  maxPoints: 50,
  /** 大きな国道がこれより短ければ何もしない（m）。引き直しの回数を増やさない */
  minTriggerMeters: 3000,
  /** 採る条件: 元の経路と比べた所要時間・距離の上限（倍）。
   *  ⚠️ 時間は Valhalla の素の所要時間で比べる（アプリに出す時間は `realisticTime` で直した後）。
   *  実測・新座→宇都宮: 1回目 1.10倍（新4号国道を外れる）、2回目 1.25倍（国道4号の旧道も外れる）。
   *  1.15 では2回目を採らず、国道4号を 38.7km 走った */
  maxTimeRatio: 1.26,
  maxLengthRatio: 1.2,
  /** 採る条件: 曲がる回数の上限。元の回数 × 倍 + 足し か、1km あたりの回数のどちらか大きい方。
   *  ジグザグ（塞いだ点の手前で降りてまた乗る）に逃げる経路を採らない。
   *  ⚠️ 元の回数だけで決めないこと。大きな国道をまっすぐ走る経路は曲がる回数が少なく
   *     （新座→宇都宮 100km で12回）、県道へ移ると32回になって弾いていた。ふだんの経路は 1km あたり 0.3〜0.5回 */
  maxManeuverRatio: 1.5,
  maxManeuverExtra: 10,
  maxManeuversPerKm: 0.5,
  /** 採る条件: 大きな国道がこれだけ減ること（m と割合の両方） */
  minGainMeters: 2000,
  minGainRatio: 0.3,
  /** 引き直しの回数（塞いだ先で別の大きな国道に乗ることがあるので2回まで） */
  maxRounds: 2,
};

function metersBetween(a, b) {
  const R = 6_371_000, rad = (d) => (d * Math.PI) / 180;
  const p1 = rad(a[1]), p2 = rad(b[1]);
  const dp = p2 - p1, dl = rad(b[0] - a[0]);
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** その区切り（`roadClassSpans` の1つ）が大きな国道か */
function isBigTrunk(span, cfg = BIG_TRUNK) {
  return !!span && span.roadClass === cfg.roadClass && Number.isInteger(span.laneCount) && span.laneCount >= cfg.minLanes;
}

/** 大きな国道の長さ（m）。legs: [{ points, spans }] */
function bigTrunkMeters(legs, cfg = BIG_TRUNK) {
  let total = 0;
  for (const leg of legs || []) {
    for (const sp of leg.spans || []) if (isBigTrunk(sp, cfg)) total += sp.meters || 0;
  }
  return total;
}

/**
 * 塞ぐ点（`{ lon, lat }`）を選ぶ。
 * @param legs   [{ points: [[経度, 緯度]…], spans: roadClassSpans の結果 }]（区間ごと）
 * @param keep   近くを塞がない点（経由地。[経度, 緯度]）
 * @param already すでに塞いでいる点（`{ lon, lat }`）。近くに重ねない
 * @param limit  選んでよい数
 */
function blockPoints(legs, keep = [], already = [], limit = BIG_TRUNK.maxPoints, cfg = BIG_TRUNK) {
  if (limit <= 0) return [];
  // ⚠️ **間隔は大きな国道の長さに合わせて広げる。** 1km おきのままだと、長い経路では
  //    上限の50点を頭の方で使い切り、後ろの大きな国道が残る（実測・新座→宇都宮 95.6km:
  //    新4号国道は外れたが、その先の国道4号を 38.7km 走った）
  const spacing = Math.max(cfg.spacingMeters, bigTrunkMeters(legs, cfg) / limit);
  // 経路全体の長さ（出発地・目的地からの距離を測るため）
  let total = 0;
  for (const leg of legs || []) {
    const pts = leg.points || [];
    for (let i = 1; i < pts.length; i++) total += metersBetween(pts[i - 1], pts[i]);
  }
  const out = [];
  const near = (p, list, m) => list.some((q) => metersBetween(p, q) < m);
  const alreadyPts = (already || []).map((a) => [a.lon, a.lat]);
  let base = 0;              // この区間の頭までの距離
  let lastPicked = -Infinity; // 最後に選んだ点の、経路の頭からの距離
  for (const leg of legs || []) {
    const pts = leg.points || [];
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + metersBetween(pts[i - 1], pts[i]));
    for (const sp of leg.spans || []) {
      if (!isBigTrunk(sp, cfg)) continue;
      const from = Math.max(0, sp.begin), to = Math.min(pts.length - 1, sp.end);
      for (let i = from; i < to; i++) {
        const segMeters = cum[i + 1] - cum[i];
        if (segMeters < cfg.minSegmentMeters) continue;
        const at = base + (cum[i] + cum[i + 1]) / 2;
        if (at - lastPicked < spacing) continue;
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
  // ⚠️ **上限を超えたら、頭から詰めずに全体へ散らす。** 頭だけ塞ぐと、塞いでいない後半の国道を走りきる
  const step = out.length / limit;
  return Array.from({ length: limit }, (_, k) => out[Math.floor(k * step)]);
}

/**
 * 塞いで引き直した経路を採るか。
 * @param original 塞ぐ前の経路 `{ meters, seconds, bigMeters, maneuvers }`
 * @param current  いま採っている経路（1回目は original と同じ）
 * @param next     塞いで引き直した経路
 */
function acceptDetour(original, current, next, cfg = BIG_TRUNK) {
  if (!original || !current || !next) return false;
  const gain = current.bigMeters - next.bigMeters;
  if (gain < cfg.minGainMeters && next.bigMeters > 0) return false;
  if (gain <= 0) return false;
  if (gain < current.bigMeters * cfg.minGainRatio) return false;
  if (next.seconds > original.seconds * cfg.maxTimeRatio) return false;
  if (next.meters > original.meters * cfg.maxLengthRatio) return false;
  const maneuverCap = Math.max(original.maneuvers * cfg.maxManeuverRatio + cfg.maxManeuverExtra,
                               (next.meters / 1000) * cfg.maxManeuversPerKm);
  if (next.maneuvers > maneuverCap) return false;
  return true;
}

/**
 * 採らなかった引き直しでも、塞いだ点を残して次の回へ進むか。
 * 所要時間・距離がまだ上限に収まっていれば進む（次の回でさらに塞ぐと、たいてい遠回りが増えるので）。
 * ⚠️ **1回目で採れないだけで打ち切らないこと。** 実測（利用者の距離ガバの案・新座→宇都宮・125cc）:
 *    北まわりは1回目で大きな国道が 34.6→25.3km（27%減）にしかならず止まり、新4号国道を 30.1km 走った。
 *    たっぷりは1回目で別の大きな国道へ移って 16.5→25.3km に増え、止まった。
 *    どちらも、塞いだ先で乗った大きな国道を次の回で塞ぐと外れる
 */
function worthAnotherRound(original, next, cfg = BIG_TRUNK) {
  if (!original || !next) return false;
  return next.seconds <= original.seconds * cfg.maxTimeRatio && next.meters <= original.meters * cfg.maxLengthRatio;
}

module.exports = { BIG_TRUNK, isBigTrunk, bigTrunkMeters, blockPoints, acceptDetour, worthAnotherRound };
