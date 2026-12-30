"use strict";
const test = require("node:test");
const assert = require("node:assert");
const U = require("../lib/uTurnFree");
const { rejoinSearch } = require("../lib/rerouteSim");

/**
 * ナビの引き直しで、Uターンさせない道を選ぶ（`lib/uTurnFree.js`）。
 *
 * ⚠️ 利用者の要望（2026-12-28）:「リルートですが、google map を見習いたい。信号や交差点でUターンを指示がよくあって、
 *    それはユーザーにとってだいぶ負担が大きい。そこで、Uターンはせずに、部分的にルートを作り替えて繋げたい」
 */

const LAT = 111_320, LNG = LAT * Math.cos((35 * Math.PI) / 180);
/** 出発点から東へ x m・北へ y m の点 */
const xy = (x, y) => [139 + x / LNG, 35 + y / LAT];

/** 角の並び（m）から経路を作る。線は10m ごと。指示は角ごと（`maneuvers[i]` は i 番目の角） */
function route(corners, { maneuvers = [], seconds, kind = "surface" } = {}) {
  const points = [xy(...corners[0])], steps = [];
  let total = 0;
  for (let i = 1; i < corners.length; i++) {
    const [a, b] = [corners[i - 1], corners[i]];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.round(d / 10));
    const begin = points.length - 1;
    for (let k = 1; k <= n; k++) points.push(xy(a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n));
    steps.push({ maneuver: i === 1 ? "straight" : maneuvers[i - 2] || "turnLeft", distanceMeters: Math.round(d),
                 durationSeconds: Math.round(d / 10), beginIndex: begin, endIndex: points.length - 1, roadKind: kind });
    total += d;
  }
  steps.push({ maneuver: "none", isLegEnd: true, distanceMeters: 0, durationSeconds: 0, beginIndex: points.length - 1, endIndex: points.length - 1 });
  return { points, steps, lengthMeters: Math.round(total), durationSeconds: seconds ?? Math.round(total / 10) };
}
const STRAIGHT = () => route([[0, 0], [0, 1000]], { seconds: 100 });
/** 北へ300m 行って折り返し、出発点を過ぎて南へ */
const UTURN = (o = {}) => route([[0, 0], [0, 300], [0, -1000]], { maneuvers: ["uturnRight"], seconds: 160, ...o });
/** 中央分離帯のある交差点で、右・右と回って反対の線へ */
const MEDIAN = () => route([[0, 0], [0, 300], [12, 300], [12, -1000]], { maneuvers: ["turnRight", "turnRight"], seconds: 160 });
/** 出発してすぐ真後ろへ */
const BACKWARD = (o = {}) => route([[0, 0], [0, -1000]], { seconds: 100, ...o });
/** 街区を左へ回る */
const BLOCK = (seconds = 220) => route([[0, 0], [0, 400], [-300, 400], [-300, -1000]], { seconds });

// MARK: 折り返しを見つける

test("交差点の折り返しを見つけ、折り返した先の道を塞ぐ点にする", () => {
  for (const [name, r] of [["Uターンの指示", UTURN()], ["右・右で反対の線へ", MEDIAN()]]) {
    const spots = U.uTurnSpots(r, [xy(0, -1000)]);
    assert.strictEqual(spots.length, 1, `${name}: ${JSON.stringify(spots)}`);
    assert.ok(Math.abs(spots[0].meters - 300) < 30, `${name}: 場所が違う ${spots[0].meters}`);
    // ⚠️ 塞ぐのは折り返した先。手前の道を塞ぐと、出発の道そのものが使えなくなる
    const y = (spots[0].block[1] - 35) * LAT;
    assert.ok(y > 100 && y < 300, `${name}: 塞ぐ点が折り返した先でない ${y}`);
  }
});

test("ふつうの角・ヘアピンの山道・立ち寄り先のそばは折り返しに数えない", () => {
  assert.deepStrictEqual(U.uTurnSpots(BLOCK(), []), [], "街区を回る道を数えた");
  assert.deepStrictEqual(U.uTurnSpots(STRAIGHT(), []), []);
  // 指示の無い所で向きが変わる（ヘアピンの山道）。⚠️ 塞ぐと山道が使えなくなる
  const hairpin = route([[0, 0], [0, 300], [12, 300], [12, -1000]]);
  hairpin.steps = [{ ...hairpin.steps[0], endIndex: hairpin.points.length - 1 }, hairpin.steps[3]];
  assert.deepStrictEqual(U.uTurnSpots(hairpin, []), [], "ヘアピンを数えた");
  // 行き止まりの立ち寄り先から戻るのは、折り返すしかない
  assert.deepStrictEqual(U.uTurnSpots(UTURN(), [xy(0, 300)]), [], "立ち寄り先で折り返すのを数えた");
  // 遠い所の折り返しは見ない（引き直した直後だけ）
  assert.deepStrictEqual(U.uTurnSpots(route([[0, 0], [0, 10_500], [0, 9_000]], { maneuvers: ["uturnRight"] }), []), []);
});

