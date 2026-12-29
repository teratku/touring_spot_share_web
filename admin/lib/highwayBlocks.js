/**
 * highwayBlocks.js
 *
 * **「高速を避ける」で、通ってしまった高速の区間だけを塞ぐ**ための点を決める（純ロジック）。
 * 経路を引く `valhallaRoute.js` が使う。
 *
 * 利用者の判断（2026-12-29）「大回りになる件も続けて直す」。
 *
 * 【なぜ塞ぐのか】Valhalla で高速を避けるつまみ（`use_highways`）は、下げると国道まで避ける。
 *   だから途中に短い無料の高速が1つあるだけで、緩い段が全部使えなくなり、国道を捨てた大回りになっていた。
 *   実測（2026-12-29・有料と高速を避ける・手元の Valhalla の素の値）:
 *     横浜→小田原  西湘バイパス 3.7km のために  56km → 73km    塞ぐと 56km
 *     東京→河津                                 173km → 245km   塞ぐと 167km
 *     東京→仙台    仙台西道路など 4.5km のために 351km → 427km   塞ぐと 352km
 *     東京→名古屋                               379km → 498km   塞ぐと 411km
 *   ⚠️ 「高速だけを禁止する」指定（`exclude_highways`）は、いまの Valhalla（3.5.1）には無い（渡しても黙って無視される）。
 *
 * ⚠️ **高速の道だけに吸い付かせること**（`search_filter.min_road_class`）。付けないと、すぐ下や横を並んで走る
 *    国道を塞ぐことがある（名古屋の302号・西湘バイパスの横の1号）。
 * ⚠️ `use_highways` が効くのは motorcycle だけ。125cc 以下（motor_scooter）では使わない（高速へは初めから乗らない）。
 */
"use strict";

const { adjustedSeconds } = require("./realisticTime");
const { junctionsOn, SIGNAL_SECONDS } = require("./signalTime");

const HIGHWAY_BLOCKS = {
  /** 塞ぐ点の間隔（m）。インターの間（数km）に1つは入るように */
  spacingMeters: 2500,
  /** 1回に使う点の上限。超えるときは間隔を広げる（残りは次の回へ） */
  maxPointsPerRound: 24,
  /** 塞いで引き直す回数の上限。塞いだ先で別の高速へ乗ることがある */
  maxRounds: 3,
  /** 点の合計の上限と、あとの段（Uターンの塞ぎなど）に残す数。Valhalla の `max_exclude_locations` は 50 */
  maxPoints: 50,
  reservedPoints: 10,
  /** 高速がこれより長ければ塞がない（m）。点が足りず、引き直しの回数だけが増える
   *  ⚠️ 150km では横浜→浜松（162km）が大回りのまま残った（8時間10分。300km なら 7時間20分） */
  maxHighwayMeters: 300_000,
  /** 別の道の高速がこれより長ければ、別の道のためには塞がない（m）。本命の分の点が足りなくなる */
  maxAlternateMeters: 60_000,
};

const metersBetween = (a, b) => Math.hypot(
  (a[0] - b[0]) * 111320 * Math.cos(((a[1] + b[1]) / 2) * Math.PI / 180), (a[1] - b[1]) * 110540);

/** 経路が通っている高速の線。`[{ points: [[経度, 緯度]…], meters }]`
 *  @param decode 線（`leg.shape`）を点に戻す関数 */
function highwayStretches(trip, decode) {
  const out = [];
  for (const leg of (trip && trip.legs) || []) {
    const ridden = (leg.maneuvers || []).filter((m) => m.highway);
    if (!ridden.length) continue;
    const shape = decode(leg.shape);
    for (const m of ridden) {
      const points = shape.slice(m.begin_shape_index || 0, (m.end_shape_index || 0) + 1);
      let meters = 0;
      for (let i = 1; i < points.length; i++) meters += metersBetween(points[i - 1], points[i]);
      if (meters > 0) out.push({ points, meters });
    }
  }
  return out;
}

/**
 * 高速の線の上に、塞ぐ点を等間隔に置く（`exclude_locations` の形）。
 * @param room 使ってよい点の数
 * @returns 塞げないとき（高速が長すぎる・点の枠が足りない）は空
 */
function blockPoints(stretches, room, cfg = HIGHWAY_BLOCKS) {
  const total = stretches.reduce((a, s) => a + s.meters, 0);
  const limit = Math.min(room, cfg.maxPointsPerRound);
  if (!stretches.length || total > cfg.maxHighwayMeters || stretches.length > limit) return [];
  // ⚠️ まとまりごとに必ず1つは置く。間隔は、上限に収まるまで広げる
  let spacing = cfg.spacingMeters;
  const countAt = (gap) => stretches.map((s) => Math.max(1, Math.round(s.meters / gap)));
  while (countAt(spacing).reduce((a, n) => a + n, 0) > limit) spacing *= 1.1;
  const out = [];
  countAt(spacing).forEach((count, index) => {
    const { points, meters } = stretches[index];
    const gap = meters / count;
    let walked = 0, next = gap / 2;
    for (let i = 1; i < points.length; i++) {
      const [a, b] = [points[i - 1], points[i]], d = metersBetween(a, b);
      while (d > 0 && next < meters && walked + d >= next) {
        const f = (next - walked) / d;
        out.push({ lon: a[0] + (b[0] - a[0]) * f, lat: a[1] + (b[1] - a[1]) * f,
                   search_filter: { min_road_class: "motorway" } });
        next += gap;
      }
      walked += d;
    }
  });
  return out;
}

/**
 * 画面に出す時間の見積もり（秒）。下道の上限速度（`realisticTime`）と、信号で止まる時間（`signalTime`）を入れる。
 * @param opts.signals false なら信号を数えない（たくさん引く下書き用。500km で1本0.3秒かかる）
 * ⚠️ 指示の旗から道の種別を決める（辺ごとの種別は、道が決まったあとに取る）。旗は一部でも高速・有料なら立つので、
 *    答えの時間とぴったりは同じにならない。2本のどちらが早いかを決めるだけに使う
 */
function shownSeconds(trip, decode, opts = {}) {
  let seconds = 0;
  for (const leg of (trip && trip.legs) || []) {
    const fast = [];
    for (const m of leg.maneuvers || []) {
      const roadKind = m.highway ? "expressway" : (m.toll ? "toll" : "surface");
      if (roadKind !== "surface") fast.push({ begin: m.begin_shape_index, end: m.end_shape_index, kind: roadKind });
      seconds += adjustedSeconds({ distanceMeters: (m.length || 0) * 1000, durationSeconds: m.time || 0, roadKind });
    }
    if (opts.signals !== false) seconds += junctionsOn(decode(leg.shape), fast, opts).length * SIGNAL_SECONDS;
  }
  return seconds;
}

module.exports = { highwayStretches, blockPoints, shownSeconds, HIGHWAY_BLOCKS };
