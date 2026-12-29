"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { HIGHWAY_BLOCKS, highwayStretches, blockPoints, shownSeconds } = require("../lib/highwayBlocks");
const { routeWithValhalla, encode6 } = require("../lib/valhallaRoute");

/**
 * 「高速を避ける」で、途中の短い無料の高速だけを塞いで引く（Valhalla 不要）。
 * 利用者の判断（2026-12-29）「大回りになる件も続けて直す」: 横浜→小田原が西湘バイパス 3.7km のために 56km → 73km になっていた。
 */

// 信号の無い海の上に線を引く（信号の時間が混ざらないように）
const LAT = 110540, LNG = 111320 * Math.cos(30 * Math.PI / 180);
const xy = (x, y) => [150 + x / LNG, 30 + y / LAT];
const meters = (a, b) => Math.hypot((a[0] - b[0]) * LNG, (a[1] - b[1]) * LAT);
/** 角を結ぶ線（100m おきに点） */
function lineOf(corners) {
  const out = [xy(...corners[0])];
  for (let i = 1; i < corners.length; i++) {
    const [a, b] = [corners[i - 1], corners[i]], n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 100));
    for (let k = 1; k <= n; k++) out.push(xy(a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n));
  }
  return out;
}
const lengthOf = (corners) => corners.slice(1).reduce((n, c, i) => n + Math.hypot(c[0] - corners[i][0], c[1] - corners[i][1]), 0);
const asIs = (shape) => shape;

/** Valhalla の trip。角ごとに1つの指示。`highway`・`toll` は、その旗を立てる指示の番号 */
function trip(corners, { kmh = 40, highway = [], toll = [], ferry = 0 } = {}) {
  const points = lineOf(corners), km = lengthOf(corners) / 1000;
  const at = (i) => lineOf(corners.slice(0, i + 1)).length - 1;
  const maneuvers = corners.slice(0, -1).map((c, i) => {
    const length = lengthOf(corners.slice(i, i + 2)) / 1000;
    return { type: i ? 10 : 1, instruction: "", street_names: [`道${i}`], begin_shape_index: at(i), end_shape_index: at(i + 1),
      length, time: length / kmh * 3600, ...(highway.includes(i) ? { highway: true } : {}), ...(toll.includes(i) ? { toll: true } : {}) };
  });
  const end = points.length - 1;
  if (ferry) maneuvers.push({ type: 28, instruction: "", begin_shape_index: end, end_shape_index: end, length: ferry, time: 1 });
  maneuvers.push({ type: 4, instruction: "", begin_shape_index: end, end_shape_index: end, length: 0, time: 0 });
  const summary = { length: km, time: km / kmh * 3600, has_toll: toll.length > 0, has_highway: highway.length > 0, has_ferry: ferry > 0 };
  return { status: 0, units: "kilometers", summary, legs: [{ shape: encode6(points), summary, maneuvers }],
    locations: [points[0], points[end]].map(([lon, lat]) => ({ lon, lat })) };
}

// ── 点の置き方 ──

test("高速の指示の線だけを取り出す", () => {
  const t = { legs: [{ shape: lineOf([[0, 0], [1000, 0], [5000, 0]]), maneuvers: [
    { begin_shape_index: 0, end_shape_index: 10 }, { begin_shape_index: 10, end_shape_index: 50, highway: true },
    { begin_shape_index: 50, end_shape_index: 50 }] }] };
  const out = highwayStretches(t, asIs);
  assert.strictEqual(out.length, 1);
  assert.ok(Math.abs(out[0].meters - 4000) < 10);
  assert.ok(meters(out[0].points[0], xy(1000, 0)) < 1, "手前の一般道まで入れた");
});