// MARK: 真後ろへの出発

test("出発してすぐの折り返しも、走っている向きを渡せば見つける", async () => {
  // ⚠️ 折り返しは前後の道の向きを比べて見つける。出発点の手前に道が無いと、頭の60m ほどが見えない。
  //    引き直しは角の手前から引くことが多く、ちょうどそこで折り返していた（走行シミュレーター 2026-12-28）
  // ⚠️ 東向きで試す。北向きだと、比べる道が無いときの向き（0度）とたまたま合って見つかる
  const soon = (at) => route([[0, 0], [at, 0], [at, -12], [-1000, -12]], { maneuvers: ["turnRight", "turnRight"], seconds: 160 });
  for (const at of [10, 20, 40]) {
    if (at === 10) assert.deepStrictEqual(U.uTurnSpots(soon(at), []), [], "向きが無いのに見つけた（この検査の意味が無い）");
    const spots = U.uTurnSpots(soon(at), [], undefined, 90);
    assert.strictEqual(spots.length, 1, `${at}m 先で折り返すのを見落とした`);
    assert.ok(Math.abs(spots[0].meters - at) < 30, `${at}m: 場所が違う ${spots[0].meters}`);
    // 塞ぐのは折り返した先の道（12m 南の線の上）
    const [x, y] = [(spots[0].block[0] - 139) * LNG, (spots[0].block[1] - 35) * LAT];
    assert.ok(Math.abs(y + 12) < 2 && x < at, `${at}m: 塞ぐ点が折り返した先でない ${x},${y}`);
  }
  // 遠くの折り返しは、向きを渡しても同じ所
  assert.deepStrictEqual(U.uTurnSpots(MEDIAN(), [], undefined, 0).map((u) => Math.round(u.meters / 20)),
                         U.uTurnSpots(MEDIAN(), []).map((u) => Math.round(u.meters / 20)));
  // ふつうに右へ曲がる・横の道から出る・街区を回るのは数えない
  for (const r of [route([[0, 0], [0, 20], [500, 20]], { maneuvers: ["turnRight"] }), route([[0, 0], [20, 0], [20, 800]], { maneuvers: ["turnLeft"] }),
                   route([[0, 0], [0, 20], [90, 20], [90, -900]], { maneuvers: ["turnRight", "turnRight"] })]) {
    assert.deepStrictEqual(U.uTurnSpots(r, [], undefined, 0), [], "ふつうの角を数えた");
  }
  // 真後ろへ出る経路は `startsBackward` で数えるので、ここでは二重に数えない（出てすぐ曲がっても）
  assert.deepStrictEqual(U.uTurnSpots(route([[0, 0], [0, -40], [5, -40], [5, -1000]], { maneuvers: ["turnLeft", "turnRight"] }), [], undefined, 0), []);
  // 手前に足した道のぶん、場所や見る範囲がずれない
  assert.ok(Math.abs(U.uTurnSpots(UTURN(), [], undefined, 0)[0].meters - 300) < 2, "折り返す所がずれた");
  assert.deepStrictEqual([310, 290].map((within) => U.uTurnSpots(UTURN(), [], within, 0).length), [1, 0], "見る範囲がずれた");
  // 引き直しで本当に使っている（渡し忘れない）。塞いだあとの経路も同じように見る
  const calls = [], around = route([[0, 0], [400, 0], [400, 300], [-1000, 300]]);
  const got = await U.withoutUTurns(async (blocks) => { calls.push(blocks.length); return calls.length < 3 ? soon(10) : around; }, { heading: 90 });
  assert.deepStrictEqual([calls, got.route === around], [[0, 1, 2], true], "出発してすぐ折り返す道を選んだ");
});

test("上下線がすぐ1本に戻る所では、来た道の上を塞がない", () => {
  // ⚠️ 塞ぐと前へも進めなくなり、真後ろへ出る経路が返る（東京タワー通り 2026-12-28。塞ぐ点を戻すと、折り返さない道が見つかった）
  const spotsOf = (corners) => U.uTurnSpots(route(corners, { maneuvers: ["uturnRight"] }), []);
  // 北へ300m → 3m 横へ渡り、12m 戻ると元の線に戻る
  const [merged] = spotsOf([[0, 0], [0, 300], [3, 300], [3, 292], [0, 286], [0, -1000]]);
  const [x, y] = [(merged.block[0] - 139) * LNG, (merged.block[1] - 35) * LAT];
  assert.ok(x >= 1.4 && y > 285 && y <= 300.5, `来た道の上を塞いだ ${x.toFixed(1)},${y.toFixed(1)}`);
  // 離れたままの上下線では、折り返しきった少し先を塞ぐ（今までどおり）
  const [apart] = spotsOf([[0, 0], [0, 300], [12, 300], [12, -1000]]);
  assert.ok(Math.abs((apart.block[0] - 139) * LNG - 12) < 0.5 && (apart.block[1] - 35) * LAT < 295, "離れた上下線の塞ぐ点が変わった");
  // 同じ線を戻るだけ（行き止まり）なら、塞ぐ所は無い。点は返す（回数を数えるのに要る）
  const [same] = spotsOf([[0, 0], [0, 300], [0, -1000]]);
  assert.ok(Number.isFinite(same.block[0]) && Number.isFinite(same.block[1]));
});

