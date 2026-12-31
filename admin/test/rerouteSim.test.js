"use strict";
const test = require("node:test");
const assert = require("node:assert");
const S = require("../lib/rerouteSim");

/**
 * 外れたときの引き直しを、アプリと同じ手順でなぞる（`lib/rerouteSim.js`）。
 *
 * ⚠️ 利用者の要望（2026-09-27）:「web でリルートのテストができるようにしたい」。
 *    画面で外れた地点と向きを置き、アプリと同じ手順（どの行き先から引き直すか・
 *    向き直しを避ける誘導点・問題の中継点を落とす）で引き直す。
 * ⚠️ 場面はアプリのテスト（NavRouteSpliceTests・NavWaypointSkipTests・
 *    NavIntersectionNameTests の向き直し）と同じものを使う。食い違ったら移し方の誤り
 */

/** 北へ1kmずつ進むステップ（経度139.0の線上）。点は [経度, 緯度] */
function northRoute(n = 5, { legEndAfter = [] } = {}) {
  const points = [];
  const steps = [];
  for (let i = 0; i < n; i++) {
    const begin = points.length ? points.length - 1 : 0;
    for (let k = points.length ? 1 : 0; k < 20; k++) {
      points.push([139.0, 35.0 + i * 0.009 + (0.009 * k) / 19]);
    }
    steps.push({ maneuver: "turnRight", distanceMeters: 1000, durationSeconds: 100,
                 beginIndex: begin, endIndex: points.length - 1, roadKind: "surface", roadName: "国道17号線" });
    if (legEndAfter.includes(i)) {
      steps.push({ maneuver: "none", isLegEnd: true, distanceMeters: 0, durationSeconds: 0,
                   beginIndex: points.length - 1, endIndex: points.length - 1, roadKind: "surface" });
    }
  }
  steps.push({ maneuver: "none", isLegEnd: true, distanceMeters: 0, durationSeconds: 0,
               beginIndex: points.length - 1, endIndex: points.length - 1, roadKind: "surface" });
  return { points, steps, lengthMeters: n * 1000, durationSeconds: n * 100 };
}

/** 戻る道（末尾に到着が付く＝サーバが必ず付ける形） */
function detour(meters = 800) {
  const points = Array.from({ length: 10 }, (_, k) => [139.001, 35.05 - (0.03 * k) / 9]);
  return {
    points, lengthMeters: meters, durationSeconds: meters / 10,
    steps: [
      { maneuver: "turnLeft", distanceMeters: meters, durationSeconds: meters / 10, beginIndex: 0, endIndex: 9,
        roadKind: "surface", roadName: "県道1号線" },
      { maneuver: "none", isLegEnd: true, distanceMeters: 0, durationSeconds: 0, beginIndex: 9, endIndex: 9 },
    ],
  };
}

const at = (lat, lng = 139.0) => [lng, lat];
const leg = (lat, o = {}) => ({ destination: at(lat), isUserWaypoint: true, ...o });

// MARK: 繋ぎ先（NavRouteSpliceTests と同じ場面）

const M = 111_320;   // 緯度1度（この幾何の m）
const near = (got, want, by, msg) => assert.ok(Math.abs(got - want) <= by, `${msg || "値が違う"}: ${got}（${want} のはず）`);

test("繋ぐ所の候補は、元の道の先に手前から並び、曲がり角に置かない", () => {
  const { list } = S.rejoinSearch(northRoute(), 0, at(35.0));
  assert.deepStrictEqual(S.REJOIN_AHEAD_METERS, [400, 1000, 2000, 4000, 8000], "アプリの値と違う");
  // 1km・2km・4km は曲がり角のすぐ手前（指示の長さは約1,002m）なので、角の30m 手前へ寄せる。8km は道が足りない
  assert.deepStrictEqual(list.map((r) => r.stepIndex), [0, 0, 1, 3]);
  [400, 972, 1974, 3978].forEach((m, i) => near(list[i].ahead, m, 2));
  assert.ok(Math.abs(((list[0].heading + 180) % 360) - 180) < 0.5, "道の向き（北）でない");
  near(list[0].restSeconds, 460, 1, "そこから先に残る時間でない");
});

test("候補に、残りの右左折の数とおすすめ道路をとばすかを付ける（NavRouteSpliceTests と同じ場面）", () => {
  const route = northRoute();
  // 1km ごとの角: 右 → 分岐を左 → 右 → 左。分岐は数えない
  ["straight", "turnRight", "keepLeft", "turnRight", "turnLeft"].forEach((m, i) => { route.steps[i].maneuver = m; });
  const list = (r = route, from = 0, lat = 35.0) => S.rejoinSearch(r, from, at(lat)).list;
  assert.deepStrictEqual(list().map((r) => r.restTurns), [3, 3, 2, 1]);
  // 1.5km〜3km のおすすめ道路（`start`・`end` は [緯度, 経度]）。その手前に繋ぐならとばさない
  const road = (a, b, east = 0) => ({ name: "あ", start: [35 + a / M, 139 + east], end: [35 + b / M, 139 + east] });
  for (const f of [road(1500, 3000), road(3000, 1500)]) {
    assert.deepStrictEqual(list({ ...route, funRoads: [f] }).map((r) => r.passesFunRoad), [false, false, true, true]);
  }
  assert.ok(list({ ...route, funRoads: [road(2200, 3500)] }, 2, 35.018).every((r) => r.passesFunRoad), "いまの所までの道のりを足していない");
  assert.ok(!list({ ...route, funRoads: [road(2050, 2400)] }, 2, 35.018 + 500 / M).some((r) => r.passesFunRoad), "指示の途中までの道のりを足していない");
  assert.ok(!list({ ...route, funRoads: [road(1500, 3000)] }, 3, 35 + 3100 / M).some((r) => r.passesFunRoad), "走り終えた道を数えた");
  assert.ok(!list({ ...route, funRoads: [road(1500, 3000, 0.01)] }).some((r) => r.passesFunRoad), "経路から離れた道を数えた");
});

test("候補はいまの位置から数える", () => {
  const { list } = S.rejoinSearch(northRoute(), 0, at(35.0053));
  assert.deepStrictEqual(list.map((r) => r.stepIndex), [0, 1, 2, 4], "指示の頭から数えている");
  near(list[0].offset, 972, 2, "角の30m 手前へ寄せていない");
  near(list[1].offset, 590 + 1000 - 1002, 2);
  // 角を過ぎた40m 先まで寄せる（残り395m の所にいる → 400m 先は角の5m 先）
  const past = S.rejoinSearch(northRoute(), 0, at(35.009 - 395 / M)).list;
  assert.strictEqual(past[0].stepIndex, 1);
  near(past[0].offset, 40, 0.5, "曲がり角のすぐ先に置いている");
});

test("立ち寄り先を跨いで繋がない・先が足りなければ繋がない", () => {
  // ⚠️ **跨ぐとその立ち寄り先が黙って消える。** 全体の引き直しに任せる
  const withStop = northRoute(5, { legEndAfter: [1] });
  assert.deepStrictEqual(S.rejoinSearch(withStop, 0, at(35.0)).list.map((r) => r.stepIndex), [0, 0, 1], "立ち寄り先の先に候補を置いた");
  assert.deepStrictEqual(S.rejoinSearch(withStop, 1, at(35.018 - 300 / M)), { list: [], reason: "legEnd" });
  assert.deepStrictEqual(S.rejoinSearch(northRoute(), 4, at(35.045 - 300 / M)), { list: [], reason: "short" });
  assert.strictEqual(S.rejoinSearch(northRoute(), 99, at(35.0)).reason, "outOfRange");
});

test("番号が無い答えは、古いサーバに頼んだ所（1.5km より先）に繋ぐ", () => {
  const { list } = S.rejoinSearch(northRoute(), 0, at(35.0));
  assert.strictEqual(S.plainRejoinIndex(list), 2, "近い所だと来た道を戻らせる");
  assert.strictEqual(S.plainRejoinIndex(list.slice(0, 2)), 1, "遠い候補が無ければ、いちばん先のもの");
});

