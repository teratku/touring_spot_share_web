"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { BIG_TRUNK, isBigTrunk, bigTrunkMeters, blockPoints, acceptDetour } = require("../lib/bigTrunk");

/**
 * 125cc以下で、片側2車線以上の国道を避ける判断（Valhalla 不要）。
 * 利用者の報告（2026-11-14・新座→カワサキプラザ宇都宮・125cc）: 新4号国道を 71.5km 走る経路が出た。
 */

/** 東へまっすぐ進む線（点の間隔 100m・n 点）。[経度, 緯度] */
const 線 = (n, lat = 36) => Array.from({ length: n }, (_, i) => [139 + (i * 100) / (111320 * Math.cos(lat * Math.PI / 180)), lat]);

test("大きな国道は、国道で片側2車線以上のものだけ", () => {
  assert.ok(isBigTrunk({ roadClass: "trunk", laneCount: 2 }));
  assert.ok(isBigTrunk({ roadClass: "trunk", laneCount: 3 }));
  assert.ok(!isBigTrunk({ roadClass: "trunk", laneCount: 1 }), "片側1車線の国道まで避ける");
  assert.ok(!isBigTrunk({ roadClass: "trunk", laneCount: null }), "車線数の分からない国道まで避ける");
  assert.ok(!isBigTrunk({ roadClass: "primary", laneCount: 2 }), "県道まで避ける");
  assert.strictEqual(bigTrunkMeters([{ spans: [
    { roadClass: "trunk", laneCount: 2, meters: 5000 },
    { roadClass: "trunk", laneCount: 1, meters: 3000 },
    { roadClass: "primary", laneCount: 2, meters: 1000 },
  ] }]), 5000);
});

test("塞ぐ点は大きな国道の上だけ・端と経由地から離し・間隔を空ける", () => {
  const points = 線(201);  // 20km
  const legs = [{ points, spans: [
    { roadClass: "secondary", laneCount: 1, begin: 0, end: 50, meters: 5000 },
    { roadClass: "trunk", laneCount: 2, begin: 50, end: 200, meters: 15000 },
  ] }];
  const via = points[120];
  const out = blockPoints(legs, [points[0], via, points[200]], [], 50);
  assert.ok(out.length >= 10, `少なすぎる（${out.length}）`);
  const x0 = points[50][0], xEnd = points[200][0];
  for (const p of out) {
    assert.ok(p.lon > x0, "大きな国道より手前（県道）を塞いだ");
    // 目的地から 1.5km 以内は塞がない
    assert.ok((xEnd - p.lon) * 111320 * Math.cos(36 * Math.PI / 180) >= BIG_TRUNK.keepEndMeters - 60, "目的地のそばを塞いだ");
    assert.ok(Math.abs(p.lon - via[0]) * 111320 * Math.cos(36 * Math.PI / 180) >= BIG_TRUNK.keepViaMeters - 60, "経由地のそばを塞いだ");
  }
  // 頂点ではなく線分のまんなか（交差点を塞がない）
  assert.ok(out.every((p) => !points.some((q) => q[0] === p.lon)), "線の頂点に置いた");
});

test("上限を超えたら、頭だけでなく全体に散らす", () => {
  const points = 線(1001);  // 100km
  const legs = [{ points, spans: [{ roadClass: "trunk", laneCount: 2, begin: 0, end: 1000, meters: 100000 }] }];
  const out = blockPoints(legs, [points[0], points[1000]], [], 30);
  assert.ok(out.length <= 30, "上限を超えた");
  const last = out[out.length - 1].lon;
  assert.ok(last > points[800][0], "後ろの大きな国道を塞いでいない（頭で使い切った）");
});

test("すでに塞いだ点の近くには重ねない・上限0なら選ばない", () => {
  const points = 線(201);
  const legs = [{ points, spans: [{ roadClass: "trunk", laneCount: 2, begin: 0, end: 200, meters: 20000 }] }];
  const first = blockPoints(legs, [], [], 50);
  const again = blockPoints(legs, [], first, 50);
  assert.strictEqual(again.length, 0, "同じ所を塞ぎ直した");
  assert.deepStrictEqual(blockPoints(legs, [], [], 0), []);
});

const 経路 = (km, 分, 大km, 曲がる) => ({ meters: km * 1000, seconds: 分 * 60, bigMeters: 大km * 1000, maneuvers: 曲がる });

test("新座→宇都宮の実測は採る（大きな国道 95.6→26.5→14.0km）", () => {
  const 元 = 経路(100.0, 105.1, 95.6, 12);
  const 一回目 = 経路(95.7, 116.0, 26.5, 21);
  const 二回目 = 経路(102.1, 131.4, 14.0, 32);
  assert.ok(acceptDetour(元, 元, 一回目));
  assert.ok(acceptDetour(元, 一回目, 二回目), "曲がる回数を元の回数だけで決めて弾いた／時間の上限が狭い");
});

