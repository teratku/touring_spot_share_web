"use strict";
const test = require("node:test");
const assert = require("node:assert");
const F = require("../lib/freeExpressway");

/**
 * 無料の自動車専用道を通る案の検査（Valhalla 不要）。
 * 利用者の報告（2026-12-29）「ルート生成で静岡方面が出ないのはなぜか？」→「はい、その案で直す」。
 * 本物の地図での検査は `service/test/buildRoute.test.js`。
 */

// 信号のデータに当たらない海の上で作る。緯度30度の線の上で、点は約96.5m おき
const LAT = 30, STEP = 0.001, METERS = 111320 * Math.cos((LAT * Math.PI) / 180) * STEP;
/**
 * 作り物の経路。`parts` は [種類, 点の数, 北へのずれ（度）]
 */
function made(parts, { hours, toll = 0, ferry = 0, uturns = 0, alternates = [] } = {}) {
  const points = [[150, LAT]], kindSpans = [], steps = [];
  for (const [kind, n, dy = 0] of parts) {
    const begin = points.length - 1;
    for (let i = 0; i < n; i++) points.push([150 + points.length * STEP, LAT + dy]);
    const span = { begin, end: points.length - 1, kind, meters: Math.round(n * METERS) };
    kindSpans.push(span);
    steps.push({ beginIndex: begin, endIndex: span.end, roadKind: kind, distanceMeters: span.meters, maneuver: "straight" });
  }
  for (let i = 0; i < uturns; i++) steps.push({ beginIndex: 0, endIndex: 0, maneuver: "uturn-right" });
  const sum = (k) => kindSpans.filter((s) => s.kind === k).reduce((a, s) => a + s.meters, 0);
  return {
    points, kindSpans, steps, alternates, tollUnavoidableMeters: toll, ferryMeters: ferry,
    kindMeters: { expressway: sum("expressway"), toll: 0, surface: sum("surface") },
    lengthMeters: Math.round((points.length - 1) * METERS), durationSeconds: hours * 3600,
  };
}
const FROM = [150, LAT], TO = [150.6, LAT];
const OPTS = { displacement: "large", avoidTolls: true, avoidHighways: true, vias: [], stopAt: [], throughStopAt: [] };
const MAIN = made([["surface", 600]], { hours: 10 });
const names = async () => ["藤枝バイパス"];
/** いつも同じ経路を返す引き方。頼んだ条件を控える */
const always = (route, asked = []) => async (from, to, o) => { asked.push(o); return route; };

test("出せる条件: 高速を避けていて、自動車専用道を走れる排気量のときだけ", () => {
  assert.ok(F.applies(OPTS));
  assert.ok(F.applies({ ...OPTS, displacement: "medium250" }));
  // ⚠️ 125cc 以下は自動車専用道を走れない（法令）
  for (const displacement of ["small125", "moped50", undefined, "知らない"]) {
    assert.ok(!F.applies({ ...OPTS, displacement }), `${displacement} に出している`);
  }
  assert.ok(!F.applies({ ...OPTS, avoidHighways: false }), "高速を使う設定なのに出している");
  assert.ok(!F.applies(OPTS, { mixedLegs: true }), "区間ごとに条件が違うのに出している");
  assert.ok(!F.applies({ ...OPTS, heading: 90 }), "ナビの引き直しで探している");
  assert.ok(!F.applies({ ...OPTS, avoidPoints: [[150, 30]] }), "通らない点があるのに探している");
});

test("大きく早いとみなす目安: 15分以上、かつ本命の5%以上", () => {
  const H = 3600;
  assert.ok(F.savesEnough(2 * H - 900, 2 * H));
  assert.ok(!F.savesEnough(2 * H - 899, 2 * H), "15分に足りないのに出している");
  assert.ok(!F.savesEnough(10 * H - 1700, 10 * H), "10時間で28分（5%に足りない）なのに出している");
  assert.ok(F.savesEnough(10 * H - 1800, 10 * H));
});

