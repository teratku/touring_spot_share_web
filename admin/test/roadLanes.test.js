"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const L = require("../lib/roadLanes");
const { encode, decode } = require("../lib/polyline");

/**
 * おすすめ道路の車線（1車線・片側1車線・片側2車線以上の長さ）。
 * 利用者の要望（2026-12-25）「おすすめ道路の札に車線についても表示したい」。
 */

const M_LAT = 1 / 111320, mLon = (lat) => 1 / (111320 * Math.cos(lat * Math.PI / 180));
/** 東へまっすぐ進む線（100m おき・n 点）。north は北へのずれ（m） */
const 線 = (n, { east = 0, north = 0, lat = 36 } = {}) =>
  Array.from({ length: n }, (_, i) => [138 + (east + i * 100) * mLon(lat), lat + north * M_LAT]);
const 近い = (a, b, d = 0.06) => assert.ok(Math.abs(a - b) <= d, `${a} が ${b} と合わない`);

test("OSM の札から車線の種類を決める", () => {
  const kind = (lanes, o = {}) => L.laneKind({ lanes, forward: "", backward: "", oneway: false, ...o });
  assert.strictEqual(kind("1"), "one");
  assert.strictEqual(kind("1.5"), "one", "1.5車線を片側1車線にした");
  assert.strictEqual(kind("2"), "each");
  assert.strictEqual(kind("3"), "each", "登坂車線つきの道を片側2車線以上にした");
  assert.strictEqual(kind("4"), "multi");
  assert.strictEqual(kind("4", { forward: "3", backward: "1" }), "each", "片方だけ広い道を片側2車線以上にした");
  assert.strictEqual(kind("4", { forward: "2", backward: "2" }), "multi");
  assert.strictEqual(kind("1", { oneway: true }), "ow1", "一方通行の1車線を、すれ違う1車線にした");
  assert.strictEqual(kind("2", { oneway: true }), "ow2");
  assert.strictEqual(kind("2;3"), "each");
  for (const v of ["", "0", "-1", "x", undefined]) assert.strictEqual(kind(v), null, `${v} を車線数と読んだ`);
  assert.deepStrictEqual([null, 0, 1, 2, 3, 4, 6].map(L.censusKind), [null, null, "one", "each", "each", "multi", "multi"]);
});

test("OSM → 狭い区間 → センサスの順に使い、どれにも無い所は分からないまま残す", () => {
  const road = 線(41);   // 4km
  const index = L.buildLaneIndex([
    { osmId: 1, name: "県道1号", points: road.slice(0, 11) },    // OSM: 1車線 1km
    { osmId: 2, name: "県道1号", points: road.slice(10, 21) },   // OSM に無い・狭い区間 1km
    { osmId: 3, name: "県道1号", points: road.slice(20, 31) },   // OSM に無い・センサス 2車線 1km
    { osmId: 4, name: "県道1号", points: road.slice(30, 41) },   // どこにも無い 1km
  ], new Map([["1", "one"]]), new Set(["1", "2"]));
  // センサスはずっと「2車線」と言っている（最後の 1km は路線の平均しか無い）
  const census = [{ from: 0, to: 3000, kind: "section", values: { lanes: 2 } }, { from: 3000, to: 4010, kind: "route", values: { lanes: 2 } }];
  const [seg] = L.applyLanes([{ name: "県道1号", polyline: encode(road), lanes: { one: 9 } }], index, decode, () => census);
  近い(seg.lanes.one, 2); 近い(seg.lanes.each, 1); assert.strictEqual(seg.lanes.multi, 0);
  assert.strictEqual("oneway" in seg.lanes, false, "向かい合って走る道に一方通行と付けた");
  // OSM が片側1車線と言う所は、狭い区間の一覧に入っていても OSM を使う
  const osmWins = L.buildLaneIndex([{ osmId: 1, name: "県道1号", points: road }], new Map([["1", "each"]]), new Set(["1"]));
  近い(L.applyLanes([{ name: "県道1号", polyline: encode(road) }], osmWins, decode)[0].lanes.each, 4);
});

test("OSM が1車線・センサスが2車線と食い違う所は、台数と幅で決める", () => {
  const road = 線(21);
  const measure = (values, narrow = []) => {
    const index = L.buildLaneIndex([{ osmId: 1, name: "道", points: road }], new Map([["1", "one"]]), new Set(narrow));
    return L.applyLanes([{ name: "道", polyline: encode(road) }], index, decode,
      () => [{ from: 0, to: 2010, kind: "section", values: { lanes: 2, ...values } }])[0].lanes;
  };
  近い(measure({ vol24: 1549, width: 5.5 }).one, 2);                       // ヤビツ峠: OSM が正しい
  近い(measure({ vol24: 5860, width: 5.5 }).each, 2);                      // 大垂水峠: 書き間違い
  近い(measure({ vol24: 500, width: 7 }).each, 2);                         // 台数が少なくても広い道
  assert.strictEqual(measure({ vol24: 2405, width: 5.5 }), undefined, "決められない所を、どちらかに決めた");
  近い(measure({ vol24: null, width: null }).one, 2);                      // 数字が無ければ OSM
  近い(measure({ vol24: 5860, width: 5.5 }, ["1"]).one, 2);                // センサスの狭い区間の道は食い違いではない
  // 境目
  assert.strictEqual(L.settle({ lanes: 2, vol24: 1999, width: 6.4 }), "one");
  assert.strictEqual(L.settle({ lanes: 2, vol24: 2000, width: 6.4 }), null);
  assert.strictEqual(L.settle({ lanes: 4, vol24: 4000, width: 6.4 }), "multi");
  assert.strictEqual(L.settle({ lanes: 2, vol24: 100, width: 6.5 }), "each");
});

