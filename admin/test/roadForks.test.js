/**
 * 道が分かれる点で指示を分ける（`lib/valhallaRoute.js` の findRoadForks / splitStepsAtRoadForks）
 * 実行: node --test test/roadForks.test.js
 *
 * 実例は国道125号と県道3号の分かれ目（2026-10-31 の走行）。125号の続きは右へそれ、経路はまっすぐ3号へ。
 * Valhalla は指示を分けないので、アプリは24km「125号線をあと○キロです」と言い続けた。
 */
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { findRoadForks, findTurnChoices, findTurnStraights, countTurnBeyond, attachTurnChoices,
        splitStepsAtRoadForks, findSilentBends, roadNameRuns, attachRoadChanges,
        routeWithValhalla, BASE } = require("../lib/valhallaRoute");

const R125 = ["125", "国道125号"];
const R3 = ["さいたま栗橋線", "3", "主要地方道さいたま栗橋線"];
/** 125号の続きは右の出口（走れる・名前が続く）。実データの形 */
const MIHASHI_LIKE = [
  { driveability: "forward", from_edge_name_consistency: true, to_edge_name_consistency: false },
  { driveability: "backward", from_edge_name_consistency: true, to_edge_name_consistency: false },
  { driveability: "both", from_edge_name_consistency: false, to_edge_name_consistency: false },
];
const edge = (names, end, heading, others) => ({
  names, end_shape_index: end, begin_heading: heading, end_heading: heading,
  end_node: { intersecting_edges: others || [] },
});

test("手前の道の続きが別の出口にあり、経路が名前の違う道へ進む点を見つける", () => {
  const forks = findRoadForks([edge(R125, 10, 239, MIHASHI_LIKE), edge(R3, 30, 242)]);
  assert.deepStrictEqual(forks, [{ begin: 10, end: 10, names: R3, turn: 3 }]);
});

test("名前が変わるだけの点は分けない（手前の道の続きが無い）", () => {
  const others = [{ driveability: "both", from_edge_name_consistency: false }];
  assert.deepStrictEqual(findRoadForks([edge(R125, 10, 239, others), edge(R3, 30, 242)]), []);
});

test("手前の道の続きが入ってくる側だけなら分けない", () => {
  const others = [{ driveability: "backward", from_edge_name_consistency: true }];
  assert.deepStrictEqual(findRoadForks([edge(R125, 10, 239, others), edge(R3, 30, 242)]), []);
});

test("経路が同じ名前を持ち続けるなら分けない（重複区間の出入り）", () => {
  assert.deepStrictEqual(findRoadForks([edge(R125, 10, 239, MIHASHI_LIKE), edge(["125", "3"], 30, 242)]), []);
});

test("名前の無い道では分けない（呼び名が言えない）", () => {
  assert.deepStrictEqual(findRoadForks([edge(R125, 10, 239, MIHASHI_LIKE), edge([], 30, 242)]), []);
  assert.deepStrictEqual(findRoadForks([edge([], 10, 239, MIHASHI_LIKE), edge(R3, 30, 242)]), []);
});

test("真北をまたいでも曲がる角度を正しく出す", () => {
  const forks = findRoadForks([edge(R125, 10, 350, MIHASHI_LIKE), edge(R3, 30, 20)]);
  assert.strictEqual(forks[0].turn, 30);
});

/** 緯度を 0.001 度（約111m）ずつ進む線 */
const line = (n) => Array.from({ length: n }, (_, i) => [36 + i * 0.001, 139]);
const step = (begin, end, extra) => ({
  maneuver: "turnRight", valhallaType: 10, instruction: "右方向です。", roadName: "125", roadNames: ["125"],
  _maneuver: { street_names: ["125"] }, intersectionName: "三橋", towardNames: ["東京"], exitNames: [],
  exitNumbers: [], branchNames: [], isCurvyAhead: false, distanceMeters: 2000, durationSeconds: 200,
  beginIndex: begin, endIndex: end, roadKind: "surface", atSignal: false, signalsBefore: [], ...extra,
});

