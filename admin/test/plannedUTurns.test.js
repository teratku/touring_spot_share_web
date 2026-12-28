"use strict";
const test = require("node:test");
const assert = require("node:assert");
const U = require("../lib/uTurnFree");
const { routeWithValhalla, encode6, decode6 } = require("../lib/valhallaRoute");

/**
 * ふつうのルート作りに入る折り返し（Uターン）を避ける（`plannedUTurns` と `routeWithValhalla`）。
 * ⚠️ 利用者の要望（2026-12-28）:「ふつうの経路に入るUターンも続けて直す」。
 * ⚠️ 引き直し（ナビ中）の避け方は `uTurnFree.test.js`。こちらは見逃すより数えすぎるほうを嫌う（塞ぐと大回りになる）
 */

const LAT = 111_320, LNG = LAT * Math.cos((35 * Math.PI) / 180);
const xy = (x, y) => [139 + x / LNG, 35 + y / LAT];
const lineOf = (corners) => corners.flatMap((b, i) => {
  if (!i) return [xy(...b)];
  const a = corners[i - 1], n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 10));
  return Array.from({ length: n }, (_, k) => xy(a[0] + (b[0] - a[0]) * (k + 1) / n, a[1] + (b[1] - a[1]) * (k + 1) / n));
});
const lengthOf = (corners) => corners.slice(1).reduce((sum, b, i) => sum + Math.hypot(b[0] - corners[i][0], b[1] - corners[i][1]), 0);
/** 角ごとの指示と道の名前つきの線（`plannedUTurns` に渡す形） */
function shape(corners, maneuvers, names = []) {
  const points = lineOf(corners);
  const at = (i) => lineOf(corners.slice(0, i + 1)).length - 1;
  return { points, steps: [...corners.slice(0, -1).map((_, i) => ({ maneuver: i ? maneuvers[i - 1] : "straight", beginIndex: at(i), names: names[i] || [] })),
    { maneuver: "none", isLegEnd: true, beginIndex: points.length - 1, names: [] }] };
}
const count = (...a) => U.plannedUTurns(shape(...a)).length;

test("Uターンの指示が付く折り返しは数える（着く直前でも、道の名前が無くても）", () => {
  assert.strictEqual(count([[0, 0], [0, 300], [0, -500]], ["uturnRight"]), 1);
  assert.strictEqual(count([[0, 0], [0, 300], [0, 230]], ["uturnLeft"]), 1, "着く直前の折り返しを見逃した");
});

test("曲がる指示でも、同じ名前の道を来た線に沿って戻るなら数える（中央分離帯の切れ目で右・右）", () => {
  const median = [[0, 0], [0, 300], [12, 300], [12, -500]], turns = ["turnRight", "turnRight"];
  assert.strictEqual(count(median, turns, [["中央通り"], [], ["国道17号", "中央通り"]]), 1);
  // 名前が違う道・名前の無い道は、街区を回る形や駅前の広場と見分けられないので数えない
  assert.strictEqual(count(median, turns, [["中央通り"], [], ["昭和通り"]]), 0);
  assert.strictEqual(count(median, turns), 0);
});

test("来た線から離れていく形は、名前が同じでも数えない（駅前の広場・V字の合流・山道の鋭い角）", () => {
  const same = [["県道1号"], ["県道1号"], ["県道1号"]];
  assert.strictEqual(count([[0, 0], [0, 300], [35, 300], [35, -500]], ["turnRight", "turnRight"], same), 0, "35m 離れて戻る");
  assert.strictEqual(count([[0, 0], [0, 300], [300, -400]], ["turnSharpRight"], same), 0, "離れていく鋭い角");
  // 40m 先までは近くても、100m 先で離れるなら別の道へ入っている
  assert.strictEqual(count([[0, 0], [0, 300], [10, 300], [10, 240], [90, 220], [90, -500]], ["turnRight", "turnRight", "turnLeft", "turnRight"],
    Array(5).fill(["県道1号"])), 0, "少し戻って横へ抜ける");
});

