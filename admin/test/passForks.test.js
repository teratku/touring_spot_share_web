"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { passedForksOf, attachPassForks } = require("../lib/valhallaRoute");

/**
 * 本線を直進する所で、浅く分かれていく側道・ランプ（利用者の実走 2026-11-15「間違って側道に入ってしまった」）。
 *
 * ⚠️ 形は実際の `/trace_attributes` から写した: 国道16号（岩槻春日部バイパス・東向き 77°）で、
 *    左へ出ていくランプ（69°・forward）を通り過ぎる所。
 */
const edge = (o) => ({ road_class: "trunk", use: "road", begin_heading: 77, end_heading: 77, begin_shape_index: 0, ...o });
const node = (...xs) => ({ intersecting_edges: xs });

test("本線を直進して左のランプを通り過ぎるなら、左の側道（国道16号 岩槻）", () => {
  const edges = [edge({ end_node: node({ begin_heading: 69, driveability: "forward", road_class: "trunk", use: "ramp" }) }),
                 edge({ begin_shape_index: 12 })];
  assert.deepStrictEqual(passedForksOf(edges), [{ at: 12, side: "left", kind: "sideRoad" }]);
});

test("右へ分かれる幹線は「分かれる道」", () => {
  const edges = [edge({ road_class: "primary", end_node: node({ begin_heading: 100, driveability: "both", road_class: "primary", use: "road" }) }),
                 edge({ road_class: "primary", begin_shape_index: 5 })];
  assert.deepStrictEqual(passedForksOf(edges), [{ at: 5, side: "right", kind: "branch" }]);
});

test("脇道・入ってくるだけの道・交差点で横に出る道・高速は数えない", () => {
  const passBy = (x, o = {}) => passedForksOf([edge({ ...o, end_node: node(x) }), edge({ ...o, begin_shape_index: 3 })]);
  // 住宅地の道（県道で数百mごとに言うことになる）
  assert.deepStrictEqual(passBy({ begin_heading: 60, driveability: "both", road_class: "residential", use: "road" }), []);
  // 合流してくるだけ（出て行けない）
  assert.deepStrictEqual(passBy({ begin_heading: 69, driveability: "backward", road_class: "trunk", use: "ramp" }), []);
  // 交差点の右左折（角度が大きい）
  assert.deepStrictEqual(passBy({ begin_heading: 167, driveability: "both", road_class: "trunk", use: "road" }), []);
  // 高速の出口は標識と高速の案内で言っている
  assert.deepStrictEqual(passBy({ begin_heading: 69, driveability: "forward", road_class: "motorway", use: "ramp" },
                                { road_class: "motorway" }), []);
});

test("経路が曲がる所・ランプへ入る所は「通り過ぎる」ではない", () => {
  // 経路が 40° 曲がる（交差点で曲がっている）
  assert.deepStrictEqual(passedForksOf([
    edge({ end_node: node({ begin_heading: 69, driveability: "forward", road_class: "trunk", use: "ramp" }) }),
    edge({ begin_heading: 117, begin_shape_index: 3 })]), []);
  // 経路のほうがランプへ入る
  assert.deepStrictEqual(passedForksOf([
    edge({ end_node: node({ begin_heading: 77, driveability: "forward", road_class: "trunk", use: "road" }) }),
    edge({ use: "ramp", begin_heading: 69, begin_shape_index: 3 })]), []);
});

test("向きが0°をまたいでも左右を取り違えない", () => {
  const edges = [edge({ begin_heading: 355, end_heading: 355,
                        end_node: node({ begin_heading: 15, driveability: "forward", road_class: "trunk", use: "ramp" }) }),
                 edge({ begin_heading: 356, begin_shape_index: 4 })];
  assert.deepStrictEqual(passedForksOf(edges), [{ at: 4, side: "right", kind: "sideRoad" }]);
});

test("指示ごとに、始まりから何m先かを添える。曲がる所のそばと、近い同じ側はまとめる", () => {
  // 北へ 100m ごとの点（[経度, 緯度]・緯度 0.0009° ≒ 100m）
  const points = Array.from({ length: 30 }, (_, i) => [139.6, 35.9 + i * 0.0009]);
  const steps = [{ beginIndex: 0, endIndex: 20 }, { beginIndex: 20, endIndex: 29 }];
  attachPassForks(steps, [
    { at: 1, side: "left", kind: "sideRoad" },    // 指示の始まりから100m: 曲がった直後なので言わない
    { at: 5, side: "left", kind: "sideRoad" },    // 500m
    { at: 8, side: "left", kind: "sideRoad" },    // 800m: 同じ側で500m以内なのでまとめる
    { at: 12, side: "right", kind: "branch" },    // 1200m
    { at: 19, side: "left", kind: "sideRoad" },   // 曲がる所の100m手前: 言わない
    { at: 24, side: "right", kind: "sideRoad" },  // 次の指示の 400m
  ], points);
  const near = (a, b) => Math.abs(a - b) < 10;
  assert.deepStrictEqual(steps[0].passForks.map((f) => [f.side, f.kind]), [["left", "sideRoad"], ["right", "branch"]]);
  assert.ok(near(steps[0].passForks[0].meters, 500) && near(steps[0].passForks[1].meters, 1200),
            JSON.stringify(steps[0].passForks));
  assert.deepStrictEqual(steps[1].passForks.map((f) => f.side), ["right"]);
  assert.ok(near(steps[1].passForks[0].meters, 400));
});
