"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { MIN_METERS, narrowWayIds, buildNarrowIndex, applyNarrow } = require("../lib/roadNarrow");
const { valuesOf } = require("../lib/censusTraffic");
const { encode, decode } = require("../lib/polyline");

/**
 * おすすめ道路の「狭い区間」（車道 5.5m 未満の国道・主要地方道を通る長さ・設計書 app repo docs/census-narrow-winter-plan.md 4.2）。
 * 利用者の判断（2026-12-07）「センサスの1の道で細い区間の目印として使いたい」。
 */

/** 東へまっすぐ進む線（点の間隔 100m・n 点）。[経度, 緯度] */
const 線 = (n, lon0 = 138, lat = 36) =>
  Array.from({ length: n }, (_, i) => [lon0 + (i * 100) / (111320 * Math.cos(lat * Math.PI / 180)), lat]);

test("細い区間の道の ID は、センサスの数字に4つ目がある道だけ", () => {
  const census = new Map([["1", valuesOf([-1, -1, -1, 40])], ["2", valuesOf([120, 300, 400])], ["3", valuesOf([-1, -1, -1, 0])]]);
  assert.deepStrictEqual([...narrowWayIds(census)].sort(), ["1", "3"]);
  assert.strictEqual(narrowWayIds(null).size, 0);
});

test("おすすめ道路の線のうち、細い区間の道に重なる長さを narrowKm に付ける（300m 未満は付けない）", () => {
  const road = 線(21);                          // 2km
  const ids = new Set(["152"]);
  const index = buildNarrowIndex([
    { osmId: 152, name: "国道152号", points: road.slice(5, 13) },   // 0.7km 細い
    { osmId: 9, name: "国道20号", points: road },                   // 細くない
  ], ids);
  const [seg] = applyNarrow([{ name: "国道152号", polyline: encode(road) }], index, decode);
  assert.ok(seg.narrowKm >= 0.65 && seg.narrowKm <= 0.75, `narrowKm ${seg.narrowKm}`);

  const shortIndex = buildNarrowIndex([{ osmId: 152, points: road.slice(5, 7) }], ids);   // 0.2km
  const [short] = applyNarrow([{ name: "x", polyline: encode(road), narrowKm: 9 }], shortIndex, decode);
  assert.strictEqual(short.narrowKm, undefined, "300m 未満に付けた・前の値を残した");
  assert.strictEqual(MIN_METERS, 300);
});

test("細い道が無ければ格子を作らず、区間はそのまま", () => {
  assert.strictEqual(buildNarrowIndex([{ osmId: 1, points: 線(3) }], new Set()), null);
  assert.strictEqual(buildNarrowIndex([{ osmId: 1, points: 線(3) }], new Set(["2"])), null);
  const segs = [{ name: "x", polyline: "abc" }];
  assert.strictEqual(applyNarrow(segs, null, decode), segs);
});

test("おすすめ道路の生成で、調整を当てたあとに測り、中身のハッシュに入れている", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "buildRoadRecommend.js"), "utf8");
  const toll = src.indexOf("adjusted.segments = applyToll(adjusted.segments, tollIndex);");
  const narrow = src.indexOf("adjusted.segments = applyNarrow(adjusted.segments, buildNarrowIndex(fragments, narrowIds), decodePolyline);");
  assert.ok(toll > 0 && narrow > toll, "有料と同じく調整を当てたあとに測っていない");
  assert.ok(src.includes(".concat(s.narrowKm ? [`narrow:${s.narrowKm}`] : [])"), "ハッシュに入れていない（配信済みの人に届かない）");
});