test("交わる道・隣を走る別の道の車線数を付けない", () => {
  const road = 線(21);
  const cross = Array.from({ length: 11 }, (_, i) => [138 + 1000 * mLon(36), 36 + (i - 5) * 100 * M_LAT]);
  const index = L.buildLaneIndex([
    { osmId: 1, name: "県道1号", points: road },                       // 分からない道
    { osmId: 2, name: "国道9号", points: cross },                      // 交わる 4車線
    { osmId: 3, name: "側道", points: 線(21, { north: 10 }) },         // 10m 横を並んで走る 1車線
  ], new Map([["2", "multi"], ["3", "one"]]), new Set());
  const [seg] = L.applyLanes([{ name: "県道1号", polyline: encode(road) }], index, decode);
  assert.strictEqual(seg.lanes, undefined, `隣の道の車線数を付けた ${JSON.stringify(seg.lanes)}`);
  // 番号が同じなら名前が違っても同じ道
  const byRef = L.buildLaneIndex([{ osmId: 1, name: "あじさい街道", ref: "299;140", points: 線(21, { north: 8 }) },
                                  { osmId: 3, name: "側道", points: road }], new Map([["1", "each"], ["3", "one"]]), new Set());
  近い(L.applyLanes([{ name: "国道299号", ref: "299", polyline: encode(road) }], byRef, decode)[0].lanes.each, 2);
});

test("上下線が分かれた道は片側、反対の車線が無い道だけ一方通行", () => {
  const road = 線(31);
  const lanes = new Map([["1", "ow2"], ["2", "ow2"]]);
  const divided = L.buildLaneIndex([{ osmId: 1, name: "国道58号", points: road },
                                    { osmId: 2, name: "国道58号", points: 線(31, { north: 20 }).reverse() }], lanes, new Set());
  const [d] = L.applyLanes([{ name: "国道58号", polyline: encode(road) }], divided, decode);
  近い(d.lanes.multi, 3);
  assert.strictEqual("oneway" in d.lanes, false, "中央分離帯のある道を一方通行にした");

  // 第二いろは坂: 並ぶ道は無い。続きの道（端でつながる）を反対の車線と数えない
  const alone = L.buildLaneIndex([{ osmId: 1, name: "第二いろは坂", points: road.slice(0, 16) },
                                  { osmId: 2, name: "第二いろは坂", points: road.slice(15) }], lanes, new Set());
  const [s] = L.applyLanes([{ name: "第二いろは坂", polyline: encode(road) }], alone, decode);
  assert.strictEqual(s.lanes.oneway, true);
  近い(s.lanes.multi, 3);
  // 一部だけ一方通行の道（暗峠の麓）は、道全体を一方通行と言わない
  const part = L.buildLaneIndex([{ osmId: 1, name: "暗峠", points: road.slice(0, 6) }, { osmId: 2, name: "暗峠", points: road.slice(5) }],
    new Map([["1", "ow1"], ["2", "one"]]), new Set());
  const [p] = L.applyLanes([{ name: "暗峠", polyline: encode(road) }], part, decode);
  assert.strictEqual("oneway" in p.lanes, false);
  近い(p.lanes.one, 2.5); 近い(p.lanes.each, 0.5);
});

test("分かる長さが 100m に満たなければ付けない。前の値は残さない", () => {
  assert.strictEqual(L.lanesOf({ one: 60, each: 30, multi: 0, ow1: 0, ow2: 0, mate: 0 }), null);
  const index = L.buildLaneIndex([{ osmId: 1, name: "x", points: 線(11) }], new Map(), new Set());
  const [seg] = L.applyLanes([{ name: "x", polyline: encode(線(11)), lanes: { one: 1, each: 0, multi: 0 } }], index, decode);
  assert.strictEqual("lanes" in seg, false);
});

test("書き出したファイルを読む（車線の分からない行は捨てる）", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "lanes-")), "road-lanes.csv");
  fs.writeFileSync(file, "osm_id,lanes,forward,backward,oneway\n1,2,,,\n2,1,,,1\n3,4,3,1,\n4,x,,,\n");
  assert.deepStrictEqual([...L.loadLanes(file)], [["1", "each"], ["2", "ow1"], ["3", "each"]]);
  assert.strictEqual(L.loadLanes(file + ".none").size, 0);
  assert.ok(L.loadLanes().size > 200000, "data/road-lanes.csv が無いか、減っている");
});

test("おすすめ道路の生成で、調整を当てたあとに測り、中身の指紋に入れている", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "buildRoadRecommend.js"), "utf8");
  const narrow = src.indexOf("adjusted.segments = applyNarrow(");
  const lanes = src.indexOf("adjusted.segments = applyLanes(adjusted.segments, buildLaneIndex(fragments, laneTags, narrowIds), decodePolyline,");
  const top = src.indexOf("deliveredTop(adjusted.segments, TOP)");
  assert.ok(narrow > 0 && lanes > narrow && top > lanes, "調整を当てたあと・配信する道を選ぶ前に測っていない");
  assert.ok(src.includes(".concat(s.lanes ? [lanesSignature(s.lanes)] : [])"), "指紋に入れていない（配信済みの人に届かない）");
  assert.notStrictEqual(L.lanesSignature({ one: 1, each: 0, multi: 2 }), L.lanesSignature({ one: 1, each: 0, multi: 2, oneway: true }));
});

test("調整ツールの詳細に車線を出し、文は公開サイトの部品で作る", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "road-builder.html"), "utf8");
  assert.ok(html.includes('<script src="/roads-lib.js"></script>') && html.includes("${laneDetail(seg)}"));
  assert.ok(html.includes("TSSRoads.laneLabel(l, seg.lengthKm)"));
});