test("指示を2つに分け、距離・時間・点の番号を合計のまま保つ", () => {
  const steps = [step(0, 18)];
  assert.strictEqual(splitStepsAtRoadForks(steps, line(19), [{ begin: 6, names: R3, turn: 3 }]), 1);
  const [a, b] = steps;
  assert.strictEqual(steps.length, 2);
  assert.deepStrictEqual([a.beginIndex, a.endIndex, b.beginIndex, b.endIndex], [0, 6, 6, 18]);
  assert.strictEqual(a.distanceMeters + b.distanceMeters, 2000);
  assert.strictEqual(a.durationSeconds + b.durationSeconds, 200);
  assert.ok(a.distanceMeters > 600 && a.distanceMeters < 730, String(a.distanceMeters));
  // 前の指示はそのまま
  assert.strictEqual(a.maneuver, "turnRight");
  assert.strictEqual(a.intersectionName, "三橋");
  // 後ろは新しい道の直進。前の指示の交差点名・方面を持ち越さない
  assert.strictEqual(b.maneuver, "straight");
  assert.strictEqual(b.valhallaType, 8);
  assert.strictEqual(b.roadName, "さいたま栗橋線／3／主要地方道さいたま栗橋線");
  assert.deepStrictEqual(b._maneuver.street_names, R3);
  assert.strictEqual(b.intersectionName, null);
  assert.deepStrictEqual(b.towardNames, []);
});

test("経路が少し曲がるなら左右の指示にする", () => {
  const left = [step(0, 18)], right = [step(0, 18)];
  splitStepsAtRoadForks(left, line(19), [{ begin: 6, names: R3, turn: -35 }]);
  splitStepsAtRoadForks(right, line(19), [{ begin: 6, names: R3, turn: 35 }]);
  assert.strictEqual(left[1].maneuver, "turnSlightLeft");
  assert.strictEqual(right[1].maneuver, "turnSlightRight");
});

test("曲がる地点のすぐそばなら分けない", () => {
  for (const begin of [1, 17]) {
    const steps = [step(0, 18)];
    assert.strictEqual(splitStepsAtRoadForks(steps, line(19), [{ begin, names: R3, turn: 3 }]), 0);
    assert.strictEqual(steps.length, 1);
  }
});

test("高速の指示は分けない", () => {
  const steps = [step(0, 18, { roadKind: "expressway" })];
  assert.strictEqual(splitStepsAtRoadForks(steps, line(19), [{ begin: 6, names: R3, turn: 3 }]), 0);
});

test("1つの指示に分かれ目が2つあっても順に分ける", () => {
  const steps = [step(0, 18)];
  const forks = [{ begin: 6, names: R3, turn: 3 }, { begin: 12, names: ["16"], turn: 3 }];
  assert.strictEqual(splitStepsAtRoadForks(steps, line(19), forks), 2);
  assert.deepStrictEqual(steps.map((s) => [s.beginIndex, s.endIndex]), [[0, 6], [6, 12], [12, 18]]);
  assert.strictEqual(steps.reduce((m, s) => m + s.distanceMeters, 0), 2000);
});

test("分かれ目が無ければ何も変えない", () => {
  const steps = [step(0, 18)];
  assert.strictEqual(splitStepsAtRoadForks(steps, line(19), null), 0);
  assert.strictEqual(splitStepsAtRoadForks(steps, line(19), []), 0);
  assert.strictEqual(steps.length, 1);
});

/** 片側の本線 → 29m 渡る → 西の道。実データの円阿弥（北）の形 */
const road = (begin_heading, driveability = "both", extra = {}) => ({
  begin_heading, driveability, use: "road", road_class: "tertiary", ...extra,
});
const on = (end_shape_index, heading, length, others) => ({
  end_shape_index, begin_heading: heading, end_heading: heading, length,
  end_node: { intersecting_edges: others || [] },
});
const ENNAMI = [
  on(10, 134, 0.3, [road(137, "forward", { road_class: "trunk" }), road(89)]),
  on(12, 269, 0.029, [road(159), road(314, "forward", { road_class: "trunk" }),
                      road(134, "backward", { road_class: "trunk" }), road(206)]),
  on(20, 267, 0.3),
];