test("分かれ道・合流の指示が付く所は数えない（インターの輪）", () => {
  const median = [[0, 0], [0, 300], [12, 300], [12, -500]], same = Array(3).fill(["中央通り"]);
  for (const m of ["rampRight", "keepLeft", "merge"]) assert.strictEqual(count(median, [m, "turnRight"], same), 0, m);
});

test("100m 戻らないうちに着くなら、Uターンの指示が無い限り数えない（建物の入口へ回り込む）", () => {
  assert.strictEqual(count([[0, 0], [0, 300], [12, 300], [12, 240]], ["turnRight", "turnRight"], Array(3).fill(["中央通り"])), 0);
});

// ── 経路を引く処理（にせの Valhalla で） ──

const TYPE = { uturn: 12, right: 10, left: 15 };
/** Valhalla の trip。`turns` は角ごとの指示。`seconds`・`toll`・`highway`・`ferry` で条件を変える */
function trip(corners, turns, { seconds, toll = false, highway = false, ferry = 0, names = ["中央通り"] } = {}) {
  const points = lineOf(corners), km = lengthOf(corners) / 1000, time = seconds ?? km * 100;
  const at = (i) => lineOf(corners.slice(0, i + 1)).length - 1;
  const maneuvers = corners.slice(0, -1).map((c, i) => ({ type: i ? TYPE[turns[i - 1]] : 1, instruction: "", street_names: names, begin_shape_index: at(i),
    end_shape_index: at(i + 1), length: lengthOf(corners.slice(i, i + 2)) / 1000, time: time * lengthOf(corners.slice(i, i + 2)) / (km * 1000),
    ...(highway ? { highway: true } : {}), ...(toll ? { toll: true } : {}) }));
  if (ferry) maneuvers.push({ type: 28, instruction: "", begin_shape_index: points.length - 1, end_shape_index: points.length - 1, length: ferry, time: 1 });
  maneuvers.push({ type: 4, instruction: "", begin_shape_index: points.length - 1, end_shape_index: points.length - 1, length: 0, time: 0 });
  const summary = { length: km, time, has_toll: toll, has_highway: highway, has_ferry: ferry > 0 };
  return { status: 0, units: "kilometers", summary, legs: [{ shape: encode6(points), summary, maneuvers }],
    locations: [{ lat: points[0][1], lon: points[0][0] }, { lat: points.at(-1)[1], lon: points.at(-1)[0] }] };
}
const FROM = xy(0, 0), TO = xy(500, -500);
/** 北へ300m 行って折り返す／折り返さず右から回る */
const TURNS = (o) => trip([[0, 0], [0, 300], [0, -500], [500, -500]], ["uturn", "left"], o);
const CLEAN = (o) => trip([[0, 0], [0, 300], [500, 300], [500, -500]], ["right", "right"], o);
const NONE = { error: "No path could be found for input", error_code: 442 };
const blocksOf = (b) => (b.exclude_locations || []).map((p) => [p.lon, p.lat]);
/** `/route` に `answer(body, 何回目)` を返し、頼みを控える */
async function draw(answer, { trace, ...opts } = {}, to = TO) {
  const asked = [], original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse((init || {}).body || "{}");
    if (!/\/route$/.test(String(url))) return { ok: true, json: async () => (trace && body.encoded_polyline ? trace(decode6(body.encoded_polyline)) : {}) };
    // 近道の確かめ（出発点が違う頼み）。まっすぐ着く
    const [a, b] = [body.locations[0], body.locations.at(-1)].map((q) => [(q.lon - 139) * LNG, (q.lat - 35) * LAT]);
    if (Math.hypot(...a) > 30) { const t = trip([a, b], []); return { ok: true, json: async () => ({ trip: t }) }; }
    asked.push(body);
    const r = answer(body, asked.length);
    return { ok: true, json: async () => (r.trip || r.error ? r : { trip: r }) };
  };
  try {
    const route = await routeWithValhalla(FROM, to, { displacement: "large", baseUrl: "http://fake", avoidHighways: true, avoidTolls: true, ...opts });
    return { route, asked, turned: (route.steps || []).some((s) => String(s.maneuver).startsWith("uturn")) };
  } finally { globalThis.fetch = original; }
}
const sideOf = (b) => b.locations.at(-1).preferred_side;
const near = (p, x, y) => Math.hypot((p[0] - xy(x, y)[0]) * LNG, (p[1] - xy(x, y)[1]) * LAT);
const swap = (replacement) => (b) => (blocksOf(b).length ? replacement : TURNS());