test("真後ろへ出発する経路は、向きの合う道から出発し直す", async () => {
  // ⚠️ 上下線が別の線の国道で、反対側の線に吸い付くと向き（heading）が無視される（186場面中48）
  assert.ok(U.startsBackward(BACKWARD(), 0));
  assert.ok(!U.startsBackward(STRAIGHT(), 0));
  assert.ok(!U.startsBackward(BACKWARD(), undefined), "向きが分からないのに真後ろとみなした");
  const run = async (answer, heading = 0) => {
    const asked = [];
    const got = await U.settleStart(async (blocks, radius) => { asked.push(radius); return answer(radius); }, heading);
    return { ...got, asked };
  };
  const wide = await run((r) => (r === 30 ? STRAIGHT() : BACKWARD()));
  assert.deepStrictEqual(wide.asked, [undefined, 15, 30], "狭い方から順に広げていない");
  assert.strictEqual(wide.startRadius, 30);
  assert.ok(!U.startsBackward(wide.route, 0));
  // ⚠️ はじめから広げない（横を並んで走る別の道に乗る）
  const fine = await run(() => STRAIGHT());
  assert.deepStrictEqual([fine.asked, fine.startRadius], [[undefined], undefined]);
  // 直らなければ最初の答えのまま
  const never = await run(() => BACKWARD());
  assert.deepStrictEqual([never.asked.length, never.startRadius], [3, undefined]);
  const broken = await run((r) => { if (r) throw new Error("落ちた"); return BACKWARD(); });
  assert.ok(broken.route.points, "選び直しが失敗して、最初の答えまで捨てた");
});

test("高速で真後ろへ出発するときは、高速の道だけから選び直す", async () => {
  const run = async (answer, more) => {
    const asked = [];
    const got = await U.settleStart(async (_b, start) => { asked.push(start); return answer(start); }, 0, more);
    return { ...got, asked };
  };
  const EXP = (radius) => ({ radius, expressway: true });
  // ⚠️ 実測（2026-12-31・新東名）: 位置が対向側へ15m ずれると反対向きに出て、次の IC で折り返していた
  const opposite = await run((s) => (s ? STRAIGHT() : BACKWARD({ kind: "expressway" })), { from: xy(0, 0) });
  assert.deepStrictEqual(opposite.asked, [undefined, EXP(30)], "下の道まで探している");
  assert.ok(!U.startsBackward(opposite.route, 0));
  // どうしても合う道が無ければ、最初の答えのまま
  const never = await run(() => BACKWARD({ kind: "expressway" }), { from: xy(0, 0) });
  assert.deepStrictEqual([never.asked, never.startRadius], [[undefined, EXP(30), EXP(60)], undefined]);
  // ⚠️ Valhalla は範囲の中に高速が無いと、遠くの高速まで探しに行く。そこから出発させない
  const far = await run((s) => (s ? STRAIGHT() : BACKWARD({ kind: "expressway" })), { from: xy(200, 0) });
  assert.strictEqual(far.startRadius, undefined, "200m 離れた高速から出発させた");
});

test("高速を走っていると分かっているときは、はじめから高速の道だけで選ぶ", async () => {
  const run = async (answer, from = xy(0, 0)) => {
    const asked = [];
    const got = await U.settleStart(async (_b, start) => { asked.push(start); return answer(start); }, 0, { from, fromExpressway: true });
    return { ...got, asked };
  };
  // ⚠️ 実測: 高速の本線で横に15m ずれると、670回中72回、並ぶ一般道から引いた
  const fine = await run(() => STRAIGHT());
  assert.deepStrictEqual(fine.asked, [{ radius: 30, expressway: true }], "並ぶ一般道も候補に入れた");
  // 近くに高速が無い・引けないときは、いつもの引き方に戻る
  assert.strictEqual((await run(() => STRAIGHT(), xy(200, 0))).startRadius, undefined);
  const broken = await run((s) => { if (s) throw new Error("落ちた"); return STRAIGHT(); });
  assert.deepStrictEqual([broken.asked.length, !!broken.route.points], [2, true]);
});