test("円阿弥（北）: 本線を渡った先の3本のうち、いちばん手前の道", () => {
  assert.deepStrictEqual(findTurnChoices(ENNAMI)[0], { begin: 10, end: 10, count: 3, position: 1 });
});

test("十字路は同じ側に1本だけなので言わない", () => {
  const edges = [on(10, 0, 0.3, [road(0, "forward"), road(270)]), on(20, 90, 0.3)];
  assert.deepStrictEqual(findTurnChoices(edges), []);
});

test("奥の道・真ん中の道を数える", () => {
  const three = (out, others) => [on(10, 0, 0.3, others.map((h) => road(h))), on(20, out, 0.3)];
  assert.strictEqual(findTurnChoices(three(40, [90, 130]))[0].position, 3);
  assert.strictEqual(findTurnChoices(three(90, [40, 130]))[0].position, 2);
  assert.strictEqual(findTurnChoices(three(90, [40, 130]))[0].count, 3);
});

test("左へ曲がるときは左の道だけ数える", () => {
  const edges = [on(10, 0, 0.3, [road(90), road(300), road(45)]), on(20, 260, 0.3)];
  assert.deepStrictEqual(findTurnChoices(edges)[0], { begin: 10, end: 10, count: 2, position: 1 });
});

test("入ってくる道・自転車道・店の出入り口・進めない道は数えない", () => {
  for (const other of [road(45, "backward"), road(45, "forward", { use: "cycleway" }),
                       road(45, "forward", { use: "pedestrian_crossing" }),
                       road(45, "both", { road_class: "service_other" }),
                       { begin_heading: 45, use: "road", road_class: "tertiary" }]) {
    assert.deepStrictEqual(findTurnChoices([on(10, 0, 0.3, [other]), on(20, 90, 0.3)]), [], JSON.stringify(other));
  }
});

test("直進に近い道・反対車線は曲がる道に数えない", () => {
  assert.deepStrictEqual(findTurnChoices([on(10, 0, 0.3, [road(10), road(175)]), on(20, 90, 0.3)]), []);
});

test("経路が直進なら言わない", () => {
  assert.deepStrictEqual(findTurnChoices([on(10, 0, 0.3, [road(90), road(45)]), on(20, 5, 0.3)]), []);
});

test("35mより先の点の道は同じ交差点に数えない", () => {
  const edges = [on(10, 0, 0.3), on(12, 90, 0.04, [road(40)]), on(20, 90, 0.3)];
  assert.deepStrictEqual(findTurnChoices(edges), []);
});

test("辺が足りなくても落ちない", () => {
  assert.deepStrictEqual(findTurnChoices([]), []);
  assert.deepStrictEqual(findTurnChoices(null), []);
  assert.deepStrictEqual(findTurnChoices([on(10, 0, 0.3, [road(90)])]), []);
});

// ── まっすぐ進んだ先の同じ側の道（三島 2026-11-25） ──
// 三島富士線を西（257度）へ走り、右（336度）へ曲がる。まっすぐの続きは沼津三島線（255度）。
// その32m先に右へ斜め（296度）に入る道がある。Valhalla の実データの形
const MISHIMA_NODE = [138.911661, 35.118814];
const MISHIMA_ROUTE = [
  on(5, 257, 0.031),
  on(6, 257, 0.006, [road(255, "both", { road_class: "secondary" })]),
  on(9, 336, 0.089, [road(208), road(21)]),
];
const MISHIMA_SHAPE = (() => { const s = []; s[6] = MISHIMA_NODE; return s; })();
const MISHIMA_AHEAD = [
  on(1, 257, 0.025),
  on(2, 257, 0.006, [road(336, "both", { road_class: "primary" })]),
  on(3, 255, 0.032, [road(296, "both", { road_class: "tertiary" }), road(145, "backward")]),
  on(4, 248, 0.023, [road(162, "both", { road_class: "service_other", use: "pedestrian_crossing" })]),
  on(5, 246, 0.065, [road(239, "both", { road_class: "secondary" })]),
];
const MISHIMA_AHEAD_SHAPE = [null, null, [138.91166, 35.118815], null, null, null];
const MISHIMA_AT = { node: MISHIMA_NODE, straightHeading: 255, side: 1 };
/** Valhalla の線（小数6桁）に符号化する（[lng, lat]） */
function encode6(points) {
  let out = "", plat = 0, plng = 0;
  const put = (v) => {
    let n = v < 0 ? ~(v << 1) : v << 1;
    while (n >= 0x20) { out += String.fromCharCode((0x20 | (n & 0x1f)) + 63); n >>= 5; }
    out += String.fromCharCode(n + 63);
  };
  for (const [lng, lat] of points) {
    const la = Math.round(lat * 1e6), ln = Math.round(lng * 1e6);
    put(la - plat); put(ln - plng); plat = la; plng = ln;
  }
  return out;
}