test("折り返した先の道を塞いで引き直し、折り返さない経路を返す", async () => {
  const { route, asked, turned } = await draw(swap(CLEAN()));
  assert.ok(!turned, "Uターンのまま返した");
  const blocked = asked.map(blocksOf).find((b) => b.length);
  assert.strictEqual(blocked.length, 1);
  assert.ok(near(blocked[0], 0, 300) < 60 && near(blocked[0], 0, 300) > 5, "折り返した先を塞いでいない");
  assert.deepStrictEqual([route.uTurnFree.before, route.uTurnFree.after, route.uTurnFree.tries], [1, 0, 1]);
});

test("折り返しが無ければ、引き直さない。`avoidUTurns: false` でも引き直さない（ナビの引き直しは別に避ける）", async () => {
  const clean = await draw(() => CLEAN());
  assert.ok(clean.asked.every((b) => !blocksOf(b).length) && !clean.route.uTurnFree);
  const off = await draw(swap(CLEAN()), { avoidUTurns: false });
  assert.ok(off.turned && off.asked.every((b) => !blocksOf(b).length));
});

test("塞ぐと引けないなら、元の経路を返す（経路を失わない）", async () => {
  const { route, turned } = await draw(swap(NONE));
  assert.ok(!route.error && turned, JSON.stringify(route.error));
});

test("条件が悪くなる経路は採らない（5分より遅い・有料・高速・船）", async () => {
  const seconds = TURNS().summary.time;
  assert.ok(!(await draw(swap(CLEAN({ seconds: seconds + 290 })))).turned, "5分以内なのに採らない");
  assert.ok((await draw(swap(CLEAN({ seconds: seconds + 310 })))).turned, "5分より遅い経路を採った");
  assert.ok((await draw(swap(CLEAN({ toll: true })))).turned, "有料の道に乗る経路を採った");
  assert.ok((await draw(swap(CLEAN({ highway: true })))).turned, "高速に乗る経路を採った");
  assert.ok((await draw(swap(CLEAN({ ferry: 3 })))).turned, "船に乗る経路を採った");
  // 有料・高速を使ってよいなら、それでは断らない
  assert.ok(!(await draw(swap(CLEAN({ toll: true, highway: true })), { avoidTolls: false, avoidHighways: false })).turned, "使ってよい道なのに断った");
});

test("二輪が通れない道に当たるようになる経路は採らない", async () => {
  // 右から回る道（x 500m・y 300〜-500m）に規制
  const line = lineOf([[500, 300], [500, -300]]);
  const restrictions = [{ id: "r", name: "通行止め", kind: "noMotorcycle", points: line }];
  assert.ok(require("../lib/restrictionAvoid").applicable(restrictions, { displacement: "large" }).length, "材料が悪い: 当てはまらない規制");
  // 塞いでも同じ道しか返らないので、規制の側からは避けられない
  const { route, turned } = await draw(swap(CLEAN()), { restrictions });
  assert.ok(turned && !(route.restrictionHits || []).length, "通れない道に当たる経路を採った");
  assert.ok(!(await draw(swap(CLEAN()), { restrictions: [] })).turned, "材料が悪い: 規制が無くても採らない");
});

/** 2か所で折り返す（1か所目は北、2か所目は東） */
const TWICE = (o) => trip([[0, 0], [0, 300], [0, -500], [900, -500], [500, -500]], ["uturn", "left", "uturn"], o);
const atFirst = (b) => blocksOf(b).some((p) => near(p, 0, 300) < 60), atSecond = (b) => blocksOf(b).some((p) => near(p, 900, -500) < 60);

