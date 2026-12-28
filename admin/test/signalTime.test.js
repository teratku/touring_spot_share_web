const test = require("node:test");
const assert = require("node:assert");
const S = require("../lib/signalTime");
const { METERS_PER_DEGREE } = require("../lib/trafficSignals");

// 赤道の上を東へまっすぐ。1点 = 10m。信号の場所はmで渡す（本物の信号データは使わない）
const at = (m) => [m / METERS_PER_DEGREE, 0];
const line = (meters) => Array.from({ length: meters / 10 + 1 }, (_, i) => at(i * 10));
const signals = (...places) => (p, radius) => places.some((m) => Math.abs(p[0] * METERS_PER_DEGREE - m) <= radius);
const count = (points, places, spans) => S.junctionsOn(points, spans, { isNear: signals(...places) });

test("信号の数だけ数え、交差点に差しかかる所（手前）を場所にする", () => {
  const got = count(line(2000), [506, 906, 1606]);
  assert.deepStrictEqual(got.map((j) => j.meters), [495, 895, 1595]);
  assert.deepStrictEqual(got.map((j) => j.segment), [49, 89, 159]);
  assert.deepStrictEqual(count(line(2000), []), []);
});

test("停止線ごとに打たれた信号は、1つの交差点", () => {
  // 拾う所は信号の±15m（5mおき）。502 は 490〜515、587 は 575〜600 で、切れ目が60m＝同じ交差点
  assert.strictEqual(count(line(1000), [502, 542]).length, 1);
  assert.strictEqual(count(line(1000), [502, 587]).length, 1);
  assert.strictEqual(count(line(1000), [502, 592]).length, 2);
});

test("まとめて進んでも、5mずつ見たときと同じ", () => {
  const points = line(5000);
  for (const places of [[15], [100, 215, 330], [117, 1003, 1111, 2468, 4990], [115, 116, 231]]) {
    const each = S.junctionsOn(points, [], {
      isNear: (p, r) => r > S.RADIUS_METERS || signals(...places)(p, r),
    });
    assert.deepStrictEqual(count(points, places), each, String(places));
    assert.ok(each.length > 0);
  }
  assert.strictEqual(S.SKIP_METERS % S.STEP_METERS, 0);
});

test("高速・有料の上では数えない。下道に下りたらまた数える", () => {
  const points = line(3000);
  const spans = [{ begin: 0, end: 100, kind: "expressway" }, { begin: 100, end: 200, kind: "toll" },
    { begin: 200, end: 300, kind: "surface" }];
  const got = count(points, [502, 1502, 2502], spans);
  assert.deepStrictEqual(got.map((j) => j.meters), [2490]);
});

test("点が2つ無い・同じ点が続く経路でも落ちない", () => {
  assert.deepStrictEqual(S.junctionsOn([], []), []);
  assert.deepStrictEqual(S.junctionsOn([at(0)], []), []);
  assert.deepStrictEqual(S.junctionsOn(undefined, []), []);
  const doubled = [at(0), at(0), at(100), at(100), at(200)];
  assert.strictEqual(count(doubled, [100]).length, 1);
});

const route = (over = {}) => ({
  points: line(2000), durationSeconds: 200, kindSpans: [],
  steps: [
    { beginIndex: 0, endIndex: 50, durationSeconds: 50 },
    { beginIndex: 50, endIndex: 200, durationSeconds: 150 },
    { beginIndex: 200, endIndex: 200, durationSeconds: 0 }],
  ...over,
});

test("曲がり角の信号は、そこへ向かう指示の時間に足す。合計とずれない", () => {
  // 502m は指示の境目のすぐ先。止まるのは曲がる前なので、手前の指示に入る
  const got = S.signalTimeOf(route(), { isNear: signals(202, 502, 1002, 1992) });
  assert.deepStrictEqual(got.stepSeconds, [24, 24, 0]);
  assert.strictEqual(got.totalSeconds, got.stepSeconds.reduce((a, b) => a + b, 0));
  assert.strictEqual(got.count, 4);
  assert.strictEqual(S.SIGNAL_SECONDS, 12);
  // 曲がったすぐ先（505m）で差しかかる信号は、次の指示に入る
  assert.deepStrictEqual(S.signalTimeOf(route(), { isNear: signals(518) }).stepSeconds, [0, 12, 0]);
});

test("渡した経路は書き換えない", () => {
  const r = route({ jamSpans: [{ begin: 0, end: 60 }] });
  const before = JSON.stringify(r);
  S.signalTimeOf(r, { isNear: signals(200) });
  assert.strictEqual(JSON.stringify(r), before);
});

test("混みやすい区間の中の信号の秒も返す（二重に足さないため）", () => {
  const jamSpans = [{ begin: 0, end: 60 }, { begin: 60, end: 90 }, { begin: 150, end: 200 }];
  const got = S.signalTimeOf(route({ jamSpans }), { isNear: signals(202, 502, 1002, 1702) });
  assert.deepStrictEqual(got.jamSeconds, [24, 0, 12]);
  assert.deepStrictEqual(S.signalTimeOf(route(), { isNear: signals(200) }).jamSeconds, []);
});

test("本物のデータで、信号のある交差点を拾う（東京駅の前の通り）", () => {
  // 日比谷通り・晴海通りのあたりをまっすぐ約1km
  const points = Array.from({ length: 51 }, (_, i) => [139.7590 + 0.0002 * i * 0.6, 35.6745 + 0.0002 * i]);
  assert.ok(S.junctionsOn(points, []).length >= 1);
});