test("探すとき: 有料は塞ぎ、高速は許し、いつもの速さと時速60km までの2通りで引く", async () => {
  const asked = [];
  const alt = made([["surface", 600]], { hours: 9 });
  const found = await F.search(FROM, TO, OPTS, always(made([["surface", 600]], { hours: 8, alternates: [alt] }), asked));
  assert.deepStrictEqual(asked.map((o) => o.tuning.topSpeed), [undefined, 60]);
  for (const o of asked) {
    assert.strictEqual(o.avoidTolls, true);
    assert.strictEqual(o.excludeTolls, true, "有料を塞いでいない（重みだけだと有料を通る）");
    assert.strictEqual(o.avoidHighways, false);
    assert.strictEqual(o.tuning.variants.normal.use_highways, 1);
    assert.strictEqual(o.alternates, 2);
  }
  assert.deepStrictEqual(found.map((l) => l.length), [2, 2], "別の道を見ていない");
  // 片方が引けなくても、もう片方で探せる
  let n = 0;
  const half = await F.search(FROM, TO, OPTS, async () => { if (n++) throw new Error("だめ"); return alt; });
  assert.deepStrictEqual(half.map((l) => l.length), [1, 0]);
});

test("有料・船・Uターンが本命より増えるもの、自動車専用道を通らないものは選ばない", () => {
  const parts = [["surface", 200], ["expressway", 100], ["surface", 300]];
  assert.ok(F.isFreeExpresswayRoute(made(parts, { hours: 8 }), MAIN));
  assert.ok(!F.isFreeExpresswayRoute(made(parts, { hours: 8, toll: 2000 }), MAIN), "有料を通るのに「無料」にしている");
  assert.ok(!F.isFreeExpresswayRoute(made(parts, { hours: 8, ferry: 5000 }), MAIN));
  assert.ok(!F.isFreeExpresswayRoute(made(parts, { hours: 8, uturns: 1 }), MAIN));
  assert.ok(!F.isFreeExpresswayRoute(made([["surface", 600]], { hours: 8 }), MAIN));
  assert.ok(!F.isFreeExpresswayRoute(made([["surface", 300], ["expressway", 5], ["surface", 295]], { hours: 8 }), MAIN),
            "500m の立体交差だけの違いを案にしている");
  // 本命も避けられない有料（雁坂トンネルなど）は、同じだけ通ってよい
  const tolled = made([["surface", 600]], { hours: 10, toll: 6800 });
  assert.ok(F.isFreeExpresswayRoute(made(parts, { hours: 8, toll: 6800 }), tolled));
});

test("通るだけの点は、自動車専用道の入口の手前。短い切れ目はひと続き・短い立体交差には置かない", () => {
  const r = made([["surface", 100], ["expressway", 50], ["surface", 20], ["expressway", 40], ["surface", 200],
                  ["expressway", 5], ["surface", 50], ["expressway", 60], ["surface", 50]], { hours: 8 });
  const at = F.entryIndices(r);
  assert.strictEqual(at.length, 2, `点が ${at}`);
  // 入口は 100 と 465。約96.5m おきなので、300m 以上手前は4点前
  assert.deepStrictEqual(at, [96, 461]);
  // 出発してすぐ入る自動車専用道には置かない
  assert.deepStrictEqual(F.entryIndices(made([["surface", 2], ["expressway", 100], ["surface", 300]], { hours: 5 })), []);
});

test("元の経由地の順と、止まる所・向きの番号を保って点を挟む", () => {
  const r = made([["surface", 200], ["expressway", 100], ["surface", 300]], { hours: 8 });
  const vias = [r.points[100], r.points[400]];
  const { options, plan } = F.planOf(r, { ...OPTS, vias, stopAt: [1], throughStopAt: [0], viaHeadings: [90, undefined] });
  assert.deepStrictEqual(plan.stops.map((s) => [s.kind, s.via]), [["via", 0], ["entry", undefined], ["via", 1]]);
  assert.deepStrictEqual(options.vias, [vias[0], r.points[196], vias[1]]);
  assert.deepStrictEqual(options.stopAt, [2], "止まる所がずれた");
  assert.deepStrictEqual(options.throughStopAt, [0]);
  assert.deepStrictEqual(options.viaHeadings, [90, undefined, undefined], "入口の向きが別の点に付いた");
  // ⚠️ アプリは stops より1つ多い条件を求める（`NavTollSaverPlan`）
  assert.strictEqual(plan.legConditions.length, plan.stops.length + 1);
  for (const c of plan.legConditions) assert.deepStrictEqual(c, { avoidTolls: true, avoidHighways: false });
  assert.strictEqual(options.tuning, undefined, "探すときの速さ・好みのまま引き直している（ナビの引き直しと違う道になる）");
});