/** 東から来て角を右へ曲がり、北へ進んで `to` に着く戻る道 */
function around(to, fromLat = 35.001) {
  const line = (p, q) => Array.from({ length: 21 }, (_, k) => [p[0] + (q[0] - p[0]) * k / 20, p[1] + (q[1] - p[1]) * k / 20]);
  const side = line([139.002, fromLat], [139.0, fromLat]), up = line([139.0, fromLat], to).slice(1);
  const run = Math.round(Math.abs(to[1] - fromLat) * M);
  return { points: [...side, ...up], lengthMeters: 182 + run, durationSeconds: 18 + Math.round(run / 10), steps: [
    { maneuver: "straight", distanceMeters: 182, durationSeconds: 18, beginIndex: 0, endIndex: 20, roadKind: "surface", roadName: "市道" },
    { maneuver: "turnRight", distanceMeters: run, durationSeconds: Math.round(run / 10), beginIndex: 20, endIndex: 40, roadKind: "surface", roadName: "国道17号線" },
    { maneuver: "none", isLegEnd: true, distanceMeters: 0, durationSeconds: 0, beginIndex: 40, endIndex: 40 },
  ] };
}

test("途中に繋いだら最後の指示の続きになり、元の続きはそのまま残る", () => {
  const original = northRoute();
  original.steps[0].passForks = [{ meters: 100, side: "left" }, { meters: 700, side: "right" }];
  original.steps[0].roadChanges = [{ meters: 200, roadName: "一" }, { meters: 800, roadName: "二" }];
  original.steps[1].signalsBefore = [100, 1200];
  original.funRoads = [{ name: "テスト街道" }];
  const [rejoin] = S.rejoinSearch(original, 0, at(35.0)).list;
  const back = around(rejoin.point);
  const spliced = S.splice(back, original, rejoin);
  assert.ok(spliced, "繋げていない");
  // ⚠️ 繋いだ所で指示を分けない（何も無い所で「直進です」と言う）。戻る道の「到着」も残さない
  assert.deepStrictEqual(spliced.steps.map((s) => s.maneuver), ["straight", "turnRight", "turnRight", "turnRight", "turnRight", "turnRight", "none"]);
  const run = back.steps[1].distanceMeters, merged = spliced.steps[1];
  near(merged.distanceMeters, run + 600, 2, "元の指示の残り（600m）を足していない");
  near(merged.durationSeconds, back.steps[1].durationSeconds + 60, 1);
  assert.deepStrictEqual(merged.passForks.map((f) => f.side), ["right"], "過ぎた側道を残した");
  near(merged.passForks[0].meters, run + 300, 3, "側道の距離を数え直していない");
  assert.deepStrictEqual(merged.roadChanges.map((f) => f.roadName), ["二"]);
  near(merged.roadChanges[0].meters, run + 400, 3);
  assert.deepStrictEqual(spliced.steps[2].signalsBefore, [100], "通らない道の信号を数えている");
  near(spliced.lengthMeters, 182 + run + 600 + 4000, 2, "距離の足し方が違う");
  // ⚠️ **点の番号も付け替えること。** 付け替えないと、続きの案内が戻る道の上に出る
  assert.deepStrictEqual(spliced.points[spliced.steps[2].beginIndex], original.points[original.steps[1].beginIndex],
    "続きの指示が元の場所を指していない");
  assert.strictEqual(merged.endIndex, spliced.steps[2].beginIndex, "繋いだ指示が次の角で終わっていない");
  assert.deepStrictEqual(spliced.points[spliced.points.length - 1], original.points[original.points.length - 1]);
  assert.strictEqual(spliced.funRoads.length, 1);
});

test("逆向きや離れた所に着いた道は繋がない", () => {
  const original = northRoute();
  const [rejoin] = S.rejoinSearch(original, 0, at(35.0)).list;
  assert.strictEqual(S.splice(around(rejoin.point, 35.008), original, rejoin), null, "繋ぎ目でUターンになる道を繋いだ");
  assert.strictEqual(S.splice(around([139.0 + 50 / 91_000, rejoin.point[1]]), original, rejoin), null, "50m 横の道に着いたのに繋いだ");
});

test("遠回りすぎるなら繋がない", () => {
  // ⚠️ 合流点が反対車線・立体交差の向こうだと大回りが要る
  const ok = (meters, direct) => S.isReasonable(detour(meters), at(35.0), at(35.0 + direct / M));
  assert.strictEqual(ok(3_100, 1_000), false, "直線の3倍を超える大回りでも繋いでしまう");
  assert.strictEqual(ok(2_900, 1_000), true, "ふつうの戻り道を諦めている");
  assert.strictEqual(ok(2_400, 400), true, "街区を回るだけの道を諦めて、全体を引き直している");
  assert.strictEqual(ok(2_600, 400), false);
});

test("サーバが Uターンを避けて選んだ遠回りは、20km まで繋ぐ", () => {
  const chosen = (meters) => S.isReasonable({ ...detour(meters), rejoinIndex: 0 }, at(35.0), at(35.0 + 400 / M));
  assert.strictEqual(chosen(10_600), true, "時間を見て選んだ遠回りを捨てて、全体を引き直した");
  assert.strictEqual(chosen(19_900), true);
  assert.strictEqual(chosen(20_100), false);
});

// MARK: 向き直し（NavIntersectionNameTests の向き直しと同じ場面）

test("いきなり向きを変えさせる形を見分ける", () => {
  const r = (ms) => ms.map((maneuver) => ({ maneuver }));
  assert.ok(S.startsWithUTurn(r(["none", "turnRight", "turnRight", "turnLeft"])), "右→右を見逃す");
  assert.ok(S.startsWithUTurn(r(["none", "turnLeft", "turnLeft", "turnLeft"])), "左→左を見逃す");
  assert.ok(S.startsWithUTurn(r(["none", "turnLeft", "uturnRight"])), "Uターンを見逃す");
  assert.ok(!S.startsWithUTurn(r(["none", "turnLeft", "turnRight", "turnRight"])), "左→右を向き直しとしている");
  // ⚠️ 見るのは先頭4つだけ（引き直した直後に向きを変えさせられるか）
  assert.ok(!S.startsWithUTurn(r(["none", "straight", "straight", "straight", "uturnLeft"])),
    "先の方のUターンまで拾っている");
});

test("誘導点は進行方向の100m先・目的地が背後や向きが無ければ置かない", () => {
  const here = at(35.0);
  const nudge = S.forwardNudge(here, 0, at(35.05));
  assert.ok(nudge, "前方の目的地なのに置かない");
  assert.ok(Math.abs(nudge[1] - 35.0 - 100 / 111_195) < 1e-5 && Math.abs(nudge[0] - 139.0) < 1e-9,
    `北へ100mの点でない: ${nudge}`);
  assert.strictEqual(S.forwardNudge(here, 0, at(34.95)), null, "背後の目的地に置いている");
  assert.strictEqual(S.forwardNudge(here, null, at(35.05)), null, "向きが無いのに置いている");
  assert.ok(S.forwardNudge(here, 0, [139.05, 35.0]), "真横（90度）は前方として扱う");
});

// MARK: どの行き先から（NavWaypointSkipTests と同じ場面）

/** 北へ1kmおきの行き先5つ */
const northbound = () => [0, 1, 2, 3, 4].map((i) => leg(35.0 + (i + 1) * 0.009));

test("通り過ぎた行き先を飛ばす", () => {
  // 3番目のあたりから北向きに走り出した
  assert.strictEqual(S.firstLegAhead(northbound(), 0, at(35.0 + 2.9 * 0.009), 0), 2 + 0,
    "まだ前方にある行き先を飛ばした／通り過ぎた行き先を残した");
  assert.strictEqual(S.firstLegAhead(northbound(), 0, at(35.0 + 3.9 * 0.009), 0), 3);
  assert.strictEqual(S.firstLegAhead(northbound(), 0, at(34.999), 0), 0, "出発地の近くで飛ばした");
  // ⚠️ 目的地を通り過ぎていても、行き先を空にしない
  assert.strictEqual(S.firstLegAhead(northbound(), 0, at(35.0 + 9 * 0.009), 0), 4);
  // ⚠️ 既に通った区間を見に戻らない
  assert.strictEqual(S.firstLegAhead(northbound(), 3, at(35.0), 0), 3);
  // ⚠️ 向きが取れなければ落とさない
  assert.strictEqual(S.firstLegAhead(northbound(), 0, at(35.0 + 2.9 * 0.009), null), 0);
});