test("まとめて塞ぐと引けないなら、1か所ずつ試す（1か所のせいで、ほかの折り返しまで残さない）", async () => {
  // 2か所目を塞ぐと必ず引けない
  const { route } = await draw((b) => (atSecond(b) ? NONE : atFirst(b)
    ? trip([[0, 0], [0, 300], [900, 300], [900, -500], [950, -500], [500, -500]], ["right", "right", "left", "uturn"]) : TWICE()));
  assert.deepStrictEqual([route.uTurnFree.before, route.uTurnFree.after], [2, 1]);
  assert.ok(route.uTurnFree.tries <= U.PLANNED_ROUNDS);
});

test("塞いだ先でまた折り返すなら、前に塞いだ所も塞いだまま続ける。回数には上限がある", async () => {
  const again = trip([[0, 0], [0, 600], [0, -500], [500, -500]], ["uturn", "left"]);
  const { asked, turned } = await draw((b) => [TURNS(), again, CLEAN()][Math.min(2, blocksOf(b).length)]);
  assert.ok(!turned, "2回目で避けられるのに続けていない");
  assert.strictEqual(Math.max(...asked.map((b) => blocksOf(b).length)), 2, "前に塞いだ所を開けた");
  // いつまでも折り返す（毎回100m 先で）
  const endless = await draw((b) => trip([[0, 0], [0, 300 + 100 * blocksOf(b).length], [0, -500], [500, -500]], ["uturn", "left"]));
  assert.ok(endless.turned);
  assert.strictEqual(endless.route.uTurnFree.tries, U.PLANNED_ROUNDS);
});

test("時間が無くなったら、次の引き直しを始めない", async () => {
  const real = Date.now;
  let extra = 0;
  Date.now = () => real() + extra;
  try {
    const { route } = await draw((b) => { if (blocksOf(b).length) extra += U.PLANNED_BUDGET_MS + 1;
      return trip([[0, 0], [0, 300 + 100 * blocksOf(b).length], [0, -500], [500, -500]], ["uturn", "left"]); });
    assert.strictEqual(route.uTurnFree.tries, 1);
  } finally { Date.now = real; }
});

test("Uターンの指示が増える経路は採らない（折り返しの数は減っていても）", async () => {
  const median = (x, end) => [[x, end], [x + 12, end]];
  // 元: 右・右で2回折り返す（Uターンの指示は無い）。塞ぐと1回に減るが、Uターンの指示が付く
  const two = trip([[0, 0], ...median(0, 300), [12, -500], [600, -500], [600, -512], [100, -512]], ["right", "right", "left", "right", "right"]);
  const one = trip([[0, 0], [0, 300], [0, -500], [500, -500]], ["uturn", "left"]);
  const { route, turned } = await draw((b) => (blocksOf(b).length ? one : two));
  assert.strictEqual(route.uTurnFree.before, 2, "材料が悪い: 元の折り返しが2つではない");
  assert.ok(!turned, "Uターンの指示を増やした");
});

test("折り返しが減らないなら、速くても元の経路のまま", async () => {
  const other = trip([[0, 0], [0, 200], [0, -500], [500, -500]], ["uturn", "left"], { seconds: 10 });
  const { route } = await draw((b) => (blocksOf(b).length ? other : TURNS()));
  assert.strictEqual(route.points.length, decode6(TURNS().legs[0].shape).length);
});

test("塞げないと分かった所は、もう試さない", async () => {
  // 1か所目（北）は塞ぐと引けない。2か所目は避けられる
  const { route } = await draw((b) => (atFirst(b) ? NONE : atSecond(b)
    ? trip([[0, 0], [0, 300], [0, -500], [500, -500]], ["uturn", "left"]) : TWICE()));
  assert.deepStrictEqual([route.uTurnFree.before, route.uTurnFree.after, route.uTurnFree.tries], [2, 1, 3]);
});

/** 折り返した（または回った）あと、東で1辺300m の輪を1周して着く */
const LOOPED = (head, turns) => trip([...head, [500, -500], [800, -500], [800, -800], [500, -800], [500, -510], [450, -510]],
  [...turns, "left", "right", "right", "right", "left"]);
