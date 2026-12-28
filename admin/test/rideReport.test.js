"use strict";
const test = require("node:test"), assert = require("node:assert");
const { report, judgeMiss, sideOf, nearLine, countUTurns, plannedUTurnsOf } = require("../lib/rideReport");
const { ahead } = require("../lib/rideStray");

// 南から北へ600m走り、右へ曲がって600m。1秒に10m
const A = [35.7, 139.75], B = ahead(A, 0, 600), C = ahead(B, 90, 600);
const fill = (a, b, n) => Array.from({ length: n }, (_, i) => [a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n]);
const LINE = [...fill(A, B, 60), ...fill(B, C, 60), C];
const step = (maneuver, at, begin, end, more = {}) => ({ maneuver, instruction: "", meters: 600, seconds: 60, lat: at[0], lng: at[1], begin, end: LINE[end], legEnd: false, crossing: null, road: null, ...more });
const ROUTE = { t: 100, meters: 1200, seconds: 120, line: LINE, steps: [step("depart", A, 0, 60), step("turn-right", B, 60, 120, { legEnd: true, crossing: "右角" })] };
const ticksOf = (line, from = 100, route = 0, cornerAt = 60) => line.map((p, i) => [from + i, p[0], p[1], 36, 0, route, i < cornerAt ? 0 : 1, 0, 0, 0]);
const voice = (t, text, seconds = 3, more = {}) => ({ t, end: t + seconds, text, read: text, cut: false, askedAt: t, ...more });
const make = (over = {}) => ({ began: 100, arrived: 220, ticks: ticksOf(LINE), voices: [], dropped: [], routes: [ROUTE], notes: [], log: [], ...over });
const rightTurn = (voices) => report(make({ voices })).turns[0];

test("曲がる向き", () => {
  assert.equal(sideOf("turn-slight-left"), "left"); assert.equal(sideOf("ramp-right"), "right"); assert.equal(sideOf("uturn-left"), "uturn"); assert.equal(sideOf("straight"), null);
});

test("曲がった時刻は、角にいちばん近づいた時刻（指示の始まりで曲がる）", () => {
  const t = rightTurn([]);
  assert.equal(t.t, 160); assert.equal(t.side, "right"); assert.equal(t.crossing, "右角"); assert.equal(t.step, 1);
});

test("声が間に合った・遅い・無い", () => {
  // 10文字・3秒の声。「右」は8文字目＝2.4秒で聞き終える
  assert.deepEqual([rightTurn([voice(150, "まもなく信号を右です")]).verdict, rightTurn([voice(150, "まもなく信号を右です")]).before], ["ok", 7.6]);
  assert.equal(rightTurn([voice(156, "まもなく信号を右です")]).verdict, "late");
  // 曲がったあとに聞き終える
  assert.equal(rightTurn([voice(158, "まもなく信号を右です")]).before, -0.4);
  assert.equal(rightTurn([]).verdict, "none");
});

test("何度も言ったら、いちばん後の声で見る", () => {
  const t = rightTurn([voice(138, "200メートル先、右です"), voice(150, "まもなく信号を右です")]);
  assert.deepEqual([t.voice, t.before], ["まもなく信号を右です", 7.6]);
});

test("文の終わりではなく、曲がる向きを聞き終えた時刻で見る", () => {
  // 向きのあとに「手前の道です」が続く。文は角を過ぎてから終わるが、向きは4秒前に聞けている
  const t = rightTurn([voice(154, "まもなく右です、手前の道です、注意", 6.8)]);
  assert.deepEqual([t.verdict, t.before], ["ok", 4]);
});

test("次の角の声を、この角の声と間違えない", () => {
  // 案内は角の少し手前（158秒）で次へ進む。そこで言った「150メートル先、信号を右折です」は次の角のこと
  const ticks = ticksOf(LINE, 100, 0, 58), judge = (voices) => report(make({ ticks, voices })).turns[0];
  const own = voice(150, "まもなく信号を右です"), next = voice(158, "150メートル先、信号を右折です");
  assert.deepEqual([judge([own, next]).voice, judge([own, next]).verdict], [own.text, "ok"]);
  assert.equal(judge([next]).verdict, "none");
  // 言う間が無く、次へ進むときにまとめて言った「まもなく」は、この角の声（間に合ってはいない）
  assert.deepEqual([judge([voice(158, "まもなく信号を右です"), next]).verdict, judge([voice(158, "まもなく信号を右です"), next]).before], ["late", -0.4]);
  // この角の声がもうあるなら、次へ進むときの「まもなく」は次の角
  assert.equal(judge([own, voice(158, "まもなく信号を右です")]).before, 7.6);
  // 遅れて言い始めても、頼んだのが前なら、この角の声
  assert.equal(judge([voice(158.5, "まもなく信号を右です", 3, { askedAt: 157 })]).before, -0.9);
});