test("選んだ出発の仕方は、繋ぐ所を選ぶ引き方・塞ぐ引き方のどちらにも渡す", async () => {
  for (const rejoin of [[], [{ to: xy(0, 1000), heading: 0, restSeconds: 100 }]]) {
    const sent = [];
    const out = await U.drawForReroute(xy(0, 0), xy(0, 1000), { heading: 0, fromExpressway: true }, async (_f, _t, o) => { sent.push(o); return STRAIGHT(); }, { rejoin });
    assert.ok(out.route.points);
    assert.ok(sent.length && sent.every((o) => o.startRadius === 30 && o.startOnExpressway === true), JSON.stringify(sent.map((o) => [o.startRadius, o.startOnExpressway])));
  }
});

// MARK: 塞いで引き直す

const seconds = (r) => r.route.durationSeconds;

test("折り返した先を塞いで引き直し、Uターンしない道を選ぶ", async () => {
  const seen = [];
  const got = await U.withoutUTurns(async (blocks) => { seen.push(blocks.length); return blocks.length ? BLOCK() : UTURN(); }, { from: xy(0, 0) });
  assert.deepStrictEqual([got.uTurns, seconds(got), seen], [0, 220, [0, 1]]);
});

test("Uターンを避けるための余分は15分まで（5分を超えてもよい・限りなくではない）", async () => {
  // 利用者の判断（2026-12-28）「5分以上の余分にかかっても良い」
  const draw = (cost) => async (blocks) => (blocks.length ? BLOCK(cost) : UTURN());
  assert.strictEqual(seconds(await U.withoutUTurns(draw(160 + 899), {})), 1059, "15分までなのに折り返させた");
  assert.strictEqual(seconds(await U.withoutUTurns(draw(160 + 901), {})), 160, "15分を超える遠回りをさせた");
});

test("真後ろへ出発しないための余分は20分まで", async () => {
  // ⚠️ 40分まで許すと、33分・21km の遠回りを選んだ（甲府）
  const draw = (cost) => async (blocks) => (blocks.length ? route([[0, 0], [0, 1000]], { seconds: cost }) : BACKWARD());
  const back = BACKWARD().durationSeconds;
  const pick = async (extra) => seconds(await U.withoutUTurns(draw(back + extra), { from: xy(0, 0), heading: 0 }));
  assert.strictEqual(await pick(1_199), back + 1_199);
  assert.strictEqual(await pick(1_201), back, "20分を超える遠回りをさせた");
});

test("折り返す所を塞いで真後ろへ出発したら、後ろの道も塞いで続ける", async () => {
  const seen = [];
  const got = await U.withoutUTurns(async (blocks) => {
    seen.push(blocks.length);
    return blocks.length === 0 ? UTURN() : blocks.length === 1 ? BACKWARD() : BLOCK(700);
  }, { from: xy(0, 0), heading: 0 });
  assert.strictEqual(got.uTurns, 0, "真後ろへ出発する経路で止めて、前へ抜ける道を探していない");
  assert.strictEqual(seconds(got), 700);
  assert.deepStrictEqual(seen, [0, 1, 1 + U.behindBlocks(BACKWARD()).length]);
  // 塞ぐのは出発した先。着く所のそばは塞がない
  const behind = U.behindBlocks(BACKWARD()).map((p) => Math.round((p[1] - 35) * LAT));
  assert.ok(behind.length >= 1 && behind.every((y) => y < 0), `後ろの道を塞いでいない: ${behind}`);
  assert.deepStrictEqual(U.behindBlocks(route([[0, 0], [0, -200]])).length, 1);
});

test("塞いだせいで真後ろへ出発する道・別の道に載る道は選ばない", async () => {
  const back = await U.withoutUTurns(async (b) => (b.length ? BACKWARD() : UTURN()), { from: xy(0, 0), heading: 0 });
  assert.strictEqual(back.uTurns, 1, "向きを変えて出る道を、Uターン無しとして選んだ");
  // 出発の道まで塞いで、60m 横の道に載った
  const aside = await U.withoutUTurns(async (b) => (b.length ? route([[60, 0], [60, 1000]]) : UTURN()), { from: xy(0, 0) });
  assert.strictEqual(aside.uTurns, 1, "走り出せない経路を選んだ");
});

test("引けない・時間切れなら、それまでのいちばん良い経路を返す", async () => {
  assert.strictEqual((await U.withoutUTurns(async (b) => { if (b.length) throw new Error("x"); return UTURN(); }, {})).uTurns, 1);
  assert.strictEqual((await U.withoutUTurns(async (b) => (b.length ? { error: "No path" } : UTURN()), {})).uTurns, 1);
  assert.strictEqual((await U.withoutUTurns(async () => ({ error: "No path" }), {})).route.error, "No path");
  let calls = 0, clock = 0;
  await U.withoutUTurns(async () => { calls++; clock += U.BUDGET_MS + 1; return UTURN(); }, { now: () => clock, startedAt: 0 });
  assert.strictEqual(calls, 1, "待たせすぎ（時間切れのあとも引いた）");
  calls = 0;
  await U.withoutUTurns(async () => { calls++; return UTURN(); }, { now: () => 0 });
  assert.strictEqual(calls, 1 + U.MAX_ROUNDS);
});