test("無駄な輪が増える経路は採らない。変わらないなら採り、輪の場所は新しい線の番号で返す", async () => {
  const to = xy(450, -510), head = [[0, 0], [0, 300], [0, -500]], around = [[0, 0], [0, 300], [300, 300], [300, -500]];
  const loop = LOOPED(around, ["right", "right"]);
  const plain = trip([...head, [450, -500], [450, -510]], ["uturn", "left", "right"]);
  // 輪を塞ぐ四角を置いたら引けないことにして、輪を残す
  const reply = (first) => (b) => ((b.exclude_polygons || []).length ? NONE : blocksOf(b).length ? loop : first);
  const worse = await draw(reply(plain), {}, to);
  assert.ok(worse.turned && worse.route.uTurnFree.tries === 1, "無駄な輪が増える経路を採った");
  // ⚠️ 折り返しの往復も輪に数えるので、数だけ見ると「1つのまま」に見える（元 210m → 1.1km）
  assert.strictEqual(worse.route.wastefulLoopSpans.length, 1, "材料が悪い");
  const same = await draw(reply(LOOPED(head, ["uturn"])), {}, to);
  assert.ok(!same.turned, "輪の数が変わらないのに採らない");
  const [span] = same.route.wastefulLoopSpans, points = same.route.points;
  assert.ok(span, "材料が悪い: 無駄な輪が無い");
  assert.ok(Math.hypot((points[span.begin][0] - points[span.end][0]) * LNG, (points[span.begin][1] - points[span.end][1]) * LAT) < 60,
    "輪の場所が前の線の番号のまま");
});

test("通れない道の申告も、新しい線で数え直す", async () => {
  const line = lineOf([[500, 300], [500, -300]]);
  const restrictions = [{ id: "r", name: "通行止め", kind: "noMotorcycle", points: line }];
  // どちらの経路も、規制の道を通らないと着けない（走る長さは違う）
  const before = trip([[0, 0], [0, 300], [0, -40], [500, -40], [500, -500]], ["uturn", "left", "right"]);
  const { route, turned } = await draw((b) => ((b.exclude_polygons || []).length ? NONE : blocksOf(b).length ? CLEAN() : before), { restrictions });
  assert.ok(!turned);
  const measured = (t) => require("../lib/restrictionAvoid").hitsOnRoute(decode6(t.legs[0].shape), restrictions)[0].ratio;
  assert.notStrictEqual(measured(before), measured(CLEAN()), "材料が悪い: どちらの線でも同じ重なり");
  assert.strictEqual(route.restrictionHits[0].ratio, measured(CLEAN()), "前の線で測ったまま");
});

test("ETC の車載器が無い人を、スマートICに通す経路は採らない", async () => {
  const gate = { name: "にせスマートIC", lon: xy(500, 0)[0], lat: xy(500, 0)[1] };
  const cells = { get: () => [gate], size: 1 };
  assert.ok((await draw(swap(CLEAN()), { avoidEtcOnly: true, smartIcGates: { cells, gates: [gate] } })).turned, "スマートICを通る経路を採った");
  assert.ok(!(await draw(swap(CLEAN()), { avoidEtcOnly: false, smartIcGates: { cells, gates: [gate] } })).turned);
});

test("125cc を、片側2車線以上の国道へ追いやる経路は採らない（500m までは許す）", async () => {
  // 東の道（x 500m）が大きな国道。南北に走った長さだけ数える
  const trace = (bigFrom) => (points) => {
    const edges = points.slice(1).map((p, i) => {
      const [x, y] = [(p[0] - 139) * LNG, (p[1] - 35) * LAT], big = Math.abs(x - 500) < 1 && y < bigFrom;
      return { begin_shape_index: i, end_shape_index: i + 1, road_class: big ? "trunk" : "secondary", lane_count: big ? 2 : 1, length: near(points[i], x, y) / 1000 };
    });
    return { edges };
  };
  const opts = { displacement: "small125" };
  assert.ok((await draw(swap(CLEAN()), { ...opts, trace: trace(400) })).turned, "大きな国道を 800m 走る経路を採った");
  assert.ok(!(await draw(swap(CLEAN()), { ...opts, trace: trace(-200) })).turned, "300m なのに断った");
  assert.ok(!(await draw(swap(CLEAN()), { trace: trace(400) })).turned, "126cc 以上なのに断った");
});

