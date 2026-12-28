"use strict";
/**
 * rideReport.js — 走行シミュレーターの見立て。navsim（アプリの案内のコード）が出した「起きたこと」を読んで、
 * 乗る人が困る所を数える。**案内の決まりはここに書かない**（何を言うべきかではなく、何が起きたか）。
 *
 * 入力の並び（ticks の1行）: [秒, 緯度, 経度, 時速km, 向き, 経路の番号, いまの指示の番号, 曲がるまでm, 外れているか, 残りm]
 */
const { uTurnSpots, plannedUTurns } = require("./uTurnFree");
const { meters } = require("./rideStray");

const T = 0, LAT = 1, LNG = 2, KMH = 3, ROUTE = 5, STEP = 6, OFF = 8, LEFT = 9;
/** 曲がる向き → 声に入っているはずの語 */
const WORD = { left: /左/, right: /右/, uturn: /Uターン/ };
const sideOf = (m) => (/^uturn/.test(m) ? "uturn" : /left$/.test(m) ? "left" : /right$/.test(m) ? "right" : null);
/** 曲がる向きを聞き終えてから曲がるまでの秒。これより短いと、聞いてから間に合わない */
const LATE_SECONDS = 2;
/** 曲がる前のこの秒の中に、直前の声があるはず */
const NEAR_SECONDS = 25;
/** 声の無い長さ（秒）。これを超えたら出す（案内が止まったように聞こえる） */
const QUIET_SECONDS = 300;
/** 元の道に戻ったとみなす近さ（m）と、続く秒 */
const BACK_METERS = 15, BACK_TICKS = 5;

const point = (k) => [k[LAT], k[LNG]];

/** 線の近くにいるか（線の点の間は10m以下に割ってある前提にしない） */
function nearLine(p, line, limit) {
  const k = Math.cos(p[0] * Math.PI / 180) * 111320;
  for (let i = 1; i < line.length; i++) {
    const ax = (line[i - 1][1] - p[1]) * k, ay = (line[i - 1][0] - p[0]) * 111320, bx = (line[i][1] - p[1]) * k, by = (line[i][0] - p[0]) * 111320;
    const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy, t = l ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l)) : 0;
    if (Math.hypot(ax + dx * t, ay + dy * t) <= limit) return true;
  }
  return false;
}

/** 経路を、Uターンを数える部品（lib/uTurnFree.js）の形にする */
const forCounting = (route) => ({
  points: route.line.map(([lat, lng]) => [lng, lat]), distanceMeters: route.meters,
  steps: route.steps.map((s) => ({ maneuver: s.maneuver, beginIndex: s.begin, isLegEnd: s.legEnd, names: s.road ? s.road.split("／") : [] })),
});
const stopsOf = (route) => route.steps.filter((s) => s.legEnd).map((s) => [s.end[1], s.end[0]]);
const countUTurns = (route) => uTurnSpots(forCounting(route), stopsOf(route), Infinity);
/**
 * はじめの経路の Uターン。⚠️ **ルート作り（経路サーバ）と同じ数え方にする。** `countUTurns` は引き直しのために見逃さないほうへ
 * 倒してあり、駅前の広場を回るだけでも数える（上野駅前。Uターンではないのに「はじめの経路に Uターン 1」と出ていた）
 */
const plannedUTurnsOf = (route) => {
  const away = countUTurns(route).map((u) => u.meters);   // 立ち寄り先で向きを変えるのは数えない
  return plannedUTurns(forCounting(route)).filter((u) => away.includes(u.meters));
};
/** もとの経路にもあった Uターンとみなす近さ（m） */
const SAME_UTURN_METERS = 60;