test("点の数は、元の経由地と合わせて40まで", () => {
  const r = made([["surface", 600]], { hours: 8 });
  const vias = Array.from({ length: 38 }, (_, i) => r.points[10 + i]);
  const { plan } = F.planOf(r, { ...OPTS, vias }, [100, 200, 300, 400]);
  assert.strictEqual(plan.stops.length, 40);
  assert.strictEqual(plan.stops.filter((s) => s.kind === "via").length, 38);
});

test("引き直しで道がずれたら、ずれた所の真ん中に点を足してもう一度引く", async () => {
  const found = made([["surface", 200], ["expressway", 100], ["surface", 300]], { hours: 8 });
  // 1回目は、後ろの 100 点ぶんが北へ約2km ずれて遅い。2回目は見つけたとおり
  const strayed = made([["surface", 200], ["expressway", 100], ["surface", 100], ["surface", 100, 0.02], ["surface", 100]], { hours: 9 });
  const asked = [];
  const draw = async (f, t, o) => { asked.push(o); return asked.length === 1 ? strayed : found; };
  const p = await F.pick(FROM, TO, OPTS, MAIN, [[found]], draw, { roadNames: names });
  assert.strictEqual(asked.length, 2);
  assert.strictEqual(asked[1].vias.length, asked[0].vias.length + 1);
  const anchor = asked[1].vias[1];
  assert.ok(Math.abs(anchor[0] - 150.45) < 0.003, `ずれた所の真ん中でない（${anchor}）`);
  assert.strictEqual(p.route, found);
  assert.strictEqual(p.savedSeconds, 2 * 3600);
  assert.strictEqual(p.plan.stops.length, 2, "足した点をアプリに渡していない（保存・引き直しで崩れる）");
  assert.deepStrictEqual(p.roads, ["藤枝バイパス"]);
  assert.strictEqual(p.expresswayMeters, found.kindMeters.expressway);
});

test("早さは引き直した経路で決める。見つけた時点の時間では決めない", async () => {
  const parts = [["surface", 200], ["expressway", 100], ["surface", 300]];
  // 時速60km までで引いたので長めに出ている（10分しか早くない）が、引き直すと2時間早い
  const slow = made(parts, { hours: 10 - 1 / 6 });
  const p = await F.pick(FROM, TO, OPTS, MAIN, [[], [slow]], always(made(parts, { hours: 8 })), { roadNames: names });
  assert.strictEqual(p.savedSeconds, 2 * 3600);
  // 見つけたときは早くても、引き直して早くなければ出さない
  const fast = made(parts, { hours: 5 });
  assert.strictEqual(await F.pick(FROM, TO, OPTS, MAIN, [[fast]], always(made(parts, { hours: 9.9 })), { roadNames: names }), null);
  // 引き直したら自動車専用道を通らなかった・有料を通った・引けなかった
  for (const bad of [made([["surface", 600]], { hours: 5 }), made(parts, { hours: 5, toll: 3000 }), { error: "だめ" }]) {
    assert.strictEqual(await F.pick(FROM, TO, OPTS, MAIN, [[fast]], always(bad), { roadNames: names }), null);
  }
});

test("短い経路・見つからないときは引き直さない", async () => {
  const asked = [];
  const short = made([["surface", 150]], { hours: 2 });
  const parts = [["surface", 20], ["expressway", 100], ["surface", 30]];
  assert.strictEqual(await F.pick(FROM, TO, OPTS, short, [[made(parts, { hours: 1 })]], always(short, asked)), null);
  assert.strictEqual(await F.pick(FROM, TO, OPTS, MAIN, [[], []], always(MAIN, asked)), null);
  assert.strictEqual(asked.length, 0);
});

test("道の名前: 番号と英語は使わない", () => {
  assert.ok(F.isRoadName("藤枝バイパス"));
  assert.ok(F.isRoadName("山陰自動車道"));
  for (const n of ["1", "Fujieda Bypass", "国道1号", "", undefined]) assert.ok(!F.isRoadName(n), n);
});