test("三島: 右折する点のまっすぐの続きを見つける", () => {
  const found = findTurnStraights(MISHIMA_ROUTE, MISHIMA_SHAPE);
  assert.strictEqual(found.length, 1);
  assert.deepStrictEqual(found[0], { begin: 6, end: 6, node: MISHIMA_NODE, inHeading: 257, straightHeading: 255, side: 1 });
});

test("まっすぐの続きが無い T 字路・直進する点は調べない", () => {
  assert.deepStrictEqual(findTurnStraights([on(5, 0, 0.1, [road(270)]), on(9, 90, 0.1)], [[0, 0], , , , , [0, 0]]), []);
  assert.deepStrictEqual(findTurnStraights([on(5, 0, 0.1, [road(2)]), on(9, 5, 0.1)], [[0, 0], , , , , [0, 0]]), []);
  assert.deepStrictEqual(findTurnStraights([], []), []);
  assert.deepStrictEqual(findTurnStraights(null, null), []);
});

test("三島: 32m先の右へ入る道を1本数える（横断歩道・40mより先は数えない）", () => {
  assert.strictEqual(countTurnBeyond(MISHIMA_AHEAD, MISHIMA_AHEAD_SHAPE, MISHIMA_AT), 1);
});

test("左へ曲がるときは先の右の道を数えない", () => {
  assert.strictEqual(countTurnBeyond(MISHIMA_AHEAD, MISHIMA_AHEAD_SHAPE, { ...MISHIMA_AT, side: -1 }), 0);
});

test("先の線が曲がる点を通らない・まっすぐの道に乗らないなら数えない", () => {
  const far = [null, null, [138.9120, 35.1190], null, null, null];
  assert.strictEqual(countTurnBeyond(MISHIMA_AHEAD, far, MISHIMA_AT), 0);
  assert.strictEqual(countTurnBeyond(MISHIMA_AHEAD, MISHIMA_AHEAD_SHAPE, { ...MISHIMA_AT, straightHeading: 300 }), 0);
  assert.strictEqual(countTurnBeyond([], [], MISHIMA_AT), 0);
});

test("先の道が途中でそれたら、そこから先は数えない", () => {
  const ahead = (secondHeading) => [on(1, 257, 0.025), on(2, 257, 0.006),
    on(3, 255, 0.010), on(4, secondHeading, 0.020, [road(secondHeading + 45)])];
  assert.strictEqual(countTurnBeyond(ahead(255), MISHIMA_AHEAD_SHAPE, MISHIMA_AT), 1, "まっすぐなら数える");
  assert.strictEqual(countTurnBeyond(ahead(195), MISHIMA_AHEAD_SHAPE, MISHIMA_AT), 0, "それた先は数えない");
  const first = MISHIMA_AHEAD.map((e, n) => (n === 2 ? { ...e, begin_heading: 200 } : e));
  assert.strictEqual(countTurnBeyond(first, MISHIMA_AHEAD_SHAPE, MISHIMA_AT), 0, "最初からそれる");
});

test("40mより先の道は数えない", () => {
  const ahead = (meters) => [on(1, 257, 0.025), on(2, 257, 0.006), on(3, 255, meters / 1000, [road(300)])];
  assert.strictEqual(countTurnBeyond(ahead(39), MISHIMA_AHEAD_SHAPE, MISHIMA_AT), 1);
  assert.strictEqual(countTurnBeyond(ahead(41), MISHIMA_AHEAD_SHAPE, MISHIMA_AT), 0);
});