test("指示が次へ進むのが遅れても、角を通った時刻で見る", () => {
  assert.equal(report(make({ ticks: ticksOf(LINE, 100, 0, 70) })).turns[0].t, 160);
});

test("向きの違う声・古すぎる声・言い始めで切れた声・曲がったあとの声は数えない", () => {
  for (const v of [voice(150, "まもなく信号を左です"), voice(120, "300メートル先、右です"), voice(150, "右です", 0.2, { cut: true, seconds: 1 }), voice(161, "右です")]) assert.equal(rightTurn([v]).verdict, "none", v.text);
  // 途中で切れても、向きまで言えていれば数える
  assert.equal(rightTurn([voice(150, "まもなく信号を右です、すぐ左です", 2.2, { cut: true, seconds: 4 })]).verdict, "ok");
});

test("走らなかった角は数えない", () => {
  const o = report(make({ ticks: ticksOf(LINE).slice(0, 40), arrived: null }));
  assert.equal(o.turns.length, 0); assert.equal(o.summary.arrived, false); assert.equal(o.summary.seconds, 39);
});

test("まとめの数", () => {
  const { summary } = report(make({ voices: [voice(101, "案内を開始します", 1, { cut: true }), voice(150, "まもなく信号を右です")], dropped: [{ t: 155, text: "まもなく信号を右です" }, { t: 130, text: "通りです" }, { t: 131, text: "左端の車線へ" }] }));
  assert.deepEqual([summary.seconds, summary.turns, summary.noVoice, summary.late, summary.voices, summary.cut, summary.arrived], [120, 1, 0, 0, 2, 1, true]);
  assert.ok(Math.abs(summary.meters - 1200) <= 2);
  // 10秒以内の同じ文を捨てるのは決まりどおりなので、捨てた数に入れない
  assert.equal(summary.dropped, 2);
});

test("長い無言", () => {
  const o = make({ arrived: 900, voices: [voice(110, "右です"), voice(500, "左です")] });
  assert.deepEqual(report(o).quiet, [{ t: 113, seconds: 387 }, { t: 503, seconds: 397 }]);
  assert.deepEqual(report(make()).quiet, []);
});

test("線の近く", () => {
  assert.ok(nearLine(ahead(LINE[30], 90, 10), LINE, 15)); assert.ok(!nearLine(ahead(LINE[30], 90, 25), LINE, 15));
  // 点の間が長くても、線の途中で見る
  assert.ok(nearLine(LINE[30], [A, B], 5));
});

// 角をまっすぐ行き、引き直した道で右の道へ戻る
const D = ahead(B, 0, 300), E = ahead(D, 90, 300), F = ahead(B, 90, 300);
const BACK = [...fill(D, E, 30), ...fill(E, F, 30), ...fill(F, C, 30), C];
const back = (over = {}) => ({ t: 190, meters: 900, seconds: 90, line: BACK, steps: [step("depart", D, 0, 30), step("turn-right", E, 30, 60), step("turn-left", F, 60, 90, { legEnd: true })], rejoinIndex: null, ...over });
const missed = (route = back()) => {
  const until = [...LINE.slice(0, 60), ...fill(B, D, 30)];
  return make({
    arrived: 280, routes: [ROUTE, route],
    ticks: [...ticksOf(until, 100, 0, 999), ...BACK.map((p, i) => [190 + i, p[0], p[1], 36, 0, 1, i < 30 ? 0 : i < 60 ? 1 : 2, 0, 0, 0])],
    notes: [{ t: 160, kind: "stray", text: "曲がらずにまっすぐ行った" }, { t: 187, kind: "rerouting", text: "引き直しを始めた" }, { t: 190, kind: "rerouting", text: "引き直しが終わった" }, { t: 195, kind: "notice", text: "新しい経路に乗った" }],
  });
};