// MARK: 元の道に繋ぐ

const option = (y, rest, heading = 0) => ({ to: xy(0, y), heading, restSeconds: rest });

test("いちばん早い候補より1分以内の遅れなら、手前に繋ぐ（利用者の選んだ道をとばさない）", async () => {
  const pick = async (a, b) => {
    const cost = { 400: a, 2000: b };
    const got = await U.drawRejoin([option(400, 1000), option(2000, 800)],
      async (o) => { const y = Math.round((o.to[1] - 35) * LAT); return route([[0, 0], [0, y]], { seconds: cost[y] }); }, { from: xy(0, 0) });
    return got.index;
  };
  assert.strictEqual(await pick(60, 200), 0, "60秒の遅れで先へとばした");   // 1060 と 1000
  assert.strictEqual(await pick(62, 200), 1, "1分を超えて遅いのに手前へ戻した");
});

test("手前の候補がUターンになるなら、先の候補に繋ぐ", async () => {
  const got = await U.drawRejoin([option(-1000, 1000, 180), option(2000, 1100)],
    async (o) => (o.restSeconds === 1000 ? UTURN() : route([[0, 0], [0, 2000]], { seconds: 200 })), { from: xy(0, 0), heading: 0 });
  assert.deepStrictEqual([got.index, got.uTurns], [1, 0]);
});

test("元の道に繋ぐまでの道は、遠くの折り返しも見つける", async () => {
  // 12km 先で折り返して戻る遠回り。⚠️ 10km で切ると「Uターン無し」に見える
  const far = () => route([[0, 0], [0, 12000], [0, 1000]], { maneuvers: ["uturnRight"], seconds: 700 });
  assert.strictEqual(U.uTurnSpots(far(), []).length, 0, "全体の引き直しでは 10km より先を見ない");
  assert.strictEqual(U.uTurnSpots(far(), [], Infinity).length, 1);
  assert.strictEqual(U.uTurnSpots(route([[0, 0], [0, U.SEARCH_METERS + 100], [0, 1000]], { maneuvers: ["uturnRight"] }), []).length, 0, "範囲のすぐ先を数えた");
  const got = await U.drawRejoin([option(1000, 100, 180)], async () => far(), { from: xy(0, 0), heading: 0 });
  assert.strictEqual(got.uTurns, 1, "遠回りの先の折り返しを見落とした");
});

test("繋ぐ所に逆向き・離れて着いた道は選ばない", async () => {
  const to = xy(0, 1000);
  assert.ok(U.reaches({ to, heading: 0 }, STRAIGHT()));
  assert.ok(!U.reaches({ to, heading: 180 }, STRAIGHT()), "逆向きに着いたのに繋ごうとした");
  assert.ok(!U.reaches({ to: xy(50, 1000), heading: 0 }, STRAIGHT()), "50m 離れて着いたのに繋ごうとした");
  const got = await U.drawRejoin([option(1000, 0, 180), option(1000, 500, 0)], async () => STRAIGHT(), { from: xy(0, 0) });
  assert.strictEqual(got.index, 1);
  assert.strictEqual(await U.drawRejoin([option(1000, 0, 180)], async () => STRAIGHT(), {}), null);
  assert.strictEqual(await U.drawRejoin([option(1000, 0)], async () => { throw new Error("x"); }, {}), null);
});

// MARK: 曲がる回数の少ない繋ぎ方（利用者 2026-12-28「赤矢印の方がユーザーとしては曲がる回数も少ないしわかりやすいのではないか？」）

/** 左折が `turns` 回ある経路。`narrow` は細い道の長さ（m） */
const turning = (turns, seconds, narrow = 0) => {
  const corners = [[0, 0], [0, 100]];
  for (let i = 0; i < turns; i++) corners.push([corners[corners.length - 1][0] - 100 * ((i + 1) % 2), corners[corners.length - 1][1] + 100 * (i % 2)]);
  const r = route(corners, { seconds });
  return { ...r, classSpans: [{ roadClass: "secondary", meters: 500 }, ...(narrow ? [{ roadClass: "residential", meters: narrow }] : [])] };
};
/** 着いた所を候補の場所に合わせる */
const endAt = (r, o) => { const e = r.points[r.points.length - 1], d = [o.to[0] - e[0], o.to[1] - e[1]];
  return { ...r, points: r.points.map((p, i) => (i === r.points.length - 1 ? [p[0] + d[0], p[1] + d[1]] : p)) }; };

