"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { NARROW, isNarrowEdge, narrowRunsOf, narrowMeters, narrowTotalMeters, blockPoints, freeUpPoints,
        acceptDetour, worthAnotherRound } = require("../lib/narrowRoads");

/**
 * 125cc で、名前のない県道・農道・生活道路を長く走る経路を避ける判断（Valhalla 不要）。
 * 利用者の報告（2026-11-15・新座⇄カワサキプラザ宇都宮を実走）:「細い道に案内されすぎてわかりづらい」。
 * 判断（案A）: 片側1車線の国道（旧4号など）を、名前のない県道・農道より優先する。
 */

/** 東へまっすぐ進む線（点の間隔 100m・n 点）。[経度, 緯度] */
const 線 = (n, lat = 36) => Array.from({ length: n }, (_, i) => [139 + (i * 100) / (111320 * Math.cos(lat * Math.PI / 180)), lat]);
const 東西m = (a, b) => Math.abs(b - a) * 111320 * Math.cos(36 * Math.PI / 180);

/** 100m の辺（線の点 i→i+1） */
const 辺 = (i, road_class, names = [], use = "road") => ({ road_class, names, use, length: 0.1,
                                                           begin_shape_index: i, end_shape_index: i + 1 });

test("細い道は、名前のない県道・名前を問わず農道や生活道路。名前のある県道や国道は細い道ではない", () => {
  assert.ok(isNarrowEdge(辺(0, "tertiary")), "名前のない県道");
  assert.ok(isNarrowEdge(辺(0, "unclassified", ["市道"])), "名前のある農道");
  assert.ok(isNarrowEdge(辺(0, "residential")));
  assert.ok(!isNarrowEdge(辺(0, "tertiary", ["結城石橋線"])), "名前のある県道まで細い道にした");
  assert.ok(isNarrowEdge(辺(0, "tertiary", ["  "])), "空白だけの名前を名前とみなした");
  assert.ok(!isNarrowEdge(辺(0, "trunk")), "片側1車線の国道を細い道にした（案A: こちらを優先する）");
  assert.ok(!isNarrowEdge(辺(0, "primary")));
  assert.ok(!isNarrowEdge(辺(0, "unclassified", [], "ramp")), "ランプは細い道として数えない");
});

test("細い道の塊は、短い途切れ（150m 未満）ならつなぐ", () => {
  const edges = [
    ...Array.from({ length: 5 }, (_, i) => 辺(i, "tertiary")),          // 0〜500m 細い
    辺(5, "primary", ["上三川街道"]),                                     // 100m の途切れ
    ...Array.from({ length: 5 }, (_, i) => 辺(6 + i, "unclassified")),  // 600〜1100m 細い
    辺(11, "primary", ["x"]), 辺(12, "primary", ["x"]),                  // 200m の途切れ
    ...Array.from({ length: 3 }, (_, i) => 辺(13 + i, "residential")),  // 1300〜1600m 細い
  ];
  const runs = narrowRunsOf(edges);
  assert.deepStrictEqual(runs.map((r) => [r.begin, r.end, r.meters]), [[0, 11, 1000], [13, 16, 300]]);
  // 塞ぐかの判断は長い塊だけ、採るかの判断は短い塊も含めて
  assert.strictEqual(narrowMeters([{ narrow: runs }]), 1000);
  assert.strictEqual(narrowTotalMeters([{ narrow: runs }]), 1300);
});

test("塞ぐ点は長い細い道の上だけ・出発地と目的地と経由地から離し・間隔を空ける", () => {
  const points = 線(201);  // 20km
  const legs = [{ points, narrow: [
    { begin: 0, end: 10, meters: 1000 },     // 出発地のそば（家の前の道）
    { begin: 50, end: 55, meters: 500 },     // 短い（800m 未満）
    { begin: 80, end: 120, meters: 4000 },   // 長い
    { begin: 190, end: 200, meters: 1000 },  // 目的地のそば
  ] }];
  const via = points[115];
  const out = blockPoints(legs, [points[0], via, points[200]], [], 50);
  assert.ok(out.length >= 4, `少なすぎる（${out.length}）`);
  for (const p of out) {
    assert.ok(p.lon > points[80][0] && p.lon < points[120][0], "長い細い道の外を塞いだ");
    assert.ok(東西m(p.lon, via[0]) >= NARROW.keepViaMeters - 60, "経由地のそばを塞いだ");
  }
  for (let i = 1; i < out.length; i++) {
    assert.ok(東西m(out[i - 1].lon, out[i].lon) >= NARROW.spacingMeters - 1, "間隔が詰まっている");
  }
  assert.ok(blockPoints(legs, [], [], 2).length <= 2, "上限を超えた");
});

