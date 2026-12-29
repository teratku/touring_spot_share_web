/**
 * corridorDrafts.js
 *
 * **「別の道筋を探す」の下書き**（`corridorAlternates.js` が使う）。線だけを軽く引いて選び、選んだものだけを仕上げる。
 *
 * 利用者の報告（2026-12-29）「ルート生成で別の道を生成したが、タイムアウトしてしまった」（関東→大阪・高速を使う）。
 *   それまでは、ずらした点を通る経路を**1本ずつ最後まで仕上げて**から選んでいた（1本で Valhalla を25回前後呼ぶ）。
 *   500km だと36本で、本番は66〜91秒。アプリは60秒で待つのをやめる。しかも待っても1本も出なかった。
 *   高速で行く経路では、国道の上の点を通すと高速を降りることになり、どれも遅すぎて捨てていたため。
 *
 * 【やり方】
 *   1. 本命を引いたときの頼み方（条件・塞いだ所）をそのまま使い、線だけを引く（1本 0.1〜0.5秒）
 *   2. **高速で行く経路では、通っている高速を塞いで引き直す。** 新東名を塞ぐと中央道、東北道を塞ぐと常磐道が出る。
 *      塞いだままの経路は入口や出口が不自然なので、見つけた高速の途中を「通るだけの点」にして、塞がずに引く
 *   3. 仕上げるのは、選んだものだけ（`corridorAlternates`）
 *
 * ⚠️ **下書きの時間・有料・高速は目安。** 決まりを守っているかは、仕上げた経路でもう一度確かめること。
 */
"use strict";

const { decode } = require("./polyline");
const { highwayStretches, blockPoints, shownSeconds, HIGHWAY_BLOCKS } = require("./highwayBlocks");

const DRAFTS = {
  /** 1本を待つ上限（ms） */
  timeoutMs: 15_000,
  /** 塞ぐ点の合計の上限（Valhalla の `max_exclude_locations` は 50）。本命で塞いだ所もこの中に数える */
  maxPoints: 50,
  /** 塞ぐ点の間隔の下限（m） */
  spacingMeters: 2_500,
  /** 高速の、最初と最後のこの割合は塞がない（出発地・目的地のそばの高速は、どの道筋でも使う） */
  keepEnds: 0.1,
  /** 高速をこれ以上通る経路だけ、高速の道筋違いを探す（m と、道のりに対する割合） */
  minHighwayMeters: 30_000,
  minHighwayShare: 0.4,
  /** 塞いで探す回数。見つけた道筋も次から塞ぐ */
  searches: 5,
  /** 「高速を避ける」下書きが高速に乗ったとき、塞いで引き直す回数 */
  offHighwayRounds: 2,
  /** 見つけた道筋を保つ点の数 */
  anchors: 3,
  /** 見つけた道筋が本命のこの倍より遅くなったら、もう別の高速は無い */
  giveUpRatio: 2,
  /** 高速の割合が本命のこの倍より低いものは、高速の道筋違いではない（途中で長く降りている） */
  keepShare: 0.8,
};

/** Valhalla の線（6桁）を `[経度, 緯度]` に */
const decode6 = (shape) => decode(shape).map(([lng, lat]) => [lng / 10, lat / 10]);
const metersBetween = (a, b) => Math.hypot(
  (a[0] - b[0]) * 111320 * Math.cos(((a[1] + b[1]) / 2) * Math.PI / 180), (a[1] - b[1]) * 110540);
/** 北を0とした向き（度） */
const headingOf = (a, b) => (Math.atan2((b[0] - a[0]) * Math.cos(a[1] * Math.PI / 180), b[1] - a[1]) * 180 / Math.PI + 360) % 360;

const FERRY_MANEUVER = 28;
/** 本命のそばかを、これだけおきに見る（m） */
const NEAR_STEP_METERS = 200;

/** Valhalla の答えを、道筋を選べる形にする（`pickDistinct` が読む欄だけ） */
function lightRoute(trip) {
  const points = [];
  let ferryMeters = 0, expressway = 0, toll = 0;
  for (const leg of trip.legs || []) {
    const shape = decode6(leg.shape);
    points.push(...(points.length ? shape.slice(1) : shape));
    for (const m of leg.maneuvers || []) {
      const meters = (m.length || 0) * 1000;
      if (m.type === FERRY_MANEUVER) ferryMeters += meters;
      if (m.highway) expressway += meters;
      if (m.toll) toll += meters;
    }
  }
  return { trip, points, lengthMeters: (trip.summary.length || 0) * 1000, durationSeconds: shownSeconds(trip, decode6, { signals: false }),
           ferryMeters, tollUnavoidableMeters: toll, kindMeters: { expressway, toll } };
}

/**
 * 線だけを引く関数を作る。
 * @returns `(request, { vias, headings, blocks, costing }) => 軽い経路 | null`
 *   `request` は本命を引いたときの頼み方（`routeWithValhalla` の `onDrawn`）
 */