test("点は高速の線の上に等間隔。高速の道だけに吸い付かせる（下や横の国道を塞がない）", () => {
  const stretch = { points: lineOf([[0, 0], [10000, 0]]), meters: 10000 };
  const out = blockPoints([stretch], 40);
  assert.strictEqual(out.length, 4);
  assert.deepStrictEqual(out.map((p) => Math.round(meters([p.lon, p.lat], xy(0, 0)) / 10) * 10), [1250, 3750, 6250, 8750]);
  assert.ok(out.every((p) => p.search_filter && p.search_filter.min_road_class === "motorway"), "どの道にも吸い付く");
});

test("短い高速にも必ず1つ置く", () => {
  const short = { points: lineOf([[0, 0], [300, 0]]), meters: 300 }, long = { points: lineOf([[0, 9000], [5000, 9000]]), meters: 5000 };
  assert.strictEqual(blockPoints([short, long], 40).length, 3);
});

test("上限に収まるまで間隔を広げ、頭だけでなく全体に散らす", () => {
  const out = blockPoints([{ points: lineOf([[0, 0], [120000, 0]]), meters: 120000 }], 40);
  assert.ok(out.length <= HIGHWAY_BLOCKS.maxPointsPerRound && out.length >= HIGHWAY_BLOCKS.maxPointsPerRound - 3, `${out.length}点`);
  assert.ok(meters([out.at(-1).lon, out.at(-1).lat], xy(120000, 0)) < 4000, "後ろの高速に置いていない");
});

test("塞げないときは置かない（高速が長すぎる・点の枠が足りない）", () => {
  const long = { points: lineOf([[0, 0], [310000, 0]]), meters: 310000 }, one = { points: lineOf([[0, 0], [300, 0]]), meters: 300 };
  assert.deepStrictEqual(blockPoints([long], 40), []);
  assert.deepStrictEqual(blockPoints([one, one, one], 2), []);
  assert.deepStrictEqual(blockPoints([one], 0), []);
  assert.deepStrictEqual(blockPoints([], 40), []);
});

test("比べる時間は、下道は時速45km まで・信号の時間も入れる。高速と有料はそのまま", () => {
  const t = (o) => ({ legs: [{ shape: lineOf([[0, 0], [9000, 0]]), maneuvers: [{ begin_shape_index: 0, end_shape_index: 90, length: 9, time: 360, ...o }] }] });
  const none = { isNear: () => false };
  assert.strictEqual(shownSeconds(t({}), asIs, none), 720, "時速90km のまま数えた");
  assert.strictEqual(shownSeconds(t({ highway: true }), asIs, none), 360);
  assert.strictEqual(shownSeconds(t({ toll: true }), asIs, none), 360);
  // 3km の所に信号が1つ
  const signal = { isNear: (p, r) => meters(p, xy(3000, 0)) <= r };
  assert.strictEqual(shownSeconds(t({}), asIs, signal), 732);
  assert.strictEqual(shownSeconds(t({ highway: true }), asIs, signal), 360, "高速の下の信号を数えた");
});

// ── 経路を引く処理（にせの Valhalla で） ──

const FROM = [0, 0], TO = [20000, 0];
/** 途中に高速（4km）がある近道／高速を外れてすぐ横の国道を行く道／国道も避けた大回り */
const VIA_HIGHWAY = trip([FROM, [8000, 0], [12000, 0], TO], { highway: [1] });
const BESIDE = (o) => trip([FROM, [8000, 0], [8000, 1000], [12000, 1000], [12000, 0], TO], o);
const DETOUR = (o) => trip([FROM, [0, 8000], [20000, 8000], TO], o);
const NONE = { error: "No path could be found for input", error_code: 442 };
const optionsOf = (b) => Object.values(b.costing_options)[0];
const blocksOf = (b) => b.exclude_locations || [];
async function draw(answer, opts = {}) {
  const asked = [], original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse((init || {}).body || "{}");
    if (!/\/route$/.test(String(url))) return { ok: true, json: async () => ({}) };
    asked.push(body);
    const r = answer(body, asked.length);
    return { ok: true, json: async () => (r.trip || r.error ? r : { trip: r }) };
  };
  try {
    const route = await routeWithValhalla(xy(...FROM), xy(...TO), { displacement: "large", baseUrl: "http://fake",
      avoidHighways: true, avoidTolls: true, dropWastefulLoops: false, avoidUTurns: false, ...opts });
    return { route, asked, km: Math.round((route.steps || []).reduce((n, s) => n + s.distanceMeters, 0) / 1000) };
  } finally { globalThis.fetch = original; }
}
/** 緩い段は高速に乗る。塞げば横の国道。きつい段は大回り */
const world = (beside = BESIDE(), detour = DETOUR()) => (b) =>
  (optionsOf(b).use_highways >= 0.5 ? (blocksOf(b).length ? beside : VIA_HIGHWAY) : detour);