test("曲がる指示に先の道を足す（順は変えない）・問い合わせが失敗したら付けない", async () => {
  const realFetch = global.fetch;
  try {
    const step = () => ({ beginIndex: 6, valhallaType: 10 });
    const straight = { kind: "straight", begin: 6, end: 6, node: MISHIMA_NODE, inHeading: 257, straightHeading: 255, side: 1 };
    // 先の線の3点目（番号2）が曲がる点。ほかの点はどこでもよい
    const shape = encode6([[138.9114, 35.1189], [138.9115, 35.1189], [138.91166, 35.118815],
                           [138.9110, 35.1187], [138.9108, 35.1186], [138.9105, 35.1185]]);
    global.fetch = async () => ({ json: async () => ({ edges: MISHIMA_AHEAD, shape }) });
    const s1 = step();
    assert.strictEqual(await attachTurnChoices([s1], [straight], "motorcycle"), 1);
    assert.deepStrictEqual(s1.turnChoice, { count: 2, position: 1 }, "2本あるうち、手前の道");

    // 曲がる点にもう1本あるとき（手前から2本目）、先の道は奥なので順は変わらない
    const s1b = step();
    await attachTurnChoices([s1b], [straight, { kind: "choice", begin: 6, end: 6, count: 2, position: 2 }], "motorcycle");
    assert.deepStrictEqual(s1b.turnChoice, { count: 3, position: 2 });

    global.fetch = async () => ({ json: async () => ({ edges: MISHIMA_AHEAD, shape: "" }) });
    const s1c = step();
    assert.strictEqual(await attachTurnChoices([s1c], [straight], "motorcycle"), 0, "先の線が読めなければ付けない");
    assert.strictEqual(s1c.turnChoice, undefined);

    global.fetch = async () => { throw new Error("down"); };
    const s2 = step();
    const choice = { kind: "choice", begin: 6, end: 6, count: 3, position: 2 };
    assert.strictEqual(await attachTurnChoices([s2], [straight, choice], "motorcycle"), 1);
    assert.deepStrictEqual(s2.turnChoice, { count: 3, position: 2 });

    let asked = 0;
    global.fetch = async () => { asked++; throw new Error("down"); };
    const s3 = { beginIndex: 6, valhallaType: 8 };
    await attachTurnChoices([s3], [straight], "motorcycle");
    assert.strictEqual(asked, 0, "直進の指示は問い合わせない");
  } finally {
    global.fetch = realFetch;
  }
});

// MARK: 同じ名前の道のまま曲がるのに指示の無い所（実走の報告 2026-12-27）

const R385 = ["385", "国道385号"];
const bendOf = (turn, others, names = R385) => findSilentBends([
  { names: R385, end_shape_index: 10, begin_heading: 0, end_heading: 0, end_node: { intersecting_edges: others } },
  { names, end_shape_index: 30, begin_heading: (turn + 360) % 360, end_heading: 0 },
]);

test("まっすぐの道が別にあって、経路が35度以上曲がるなら拾う", () => {
  assert.deepStrictEqual(bendOf(-40, [road(5)]), [{ begin: 10, end: 10, names: R385, turn: -40 }]);
  assert.strictEqual(bendOf(35, [road(350)]).length, 1);
  assert.deepStrictEqual(bendOf(34, [road(5)]), [], "ゆるい曲がりで喋る");
});

test("まっすぐの道が無ければ、60度以上の曲がりだけ拾う", () => {
  assert.deepStrictEqual(bendOf(50, [road(270)]), [], "道が曲がっているだけの所で喋る");
  assert.strictEqual(bendOf(90, [road(270)]).length, 1, "丁字路で曲がるのに黙る");
  assert.deepStrictEqual(bendOf(90, []), [], "交差点でない曲がりで喋る");
  assert.deepStrictEqual(bendOf(90, [road(180)]), [], "来た道だけの所で喋る");
});