test("ほかの案の折り返しも避ける。本命が折り返していなくても", async () => {
  const other = { trip: TURNS() };
  const good = { trip: trip([[0, 0], [250, 0], [250, -500], [500, -500]], ["right", "left"]) };
  const { route, asked } = await draw((b) => ({ trip: CLEAN(), alternates: [blocksOf(b).length ? good : other] }), { alternates: 1 });
  assert.ok(asked.some((b) => blocksOf(b).length), "ほかの案の折り返しを塞いでいない");
  assert.ok((route.alternates || []).length === 1 && !route.alternates[0].steps.some((s) => String(s.maneuver).startsWith("uturn")), "折り返す案を並べた");
});

const WEST = () => trip([[0, 0], [-300, 0], [-300, -500], [500, -500]], ["left", "left"]);
const EAST = () => trip([[0, 0], [250, 0], [250, -500], [500, -500]], ["right", "left"]);
const linesOf = (route) => (route.alternates || []).map((a) => a.points.length);
const pointCount = (t) => decode6(t.legs[0].shape).length;
test("塞いで引き直した答えに代替が無ければ、塞ぐ前の代替で補う", async () => {
  const reply = (alternates, after = []) => (b) => (blocksOf(b).length ? { trip: CLEAN(), alternates: after.map((t) => ({ trip: t })) }
    : { trip: TURNS(), alternates: alternates.map((t) => ({ trip: t })) });
  const both = await draw(reply([WEST(), EAST()]), { alternates: 2 });
  assert.ok(!both.turned);
  assert.deepStrictEqual(linesOf(both.route), [pointCount(WEST()), pointCount(EAST())], "代替が減った");
  // 頼んだ本数より増やさない。新しい答えの代替を先にする
  const one = await draw(reply([EAST(), WEST()], [WEST()]), { alternates: 1 });
  assert.deepStrictEqual(linesOf(one.route), [pointCount(WEST())]);
  // 本命・ほかの代替と同じ線、折り返す線は足さない
  const other = trip([[0, 0], [0, 200], [0, -500], [500, -500]], ["uturn", "left"]);
  const none = await draw(reply([CLEAN(), other], []), { alternates: 2 });
  assert.deepStrictEqual(linesOf(none.route), [], "本命と同じ線か、折り返す線を並べた");
  const dup = await draw(reply([WEST(), EAST()], [WEST()]), { alternates: 2 });
  assert.deepStrictEqual(linesOf(dup.route), [pointCount(WEST()), pointCount(EAST())], "同じ線を2つ並べた");
});

test("着く側のために塞いだときも、代替を減らさない", async () => {
  const back = trip([[0, 0], [0, 300], [500, 300], [500, -700], [500, -500]], ["right", "right", "uturn"]);
  const loop = trip([[0, 0], [0, 300], [520, 300], [520, -500], [500, -500]], ["right", "right", "right"]);
  const { route } = await draw((b) => (sideOf(b) !== "same" ? { trip: CLEAN(), alternates: [{ trip: WEST() }] }
    : blocksOf(b).length ? loop : { trip: back, alternates: [{ trip: EAST() }] }), { arriveOnNearSide: true, alternates: 2 });
  assert.strictEqual(route.points.length, pointCount(loop), "材料が悪い: 着く側へ回る経路ではない");
  assert.deepStrictEqual(linesOf(route), [pointCount(EAST()), pointCount(WEST())]);
  // 側をそろえる前と後で同じ線なら、1つだけ
  const same = await draw((b) => (sideOf(b) !== "same" ? { trip: CLEAN(), alternates: [{ trip: EAST() }] }
    : blocksOf(b).length ? loop : { trip: back, alternates: [{ trip: EAST() }] }), { arriveOnNearSide: true, alternates: 2 });
  assert.deepStrictEqual(linesOf(same.route), [pointCount(EAST())]);
});

