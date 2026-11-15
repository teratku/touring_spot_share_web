"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { TOWARD, makeIndex, attachTowardPlaces } = require("../lib/towardPlaces");

/**
 * 一般道の「〜方面」を経路から推定する（Valhalla 不要）。
 * 利用者の要望（2026-11-15）:「青看板のように〜方面(例：所沢・新座方面)みたいな案内があると…」。判断: 経路から推定する。
 */

/** 北へまっすぐ進む線（点の間隔 100m・n 点）。[経度, 緯度] */
const 線 = (n) => Array.from({ length: n }, (_, i) => [139.5, 35.8 + (i * 100) / 111195]);
const 緯度 = (m) => 35.8 + m / 111195;

// 町の点（[緯度, 経度, 種類, 名前, 英語]。緯度は線の頭からの m）。曲がり角（2km）は新座の中。
// 三芳には 2.75km から・川越には 8.25km から・川島には 16.25km から入る（町の境は近い役所の点で決まる）
const 町 = [
  [緯度(1500), 139.5, "city", "新座", "Niiza"],
  [緯度(4000), 139.5, "town", "三芳", "Miyoshi"],
  [緯度(12500), 139.5, "city", "川越", "Kawagoe"],
  [緯度(20000), 139.5, "town", "川島", "Kawajima"],
];

/** 0〜2km 直進 → 2km で右折して同じ道を `stretch` m 走る（`parts` 個の指示に分かれる）→ 着く */
function 経路(stretch, { names = ["254"], parts = 1, maneuver = "turnRight", roadKind = "surface", toward = [] } = {}) {
  const points = 線(Math.round((2000 + stretch) / 100) + 1);
  const steps = [{ maneuver: "straight", roadNames: ["36"], roadKind: "surface", beginIndex: 0, endIndex: 20,
                   distanceMeters: 2000, towardNames: [] }];
  const each = stretch / parts;
  for (let k = 0; k < parts; k++) {
    const b = 20 + Math.round((k * each) / 100), e = 20 + Math.round(((k + 1) * each) / 100);
    steps.push({ maneuver: k === 0 ? maneuver : "straight", roadNames: names, roadKind,
                 beginIndex: b, endIndex: e, distanceMeters: Math.round(each), towardNames: k === 0 ? toward : [] });
  }
  steps.push({ maneuver: "none", roadNames: [], roadKind: "surface", beginIndex: points.length - 1,
               endIndex: points.length - 1, distanceMeters: 0, isLegEnd: true, towardNames: [] });
  return { steps, points };
}

test("曲がった先の道を長く走るなら、最初に入る町と遠くの市を言う（曲がり角の町は言わない）", () => {
  const { steps, points } = 経路(25000, { parts: 3 });
  attachTowardPlaces(steps, points, makeIndex(町));
  assert.deepStrictEqual(steps[1].towardPlaces, ["三芳", "川越", "Miyoshi", "Kawagoe"]);
  // ⚠️ 2つ目は市・区だけ（いちばん遠い「川島」は町なので選ばない）
  assert.ok(!steps[1].towardPlaces.includes("川島"));
  // まっすぐ・到着には付けない
  assert.deepStrictEqual(steps[0].towardPlaces, []);
  assert.deepStrictEqual(steps[2].towardPlaces, []);
});

test("曲がった先をすぐ曲がるなら言わない（看板の町とずれる）", () => {
  const { steps, points } = 経路(TOWARD.minStretchMeters - 500);
  attachTowardPlaces(steps, points, makeIndex(町));
  assert.deepStrictEqual(steps[1].towardPlaces, []);
});

test("同じ道かは名前・番号で見る。別の道へ移ったら、そこまでしか数えない", () => {
  const { steps, points } = 経路(25000, { parts: 5 });
  steps[2].roadNames = ["川越新座線"];   // 2つ目の指示で別の道へ（曲がって 5km・川越に入る前で止まる）
  steps[2].maneuver = "turnLeft";
  attachTowardPlaces(steps, points, makeIndex(町));
  assert.deepStrictEqual(steps[1].towardPlaces, ["三芳", "Miyoshi"], "別の道の先の町まで言った");
});

test("高速と、本物の看板（towardNames）がある指示には付けない", () => {
  let r = 経路(25000, { roadKind: "expressway" });
  attachTowardPlaces(r.steps, r.points, makeIndex(町));
  assert.deepStrictEqual(r.steps[1].towardPlaces, []);
  r = 経路(25000, { toward: ["所沢"] });
  attachTowardPlaces(r.steps, r.points, makeIndex(町));
  assert.deepStrictEqual(r.steps[1].towardPlaces, []);
});

test("Uターン・到着・船には付けない", () => {
  for (const m of ["uturnRight", "none", "ferry", "straight"]) {
    const { steps, points } = 経路(25000, { maneuver: m });
    attachTowardPlaces(steps, points, makeIndex(町));
    assert.deepStrictEqual(steps[1].towardPlaces, [], `${m} に付けた`);
  }
});

test("町の点が遠すぎれば言わない・材料が無くても落ちない", () => {
  const far = 町.map((p) => [p[0], p[1] + 1, ...p.slice(2)]);   // 東へ約90km
  let r = 経路(25000);
  attachTowardPlaces(r.steps, r.points, makeIndex(far));
  assert.deepStrictEqual(r.steps[1].towardPlaces, []);
  r = 経路(25000);
  attachTowardPlaces(r.steps, r.points, makeIndex([]));
  assert.deepStrictEqual(r.steps[1].towardPlaces, []);
});

test("境をかすめただけの町は言わない（続けて2点以上）", () => {
  // 道から東へ 2.6km 離れた村の点。いちばん近いのは 8km の1点だけ（境のちらつき）
  const 村 = [[緯度(5000), 139.5 + 2600 / (111320 * Math.cos(35.8 * Math.PI / 180)), "village", "かすめ村", "Kasume"]];
  const { steps, points } = 経路(25000);
  const idx = makeIndex([...町, ...村]);
  assert.strictEqual(idx.nearest(points[80])[3], "かすめ村", "前提: 8km の点は村がいちばん近い");
  attachTowardPlaces(steps, points, idx);
  assert.deepStrictEqual(steps[1].towardPlaces, ["三芳", "川越", "Miyoshi", "Kawagoe"]);
});