test("点の枠が足りなければ、大きな国道の段の点のうち経路から遠いものから外す（前の段の点は外さない）", () => {
  const route = 線(11);  // 経路は緯度36度の上
  const at = (dLat) => ({ lon: route[5][0], lat: 36 + dLat });
  const before = [at(0.5)];                                  // 大きな国道の段より前の点（遠いが外さない）
  const big = [at(0.001), at(0.3), at(0.002), at(0.2)];      // 近い・遠い・近い・遠い
  const out = freeUpPoints([...before, ...big], 1, route, 7, 4);  // 枠7・空き4 → 2つ外す
  assert.strictEqual(out.length, 3);
  assert.ok(out.includes(before[0]), "前の段の点を外した");
  assert.ok(out.includes(big[0]) && out.includes(big[2]), "経路に近い点を外した");
  // 足りていれば外さない
  assert.strictEqual(freeUpPoints(big, 0, route, 50, 20).length, 4);
});

test("採る条件: 細い道がはっきり減り、遅くならず、曲がる回数と大きな国道が増えないとき", () => {
  const 元 = { meters: 95000, seconds: 7200, narrowMeters: 15000, narrowTotal: 16000, bigMeters: 13000, maneuvers: 30 };
  const ok = { meters: 96000, seconds: 7300, narrowMeters: 5000, narrowTotal: 6000, bigMeters: 13500, maneuvers: 33 };
  assert.ok(acceptDetour(元, 元, ok), "採るべき経路を採らない");
  assert.ok(!acceptDetour(元, 元, { ...ok, seconds: 7200 * 1.06 }), "6% 遅くなるのに採った");
  assert.ok(!acceptDetour(元, 元, { ...ok, meters: 95000 * 1.06 }), "6% 長くなるのに採った");
  assert.ok(!acceptDetour(元, 元, { ...ok, narrowTotal: 15500 }), "細い道がほとんど減らないのに採った");
  // ⚠️ 実測・宇都宮→新座: 出だしの細い道を塞ぐと新4号に 8km 乗り直した。それは採らない
  assert.ok(!acceptDetour(元, 元, { ...ok, bigMeters: 13000 + 8000 }), "大きな国道へ戻る経路を採った");
  assert.ok(!acceptDetour(元, 元, { ...ok, maneuvers: 30 * 1.1 + 4 }), "曲がる回数が大きく増えるのに採った");
  // 細い道が長い塊から短い継ぎはぎに変わっただけなら採らない（長い塊の合計では減って見える）
  assert.ok(!acceptDetour(元, 元, { ...ok, narrowMeters: 2000, narrowTotal: 15800 }), "継ぎはぎに変わっただけで採った");
});

test("採らなかった回でも、1割の遅れまでなら次の回へ進む", () => {
  const 元 = { meters: 95000, seconds: 7255 };
  assert.ok(worthAnotherRound(元, { meters: 99930, seconds: 7408 }), "宇都宮→新座の1回目で打ち切った");
  assert.ok(!worthAnotherRound(元, { meters: 95000 * 1.12, seconds: 7255 }));
  assert.ok(!worthAnotherRound(元, { meters: 95000, seconds: 7255 * 1.12 }));
});

// ---- センサスの細い区間（設計書 app repo docs/census-narrow-winter-plan.md 4.4）----

test("センサスの細い区間の道（車道 5.5m 未満）は、名前のある国道でも細い道に数える", () => {
  const { valuesOf } = require("../lib/censusTraffic");
  const census = new Map([["152", valuesOf([-1, -1, -1, 35])], ["4", valuesOf([150, 120, 250])]]);
  const 国道 = (i, way_id) => ({ ...辺(i, "trunk", ["国道152号"]), way_id });
  assert.ok(isNarrowEdge(国道(0, 152), NARROW, census), "細い区間の国道を細い道にしていない");
  assert.ok(!isNarrowEdge(国道(0, 4), NARROW, census), "混みやすいだけの国道を細い道にした");
  assert.ok(!isNarrowEdge(国道(0, 152)), "センサスを渡していないのに細い道にした");
  assert.ok(!isNarrowEdge({ ...国道(0, 152), use: "ramp" }, NARROW, census), "ランプを細い道にした");
  const runs = narrowRunsOf([国道(0, 152), 国道(1, 152), 国道(2, 4), 辺(3, "tertiary")], undefined, census);
  assert.deepStrictEqual(runs, [{ begin: 0, end: 4, meters: 300 }], "途切れ100mをはさんで名前のない県道とつながる");
});

test("経路づくりで、細い道の段に道 ID を頼み、センサスの数字を渡している", () => {
  const fs = require("fs");
  const path = require("path");
  const src = fs.readFileSync(path.join(__dirname, "..", "lib", "valhallaRoute.js"), "utf8");
  assert.ok(src.includes('...(withJam ? [] : ["edge.way_id"])'), "細い道の段で道 ID を頼んでいない");
  assert.ok(src.includes("undefined, censusTraffic.load())"), "細い道の段にセンサスを渡していない");
});