test("行き先を落とすのは「後ろにある」かつ「次のほうが近い」ときだけ", () => {
  // 立ち寄り先 A を 1.1km 行き過ぎた。次の B は 50km 先
  // ⚠️ A を落とすと、寄るはずの A が黙って消える。向きを変えて戻るのが正しい
  assert.strictEqual(S.firstLegAhead([leg(34.99), leg(35.45)], 0, at(35.0), 0), 0,
    "次のほうが遠いのに後ろの行き先を落とした");
  // A は 1km 先、B は 330m 先（B のほうが近い）。⚠️ 前方にあるならまだ向かっている途中
  assert.strictEqual(S.firstLegAhead([leg(35.009), leg(35.003)], 0, at(35.0), 0), 0,
    "前方の行き先を落とした");
  // 後ろにあって、次のほうが近い → 落とす
  assert.strictEqual(S.firstLegAhead([leg(34.99), leg(35.005)], 0, at(35.0), 0), 1);
});

test("通り過ぎた直後の中継点はまだ落とさない", () => {
  // ⚠️ 100m間隔の中継点。少し行き過ぎただけで次々に落とすと道筋が失われる
  const dense = [0, 1, 2, 3, 4, 5].map((i) => leg(35.0 + i * 0.0009, { isUserWaypoint: i === 5 }));
  assert.strictEqual(S.firstLegAhead(dense, 0, at(35.0 + 0.0009 + 0.00108), 0), 1);
});

test("往復ルートで行きの目的地を通過済みにしない", () => {
  // ⚠️ 出発地にいる時点で「Aまで50km・Bまで1km」。北へ向かっているなら A は前方
  const legs = [leg(35.45), leg(35.009)];
  assert.strictEqual(S.firstLegAhead(legs, 0, at(35.0), 0), 0, "行きの目的地を通過済みにしている");
});

// MARK: 区間の数え方

test("経路の区間は止まる場所で数える（通るだけの点は区間を作らない）", () => {
  // 通る点 T1・T2 → 立ち寄り先 S → 最終目的地 D。サーバは S と D でしか区間を分けない
  const legs = [leg(35.01, { isUserWaypoint: false }), leg(35.02, { isUserWaypoint: false }),
                leg(35.03), leg(35.04)];
  const route = northRoute(5, { legEndAfter: [2] });
  assert.strictEqual(S.routeLegIndexForStep(route.steps, 1), 0);
  assert.strictEqual(S.routeLegIndexForStep(route.steps, 4), 1, "到着の印を数えていない");
  assert.deepStrictEqual(S.routeLegEnds(legs), [2, 3]);
  // 区間の行き先（到着を知らせる相手）
  assert.strictEqual(S.routeLegEndIndex(0, legs), 2, "区間0の行き先が S でない");
  assert.strictEqual(S.routeLegEndIndex(1, legs), 3);
  // 区間の最初の行き先（引き直しはここから）
  assert.strictEqual(S.routeLegStartIndex(0, legs), 0, "区間0の中継点を飛ばしている");
  // ⚠️ **S を過ぎたら D から。** 2026-09-27 までのアプリは「区間1＝legs[1]＝T2」と数えていた
  assert.strictEqual(S.routeLegStartIndex(1, legs), 3, "S を過ぎたのに手前の行き先から引き直す");
  // 通るだけの点が無ければ、区間 i＝i 番目の行き先
  const plain = [leg(35.03), leg(35.04)];
  assert.deepStrictEqual([S.routeLegStartIndex(1, plain), S.routeLegEndIndex(1, plain)], [1, 1]);
});

test("最後の行き先は立ち寄り先でなくても区間の終わり（なぞっただけの経路）", () => {
  // ⚠️ サーバは最後の行き先で必ず区間を終える（止まる場所の番号は最後を除いて数える）
  const legs = [leg(35.01, { isUserWaypoint: false }), leg(35.02, { isUserWaypoint: false })];
  assert.deepStrictEqual(S.routeLegEnds(legs), [1], "最後の行き先で区間を終えていない");
  assert.strictEqual(S.routeLegEndIndex(0, legs), 1, "区間0の行き先が最後の点でない");
  assert.strictEqual(S.routeLegStartIndex(0, legs), 0);
});

test("立ち寄り先を過ぎて引き直すと、通過済みの立ち寄り先へ戻らない", async () => {
  // ⚠️ この画面で再現した壊れ方: 通る点 → S → 終点で、S を過ぎて終点の近くで外れた（止まっていて向きが無い）。
  //    アプリは S へ戻る経路（終点1km手前で19.3km）を引いていた
  const route = northRoute(3, { legEndAfter: [0] });
  const legs = [leg(35.004, { isUserWaypoint: false }), leg(35.009), leg(35.027)];
  const fetch = wholeOnly((b) => straightTo(b));
  const out = await S.simulateReroute({ route, legs, position: [139.0001, 35.0225], heading: null,
                                        bike: { displacement: "large" }, fetchRoute: fetch });
  assert.deepStrictEqual(fetch.calls[0].vias, [], "通過済みの立ち寄り先を経由させている");
  assert.deepStrictEqual(out.remaining, [2]);
});

test("外れた地点から、外れる前にいたステップを選ぶ", () => {
  const route = northRoute();
  // 2本目（35.009〜35.018）の途中の東に50m
  const got = S.stepAtPosition(route, [139.00055, 35.0135], 0);
  assert.strictEqual(got.stepIndex, 1);
  assert.ok(got.lateralMeters > 40 && got.lateralMeters < 60, `横のずれ ${got.lateralMeters}`);
});

test("行きと帰りで同じ道を通るなら、進行方向に沿う側を選ぶ", () => {
  // 北へ2km走って同じ道を南へ戻る
  const points = [];
  for (let k = 0; k <= 20; k++) points.push([139.0, 35.0 + (0.018 * k) / 20]);
  for (let k = 19; k >= 0; k--) points.push([139.0, 35.0 + (0.018 * k) / 20]);
  const steps = [
    { maneuver: "straight", distanceMeters: 2000, beginIndex: 0, endIndex: 20 },
    { maneuver: "uturnRight", distanceMeters: 2000, beginIndex: 20, endIndex: 40 },
    { maneuver: "none", isLegEnd: true, distanceMeters: 0, beginIndex: 40, endIndex: 40 },
  ];
  const route = { points, steps };
  assert.strictEqual(S.stepAtPosition(route, [139.0001, 35.009], 180).stepIndex, 1, "南向きなのに行きの側を選んだ");
  assert.strictEqual(S.stepAtPosition(route, [139.0001, 35.009], 0).stepIndex, 0, "北向きなのに帰りの側を選んだ");
});

// MARK: 問題の中継点

test("有料を避ける区間の中継点が有料の上にあれば落とす・立ち寄り先と最後は落とさない", () => {
  const route = northRoute();
  route.steps[1].roadKind = "toll";          // 35.009〜35.018 が有料
  const legs = [leg(35.0135, { isUserWaypoint: false, avoidTolls: true }), leg(35.03)];
  assert.deepStrictEqual(S.problemLegIndices(legs, route), [0], "有料の上の中継点を見逃す");
  // 有料を使ってよい区間なら、上にあるのは当たり前
  assert.deepStrictEqual(S.problemLegIndices([leg(35.0135, { isUserWaypoint: false }), leg(35.03)], route), []);
  // ⚠️ 利用者が決めた立ち寄り先は、有料の上でも落とさない（SA に寄るなど）
  assert.deepStrictEqual(S.problemLegIndices([leg(35.0135, { avoidTolls: true }), leg(35.03)], route), []);
});

test("往復の折り返しのそばの中継点を落とす", () => {
  // 北へ走り、東へ500m入って同じ道を戻り、また北へ（東の先端に中継点）
  const points = [];
  for (let k = 0; k <= 10; k++) points.push([139.0, 35.0 + 0.009 * k / 10]);
  for (let k = 1; k <= 10; k++) points.push([139.0 + 0.0055 * k / 10, 35.009]);
  for (let k = 9; k >= 0; k--) points.push([139.0 + 0.0055 * k / 10, 35.009]);
  for (let k = 1; k <= 10; k++) points.push([139.0, 35.009 + 0.009 * k / 10]);
  const route = { points, steps: [{ maneuver: "straight", beginIndex: 0, endIndex: points.length - 1 }] };
  const legs = [leg(35.009, { isUserWaypoint: false, destination: [139.0055, 35.009] }),
                leg(35.0, { isUserWaypoint: false, destination: [139.02, 35.0] }),   // 折り返しから遠い
                leg(35.018)];
  assert.deepStrictEqual(S.problemLegIndices(legs, route), [0], "往復を強いた中継点を見分けていない");
});

// MARK: 依頼の中身（アプリの requestNavRoutes と同じ）