test("入れない道・歩道・店の出入り口は、別の道に数えない", () => {
  assert.deepStrictEqual(bendOf(50, [road(0, "backward")]), []);
  assert.deepStrictEqual(bendOf(50, [road(0, "both", { use: "footway" })]), []);
  assert.deepStrictEqual(bendOf(50, [road(0, "both", { road_class: "service_other" })]), []);
});

test("まっすぐの道と経路の向きが近ければ拾わない（どちらもまっすぐに見える）", () => {
  assert.deepStrictEqual(bendOf(40, [road(28)]), []);
});

test("指示の無い曲がりは、曲がりの大きさで言い方を変え、近くても分ける", () => {
  for (const [turn, maneuver, type] of [[-40, "turnSlightLeft", 16], [59, "turnSlightRight", 9], [60, "turnRight", 10],
                                        [-92, "turnLeft", 15], [140, "turnSharpRight", 11], [-150, "turnSharpLeft", 14]]) {
    const steps = [step(0, 18)];
    // 頭から約84m（道の分かれ目なら 150m 未満で分けない所）
    assert.strictEqual(splitStepsAtRoadForks(steps, line(19), [{ begin: 1, names: R385, turn, kind: "bend" }]), 1);
    assert.strictEqual(steps[1].maneuver, maneuver);
    assert.strictEqual(steps[1].valhallaType, type);
    assert.strictEqual(steps[1].silentBend, true);
    assert.strictEqual(steps[1].instruction, `${turn > 0 ? "右" : "左"}方向です。その先385/国道385号です。`);
  }
  // 名前の無い道でも曲がる指示は出す
  const plain = [step(0, 18)];
  splitStepsAtRoadForks(plain, line(19), [{ begin: 6, names: [], turn: 90, kind: "bend" }]);
  assert.strictEqual(plain[1].instruction, "右方向です。");
  // 50m 未満なら、その曲がる案内の続きとみなす
  const near = [step(0, 180)];
  const fine = Array.from({ length: 181 }, (_, i) => [36 + i * 0.0001, 139]);
  assert.strictEqual(splitStepsAtRoadForks(near, fine, [{ begin: 4, names: R385, turn: 90, kind: "bend" }]), 0);
  assert.strictEqual(splitStepsAtRoadForks(near, fine, [{ begin: 177, names: R385, turn: 90, kind: "bend" }]), 0);
});

// MARK: 直進のまま道の名前が変わる所（利用者の要望 2026-12-28）

const named = (names, end) => ({ names, end_shape_index: end });

test("名前が重なるあいだは同じ道・橋とトンネルと名前の無い所は前の道の続き", () => {
  const runs = roadNameRuns([named(["246", "玉川通り"], 3), named(["玉川通り"], 5), named(["二子橋"], 6), named([], 7),
                             named(["新二子トンネル"], 8), named(["Futako Bridge"], 9), named(["玉川通り", "国道246号"], 10),
                             named(["富士川街道", "42"], 20)]);
  assert.deepStrictEqual(runs.map((r) => [r.begin, r.end]), [[0, 10], [10, 20]]);
  assert.strictEqual(runs[0].names[0], "玉川通り", "通して続く名前を先に置いていない");
  assert.deepStrictEqual(runs[1].names, ["富士川街道", "42"]);
  assert.deepStrictEqual(roadNameRuns([named(["二子橋"], 3), named(["県道1号"], 8)]).map((r) => r.begin), [3]);
  // 名前の無い所・橋で終わっても、前の道の続き
  assert.deepStrictEqual(roadNameRuns([named(["県道1号"], 3), named([], 8), named(["二子橋"], 9)]).map((r) => [r.begin, r.end]), [[0, 9]]);
  assert.deepStrictEqual(roadNameRuns(null), []);
});

const say = (names) => names.find((n) => /[^0-9]/.test(n)) || null;
const changesOf = (runs, extra) => {
  const steps = [{ beginIndex: 0, endIndex: 40, spokenRoad: "県道5号線", ...extra }];
  attachRoadChanges(steps, runs, line(41), say);
  return steps[0].roadChanges;
};
const run = (begin, end, ...names) => ({ begin, end, names });