test("引き直し: 待った秒・元の道に戻るまで", () => {
  const [r] = report(missed()).reroutes;
  assert.equal(r.waited, 3); assert.equal(r.uTurns, 0);
  // 300m 東へ・300m 南へ走って、元の道に戻る（15m 手前から近いとみなす）
  assert.ok(Math.abs(r.back.meters - 590) <= 15, String(r.back.meters));
});

test("元の道を横切っただけでは、戻ったとみなさない", () => {
  // 角の先300m から南へ走り、元の道を横切って300m 先まで行く
  const S = ahead(F, 180, 300), line = [...fill(D, E, 30), ...fill(E, S, 60), S];
  const o = missed(); o.routes[1] = back({ line });
  o.ticks = [...o.ticks.filter((k) => k[5] === 0), ...line.map((p, i) => [190 + i, p[0], p[1], 36, 0, 1, 0, 0, 0, 0])];
  assert.equal(report(o).reroutes[0].back, null);
});

const withUTurn = (line, uAt) => back({ line, steps: [step("depart", D, 0, 30), { ...step("uturn-right", uAt, 30, 60), end: line[60] }, { ...step("turn-left", F, 60, 90, { legEnd: true }), end: line[90] }] });
test("引き直しの Uターンを数える。もとの経路にもあった Uターンは数えない", () => {
  // 北へ300m行って折り返す
  const N = ahead(D, 0, 300), line = [...fill(D, N, 30), ...fill(N, D, 30), ...fill(D, B, 30), B];
  const o = missed(withUTurn(line, N));
  assert.equal(report(o).summary.rerouteUTurns, 1);
  // 同じ所で折り返す経路が、はじめから案内されていた
  const before = [...fill(A, N, 30), ...fill(N, B, 30), ...fill(B, C, 30), C];
  o.routes = [{ ...ROUTE, line: before, steps: [step("depart", A, 0, 30), { ...step("uturn-right", N, 30, 60), end: before[60] }, { ...step("turn-left", B, 60, 90, { legEnd: true }), end: before[90] }] }, o.routes[1]];
  const s = report(o).summary;
  assert.equal(s.planned.uTurns, 1); assert.equal(s.rerouteUTurns, 0);
  // 予定に入っている、信号で止まる時間（古い経路サーバの答えには無い）
  assert.equal(s.planned.signalSeconds, 0);
  o.routes[0].signalSeconds = 36;
  assert.equal(report(o).summary.planned.signalSeconds, 36);
});

test("はじめの経路の Uターンは、ルート作りと同じ数え方", () => {
  // 角の手前まで行き、来た道を戻る線。指示は「右」だけ（Uターンとは付かない）
  const N = ahead(A, 0, 300), line = [...fill(A, N, 30), ...fill(N, A, 30), ...fill(A, D, 30), D];
  const turned = (road, stop = D) => ({ ...ROUTE, line, steps: [step("depart", A, 0, 30, { road: "中央通り／437" }), step("turn-right", N, 30, 90, { road }),
    step("straight", stop, stop === N ? 30 : 90, 90, { legEnd: true, end: stop })] });
  assert.equal(countUTurns(turned("中央通り")).length, 1);
  assert.equal(plannedUTurnsOf(turned("中央通り")).length, 1);
  // 名前の違う道へ出る・名前の無い道を回る（駅前の広場など）は、Uターンと言わない
  assert.equal(plannedUTurnsOf(turned("駅前通り")).length, 0); assert.equal(plannedUTurnsOf(turned(undefined)).length, 0);
  // 立ち寄り先で向きを変えるのは数えない
  assert.equal(plannedUTurnsOf(turned("中央通り", N)).length, 0);
});

test("曲がり損ねの見立て", () => {
  const o = missed(); o.report = report(o);
  const m = judgeMiss(o, 1);
  assert.deepEqual([m.happened, m.reroutes, m.uTurns, m.blind, m.waited, m.settled, m.joined], [true, 1, 0, 30, 3, 35, false]);
  // 外れてから30秒 ＋ 新しい道90秒 − 曲がれたときの残り60秒
  assert.equal(m.addedSeconds, 60);
  // 引き直したあとの、声の無い角
  assert.deepEqual(m.bad.map((b) => [b.side, b.verdict]), [["right", "none"], ["left", "none"]]);
  assert.deepEqual(judgeMiss({ ...make(), notes: [{ t: 1, kind: "event", text: "ここでは起こせない" }], report: {} }, 1), { happened: false, why: "ここでは起こせない" });
});