test("少し先に繋げば曲がる回数が減るなら、そちらに繋ぐ（秋葉原: 手前に繋いで6回曲がらせていた）", async () => {
  const pick = async ({ near = {}, far = {}, nearTurns = 4, farTurns = 1, narrow = 0 } = {}) => {
    const options = [{ to: xy(0, 400), restSeconds: 211, restTurns: 2, ...near }, { to: xy(0, 1000), restSeconds: 166, restTurns: 1, ...far }];
    const got = await U.drawRejoin(options, async (o) => endAt(o.restSeconds === options[0].restSeconds ? turning(nearTurns, 77) : turning(farTurns, 276 - options[1].restSeconds, narrow), o), {});   // 目的地までの時間はいつも276秒
    return got.index;
  };
  assert.strictEqual(await pick(), 1, "手前に繋いで何度も曲がらせた");
  assert.strictEqual(await pick({ far: { passesFunRoad: true } }), 0, "曲がる回数のために、おすすめ道路をとばした");
  assert.strictEqual(await pick({ far: { restSeconds: 211 - U.SKIP_FOR_TURNS_SECONDS } }), 1);
  assert.strictEqual(await pick({ far: { restSeconds: 211 - U.SKIP_FOR_TURNS_SECONDS - 1 } }), 0, "元の道を長くとばした");
  assert.strictEqual(await pick({ nearTurns: 2, farTurns: 3, near: { restTurns: 4 } }), 1, "繋いだ先で曲がる回数を数えていない");
  assert.strictEqual(await pick({ farTurns: 5 }), 0, "目的地まで数えると同じ回数なのに、先へとばした");
  // ⚠️ 残りの回数が無いと、手前ほど少なく見えて比べられない
  assert.strictEqual(await pick({ far: { restTurns: undefined } }), 0);
  assert.strictEqual(await pick({ narrow: U.CRAMPED_SLACK_METERS }), 1);
  assert.strictEqual(await pick({ narrow: U.CRAMPED_SLACK_METERS + 1 }), 0, "曲がる回数のために、細い道へ入れた");
});

test("同じ所へ繋ぐ道も、曲がる回数の少ないほうを選ぶ。細い道・遅すぎる道は選ばない", async () => {
  const o = { to: xy(0, 400), restSeconds: 200, restTurns: 0 };
  const pick = async (fewer) => (await U.drawRejoin([o], async (opt, b, r, isFewer) => endAt(isFewer ? fewer : turning(4, 100), opt), {})).seconds - 200;
  const limit = 100 + 2 * U.TURN_SECONDS;
  assert.strictEqual(await pick(turning(2, limit - 1)), limit - 1);
  assert.strictEqual(await pick(turning(2, limit + 1)), 100, "2回減らすために、遅すぎる道を選んだ");
  assert.strictEqual(await pick(turning(2, 90, U.CRAMPED_SLACK_METERS + 1)), 100, "細い道へ入れた");
  // 車道 5.5m 未満の国道（センサス）も細い道
  assert.strictEqual(await pick({ ...turning(2, 90), narrowSpans: [{ meters: U.CRAMPED_SLACK_METERS + 1 }] }), 100);
  assert.strictEqual(await pick({ error: "No path" }), 100);
  // Uターンは、曲がる回数より先
  const uturn = await U.drawRejoin([{ to: xy(0, -1000), restSeconds: 0, restTurns: 0 }], async (opt, b, r, isFewer) => (isFewer ? UTURN() : endAt(BLOCK(400), opt)), { from: xy(0, 0) });
  assert.strictEqual(uturn.uTurns, 0);
  // Uターンが無くなるなら、細い道が増えてもよい
  const freed = await U.drawRejoin([{ to: xy(0, -1000), restSeconds: 0, restTurns: 0 }], async (opt, b, r, isFewer) =>
    (isFewer ? { ...endAt(BLOCK(400), opt), classSpans: [{ roadClass: "residential", meters: 900 }] } : UTURN()), { from: xy(0, 0) });
  assert.strictEqual(freed.uTurns, 0, "細い道を嫌って、折り返させた");
});

test("曲がる回数を減らして引くのは、とばしてよい範囲の候補だけ（問い合わせを増やしすぎない）", async () => {
  const drawn = [];
  await U.drawForReroute(xy(0, 0), xy(0, 9000), { heading: 0 }, async (f, t, o) => { drawn.push([Math.round((t[1] - 35) * LAT), o.maneuverPenalty]); return STRAIGHT(); },
    { rejoin: [option(400, 1000), option(1000, 1000 - U.SKIP_FOR_TURNS_SECONDS), option(2000, 700)] });
  assert.deepStrictEqual(drawn.filter((d) => d[1] !== undefined).sort((a, b) => a[0] - b[0]), [[400, U.FEWER_TURNS_PENALTY], [1000, U.FEWER_TURNS_PENALTY]]);
  assert.strictEqual(drawn.filter((d) => d[1] === undefined).length, 3);
  const { costingOptionsFor } = require("../lib/valhallaRoute");
  assert.strictEqual(costingOptionsFor({ displacement: "large", maneuverPenalty: 90 }).variantOptions.maneuver_penalty, 90);
  assert.strictEqual(costingOptionsFor({ displacement: "large" }).variantOptions.maneuver_penalty, undefined, "ふつうのルート作りの点数を変えた");
});