/** 曲がった所をいつ通ったか。⚠️ 指示の向き（maneuver）は、その指示の道の**始まり**で曲がる向き */
function passedTurns(o) {
  const turns = [];
  o.routes.forEach((route, r) => {
    const ticks = o.ticks.filter((k) => k[ROUTE] === r);
    if (!ticks.length) return;
    route.steps.forEach((step, i) => {
      const side = sideOf(step.maneuver);
      if (!side || !i) return;
      const from = ticks.findIndex((k) => k[STEP] === i - 1);
      if (from < 0) return;
      // 指示が次へ進んだ少し後まで見て、いちばん近づいた時刻
      const to = ticks.findIndex((k, n) => n > from && k[STEP] >= i), end = to < 0 ? ticks.length : Math.min(ticks.length, to + 20);
      const next = to < 0 ? Infinity : ticks[to][T];   // 案内が、この角の次へ進んだ時刻
      let best = null;
      for (let n = from; n < end; n++) { const d = meters(point(ticks[n]), [step.lat, step.lng]); if (!best || d < best.meters) best = { meters: d, t: ticks[n][T], kmh: ticks[n][KMH] }; }
      if (!best || best.meters > 30) return;
      turns.push({ t: best.t, kmh: best.kmh, route: r, step: i, side, maneuver: step.maneuver, crossing: step.crossing || null, road: step.road || null, lat: step.lat, lng: step.lng, next });
    });
  });
  return turns.sort((a, b) => a.t - b.t);
}

/**
 * 曲がる向きを聞き終える時刻。声の長さ（`seconds`＝切れなかったときの長さ）を字数で割り振る。言えていなければ null。
 * ⚠️ 文の終わりで見ないこと。「50メートル先、交差点を右です、手前の道です」は「右」で間に合っている
 */
function heardAt(voice, side) {
  const m = WORD[side].exec(voice.text);
  if (!m) return null;
  const at = voice.t + (voice.seconds ?? voice.end - voice.t) * (m.index + m[0].length) / voice.text.length;
  return voice.cut && at > voice.end ? null : at;
}

/** 曲がり角ごとに、直前の声が間に合ったか */
function judgeTurns(o) {
  const turns = passedTurns(o);
  return turns.map(({ next, ...turn }) => {
    const near = o.voices.filter((v) => v.t <= turn.t && v.end >= turn.t - NEAR_SECONDS && heardAt(v, turn.side) != null);
    // ⚠️ 案内は角の25m手前で次へ進む。そこから先に頼んだ声は、次の角の声（「150メートル先、信号を右折です」）
    let mine = near.filter((v) => v.askedAt < next);
    // 言う間が無くて、次へ進むときにまとめて言った「まもなく」だけは、この角の声
    if (!mine.length) mine = near.filter((v) => v.askedAt === next && v.text.startsWith("まもなく")).slice(0, 1);
    const last = mine[mine.length - 1] || null;
    const before = last ? Math.round((turn.t - heardAt(last, turn.side)) * 10) / 10 : null;
    return { ...turn, voice: last ? last.text : null, before, verdict: !last ? "none" : before < LATE_SECONDS ? "late" : "ok" };
  });
}

/** いちばん長い、声の無い間 */
function quietSpans(o, limit = QUIET_SECONDS) {
  if (!o.ticks.length) return [];
  const spans = []; let from = o.began;
  const end = o.arrived ?? o.ticks[o.ticks.length - 1][T];
  for (const v of [...o.voices.filter((v) => v.t < end), { t: end, end }]) {
    if (v.t - from > limit) spans.push({ t: from, seconds: Math.round(v.t - from) });
    from = Math.max(from, v.end);
  }
  return spans;
}

/** 引き直しごとに: 待った秒・新しい道の Uターンの数・元の道に戻るまで */
function judgeReroutes(o) {
  const first = o.routes[0], before = countUTurns(first).map((u) => [u.block[1], u.block[0]]);
  return o.routes.slice(1).map((route, i) => {
    const started = o.notes.filter((n) => n.kind === "rerouting" && n.text === "引き直しを始めた" && n.t <= route.t).pop();
    // ⚠️ もとの経路にもあった Uターンは数えない（引き直しのせいではない）
    const uTurns = countUTurns(route).filter((u) => !before.some((b) => meters(b, [u.block[1], u.block[0]]) <= SAME_UTURN_METERS));
    const until = o.routes[i + 2] ? o.routes[i + 2].t : Infinity;
    const after = o.ticks.filter((k) => k[T] >= route.t && k[T] < until);
    let run = 0, back = null; const length = [0];
    for (let n = 0; n < after.length && !back; n++) {
      if (n) length[n] = length[n - 1] + meters(point(after[n - 1]), point(after[n]));
      run = nearLine(point(after[n]), first.line, BACK_METERS) ? run + 1 : 0;
      const k = n - BACK_TICKS + 1;   // 続けて近かった、その始まり
      if (run >= BACK_TICKS) back = { t: after[k][T], seconds: Math.round(after[k][T] - route.t), meters: Math.round(length[k]) };
    }
    const at = o.ticks.filter((k) => k[T] <= route.t).pop();
    return { t: route.t, waited: started ? Math.round((route.t - started.t) * 10) / 10 : null, uTurns: uTurns.length, uTurnAt: uTurns.map((u) => Math.round(u.meters)),
             joined: route.rejoinIndex ?? null, back, meters: route.meters, minutes: Math.round(route.seconds / 60), lat: at ? at[LAT] : null, lng: at ? at[LNG] : null };
  });
}

