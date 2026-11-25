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
        splitStepsAtRoadForks } = require("../lib/valhallaRoute");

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