test("止まる場所・おすすめ道路の終点・区間ごとの条件", () => {
  const legs = [leg(35.01, { isUserWaypoint: false, isRoadCourse: true }),
                leg(35.02, { isRoadCourse: true }), leg(35.03), leg(35.04)];
  const p = S.legPlan(legs, false);
  assert.deepStrictEqual(p.stopAt, [1, 2], "通るだけの点を止まる場所にしている");
  assert.deepStrictEqual(p.throughStopAt, [1], "おすすめ道路の終点で引き返させない印が無い");
  assert.strictEqual(p.legConditions, null, "条件が同じなのに区間ごとに渡している");
  const mixed = S.legPlan([leg(35.01, { avoidTolls: true }), leg(35.02)], false);
  assert.deepStrictEqual(mixed.legConditions,
    [{ avoidTolls: true, avoidHighways: false }, { avoidTolls: false, avoidHighways: false }]);
  assert.strictEqual(mixed.avoidTolls, true, "全体の条件は一番厳しい組み合わせ");
  // 125cc以下は高速に乗れない
  assert.strictEqual(S.legPlan([leg(35.01)], true).avoidHighways, true);
});

test("引き直しの依頼はアプリと同じ形", () => {
  const legs = [leg(35.02, { isUserWaypoint: false, isRoadCourse: true }), leg(35.04)];
  const b = S.rerouteBody(at(35.0), legs, 12, { displacement: "moped50", etc: false, at: "2026-09-27T09:00:00+09:00" });
  assert.deepStrictEqual([b.from, b.to, b.vias], [at(35.0), at(35.04), [at(35.02)]]);
  assert.strictEqual(b.arriveOnNearSide, true, "目的地を渡らずに着ける側へ寄せていない");
  assert.strictEqual(b.alternates, 0, "別の道まで頼んでいる");
  assert.strictEqual(b.heading, 12);
  assert.strictEqual(b.variant, "fun", "楽しい道の区間があるのに作り分けを引き継いでいない");
  assert.strictEqual(b.avoidHighways, true, "原付なのに高速を避けていない");
  assert.strictEqual(b.etc, false);
  assert.strictEqual(b.avoidFerries, true, "渡さなければ船を避ける");
  const plain = S.rerouteBody(at(35.0), [leg(35.04)], -1, { displacement: "large" });
  assert.strictEqual(plain.heading, undefined, "不明（-1）の向きを渡している");
  assert.strictEqual(plain.variant, undefined);
  assert.strictEqual(plain.avoidHighways, false);
  assert.ok(!Number.isNaN(Date.parse(plain.at)), "時刻を渡さなければ今で引く（アプリと同じ）");
});

// MARK: 通しでなぞる

/** 依頼を控えて、決めた経路を返す偽物 */
function fakeFetch(answer) {
  const calls = [];
  const fn = async (body) => { calls.push(body); return answer(body, calls.length); };
  fn.calls = calls;
  return fn;
}

/** 部分の引き直しは引けないことにして、全体の引き直しだけを試す偽物（部分の依頼は `calls` に残さない） */
function wholeOnly(answer) {
  const fetch = fakeFetch(answer);
  const fn = async (body) => (body.rejoin ? { error: "No path" } : fetch(body));
  fn.calls = fetch.calls;
  return fn;
}

/**
 * 渡された行き先まで、北へ真っすぐ行く経路（先頭の曲がりを指定できる）。
 * ⚠️ 指示は1つ400m（最初の動きを150m より先に置く）。近すぎる曲がりを避ける処理を走らせないため。
 *    そちらは「近すぎる曲がり」のテストが自前の材料で試す
 */
function straightTo(body, maneuvers = ["straight"]) {
  const from = body.from, to = body.to;
  const points = Array.from({ length: 11 }, (_, k) => [from[0] + (to[0] - from[0]) * k / 10,
                                                        from[1] + (to[1] - from[1]) * k / 10]);
  const steps = maneuvers.map((m, i) => ({ maneuver: m, distanceMeters: 400, durationSeconds: 40,
    beginIndex: i === 0 ? 0 : 10, endIndex: 10, roadKind: "surface" }));
  steps.push({ maneuver: "none", isLegEnd: true, distanceMeters: 0, beginIndex: 10, endIndex: 10 });
  const len = Math.round(Math.hypot((to[0] - from[0]) * 91_000, (to[1] - from[1]) * 111_000));
  return { points, steps, lengthMeters: len, durationSeconds: len / 10 };
}

test("高速を走っているときだけ、並ぶ一般道から引かせないよう知らせる（アプリの isDrivingExpressway と同じ）", async () => {
  const run = async (roadKind, speed, { kinds = [], lng = 139.001 } = {}) => {
    const sent = [];
    const route = northRoute(5); route.steps.forEach((s, i) => { s.roadKind = kinds[i] || roadKind; });
    await S.simulateReroute({ route, legs: [leg(35.045)], position: [lng, 35.004], heading: 0, speed, bike: { displacement: "large" },
      fetchRoute: async (body) => { sent.push(body); return { error: "引けない" }; } });
    return sent;
  };
  const on = await run("expressway", 25);
  assert.strictEqual(on[0].fromExpressway, true);
  // ⚠️ 向き無しの2度目では知らせない（どの向きの道か選べない）
  assert.ok(on.filter((b) => b.heading === undefined).every((b) => b.fromExpressway === undefined));
  // 外れてすぐなら、渋滞で遅くても知らせる（歩いているときは違う）。まだ経路のそばに居るなら、70km/h から
  assert.strictEqual((await run("expressway", 8))[0].fromExpressway, true);
  const silent = [["expressway", 1], ["expressway", null], ["surface", 25], ["toll", 25], ["expressway", 15, { lng: 139.0003 }]];
  for (const [kind, speed, more] of silent) {
    assert.ok((await run(kind, speed, more)).every((b) => b.fromExpressway === undefined), `${kind} ${speed}`);
  }
  // JCT の連絡路は「有料」で来る。高速に続いていれば高速
  assert.strictEqual((await run("toll", 25, { kinds: ["toll", "toll", "expressway"] }))[0].fromExpressway, true);
});

test("外れたら繋ぐ所の候補を送り、サーバが選んだ所に繋ぐ", async () => {
  const route = northRoute();
  // 1つ目の候補は 400m 先（35.004 から）。サーバは2つ目（番号1）を選んだ
  const fetch = fakeFetch((b) => ({ ...around(b.rejoin[1].to, 35.0045), rejoinIndex: 1 }));
  const out = await S.simulateReroute({ route, legs: [leg(35.045)], position: [139.001, 35.004], heading: 0,
                                        bike: { displacement: "large" }, fetchRoute: fetch });
  assert.strictEqual(out.strategy, "rejoin", JSON.stringify(out.trace));
  assert.strictEqual(fetch.calls.length, 1);
  const [body] = fetch.calls;
  const { list } = S.rejoinSearch(route, 0, [139.001, 35.004]);
  assert.deepStrictEqual(body.rejoin, list.map((r) => ({ to: r.point, heading: r.heading, restSeconds: r.restSeconds,
                                                      restTurns: r.restTurns, passesFunRoad: r.passesFunRoad })), "候補の形が違う");
  // ⚠️ 合流点は止まる場所にしない（止めると合流点で「到着しました」と言う）
  assert.strictEqual(body.stopAt, undefined, "合流点を止まる場所にしている");
  // ⚠️ `to` は、候補を知らない古いサーバが引く所（1.5km より先）
  assert.deepStrictEqual(body.to, list[S.plainRejoinIndex(list)].point);
  assert.strictEqual(body.heading, 0, "走っている向きを渡していない");
  const t = out.trace.find((x) => x.kind === "rejoin");
  assert.strictEqual(t.rejoinAt, list[1].stepIndex, "サーバが選んだ所に繋いでいない");
  assert.strictEqual(t.aheadMeters, Math.round(list[1].ahead));
});

test("候補を知らない古いサーバの答えは、頼んだ所に繋ぐ", async () => {
  const route = northRoute();
  const fetch = fakeFetch((b) => around(b.to, 35.0045));
  const out = await S.simulateReroute({ route, legs: [leg(35.045)], position: [139.001, 35.004], heading: 0,
                                        bike: { displacement: "large" }, fetchRoute: fetch });
  assert.strictEqual(out.strategy, "rejoin", JSON.stringify(out.trace));
  const { list } = S.rejoinSearch(route, 0, [139.001, 35.004]);
  assert.strictEqual(out.trace.find((x) => x.kind === "rejoin").aheadMeters, Math.round(list[2].ahead));
});