function makeDraft(baseUrl, { timeoutMs = DRAFTS.timeoutMs } = {}) {
  return async (request, { vias = [], headings = [], blocks = [], costing = {} } = {}) => {
    const { alternates, locations, ...rest } = request;
    const body = { ...rest, locations: [locations[0], ...vias.map(([lon, lat], i) => ({ lon, lat, type: "through",
      ...(Number.isFinite(headings[i]) ? { heading: Math.round(headings[i]) % 360, heading_tolerance: 45 } : {}) })),
      locations[locations.length - 1]] };
    if (Object.keys(costing).length) {
      body.costing_options = { [rest.costing]: { ...(rest.costing_options || {})[rest.costing], ...costing } };
    }
    if (blocks.length) body.exclude_locations = [...(request.exclude_locations || []), ...blocks];
    const res = await fetch(`${baseUrl}/route`, { method: "POST", headers: { "Content-Type": "application/json" },
                                                 body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    const json = await res.json();
    return json && json.trip ? lightRoute(json.trip) : null;
  };
}

/**
 * 「高速を避ける」ときの下書き。高速に乗ったら、その区間だけを塞いで引き直す（仕上げが同じことをする。`highwayBlocks.js`）。
 * ⚠️ 乗ったままにすると、仕上げれば使える案を「高速を通る」と見て捨てる（箱根→川越・仙台→盛岡で、近い案が落ちた）
 */
async function draftOffHighways(draftFn, request, main, via) {
  let route = await draftFn(request, { vias: [via] }), blocks = [];
  for (let i = 0; i < DRAFTS.offHighwayRounds && route && route.kindMeters.expressway > main.kindMeters.expressway + 100; i++) {
    const room = DRAFTS.maxPoints - (request.exclude_locations || []).length - blocks.length;
    const more = blockPoints(highwayStretches(route.trip, decode6), room, HIGHWAY_BLOCKS);
    if (!more.length) break;
    blocks = [...blocks, ...more];
    route = (await draftFn(request, { vias: [via], blocks })) || route;
  }
  return route;
}

/** 道のりのうち高速を通る割合 */
const highwayShare = (light) => (light.lengthMeters ? light.kindMeters.expressway / light.lengthMeters : 0);
/** 高速で行く経路か（高速の道筋違いを探す意味があるか） */
const ridesHighways = (light, cfg = DRAFTS) =>
  light.kindMeters.expressway >= cfg.minHighwayMeters && highwayShare(light) >= cfg.minHighwayShare;

/** 通っている高速の、両端を除いた所に塞ぐ点を等間隔に置く（高速の道だけに吸い付かせる） */
function blocksOn(light, limit, cfg = DRAFTS) {
  const stretches = highwayStretches(light.trip, decode6);
  const total = stretches.reduce((n, s) => n + s.meters, 0);
  const from = total * cfg.keepEnds, to = total * (1 - cfg.keepEnds);
  const gap = Math.max(cfg.spacingMeters, (to - from) / Math.max(1, limit));
  const out = [];
  let walked = 0, next = from + gap / 2;
  for (const { points } of stretches) {
    for (let i = 1; i < points.length; i++) {
      walked += metersBetween(points[i - 1], points[i]);
      if (walked < next || walked > to || out.length >= limit) continue;
      out.push({ lon: points[i][0], lat: points[i][1], search_filter: { min_road_class: "motorway" } });
      next = Math.max(next + gap, walked);
    }
  }
  return out;
}

/**
 * 見つけた道筋を保つための「通るだけの点」。本命から離れて続けて走る高速の上に、等間隔に置く。
 * ⚠️ **1つだけにしないこと。** 経路のソフトは制限速度の無い国道を時速90km で数えるので（`freeExpressway.js`）、
 *    点を過ぎたところで高速を降りてしまう（川越→枚方の中央道まわり: 飯田で降りて国道153号を72km。1時間遅い）
 * @param isNear `(点) => 本命のそばか`
 * @returns `{ vias, headings, meters } | null`
 */
function anchorsOn(light, isNear, cfg = DRAFTS) {
  let best = null, run = null, last = null;
  const close = () => { if (run && (!best || run.meters > best.meters)) best = run; run = null; };
  for (const { points } of highwayStretches(light.trip, decode6)) {
    // 高速から高速へそのまま続くなら、ひと続きとみなす（中央道→東名など）。間に下道があれば切る
    if (last && metersBetween(last, points[0]) > 1) close();
    last = points[points.length - 1];
    let since = Infinity, near = true;
    for (let i = 1; i < points.length; i++) {
      const d = metersBetween(points[i - 1], points[i]);
      since += d;
      if (since >= NEAR_STEP_METERS) { since = 0; near = isNear(points[i]); }
      if (near) { close(); continue; }
      run = run || { points: [points[i - 1]], meters: 0 };
      run.points.push(points[i]);
      run.meters += d;
    }
  }
  close();
  if (!best) return null;
  const vias = [], headings = [];
  let walked = 0;
  for (let i = 1; i < best.points.length && vias.length < cfg.anchors; i++) {
    walked += metersBetween(best.points[i - 1], best.points[i]);
    if (walked < best.meters * (vias.length + 0.5) / cfg.anchors) continue;
    vias.push(best.points[i]);
    headings.push(headingOf(best.points[i - 1], best.points[i]));
  }
  return { vias, headings, meters: best.meters };
}

module.exports = { DRAFTS, makeDraft, draftOffHighways, lightRoute, ridesHighways, highwayShare, blocksOn, anchorsOn, decode6 };