test("高速の区間だけを塞ぎ、緩い段のまま引く（国道を捨てた大回りにしない）", async () => {
  const { route, asked, km } = await draw(world());
  assert.strictEqual(km, 22, `${km}km`);
  const blocked = asked.find((b) => blocksOf(b).length);
  assert.strictEqual(optionsOf(blocked).use_highways, 0.5);
  const at = blocksOf(blocked).map((p) => [p.lon, p.lat]);
  assert.ok(at.length && at.every((p) => meters(p, xy(10000, 0)) <= 2000), "高速ではない所を塞いだ");
  assert.ok(!(route.kindMeters && route.kindMeters.expressway), "高速に乗った");
});

test("塞いだ経路のほうが遅ければ、これまでの経路のまま（画面に出す時間で比べる）", async () => {
  assert.strictEqual((await draw(world(BESIDE({ kmh: 20 })))).km, 36, "遅いほうを採った");
  // Valhalla の素の時間（時速90km）では大回りが早く見えるが、画面に出す時間では遅い
  assert.strictEqual((await draw(world(BESIDE({ kmh: 40 }), DETOUR({ kmh: 90 })))).km, 22, "素の時間で比べた");
});

test("塞いだ先でまた高速に乗るなら、前の点を残したまま塞ぐ。回数には上限がある", async () => {
  const other = trip([FROM, [8000, 0], [8000, 500], [12000, 500], [12000, 0], TO], { highway: [2] });
  const rounds = new Set();
  const { km } = await draw((b) => {
    const n = blocksOf(b).length;
    if (optionsOf(b).use_highways < 0.5) return DETOUR();
    rounds.add(n);
    return n === 0 ? VIA_HIGHWAY : (n < 4 ? other : BESIDE());
  });
  assert.strictEqual(km, 22);
  assert.deepStrictEqual([...rounds], [0, 2, 4], "前に塞いだ点を外した");
  const endless = await draw((b) => (optionsOf(b).use_highways < 0.5 ? DETOUR() : VIA_HIGHWAY));
  assert.strictEqual(endless.km, 36);
  assert.strictEqual(endless.asked.filter((b) => blocksOf(b).length).length, HIGHWAY_BLOCKS.maxRounds);
});

test("塞ぐと引けない・船に乗るなら、これまでの経路のまま", async () => {
  assert.strictEqual((await draw(world(NONE))).km, 36);
  assert.strictEqual((await draw((b) => (blocksOf(b).length ? BESIDE({ ferry: 3 }) : world()(b)), { avoidFerries: false })).km, 36, "船に乗る経路を採った");
});

