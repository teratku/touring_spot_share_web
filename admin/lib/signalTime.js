/**
 * admin/lib/signalTime.js
 *
 * **信号で止まる時間を、所要時間に足す**（利用者の判断 2026-12-28「信号1つに12秒足す案で進める」）。
 *
 * 【なぜ要るか】
 * 利用者の実走（12/27 夜・67km）で、予定92分に対して実際は約140分だった。動いているあいだの速さは
 * ほぼ予定どおりで、差は止まっていた時間（約43分）。信号の数で割ると、信号の多い道（47km・193か所）でも
 * 少ない道（20km・16か所）でも1か所あたり12.3秒だった。Valhalla は信号を知らないので、
 * 予定にはこの時間が入っていない（`lib/trafficSignals.js`）。
 *
 * ⚠️ **1回の走行から出した値。** 全国77本を交通センサスの平日昼の速さと比べると、12秒を足しても
 *    まんなかの値で16%短い（足さないと40%短い）。多く足しすぎてはいない、というところまでしか分かっていない。
 *    走行が増えたら `SIGNAL_SECONDS` を直す。設計は app repo `docs/signal-time.md`
 *
 * ⚠️ **数え方を変えたら秒も出し直すこと。** 12秒は、下の数え方（5mおき・15m以内・60mまで続けて1つ）で
 *    数えた数で割った値。案内の「2つ目の信号を右です」（`signalsBefore`）は切れ目が15mで、数え方が違う
 *
 * ⚠️ **足すのは答えを作るときだけ**（`service/lib/buildRoute.js`）。経路を選ぶ・比べる中の計算には入れない
 *    （Uターンや遠回りの上限は、足さない時間で測って決めてある）
 */
"use strict";

const { isNearAny, METERS_PER_DEGREE } = require("./trafficSignals");

/** 信号1か所で見込む秒数 */
const SIGNAL_SECONDS = 12;
/** 経路からこの距離までの信号を、経路の上の信号とみる（m） */
const RADIUS_METERS = 15;
/** 経路をたどる刻み（m） */
const STEP_METERS = 5;
/** 拾った所の切れ目がこれ以下なら、同じ交差点（m）。⚠️ 大きな交差点は停止線の信号が両側にあり、間があく */
const SAME_JUNCTION_METERS = 60;
/** 近くに信号が無いとき、まとめて進む距離（m）。⚠️ `STEP_METERS` の倍数にすること（刻みがずれる） */
const SKIP_METERS = 100;

/** 信号を数えない道。⚠️ 高速の下の一般道の信号を拾ってしまう */
const NO_SIGNAL_KINDS = new Set(["expressway", "toll"]);

/**
 * 経路の上の、信号のある交差点。手前から順。
 *
 * 止まるのは交差点の手前なので、**拾い始めた所**（信号の約15m手前）を交差点の場所とする。
 * @param {number[][]} points 経路の点（[経度, 緯度]）
 * @param {Array<{begin:number, end:number, kind:string}>} kindSpans 高速・有料の区間（点の番号）
 * @returns {Array<{segment:number, meters:number}>} segment は線分の番号（points[segment]〜points[segment+1]）
 */
function junctionsOn(points, kindSpans = [], opts = {}) {
  if (!Array.isArray(points) || points.length < 2) return [];
  const near = opts.isNear || isNearAny;
  const skipped = new Uint8Array(points.length);
  for (const sp of kindSpans || []) {
    if (!NO_SIGNAL_KINDS.has(sp.kind)) continue;
    for (let i = Math.max(0, sp.begin); i < Math.min(points.length, sp.end); i++) skipped[i] = 1;
  }
  const cum = new Float64Array(points.length);
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    const cos = Math.cos(((a[1] + b[1]) / 2) * Math.PI / 180);
    cum[i] = cum[i - 1] + Math.hypot((b[0] - a[0]) * cos, b[1] - a[1]) * METERS_PER_DEGREE;
  }
  const out = [];
  const total = cum[points.length - 1];
  let segment = 0;
  let last = -Infinity;
  for (let s = 0; s < total; s += STEP_METERS) {
    while (segment < points.length - 2 && cum[segment + 1] <= s) segment++;
    const length = cum[segment + 1] - cum[segment];
    const t = length > 0 ? (s - cum[segment]) / length : 0;
    const [a, b] = [points[segment], points[segment + 1]];
    const p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    // 道に沿って進む距離は、まっすぐ測った距離より短くならない。だから、この先 SKIP_METERS のあいだに拾う所は無い
    if (!near(p, RADIUS_METERS + SKIP_METERS)) { s += SKIP_METERS - STEP_METERS; continue; }
    if (skipped[segment] || !near(p, RADIUS_METERS)) continue;
    if (s - last > SAME_JUNCTION_METERS) out.push({ segment, meters: s });
    last = s;
  }
  return out;
}

/**
 * 答えに入れる時間。**渡された経路は書き換えない。**
 *
 * ⚠️ **指示ごとの時間と合計をずらさないこと。** 画面は区間ごとの合計を足し上げて出す（`lib/realisticTime.js` と同じ）
 * ⚠️ **混みやすい区間の「余計にかかる秒」（`jamSpans`）からは、足した分を引く。** 朝夕の速さ（センサス）は
 *    信号で止まる時間も入れて測ったものなので、そのまま足すと信号の分が二重になる
 *
 * @param {{points:number[][], steps:Array, kindSpans?:Array, jamSpans?:Array, durationSeconds:number}} route
 * @returns {{count:number, stepSeconds:number[], totalSeconds:number, jamSeconds:number[]}}
 *   stepSeconds[i] は指示 i に足す秒。jamSeconds[i] は混みやすい区間 i の中の信号の秒
 */
function signalTimeOf(route, opts = {}) {
  const steps = route.steps || [];
  const found = junctionsOn(route.points, route.kindSpans, opts);
  const stepSeconds = steps.map(() => 0);
  let count = 0;
  let k = 0;
  for (const { segment } of found) {
    // 指示は線の順に並んでいる
    while (k < steps.length && !(segment < steps[k].endIndex)) k++;
    if (k >= steps.length) break;
    // ⚠️ 指示の無い線（つなぎ目のすきま）の信号は、次の指示に入れる
    stepSeconds[k] += SIGNAL_SECONDS;
    count++;
  }
  return {
    count, stepSeconds, totalSeconds: count * SIGNAL_SECONDS,
    jamSeconds: (route.jamSpans || []).map((sp) =>
      found.filter((j) => j.segment >= sp.begin && j.segment < sp.end).length * SIGNAL_SECONDS),
  };
}

module.exports = {
  SIGNAL_SECONDS, RADIUS_METERS, STEP_METERS, SAME_JUNCTION_METERS, SKIP_METERS, NO_SIGNAL_KINDS,
  junctionsOn, signalTimeOf,
};