test("大回りなら繋がずに全体を引き直す", async () => {
  const route = northRoute();
  const fetch = fakeFetch((b, n) => (n === 1 ? { ...around(b.to, 35.0045), lengthMeters: 50_000 } : straightTo(b)));
  const out = await S.simulateReroute({ route, legs: [leg(35.045)], position: [139.001, 35.004], heading: 0,
                                        bike: { displacement: "large" }, fetchRoute: fetch });
  assert.strictEqual(out.strategy, "whole");
  assert.deepStrictEqual(fetch.calls[1].to, at(35.045), "全体の引き直しが最終目的地へ向いていない");
  assert.strictEqual(fetch.calls[1].rejoin, undefined, "全体の引き直しに繋ぐ所を送っている（行き先まで引かれない）");
  assert.ok(out.trace.some((t) => t.kind === "rejoin" && t.reasonable === false), "大回りを見逃している");
});

test("候補を送った依頼を先へずらすときは、先に繋いだ分を大回りに数えない", async () => {
  const route = northRoute();
  const pos = [139.0, 35.0045];
  // 1回目: 60m 先で曲がって手前（番号0）に繋ぐ。2回目（150m 先から）: 番号3（約3.5km 先）に繋ぐ
  const run = async (second) => {
    const fetch = fakeFetch((b, n) => (n === 1 ? { ...nearTurn(b.from, 60, 400), rejoinIndex: 0 }
      : { ...straightTo({ ...b, to: b.rejoin[second].to }), rejoinIndex: second }));
    const out = await S.simulateReroute({ route, legs: [leg(35.045)], position: pos, heading: 0, speed: 11.1,
                                          bike: { displacement: "large" }, fetchRoute: fetch });
    assert.deepStrictEqual(fetch.calls[1].rejoin, fetch.calls[0].rejoin, "ずらした依頼に候補を送っていない");
    return out;
  };
  const out = await run(3);
  assert.ok(out.trace.some((t) => t.kind === "ahead" && t.ok), JSON.stringify(out.trace));
  assert.strictEqual(out.trace.find((t) => t.kind === "rejoin").aheadMeters,
    Math.round(S.rejoinSearch(route, 0, pos).list[3].ahead), "継いだあと、どこに繋ぐかの番号を落とした");
});

test("向きつきで引けなければ向き無しで引き直す", async () => {
  const route = northRoute(2);
  const fetch = wholeOnly((b) => (b.heading != null ? { error: "No path" } : straightTo(b)));
  const out = await S.simulateReroute({ route, legs: [leg(35.05)], position: [139.001, 35.0135], heading: 0,
                                        bike: { displacement: "large" }, fetchRoute: fetch });
  assert.strictEqual(out.strategy, "whole");
  assert.deepStrictEqual(fetch.calls.map((b) => b.heading), [0, undefined], "向き無しで引き直していない");
});

test("いきなり向きを変える形なら、進行方向100m先を挟んでもう一度だけ引く", async () => {
  const route = northRoute(2);
  const fetch = wholeOnly((b, n) => straightTo(b, n === 1 ? ["straight", "turnRight", "turnRight"] : ["straight"]));
  const out = await S.simulateReroute({ route, legs: [leg(35.05)], position: [139.001, 35.0135], heading: 0,
                                        bike: { displacement: "large" }, fetchRoute: fetch });
  assert.strictEqual(out.strategy, "nudged", JSON.stringify(out.trace));
  assert.strictEqual(fetch.calls.length, 2);
  const retry = fetch.calls[1];
  assert.strictEqual(retry.vias.length, 1, "誘導点を挟んでいない");
  assert.ok(Math.abs(retry.vias[0][1] - 35.0135 - 100 / 111_195) < 1e-5, "誘導点が進行方向100m先でない");
  assert.strictEqual(retry.stopAt, undefined, "誘導点を止まる場所にしている");
  assert.strictEqual(retry.heading, undefined, "挟んだ引き直しに向きを渡している（アプリは渡さない）");
});

test("挟んでも直らなければ、挟まない経路を使う", async () => {
  const route = northRoute(2);
  const uturn = ["straight", "uturnLeft"];
  const fetch = wholeOnly((b) => straightTo(b, uturn));
  const out = await S.simulateReroute({ route, legs: [leg(35.05)], position: [139.001, 35.0135], heading: 0,
                                        bike: { displacement: "large" }, fetchRoute: fetch });
  assert.strictEqual(out.strategy, "whole");
  assert.deepStrictEqual(out.route.points[out.route.points.length - 1], at(35.05));
  assert.strictEqual(fetch.calls[1].vias.length, 1, "挟んで試していない");
  assert.strictEqual(out.route.points.length, 11);
  assert.deepStrictEqual(out.route.points[0], [139.001, 35.0135], "挟まない経路を使っていない");
  assert.strictEqual(fetch.calls.length, 2, "再挑戦は1回だけ");
});

test("目的地が背後なら挟まない（向きを変えるのが正しい）", async () => {
  const route = northRoute(2);
  const fetch = wholeOnly((b) => straightTo(b, ["straight", "uturnLeft"]));
  const out = await S.simulateReroute({ route, legs: [leg(34.99)], position: [139.001, 35.0135], heading: 0,
                                        bike: { displacement: "large" }, fetchRoute: fetch });
  assert.strictEqual(fetch.calls.length, 1, "背後の目的地なのに誘導点を挟んだ");
  assert.ok(out.trace.some((t) => t.kind === "uTurn" && t.reason === "destinationBehind"));
});

test("有料に乗せる中継点を落としてもう一度だけ引く", async () => {
  const route = northRoute(2);
  const legs = [leg(35.03, { isUserWaypoint: false, avoidTolls: true }), leg(35.05, { avoidTolls: true })];
  const fetch = wholeOnly((b, n) => {
    const r = straightTo(b);
    if (n === 1) r.steps[0].roadKind = "toll";   // 1回目は全部有料（中継点が上に乗る）
    return r;
  });
  const out = await S.simulateReroute({ route, legs, position: [139.0, 35.0135], heading: 0,
                                        bike: { displacement: "large" }, fetchRoute: fetch });
  assert.strictEqual(out.strategy, "trimmed", JSON.stringify(out.trace));
  assert.deepStrictEqual(out.dropped, [0]);
  assert.deepStrictEqual(fetch.calls[1].vias, [], "中継点を落としていない");
  assert.deepStrictEqual(out.remaining, [1]);
});

test("全体を引き直すとき、通り過ぎた中継点へ戻らせない", async () => {
  // 通るだけの点 T1（2km 後ろ）・T2（170m 先）→ 終点
  const route = northRoute(3);
  const legs = [leg(35.004, { isUserWaypoint: false }), leg(35.024, { isUserWaypoint: false }), leg(35.027)];
  const fetch = wholeOnly((b) => straightTo(b));
  const out = await S.simulateReroute({ route, legs, position: [139.0001, 35.0225], heading: 0,
                                        bike: { displacement: "large" }, fetchRoute: fetch });
  assert.deepStrictEqual(fetch.calls[0].vias, [at(35.024)], "通り過ぎた中継点を経由させている");
  assert.deepStrictEqual(out.remaining, [1, 2]);
  assert.ok(out.trace.some((t) => t.kind === "firstLegAhead" && t.from === 0 && t.to === 1));
});

test("中継点を落としても直らなければ、落とさない経路を使う", async () => {
  // 有料を避ける区間の中継点が2つとも有料の上。1回目は近いほう1つだけ落とす（アプリと同じ）ので直らない
  const route = northRoute(2);
  const legs = [leg(35.02, { isUserWaypoint: false, avoidTolls: true }),
                leg(35.03, { isUserWaypoint: false, avoidTolls: true }), leg(35.05, { avoidTolls: true })];
  const fetch = wholeOnly((b, n) => {
    const r = straightTo(b);
    r.steps[0].roadKind = "toll";
    r.call = n;                                  // 何回目に引いた経路か
    return r;
  });
  const out = await S.simulateReroute({ route, legs, position: [139.0, 35.0135], heading: 0,
                                        bike: { displacement: "large" }, fetchRoute: fetch });
  assert.strictEqual(fetch.calls.length, 2, "落として引き直していない／何度も引き直している");
  assert.strictEqual(out.strategy, "whole", JSON.stringify(out.trace));
  assert.deepStrictEqual(out.remaining, [0, 1, 2], "直らなかったのに中継点を落とした");
  assert.strictEqual(out.route.call, 1, "落とさない経路（1回目）を使っていない");
  assert.ok(out.trace.some((t) => t.kind === "trimResult" && t.good === false));
});