test("数える右左折は、分岐・斜めの道・出だしを入れない", () => {
  const steps = ["turnLeft", "turnRight", "turnSharpLeft", "turnSlightRight", "keepLeft", "rampRight", "uturnRight", "straight"].map((maneuver) => ({ maneuver }));
  assert.strictEqual(U.turnsOf({ steps }), 2);
  assert.strictEqual(U.turnsOf({}), 0);
});

test("出発の道は1か所で決めて、ほかの候補でも同じにする", async () => {
  const radii = [], fewer = [];
  const got = await U.drawRejoin([option(400, 900), option(1000, 800), option(2000, 700)], async (o, blocks, radius, fewerTurns) => {
    (fewerTurns ? fewer : radii).push(radius);
    const y = Math.round((o.to[1] - 35) * LAT);
    return radius ? route([[0, 0], [0, y]]) : BACKWARD();
  }, { from: xy(0, 0), heading: 0 });
  assert.deepStrictEqual(radii, [undefined, 15, 15, 15], "候補ごとに選び直して、問い合わせを増やした");
  assert.deepStrictEqual(fewer, [15, 15], "曲がる回数を減らして引くときだけ、出発の道が違う");
  assert.ok(got);
});

test("送られてきた候補の形を確かめる（壊れていれば使わない）", () => {
  const good = { to: [139, 35], heading: 90, restSeconds: 60, restTurns: 3, passesFunRoad: true };
  assert.deepStrictEqual(U.sanitizeRejoin([good]), [good]);
  assert.deepStrictEqual(U.sanitizeRejoin([{ to: [139, 35], heading: "北", restSeconds: -5, restTurns: -1, passesFunRoad: "はい" }]),
    [{ to: [139, 35], heading: undefined, restSeconds: 0, restTurns: undefined, passesFunRoad: false }]);
  // ⚠️ 1つだけ捨てると番号がずれて、別の所に繋いでしまう
  assert.deepStrictEqual(U.sanitizeRejoin([good, { to: [139] }]), []);
  assert.deepStrictEqual(U.sanitizeRejoin([good, null]), []);
  for (const bad of [undefined, null, "x", {}, Array(6).fill(good)]) assert.deepStrictEqual(U.sanitizeRejoin(bad), []);
});

test("引き直し（向きつき）だけに効き、ふつうのルート作りは今までどおり1回だけ引く", async () => {
  const calls = [];
  const routeFn = async (from, to, o) => { calls.push({ to, o }); return o.uTurnBlocks && o.uTurnBlocks.length ? BLOCK() : UTURN(); };
  const opts = { arriveOnNearSide: true, vias: [xy(0, 500)], alternates: 2 };
  const plain = await U.drawForReroute(xy(0, 0), xy(0, -1000), opts, routeFn);
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].o, opts, "ふつうのルート作りの条件を変えた");
  assert.strictEqual(plain.rejoinIndex, null);
  calls.length = 0;
  const again = await U.drawForReroute(xy(0, 0), xy(0, -1000), { ...opts, heading: 0 }, routeFn);
  assert.ok(calls.length >= 2, "引き直しなのにUターンのまま返した");
  assert.strictEqual(again.route.durationSeconds, 220);
  assert.deepStrictEqual(calls[0].o.vias, opts.vias, "経由地を落とした");
});

test("繋ぐ所へ引くときは、経由地・着く側・別の道を付けず、道の向きで着かせる", async () => {
  const calls = [];
  const got = await U.drawForReroute(xy(0, 0), xy(0, 9000), { heading: 0, arriveOnNearSide: true, vias: [xy(0, 1)], stopAt: [0], alternates: 2, displacement: "large" },
    async (from, to, o) => { calls.push({ to, o }); return STRAIGHT(); }, { rejoin: [option(1000, 100, 5)] });
  assert.strictEqual(got.rejoinIndex, 0);
  const { to, o } = calls[0];
  assert.deepStrictEqual(to, xy(0, 1000), "候補ではなく行き先まで引いた");
  assert.deepStrictEqual([o.arriveOnNearSide, o.vias, o.stopAt, o.alternates, o.toHeading, o.displacement], [false, [], [], 0, 5, "large"]);
  const none = await U.drawForReroute(xy(0, 0), xy(0, 9000), { heading: 0 }, async () => ({ error: "No path" }), { rejoin: [option(1000, 100)] });
  assert.ok(none.route.error && none.rejoinIndex === null);
});

test("候補の数の上限は、アプリが送る数と同じ", () => {
  const { REJOIN_AHEAD_METERS, MAX_SEAM_GAP_METERS, MAX_SEAM_DEGREES } = require("../lib/rerouteSim");
  assert.strictEqual(REJOIN_AHEAD_METERS.length, U.MAX_REJOIN, "上限を超えると候補が全部捨てられる");
  // ⚠️ サーバが「着いた」とみなす幅が広いと、選んだのにアプリで繋げず、全体の引き直しに落ちる
  assert.deepStrictEqual([U.REACH_METERS, U.REACH_DEGREES], [MAX_SEAM_GAP_METERS, MAX_SEAM_DEGREES]);
  assert.strictEqual(typeof rejoinSearch, "function");
});