test("名前の変わり目を、指示の頭からの距離で添える", () => {
  const [change, ...rest] = changesOf([run(0, 10, "県道5号線"), run(10, 40, "富士川街道", "42")]);
  assert.strictEqual(rest.length, 0);
  assert.strictEqual(change.spokenRoad, "富士川街道");
  assert.strictEqual(change.roadName, "富士川街道／42");
  // この線は1点が約84m（緯度139度とみなされる）
  assert.ok(Math.abs(change.meters - 839) < 5, String(change.meters));
});

test("短い区間・同じ呼び方・曲がる所のそば・高速では添えない", () => {
  assert.deepStrictEqual(changesOf([run(0, 10, "県道5号線"), run(10, 16, "旧道"), run(16, 40, "県道5号線")]), [], "約500m の区間で喋る");
  assert.deepStrictEqual(changesOf([run(0, 10, "県道5号線", "a"), run(10, 40, "県道5号線", "b")]), [], "同じ呼び方");
  assert.deepStrictEqual(changesOf([run(0, 1, "県道5号線"), run(1, 40, "旧道")]), [], "曲がった直後");
  assert.deepStrictEqual(changesOf([run(0, 39, "県道5号線"), run(39, 80, "旧道")]), [], "次の曲がり角の手前");
  assert.deepStrictEqual(changesOf([run(0, 10, "県道5号線"), run(10, 40, "旧道")], { roadKind: "expressway" }), []);
  assert.deepStrictEqual(changesOf([run(0, 10, "県道5号線"), run(10, 40, "42")]), [], "呼べない名前");
});

test("続けて変わるときは、いま走っている道の名前と比べる", () => {
  const names = changesOf([run(0, 10, "県道5号線"), run(10, 20, "旧道"), run(20, 40, "県道5号線")]).map((c) => c.spokenRoad);
  assert.deepStrictEqual(names, ["旧道", "県道5号線"]);
  // 曲がったすぐ先で変わった名前に、あとで戻っても言わない
  assert.deepStrictEqual(changesOf([run(0, 1, "県道5号線"), run(1, 40, "旧道")]), []);
  assert.deepStrictEqual(changesOf([run(0, 1, "県道5号線"), run(1, 20, "旧道"), run(20, 40, "県道5号線")])
    .map((c) => c.spokenRoad), ["県道5号線"]);
});

test("同じ呼び方の区切りは続けて長さを数える", () => {
  const same = changesOf([run(0, 10, "県道5号線"), run(10, 14, "旧道", "a"), run(14, 40, "旧道", "b")]);
  assert.strictEqual(same.length, 1);
  assert.ok(Math.abs(same[0].meters - 839) < 5, `はじめの区切りの所で言っていない: ${same[0].meters}`);
});

const up = async () => {
  try { return (await fetch(`${BASE}/status`, { signal: AbortSignal.timeout(2000) })).ok; } catch (e) { return false; }
};

test("実際の経路: 昌平橋に名前が付き、国道158号の鋭い右に指示が付く", async (t) => {
  if (!(await up())) return t.skip(`Valhalla が居ない（${BASE}）`);
  const akihabara = await routeWithValhalla([139.7713, 35.6950], [139.7665, 35.7010], { displacement: "large", avoidHighways: true });
  assert.ok(akihabara.steps.some((x) => x.intersectionName === "昌平橋"),
    `材料が悪い: ${akihabara.steps.map((x) => x.intersectionName).join(",")}`);
  // 国道158号の鋭い曲がり。国道の続きなので Valhalla は黙っている
  const r158 = await routeWithValhalla([137.6235, 36.2063], [137.5835, 36.2063], { displacement: "large", avoidHighways: true });
  const bends = r158.steps.filter((x) => x.silentBend);
  assert.strictEqual(r158.silentBendSplits, bends.length);
  assert.deepStrictEqual(bends.map((x) => [x.maneuver, x.roadNames.includes("158")]), [["turnSharpRight", true]]);
  assert.ok(r158.steps.every((x) => Array.isArray(x.roadChanges)), "名前の変わり目が付いていない");
});