test("通り過ぎた立ち寄り先から引き直さない", async () => {
  // 立ち寄り先 A（35.009）を過ぎて北へ走っている
  const route = northRoute(2, { legEndAfter: [0] });
  const legs = [leg(35.009), leg(35.03)];
  const fetch = wholeOnly((b) => straightTo(b));
  const out = await S.simulateReroute({ route, legs, position: [139.001, 35.015], heading: 0,
                                        bike: { displacement: "large" }, fetchRoute: fetch });
  assert.deepStrictEqual(fetch.calls[0].to, at(35.03));
  assert.deepStrictEqual(fetch.calls[0].vias, [], "通り過ぎた立ち寄り先へ戻らせている");
  assert.deepStrictEqual(out.remaining, [1]);
});

// MARK: 近すぎる曲がりを避ける（NavRerouteAheadTests と同じ場面）

/*
 * ⚠️ 利用者の判断（2026-09-28）:「近すぎる曲がりは避ける」。実機で「道を外れたときに直近だと戻るのに
 *    慌ててしまう」。曲がり損ねて直進し 80m 先で引き直すと、最初の動きが 100m 未満が55%（7経路47か所）
 */

/** 北へ進み、`turnAt` m 先で左へ曲がる経路（点は10m ごと）。最後に到着 */
function nearTurn(from, turnAt = 60, total = 800) {
  const per = 10 / 111_195;
  const n = Math.round(total / 10);
  const points = Array.from({ length: n + 1 }, (_, k) => [from[0], from[1] + k * per]);
  const corner = Math.round(turnAt / 10);
  return {
    points, lengthMeters: total, durationSeconds: total / 10,
    steps: [
      { maneuver: "straight", distanceMeters: turnAt, durationSeconds: turnAt / 10, beginIndex: 0, endIndex: corner, roadKind: "surface" },
      { maneuver: "turnLeft", distanceMeters: total - turnAt, durationSeconds: (total - turnAt) / 10,
        beginIndex: corner, endIndex: n, roadKind: "surface" },
      { maneuver: "none", isLegEnd: true, distanceMeters: 0, durationSeconds: 0, beginIndex: n, endIndex: n },
    ],
    classSpans: [{ roadClass: "secondary", begin: 0, end: n, meters: total }],
  };
}
const POS = [139.001, 35.0135];
const north = (p, m) => p[1] + m / 111_195;
/** 行き先は近い角の経路の終わり（800m 先）。⚠️ ずれると先から引いた経路が「大回り」になる */
const NEAR_DEST = [{ destination: [139.001, north(POS, 800)], isUserWaypoint: true }];

test("近い角を避ける距離は150mか速さ10秒ぶんの長い方・止まっていれば避けない（アプリの値）", () => {
  assert.strictEqual(S.aheadThreshold(null), 150, "速さが分からないときに避けない");
  assert.strictEqual(S.aheadThreshold(11.1), 150, "時速40km で150m でない");
  assert.strictEqual(S.aheadThreshold(20), 200, "速いのに速さ10秒ぶんまで広げない");
  assert.strictEqual(S.aheadThreshold(0), null, "止まっているのに避ける");
  assert.strictEqual(S.aheadThreshold(2.9), null, "時速10km で避ける（止まっているとみなす）");
  assert.strictEqual(S.aheadThreshold(3), 150);
  assert.deepStrictEqual([S.AHEAD_MIN_METERS, S.AHEAD_REACTION_SECONDS, S.AHEAD_STOPPED_SPEED,
                          S.AHEAD_MAX_SNAP_METERS, S.AHEAD_MAX_EXTRA_METERS],
                         [150, 10, 3, 30, 1000], "アプリ（NavRerouteAhead）の値と違う");
  assert.deepStrictEqual([S.AHEAD_TOO_SOON_SECONDS, S.AHEAD_MAX_EXTRA_SECONDS], [6, 900], "アプリ（NavRerouteAhead）の値と違う");
});

test("最初の動きは、そのまま進む・合流・到着を数えない", () => {
  const r = nearTurn(POS, 60);
  assert.deepStrictEqual(S.firstAction(r), { meters: 60, stepIndex: 1 });
  const merged = { ...r, steps: [r.steps[0], { ...r.steps[1], maneuver: "merge" }, r.steps[2]] };
  assert.strictEqual(S.firstAction(merged), null, "合流を曲がりに数えた");
  assert.strictEqual(S.firstAction({ steps: [r.steps[0], r.steps[2]] }), null, "到着を曲がりに数えた");
});

test("最初の動きが近すぎれば、いまの道を角でまっすぐ抜けた先から引き直して頭を継ぐ", async () => {
  const fetch = wholeOnly((b, n) => (n === 1 ? nearTurn(b.from, 60) : straightTo(b)));
  const out = await S.simulateReroute({ route: northRoute(2), legs: NEAR_DEST, position: POS, heading: 0,
                                        speed: 11.1, bike: { displacement: "large" }, fetchRoute: fetch });
  assert.strictEqual(fetch.calls.length, 2, "先から引き直していない: " + JSON.stringify(out.trace));
  const again = fetch.calls[1];
  // ⚠️ 角（60m 先）をまっすぐ抜けて、出発点から 150m の所
  assert.ok(Math.abs(again.from[1] - north(POS, 150)) < 1e-6 && Math.abs(again.from[0] - POS[0]) < 1e-6,
            "ずらした出発点が道の150m 先でない: " + again.from);
  assert.ok(Math.abs(again.heading) < 1, "角での向き（北）を渡していない: " + again.heading);
  assert.deepStrictEqual(out.route.points[0], POS, "頭に手前の線を継いでいない");
  assert.strictEqual(out.route.steps[0].distanceMeters, 400 + 150, "継いだ長さを最初の指示に足していない");
  assert.ok(Math.abs(out.route.lengthMeters - 800) <= 2, "継いだ経路の長さが違う（650m ＋ 手前150m）: " + out.route.lengthMeters);
  assert.ok(out.trace.some((t) => t.kind === "ahead" && t.ok && t.firstMeters === 60), JSON.stringify(out.trace));
});

test("止まっていれば近い角でも避けない", async () => {
  const fetch = wholeOnly((b) => nearTurn(b.from, 60));
  const out = await S.simulateReroute({ route: northRoute(2), legs: NEAR_DEST, position: POS, heading: 0,
                                        speed: 0, bike: { displacement: "large" }, fetchRoute: fetch });
  assert.strictEqual(fetch.calls.length, 1, "止まっているのに先から引き直した");
  assert.strictEqual(S.firstAction(out.route).meters, 60);
});

test("道の先が無い（ずらした点が道に乗らない）なら元の経路のまま", async () => {
  // T字路: まっすぐ抜けた先に道が無く、40m 横の道に吸われる
  const fetch = wholeOnly((b, n) => (n === 1 ? nearTurn(b.from, 60) : straightTo({ ...b, from: [b.from[0] + 40 / 91_000, b.from[1]] })));
  const out = await S.simulateReroute({ route: northRoute(2), legs: NEAR_DEST, position: POS, heading: 0,
                                        speed: 11.1, bike: { displacement: "large" }, fetchRoute: fetch });
  assert.strictEqual(S.firstAction(out.route).meters, 60, "道に乗らない出発点の経路を使った");
  assert.ok(out.trace.some((t) => t.kind === "ahead" && t.reason === "snap"), JSON.stringify(out.trace));
});

test("どう案内しても間に合わない角なら、大回りでも先から引く（余分15分まで）", async () => {
  // ⚠️ 近い角のまま案内しても曲がれず、通り過ぎた先から同じ大回りを引き直すだけ
  const run = async (turnAt, extraSeconds, speed = 13.9) => {
    const fetch = wholeOnly((b, n) => (n === 1 ? nearTurn(b.from, turnAt)
      : { ...straightTo(b), lengthMeters: 650 + 6000, durationSeconds: 80 + extraSeconds }));
    const out = await S.simulateReroute({ route: northRoute(2), legs: NEAR_DEST, position: POS, heading: 0,
                                          speed, bike: { displacement: "large" }, fetchRoute: fetch });
    return S.firstAction(out.route)?.meters !== turnAt;
  };
  assert.deepStrictEqual([await run(40, 600), await run(40, 900), await run(40, 901)], [true, true, false], "15分までは使う");
  assert.deepStrictEqual([await run(80, 600), await run(90, 600)], [true, false], "6秒ぶんより遠い角まで大回りした");
});