test("立ち寄り先・行き先で折り返すのは避けない（行き止まりの店など）", async () => {
  // 北300m の立ち寄り先から戻る経路。⚠️ 塞ぐと、寄るためだけに大回りさせる
  const calls = [];
  await U.drawForReroute(xy(0, 0), xy(0, -1000), { heading: 0, vias: [xy(0, 300)] }, async (f, t, o) => { calls.push(o); return UTURN(); });
  assert.strictEqual(calls.length, 1, "立ち寄り先での折り返しを避けようとした");
});

// MARK: Valhalla へ送る中身

const { routeWithValhallaSegmented } = require("../lib/segmentedRoute");
const { BASE } = require("../lib/valhallaRoute");

test("向きの合う道を探す範囲は出発点だけに付け、高速は入れない（Valhalla）", async (t) => {
  try { if (!(await fetch(`${BASE}/status`, { signal: AbortSignal.timeout(2000) })).ok) return t.skip("Valhalla が居ない"); }
  catch (e) { return t.skip(`Valhalla が居ない（${BASE}）`); }
  const original = globalThis.fetch, sent = [];
  globalThis.fetch = (url, init) => {
    if (/\/route/.test(String(url)) && init && init.body) sent.push(JSON.parse(init.body));
    return original(url, init);
  };
  try {
    // 途中で条件が変わる＝2回に分けて引く。範囲は1回目の出発点だけ
    const out = await routeWithValhallaSegmented([139.91322, 36.5577], [139.93284, 36.58763], {
      displacement: "large", heading: 94, startRadius: 15, vias: [[139.91683, 36.57525]], stopAt: [0], guidance: false,
      legConditions: [{ avoidTolls: true, avoidHighways: false }, { avoidTolls: false, avoidHighways: false }],
    });
    assert.ok(out.points, out.error);
  } finally { globalThis.fetch = original; }
  const starts = sent.map((b) => b.locations[0]);
  const first = starts.filter((s) => s.lat === 36.5577), later = starts.filter((s) => s.lat !== 36.5577);
  assert.ok(first.length && later.length, `2回に分けて引いていない: ${JSON.stringify(starts)}`);
  for (const s of first) {
    assert.strictEqual(s.radius, 15);
    // ⚠️ 入れると、すぐ横や真上の高速に乗せてしまう（実測2件）
    assert.deepStrictEqual(s.search_filter, { max_road_class: "trunk" }, "高速まで探している");
  }
  for (const s of later) assert.strictEqual(s.radius, undefined, "途中の地点にも範囲を付けた（別の道に乗る）");
});

test("高速の本線で位置が15m ずれても、反対向きや並ぶ一般道から引き直さない（Valhalla・新東名）", async (t) => {
  try { if (!(await fetch(`${BASE}/status`, { signal: AbortSignal.timeout(2000) })).ok) return t.skip("Valhalla が居ない"); }
  catch (e) { return t.skip(`Valhalla が居ない（${BASE}）`); }
  const TO = [136.8815, 35.1709];   // 名古屋駅
  const base = await routeWithValhallaSegmented([138.389, 34.9717], TO, { displacement: "large", guidance: false });
  const step = base.steps.filter((s) => s.roadKind === "expressway").sort((a, b) => b.distanceMeters - a.distanceMeters)[0];
  const K = 111_320, tested = [];
  for (let n = 1; n <= 8; n++) {
    const i = step.beginIndex + Math.round(((step.endIndex - step.beginIndex) * n) / 9);
    const [a, b] = [base.points[i], base.points[i + 1]], k = Math.cos((a[1] * Math.PI) / 180);
    const [dx, dy] = [(b[0] - a[0]) * K * k, (b[1] - a[1]) * K], d = Math.hypot(dx, dy);
    if (d < 5) continue;
    const heading = Math.round((Math.atan2(dx, dy) * 180 / Math.PI + 360)) % 360;
    const right = [a[0] + (dy / d) * 15 / (K * k), a[1] - (dx / d) * 15 / K];   // 対向側
    for (const fromExpressway of [false, true]) {
      const { route: r } = await U.drawForReroute(right, TO, { displacement: "large", heading, headingTolerance: 60, guidance: false, fromExpressway }, routeWithValhallaSegmented);
      assert.ok(!U.startsBackward(r, heading), `${n}か所目（知らせる=${fromExpressway}）で反対向きに出た`);
      if (fromExpressway) assert.strictEqual(r.steps[0].roadKind, "expressway", `${n}か所目で一般道から引いた`);
      tested.push(n);
    }
  }
  assert.ok(tested.length >= 10, `${tested.length} 回しか試していない`);
});