test("有料を使ってよいときも、塞ぐあいだは有料を避けて引く（有料の高速を1本ずつ塞がない）", async () => {
  // 有料を避けなければ、塞いでも別の有料の高速へ乗る
  const tollRoad = trip([FROM, [2000, 0], [18000, 0], TO], { highway: [1], toll: [1] });
  const { asked, km } = await draw((b) => (optionsOf(b).use_tolls === 0 ? world()(b)
    : (optionsOf(b).use_highways >= 0.5 ? tollRoad : DETOUR())), { avoidTolls: false });
  assert.strictEqual(km, 22);
  assert.ok(asked.filter((b) => blocksOf(b).length).every((b) => optionsOf(b).use_tolls === 0));
  // 有料を避けるだけで高速から降りるなら、何も塞がない
  const free = await draw((b) => (optionsOf(b).use_highways < 0.5 ? DETOUR() : (optionsOf(b).use_tolls === 0 ? BESIDE() : tollRoad)), { avoidTolls: false });
  assert.ok(free.km === 22 && free.asked.every((b) => !blocksOf(b).length), "要らない所を塞いだ");
  // 塞がないほうが早ければ、有料を使う経路のまま
  const quick = await draw((b) => (optionsOf(b).use_tolls === 0 ? world(BESIDE({ kmh: 30 }))(b)
    : (optionsOf(b).use_highways >= 0.5 ? tollRoad : DETOUR({ kmh: 90, toll: [1] }))), { avoidTolls: false });
  assert.strictEqual(quick.km, 36);
});

test("塞いだ点は、あとの引き直しでも塞いだまま（左側に着ける段で高速へ戻らない）", async () => {
  const { asked, km } = await draw(world(), { arriveOnNearSide: true });
  const sided = asked.filter((b) => b.locations.at(-1).preferred_side);
  assert.ok(sided.length && sided.every((b) => blocksOf(b).length && optionsOf(b).use_highways === 0.5));
  assert.strictEqual(km, 22);
});

test("アプリが「通らない」と送った点は残し、合わせて上限に収める", async () => {
  const avoidPoints = Array.from({ length: 12 }, (_, i) => xy(3000, 2000 + i * 100));
  const uTurnBlocks = Array.from({ length: 16 }, (_, i) => xy(3000, 5000 + i * 100));
  const long = trip([FROM, [100, 0], [60000, 0], TO], { highway: [1] });
  const { asked } = await draw((b) => (optionsOf(b).use_highways >= 0.5 ? (blocksOf(b).length > 28 ? BESIDE() : long) : DETOUR()),
    { avoidPoints, uTurnBlocks });
  const most = asked.reduce((a, b) => (blocksOf(b).length > blocksOf(a).length ? b : a));
  assert.ok(blocksOf(most).length > 28 && blocksOf(most).length <= HIGHWAY_BLOCKS.maxPoints - HIGHWAY_BLOCKS.reservedPoints, `${blocksOf(most).length}点`);
  assert.ok(avoidPoints.every((p) => blocksOf(most).some((q) => meters(p, [q.lon, q.lat]) < 2)), "送った点が消えた");
});

test("高速に乗らない緩い段があれば、塞がない。高速を使ってよいとき・125cc 以下でも塞がない", async () => {
  const clean = await draw(() => BESIDE());
  assert.ok(clean.asked.every((b) => !blocksOf(b).length));
  const allowed = await draw(() => VIA_HIGHWAY, { avoidHighways: false });
  assert.ok(allowed.asked.every((b) => !blocksOf(b).length) && allowed.km === 20);
  const small = await draw(() => VIA_HIGHWAY, { displacement: "small125", avoidBigTrunk: false });
  assert.ok(small.asked.every((b) => !blocksOf(b).some((p) => p.search_filter)));
});

test("使える別の道が無いときだけ、これまでの経路を別の道に残す", async () => {
  const kmOf = (r) => (r.alternates || []).map((a) => Math.round(a.steps.reduce((n, s) => n + s.distanceMeters, 0) / 1000));
  assert.deepStrictEqual(kmOf((await draw(world(), { alternates: 2 })).route), [36]);
  // 別の道が高速に乗るなら、使えないので同じ
  const onHighway = await draw(world({ trip: BESIDE(), alternates: [{ trip: VIA_HIGHWAY }] }), { alternates: 2 });
  assert.ok(kmOf(onHighway.route).includes(36));
  // 使える別の道があれば足さない
  const other = trip([FROM, [8000, 0], [8000, 3000], [12000, 3000], [12000, 0], TO]);
  assert.deepStrictEqual(kmOf((await draw(world({ trip: BESIDE(), alternates: [{ trip: other }] }), { alternates: 2 })).route), [26]);
  assert.deepStrictEqual(kmOf((await draw(world())).route), [], "頼んでいないのに付けた");
});