test("1km を超える大回りなら元の経路のまま", async () => {
  const fetch = wholeOnly((b, n) => (n === 1 ? nearTurn(b.from, 100)
    : { ...straightTo(b), lengthMeters: 650 + 1100 }));
  const out = await S.simulateReroute({ route: northRoute(2), legs: NEAR_DEST, position: POS, heading: 0,
                                        speed: 11.1, bike: { displacement: "large" }, fetchRoute: fetch });
  assert.strictEqual(S.firstAction(out.route).meters, 100, "大回りの経路を使った");
  assert.ok(out.trace.some((t) => t.kind === "ahead" && t.reason === "extra"), JSON.stringify(out.trace));
});

test("ずらした出発点が角の手前に吸われたら元の経路のまま", async () => {
  // 角は140m 先・ずらした出発点はその10m 先。20m 手前（角の10m 手前＝いま走っている道）に吸われ、
  // 同じ角で曲がる経路が返る。⚠️ 継ぐと後戻りする線になり、距離だけ見ると遠くなったように見える
  const fetch = wholeOnly((b, n) => {
    if (n === 1) return nearTurn(b.from, 140);
    const r = straightTo({ ...b, from: [b.from[0], b.from[1] - 20 / 111_195] }, ["straight", "turnRight"]);
    r.steps[0].distanceMeters = 0;
    r.steps[1].beginIndex = 0;
    return r;
  });
  const out = await S.simulateReroute({ route: northRoute(2), legs: NEAR_DEST, position: POS, heading: 0,
                                        speed: 11.1, bike: { displacement: "large" }, fetchRoute: fetch });
  assert.strictEqual(S.firstAction(out.route).meters, 140, "角の手前に吸われた経路を継いだ");
  assert.ok(out.trace.some((t) => t.kind === "ahead" && t.reason === "notPast"), JSON.stringify(out.trace));
});

test("先から引いた経路が真後ろへ出るなら、元の経路のまま（間に合わない角でも）", async () => {
  // ⚠️ 継ぐと、継ぎ目で折り返す線になる。そこには指示も無い（走行シミュレーター 2026-12-28・秩父）
  for (const [corner, speed] of [[100, 11.1], [40, 13.9]]) {
    const fetch = wholeOnly((b, n) => (n === 1 ? nearTurn(b.from, corner)
      : straightTo({ ...b, to: [b.from[0], b.from[1] - 1000 / 111_195] }, ["straight", "turnRight"])));
    const out = await S.simulateReroute({ route: northRoute(2), legs: NEAR_DEST, position: POS, heading: 0,
                                          speed, bike: { displacement: "large" }, fetchRoute: fetch });
    assert.strictEqual(S.firstAction(out.route).meters, corner, "真後ろへ出る経路を継いだ");
    assert.ok(out.trace.some((t) => t.kind === "ahead" && t.reason === "backward"), JSON.stringify(out.trace));
  }
});

test("先から引いた経路には向き直しの誘導点を挟まない", async () => {
  // ⚠️ 近い角を通り過ぎたので、戻る形（右・右）になるのは当然。最初の動きは十分先
  const fetch = wholeOnly((b, n) => (n === 1 ? nearTurn(b.from, 60) : straightTo(b, ["straight", "turnRight", "turnRight"])));
  const out = await S.simulateReroute({ route: northRoute(2), legs: NEAR_DEST, position: POS, heading: 0,
                                        speed: 11.1, bike: { displacement: "large" }, fetchRoute: fetch });
  assert.strictEqual(fetch.calls.length, 2, "誘導点を挟んで引き直した: " + JSON.stringify(out.trace));
  assert.strictEqual(out.strategy, "whole");
  assert.ok(out.route.aheadMeters > 0, "先から引いた印が無い");
});

test("繋いだ先の曲がりが近すぎるなら、繋がずに全体を引き直す", async () => {
  // 戻る道は40m・曲がり無し。繋いだ先（元の経路）の曲がりが40m 先になる
  const short = (b) => ({ ...straightTo(b), lengthMeters: 40,
    steps: [{ maneuver: "straight", distanceMeters: 40, durationSeconds: 4, beginIndex: 0, endIndex: 10 },
            { maneuver: "none", isLegEnd: true, distanceMeters: 0, beginIndex: 10, endIndex: 10 }] });
  const route = northRoute();
  const run = (speed) => {
    const fetch = fakeFetch((b, n) => (n === 1 ? short({ ...b, from: [139.0, route.points[route.steps[2].beginIndex][1] - 40 / 111_195] })
      : straightTo(b)));
    return S.simulateReroute({ route, legs: [leg(35.045)], position: [139.0003, route.points[route.steps[2].beginIndex][1] - 40 / 111_195],
                               heading: 0, speed, bike: { displacement: "large" }, fetchRoute: fetch });
  };
  const moving = await run(11.1);
  assert.strictEqual(moving.strategy, "whole", JSON.stringify(moving.trace));
  assert.ok(moving.trace.some((t) => t.kind === "rejoin" && t.tooSoon), "近すぎる理由を残していない");
  const stopped = await run(0);
  assert.strictEqual(stopped.strategy, "rejoin", "止まっているのに繋がなかった");
  // ⚠️ 戻る道自身に曲がりがあるなら、そちらは先から引いて避ける（繋ぐのはやめない）
  const step = (maneuver, distanceMeters, isLegEnd = false) => ({ maneuver, distanceMeters, isLegEnd });
  const withTurn = { steps: [step("straight", 20), step("turnLeft", 20), step("none", 0, true)] };
  assert.strictEqual(S.rejoinTurnsTooSoon(withTurn, withTurn, 11.1), false, "戻る道自身の曲がりで繋ぐのをやめた");
  // 繋いだ先の曲がりが十分先なら繋ぐ
  const plain = { steps: [step("straight", 40), step("none", 0, true)] };
  const far = { steps: [step("straight", 400), step("turnRight", 1000), step("none", 0, true)] };
  assert.strictEqual(S.rejoinTurnsTooSoon(plain, far, 11.1), false, "繋いだ先の曲がりが400m 先なのに繋がない");
});

test("継いだ経路は点の番号・距離・区切りを付け替える", () => {
  const original = nearTurn(POS, 60);
  const plan = S.aheadPlan(original, 11.1);
  assert.ok(plan, "計画が無い");
  assert.strictEqual(plan.prefix.length, 7, "頭の線は角まで（10m ごと7点）");
  const shifted = { ...straightTo({ from: plan.origin, to: [139.001, 35.02] }),
                    classSpans: [{ roadClass: "tertiary", begin: 0, end: 10, meters: 500 }] };
  const joined = S.joinAhead(plan, shifted, original).route;
  assert.ok(joined, "継げない");
  assert.strictEqual(joined.points.length, 7 + 11);
  assert.deepStrictEqual(joined.steps.map((s) => [s.beginIndex, s.endIndex]), [[0, 17], [17, 17]], "点の番号を付け替えていない");
  assert.strictEqual(joined.lengthMeters, shifted.lengthMeters + 150, "継いだ長さを足していない");
  assert.strictEqual(joined.aheadMeters, 150);
  assert.deepStrictEqual(joined.classSpans.map((sp) => [sp.roadClass, sp.begin, sp.end]),
                         [["secondary", 0, 7], ["tertiary", 7, 17]], "区切りを付け替えていない");
});

// MARK: 画面と窓口の配線

const fs = require("fs");
const path = require("path");
const read = (...p) => fs.readFileSync(path.join(__dirname, "..", ...p), "utf8");