test("大きな国道しか道が無い所では採らない（大回り・遅くなる）", () => {
  // 実測: 東京→水戸 123分→165分、札幌→小樽 47分→81分
  assert.ok(!acceptDetour(経路(109.7, 123, 49.1, 16), 経路(109.7, 123, 49.1, 16), 経路(139.8, 165, 49.0, 29)));
  assert.ok(!acceptDetour(経路(38.8, 47, 20.5, 17), 経路(38.8, 47, 20.5, 17), 経路(70.4, 81, 5.6, 27)));
});

test("大きな国道が減らない・少ししか減らないなら採らない", () => {
  const 元 = 経路(30, 40, 6.8, 14);
  assert.ok(!acceptDetour(元, 元, 経路(35.7, 42, 10.2, 22)), "増えたのに採った");
  assert.ok(!acceptDetour(元, 元, 経路(30, 40, 6.0, 14)), "0.8km しか減らないのに引き直した");
  // 残りが0になるなら少しでも採る
  assert.ok(acceptDetour(経路(23.6, 31, 1.1, 17), 経路(23.6, 31, 1.1, 17), 経路(24.2, 32, 0, 21)));
});

test("ジグザグに逃げる経路は採らない（曲がる回数）", () => {
  const 元 = 経路(50, 60, 20, 20);
  assert.ok(!acceptDetour(元, 元, 経路(52, 62, 2, 60)), "曲がる回数が3倍の経路を採った");
});

// ── 経路を引く処理につないであるか（手元の Valhalla :8002 が居るときだけ） ──
const { routeWithValhalla, BASE } = require("../lib/valhallaRoute");
async function up() {
  try {
    const r = await fetch(`${BASE}/status`, { signal: AbortSignal.timeout(2000) });
    return r.ok;
  } catch { return false; }
}
const skipIfDown = async (t) => (await up()) ? false : t.skip(`Valhalla が居ない（${BASE}）`);
const 新座 = [139.57396, 35.79681], 宇都宮 = [139.90357, 36.49221];
const 条件 = { variant: "normal", avoidHighways: true, avoidTolls: true, alternates: 2 };

test("125cc の新座→宇都宮は新4号国道を外れる（Valhalla）", async (t) => {
  if (await skipIfDown(t)) return;
  const off = await routeWithValhalla(新座, 宇都宮, { ...条件, displacement: "small125", avoidBigTrunk: false });
  const on = await routeWithValhalla(新座, 宇都宮, { ...条件, displacement: "small125" });
  assert.ok(!off.bigTrunk, "避けないと言ったのに避けた");
  assert.ok(on.bigTrunk, "125cc なのに大きな国道を見ていない");
  assert.ok(on.bigTrunk.beforeMeters > 50000, `前提が変わった（元の大きな国道 ${on.bigTrunk.beforeMeters}m）`);
  assert.ok(on.bigTrunk.afterMeters < on.bigTrunk.beforeMeters / 2, `大きな国道が半分にならない（${JSON.stringify(on.bigTrunk)}）`);
  assert.ok(on.durationSeconds <= off.durationSeconds * 1.3, "大回りの経路を採った");
  const 新4号 = on.steps.filter((s) => (s.roadNames || []).some((n) => /新4号/.test(n)))
    .reduce((a, s) => a + s.distanceMeters, 0);
  // 元は 68.8km。横切る・少し乗る所（1.0km）は残る
  assert.ok(新4号 < 3000, `新4号国道を ${新4号}m 走る`);
});

test("126cc以上は大きな国道を避けない（Valhalla）", async (t) => {
  if (await skipIfDown(t)) return;
  const r = await routeWithValhalla(新座, 宇都宮, { ...条件, displacement: "large" });
  assert.ok(!r.bigTrunk, "126cc以上まで避けた（流れに乗れるので避けない）");
});

test("採らなかった回でも、時間と距離が上限内なら次の回へ進む", () => {
  const { worthAnotherRound } = require("../lib/bigTrunk");
  // 実測・利用者の北まわり: 1回目 34.6→25.3km（27%減）で採らず止まり、新4号国道を 30.1km 走った
  const 元 = 経路(107.4, 126.2, 34.6, 34);
  const 一回目 = 経路(115.6, 136.8, 25.3, 35);
  assert.ok(!acceptDetour(元, 元, 一回目), "前提: 1回目は採らない");
  assert.ok(worthAnotherRound(元, 一回目), "上限内なのに打ち切った");
  // 大回りになったら進まない
  assert.ok(!worthAnotherRound(元, 経路(140, 170, 5, 40)));
});