test("別の道が通った高速も一緒に塞ぎ、別の道を残す（候補を1本にしない）", async () => {
  const kmOf = (r) => (r.alternates || []).map((a) => Math.round(a.steps.reduce((n, s) => n + s.distanceMeters, 0) / 1000));
  // 別の道は y=5km の高速（4km）に乗る。塞げば、その横の国道を行く
  const alt = trip([FROM, [0, 5000], [8000, 5000], [12000, 5000], [20000, 5000], TO], { highway: [2] });
  const altClean = trip([FROM, [0, 5000], [8000, 5000], [8000, 7000], [12000, 7000], [12000, 5000], [20000, 5000], TO]);
  const onAlt = (b) => blocksOf(b).some((p) => meters([p.lon, p.lat], xy(10000, 5000)) < 2500);
  const both = (altAfter, mainAfter = BESIDE()) => (b) => (optionsOf(b).use_highways < 0.5 ? DETOUR()
    : { trip: blocksOf(b).length ? mainAfter : VIA_HIGHWAY, alternates: [{ trip: onAlt(b) ? altAfter : alt }] });
  const first = await draw(both(altClean), { alternates: 2 });
  assert.deepStrictEqual([first.km, kmOf(first.route)], [22, [34]]);
  assert.strictEqual(first.asked.filter((b) => blocksOf(b).length).length, 1, "本命と別々に塞いだ");

  // 本命を塞いだあとで、別の道が別の高速に乗っても続ける
  const later = await draw((b) => (optionsOf(b).use_highways < 0.5 ? DETOUR() : { trip: blocksOf(b).length ? BESIDE() : VIA_HIGHWAY,
    alternates: blocksOf(b).length ? [{ trip: onAlt(b) ? altClean : alt }] : [] }), { alternates: 2 });
  assert.deepStrictEqual([later.km, kmOf(later.route)], [22, [34]]);
  // 塞いで別の道が減るなら、前の答えのまま
  const fewer = await draw((b) => (optionsOf(b).use_highways < 0.5 ? DETOUR() : { trip: blocksOf(b).length ? BESIDE() : VIA_HIGHWAY,
    alternates: onAlt(b) || !blocksOf(b).length ? [] : [{ trip: altClean }, { trip: alt }] }), { alternates: 2 });
  assert.ok(kmOf(fewer.route).includes(34), "使える別の道を捨てた");
  // そのせいで本命が遅くなるなら、前の答えのまま
  const slower = await draw((b) => (optionsOf(b).use_highways < 0.5 ? DETOUR() : { trip: onAlt(b) ? BESIDE({ kmh: 30 }) : (blocksOf(b).length ? BESIDE() : VIA_HIGHWAY),
    alternates: blocksOf(b).length ? [{ trip: onAlt(b) ? altClean : alt }] : [] }), { alternates: 2 });
  assert.ok(slower.route.durationSeconds < 2100, `本命が遅くなった（${slower.route.durationSeconds}秒）`);
});

test("別の道の高速が長ければ、その分は塞がない（本命の分の点を残す）", async () => {
  const far = trip([FROM, [0, 5000], [70000, 5000], TO], { highway: [1] });
  const { asked, km } = await draw((b) => (optionsOf(b).use_highways < 0.5 ? DETOUR()
    : { trip: blocksOf(b).length ? BESIDE() : VIA_HIGHWAY, alternates: [{ trip: far }] }), { alternates: 2 });
  assert.strictEqual(km, 22);
  assert.ok(asked.every((b) => !blocksOf(b).some((p) => (p.lat - 30) * LAT > 4000)), "長い別の道まで塞いだ");
});