test("避けるための引き直しで通信が途切れても、経路を失わない", async () => {
  const broken = await draw((b) => { if (blocksOf(b).length) throw new Error("途切れた"); return TURNS(); });
  assert.ok(!broken.route.error && broken.turned, broken.route.error);
  const back = trip([[0, 0], [0, 300], [500, 300], [500, -700], [500, -500]], ["right", "right", "uturn"]);
  const side = await draw((b) => { if (blocksOf(b).length) throw new Error("途切れた"); return sideOf(b) === "same" ? back : CLEAN(); }, { arriveOnNearSide: true });
  assert.ok(!side.route.error && !side.turned && side.route.sideGaveUp, side.route.error);
});

// ── 着く側 ──

test("着く側をそろえるために折り返すなら、塞いで回れる道を探す。回れなければ側は諦める", async () => {
  const plain = CLEAN(), loop = trip([[0, 0], [0, 300], [520, 300], [520, -500], [500, -500]], ["right", "right", "right"]);
  const back = trip([[0, 0], [0, 300], [500, 300], [500, -700], [500, -500]], ["right", "right", "uturn"]);
  const reply = (around) => (b) => (sideOf(b) !== "same" ? plain : blocksOf(b).length ? around : back);
  const found = await draw(reply(loop), { arriveOnNearSide: true });
  assert.ok(!found.turned && !found.route.sideGaveUp, "回れる道があるのに使わない");
  assert.strictEqual(Math.round(found.route.points.length), decode6(loop.legs[0].shape).length);
  for (const none of [NONE, back]) {
    const gave = await draw(reply(none), { arriveOnNearSide: true });
    assert.ok(!gave.turned, "着く側のために折り返した");
    assert.ok(gave.route.sideGaveUp, "側を諦めたことを申告していない");
    // ⚠️ 諦めたら、そのために塞いだ所も残さない
    assert.strictEqual(gave.route.points.length, decode6(plain.legs[0].shape).length);
  }
});

test("もともと折り返す経路なら、着く側をそろえても折り返しが増えない限り断らない", async () => {
  const sided = trip([[0, 0], [0, 300], [0, -520], [500, -520], [500, -500]], ["uturn", "left", "left"]);
  const { route, asked } = await draw((b) => (blocksOf(b).length ? NONE : sideOf(b) === "same" ? sided : TURNS()), { arriveOnNearSide: true });
  assert.strictEqual(asked.filter((b) => sideOf(b) === "same" && !blocksOf(b).length).length, 1, "増えていないのに引き直した");
  assert.ok(!route.sideGaveUp, "着く側を諦めた");
});

test("着く側で増えた折り返しだけを塞ぐ。その点は、あとの折り返しを避けるときも塞いだまま", async () => {
  const sided = trip([[0, 0], [0, 300], [0, -500], [500, -500], [500, -800], [500, -500]], ["uturn", "left", "right", "uturn"]);
  const loop = trip([[0, 0], [0, 300], [0, -520], [500, -520], [500, -500]], ["uturn", "left", "left"]);
  const atSide = (b) => blocksOf(b).some((p) => near(p, 500, -800) < 60);
  const { route, asked } = await draw((b) => (sideOf(b) !== "same" ? TURNS() : atFirst(b) ? NONE : atSide(b) ? loop : sided), { arriveOnNearSide: true });
  assert.ok(!route.sideGaveUp, "もとからある折り返しまで塞いで、側を諦めた");
  assert.strictEqual(route.points.length, decode6(loop.legs[0].shape).length);
  assert.ok(asked.some((b) => atFirst(b) && atSide(b)), "着く側のために塞いだ所を開けた");
});

test("ナビの引き直し（向きつき）では、ふつうの避け方を重ねない", async () => {
  const seen = [];
  const fn = async (from, to, opts) => { seen.push(opts.avoidUTurns); return { points: lineOf([[0, 0], [0, 900]]), steps: [], durationSeconds: 90 }; };
  await U.drawForReroute(FROM, TO, { heading: 0 }, fn);
  await U.drawForReroute(FROM, TO, { heading: 0 }, fn, { rejoin: [{ to: TO, seconds: 0 }] });
  assert.ok(seen.length >= 2 && seen.every((v) => v === false), JSON.stringify(seen));
  seen.length = 0;
  await U.drawForReroute(FROM, TO, {}, fn);
  assert.deepStrictEqual(seen, [undefined], "ふつうのルート作りで避けていない");
});