/** 言わずに捨てた文。⚠️ 10秒以内の同じ文を捨てるのは決まりどおりなので、分けて数える */
function judgeDropped(o) {
  return o.dropped.map((d) => ({ ...d, same: o.voices.some((v) => v.text === d.text && Math.abs(v.askedAt - d.t) <= 10) }));
}

/** 1回曲がり損ねた走りの見立て（まとめて確かめるとき）。step … 曲がるはずだった指示の番号 */
function judgeMiss(o, step) {
  const at = o.notes.find((n) => n.kind === "stray");
  if (!at) return { happened: false, why: (o.notes.find((n) => n.kind === "event") || { text: "起きなかった" }).text };
  const { reroutes, turns } = o.report, on = o.notes.find((n) => n.t > at.t && (n.text === "新しい経路に乗った" || n.kind === "uturn"));
  const last = reroutes[reroutes.length - 1], rest = o.routes[0].steps.slice(step).reduce((s, x) => s + x.seconds, 0);
  return {
    happened: true, did: at.text, reroutes: reroutes.length, waited: reroutes[0] ? reroutes[0].waited : null,
    // 外れてから、新しい案内が出るまで
    blind: reroutes[0] ? Math.round(reroutes[0].t - at.t) : null,
    uTurns: reroutes.reduce((s, r) => s + r.uTurns, 0), backward: o.notes.filter((n) => n.kind === "uturn").length,
    settled: on ? Math.round(on.t - at.t) : null,
    // 予定の時間で比べる（外れてからの分 ＋ 新しい経路の残り − 曲がれたときの残り）
    addedSeconds: last ? Math.round(last.t - at.t + o.routes[o.routes.length - 1].seconds - rest) : null,
    bad: turns.filter((t) => t.t > at.t && t.verdict !== "ok").map((t) => ({ verdict: t.verdict, crossing: t.crossing, side: t.side, before: t.before, voice: t.voice })),
    joined: reroutes.some((r) => r.joined != null) || o.log.some((l) => /外れた分だけ引き直して/.test(l.text)),
    error: (o.notes.find((n) => n.kind === "error") || {}).text || null,
  };
}

function report(o) {
  const turns = judgeTurns(o), reroutes = judgeReroutes(o), dropped = judgeDropped(o), quiet = quietSpans(o);
  const ridden = o.ticks.slice(1).reduce((s, k, i) => s + meters(point(o.ticks[i]), point(k)), 0);
  return {
    summary: {
      seconds: Math.round((o.arrived ?? o.ticks[o.ticks.length - 1]?.[T] ?? o.began) - o.began), meters: Math.round(ridden), arrived: o.arrived != null,
      planned: { seconds: o.routes[0].seconds, signalSeconds: o.routes[0].signalSeconds || 0, meters: o.routes[0].meters, uTurns: plannedUTurnsOf(o.routes[0]).length },
      turns: turns.length, noVoice: turns.filter((t) => t.verdict === "none").length, late: turns.filter((t) => t.verdict === "late").length,
      voices: o.voices.length, cut: o.voices.filter((v) => v.cut).length, dropped: dropped.filter((d) => !d.same).length,
      reroutes: reroutes.length, rerouteUTurns: reroutes.reduce((s, r) => s + r.uTurns, 0), riddenUTurns: o.notes.filter((n) => n.kind === "uturn").length,
    },
    turns, reroutes, dropped, quiet,
  };
}

module.exports = { report, judgeMiss, sideOf, passedTurns, judgeTurns, judgeReroutes, judgeDropped, quietSpans, nearLine, countUTurns, plannedUTurnsOf, LATE_SECONDS, NEAR_SECONDS, QUIET_SECONDS };