test("画面は、出ている案の線と行き先の並びと外れた地点を窓口へ送る", () => {
  const html = read("public", "valhalla.html");
  assert.ok(html.includes("await fetch(\"/api/valhalla/reroute\""), "引き直しの窓口を呼んでいない");
  // ⚠️ **画面の線をそのまま送る。** サーバで引き直すと、画面の案と違う経路から外れたことになる
  assert.ok(html.includes("route:{ points:base.points, steps:base.steps,"), "画面の案の線を送っていない");
  assert.ok(html.includes("heading: checked(\"rrNoHeading\") ? null : rr.heading,"), "向きが取れないときに null を送っていない");
  // ⚠️ 置いている間の地図のクリックは、経由地を足さない
  assert.ok(html.includes("if (rr.placing) rrPlaceAt(p);\n    else addPoint(p);"), "置いている間も経由地を足している");
  // 行き先の並び: 手で置いた経由地 → 楽しい道の中継点（通るだけ・おすすめ道路）→ 終点
  assert.ok(html.includes("return [...hand, ...auto, { ...common, destination:state.to, isUserWaypoint:true,"),
    "行き先の並びがサーバの経由地の順と違う");
  assert.ok(/const auto = \(r\.autoVias \|\| \[\]\)\.map\(\(p, i\) => \(\{ \.\.\.common, destination:p,\s+isUserWaypoint:false, isRoadCourse:true,/.test(html),
    "楽しい道の中継点を「通るだけ・おすすめ道路」にしていない（作り分けが引き継がれない）");
});

test("手で置いた経由地は既定で立ち寄り先として引く（アプリの立ち寄り先と同じ）", () => {
  const html = read("public", "valhalla.html");
  assert.strictEqual((html.match(/vias:state\.vias, stopAt:viaStopAt\(\),/g) || []).length, 2,
    "ふつう・楽しい道の両方で止まる場所を送っていない");
  assert.ok(html.includes("else { state.vias.push(p); state.viaStops.push(true); }"), "経由地の既定が立ち寄るでない");
  assert.ok(html.includes("const viaStopAt = () => state.vias.map((_, i) => i).filter((i) => state.viaStops[i] !== false);"));
});

test("速さは画面が km/h で送り、窓口が m/s にして引き直しに渡す（止まっていれば0・分からなければ送らない）", () => {
  // ⚠️ 近すぎる曲がりを避けるかは速さで決まる（アプリは CLLocation の m/s）
  const html = read("public", "valhalla.html");
  assert.ok(html.includes("...(checked(\"rrNoHeading\") ? { speedKmh:0 } : val(\"rrSpeed\") !== \"\" ? { speedKmh:Number(val(\"rrSpeed\")) } : {}),"),
    "画面が速さを送っていない（止まっているときは0・分からなければ送らない）");
  const speedBox = (html.match(/<select id="rrSpeed">[\s\S]*?<\/select>/) || [""])[0];
  assert.ok(speedBox.includes("<option value=\"40\" selected>40km/h</option>"), "既定の速さが時速40km でない");
  assert.ok(speedBox.includes("<option value=\"\">分からない</option>"), "速さが分からない場合を選べない");
  const server = read("server.js");
  const at = server.indexOf("app.post(\"/api/valhalla/reroute\"");
  const body = server.slice(at, server.indexOf("\n});", at));
  assert.ok(body.includes("speed: Number.isFinite(speedKmh) && speedKmh >= 0 ? speedKmh / 3.6 : null,"), "窓口が速さを m/s にして渡していない");
  assert.ok(body.includes("const { route, legs, position, heading, speedKmh,"), "窓口が速さを受け取っていない");
});

test("窓口はアプリと同じ引き方で1本ずつ引き、楽しい道の案は通した中継点を返す", () => {
  const server = read("server.js");
  const at = server.indexOf("app.post(\"/api/valhalla/reroute\"");
  assert.ok(at > 0, "引き直しの窓口が無い");
  const body = server.slice(at, server.indexOf("\n});", at));
  assert.ok(body.includes("const asked = routeOptionsFromBody(body, { restrictionsFor });"), "アプリと同じ関数で条件を作っていない");
  // SA/PA に寄る側を合わせるのも、経路サーバと同じ（岡崎SA・2026-12-30）
  assert.ok(body.includes("const { from, to, opts } = await alignSapa(body.from, body.to, asked, rejoin);"), "SA/PA に寄る側を合わせていない");
  // 画面で変えた排気量ごとの数値（`tuning`）だけはアプリの条件の上に重ねる（変えていなければ null）
  // ⚠️ 経路サーバ（`service/lib/buildRoute.js`）と同じ口を通す。別に引くと、画面だけUターンする
  assert.ok(body.includes("await uTurnFree.drawForReroute(from, to, { ...opts, tuning },"), "アプリと同じ引き方でない");
  assert.ok(body.includes("routeWithValhallaSegmented, { rejoin });"), "繋ぐ所の候補を渡していない");
  assert.ok(body.includes("return rejoinIndex == null ? drawn : { ...drawn, rejoinIndex };"), "どこに繋いだかを返していない");
  assert.ok(body.includes("heading: Number.isFinite(heading) ? heading : null,"), "向きの無い依頼を受けられない");
  assert.ok(server.includes("r.autoVias = refined.picked.waypoints;"), "楽しい道の案が中継点を返していない");
});

// MARK: 実際の経路で（Valhalla）

const { routeOptionsFromBody } = require("../../service/lib/buildRoute");
const { routeWithValhallaSegmented } = require("../lib/segmentedRoute");
const uTurnFree = require("../lib/uTurnFree");
const { BASE } = require("../lib/valhallaRoute");

async function up() {
  try {
    const r = await fetch(`${BASE}/status`, { signal: AbortSignal.timeout(2000) });
    return r.ok;
  } catch (e) { return false; }
}

test("実際の経路: 先が長ければ繋ぎ、元の続きはそのまま・立ち寄り先の手前なら全体を引き直す（Valhalla）", async (t) => {
  if (!(await up())) return t.skip(`Valhalla が居ない（${BASE}）`);
  const restrictionsFor = async () => ({ restrictions: [], prefectures: [] });
  const fetchRoute = async (body) => {
    const { route, rejoinIndex } = await uTurnFree.drawForReroute(body.from, body.to, routeOptionsFromBody(body, { restrictionsFor }),
      routeWithValhallaSegmented, { rejoin: uTurnFree.sanitizeRejoin(body.rejoin) });
    return rejoinIndex == null ? route : { ...route, rejoinIndex };
  };
  const from = [139.5656, 35.7897], to = [139.0850, 35.9920], via = [139.35, 35.85];
  const route = await fetchRoute({ from, to, vias: [via], stopAt: [0], displacement: "large", arriveOnNearSide: true });
  const legs = [{ destination: via, isUserWaypoint: true }, { destination: to, isUserWaypoint: true }];
  const stopStep = route.steps.findIndex((s) => s.isLegEnd);
  assert.ok(stopStep > 0 && stopStep < route.steps.length - 1, "材料が悪い: 立ち寄り先で区間が分かれていない");
  const aside = (k) => {
    const p = route.points[k];
    const brg = S.bearing(p, route.points[k + 1]);
    return { pos: S.pointFrom(p, (brg + 90) % 360, 120), heading: Math.round(brg) };
  };

  // 走り出してすぐ外れた
  const a = aside(200);
  const early = await S.simulateReroute({ route, legs, position: a.pos, heading: a.heading,
                                          bike: { displacement: "large" }, fetchRoute });
  assert.strictEqual(early.strategy, "rejoin", JSON.stringify(early.trace));
  // 繋いだ指示の次の角から先は、元の経路のまま
  const tail = route.points.slice(route.steps[early.trace.find((x) => x.kind === "rejoin").rejoinAt + 1].beginIndex);
  assert.deepStrictEqual(early.route.points.slice(-tail.length), tail, "元の続きの線が変わっている");
  assert.strictEqual(early.route.steps.filter((s) => s.isLegEnd).length, 2, "立ち寄り先の到着が消えた／合流点で到着と言う");

  // 立ち寄り先の少し手前（400m 先に立ち寄り先がある）で外れた
  let k = route.steps[stopStep].beginIndex, left = 0;
  while (left < 250) { left += S.lengthOf(route.points.slice(k - 1, k + 1)); k--; }
  // ⚠️ 横へ離さない。離すと、立ち寄り先を出たあとの道のほうが近くなる
  const b = { pos: route.points[k], heading: Math.round(S.bearing(route.points[k], route.points[k + 1])) };
  const calls = [];
  const near = await S.simulateReroute({ route, legs, position: b.pos, heading: b.heading,
    bike: { displacement: "large" }, fetchRoute: (body) => { calls.push(body); return fetchRoute(body); } });
  assert.ok(near.trace.some((x) => x.kind === "rejoinSkipped" && x.reason === "legEnd"), JSON.stringify(near.trace));
  assert.deepStrictEqual(calls[0].stopAt, [0], "全体の引き直しで立ち寄り先を止まる場所にしていない");
  assert.ok(["whole", "nudged", "trimmed"].includes(near.strategy), near.strategy);
});
