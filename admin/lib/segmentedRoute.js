"use strict";
/**
 * 区間ごとに有料・高速の条件が違うルートを、Valhalla で引く。
 *
 * 【なぜ要るか】
 * ⚠️ Valhalla は1回の問い合わせで1組の条件（`use_tolls` / `use_highways`）しか受け取らない。
 *    アプリの「区間ごとの有料・下道」は区間ごとに条件が違うので、これまでは
 *    Google で引いていた。利用者の判断（2026-09-16）で**ナビは Valhalla 一択**にするため、
 *    条件の同じまとまりごとに引いて、ここで1本につなぐ。
 *
 * 【つなぎ方】
 * ・まとまりごとに `routeWithValhalla` をそのまま呼ぶ。規制の回避・船の回避・
 *   無駄な輪の除去などは、まとまりの中でいつもどおり効く。
 * ・結果は点の番号で持っているので、**番号をずらしてつなぐ**。
 * ・⚠️ **条件の切り替え地点は立ち寄り先ではない。** そこで前のまとまりの「到着」と
 *   次のまとまりの「出発（〇〇方向です）」が生まれるので、到着は消し、出発は前の
 *   走る指示に足す。消さないと、切り替え地点で「目的地付近です」「直進します」と言う。
 *   ⚠️ **ただし切り替え地点で道が変わるなら、出発は曲がる指示に直して残す**（`switchManeuver`）。
 *   いいとこ取りの入口・出口の点は「ランプと一般道がつながる交差点」なので、出発がそのまま
 *   ランプ・高速の上になる。足していたため道路名が前の道のまま残り、小田原厚木道路を
 *   28km 走るあいだ「63号線をあと11キロです」と言い、伊勢原IC の入口の案内も無かった（実機の報告 2026-12-09）
 * ・⚠️ **切り替え地点で折り返させない。** 次のまとまりは、前のまとまりの最後の向きで
 *   出発させる（引き直しと同じ `heading`）。向きで縛って引けなければ、縛らずに引く。
 * ・⚠️ 切り替え地点が**立ち寄り先と重なる**ときは、到着と出発をそのまま残す。
 */
const { routeWithValhalla, MANEUVER, BASE, costingOptionsFor, decode6 } = require("./valhallaRoute");
const trafficSignals = require("./trafficSignals");
const { overlapRatio, indexLine } = require("./corridorAlternates");
const { refillAlternates } = require("./alternateRefill");
const { encode } = require("./polyline");
const censusTraffic = require("./censusTraffic");
// 高速料金の目安（`lib/tollFee.js`）はまとまりをつないだ辺の並びから数え直す（境で固定額を二重に数えない）
const tollFee = require("./tollFee");

/** 到着の指示（Valhalla の 4/5/6） */
const ARRIVAL_TYPES = new Set([4, 5, 6]);
/** 出発の指示（Valhalla の 1/2/3） */
const DEPARTURE_TYPES = new Set([1, 2, 3]);

const same = (a, b) => !!a.avoidTolls === !!b.avoidTolls && !!a.avoidHighways === !!b.avoidHighways;

/**
 * 区間を、条件の同じまとまりに分ける。
 *
 * 点の番号: -1 = 出発地、0〜n-1 = 経由地、n = 目的地。区間 i は点 i-1 から点 i まで。
 * @param {Array<{avoidTolls:boolean, avoidHighways:boolean}>} legConditions 区間ごとの条件（経由地の数＋1）
 * @returns {Array<{firstLeg:number, lastLeg:number, avoidTolls:boolean, avoidHighways:boolean}>}
 */
function splitRuns(legConditions) {
  const runs = [];
  (legConditions || []).forEach((c, i) => {
    const last = runs[runs.length - 1];
    if (last && same(last, c)) last.lastLeg = i;
    else runs.push({ firstLeg: i, lastLeg: i, avoidTolls: !!c.avoidTolls, avoidHighways: !!c.avoidHighways });
  });
  return runs;
}

/** 区間ごとに条件が違うか */
function hasMixedConditions(legConditions) {
  return splitRuns(legConditions).length > 1;
}

/** 線の最後の向き（度）。同じ点が続くときは飛ばす */
function endBearing(points) {
  for (let i = points.length - 1; i > 0; i--) {
    const [lon2, lat2] = points[i];
    const [lon1, lat1] = points[i - 1];
    if (lon1 === lon2 && lat1 === lat2) continue;
    const φ1 = lat1 * Math.PI / 180, φ2 = lat2 * Math.PI / 180;
    const Δλ = (lon2 - lon1) * Math.PI / 180;
    const y = Math.sin(Δλ) * Math.cos(φ2);
    const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }
  return null;
}

/** 切り替え地点の曲がりを測る長さ（m）。交差点のすぐそばの短い線は向きが暴れるので、少し離れた点まで見る */
const SWITCH_BEARING_METERS = 30;
/** 切り替え地点で「まっすぐ」とみなす曲がり（度）。道の分かれ目で指示を分けるとき（`ROAD_FORK_STRAIGHT_DEGREES`）と同じ */
const SWITCH_STRAIGHT_DEGREES = 30;

const metersApprox = (a, b) => Math.hypot((b[0] - a[0]) * 111320 * Math.cos((a[1] * Math.PI) / 180), (b[1] - a[1]) * 110540);
const bearingOf = (a, b) => (Math.atan2((b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180), b[1] - a[1]) * 180 / Math.PI + 360) % 360;

/**
 * 点 `at` での曲がり（度・右が正・-180〜180）。手前と先へそれぞれ 30m 離れた点で測る。測れなければ null
 * @param {number[][]} points 経路の点（[経度, 緯度]）
 */
function turnAtSwitch(points, at) {
  let i = at, j = at, d = 0;
  while (i > 0 && d < SWITCH_BEARING_METERS) { d += metersApprox(points[i - 1], points[i]); i--; }
  if (d === 0) return null;
  d = 0;
  while (j < points.length - 1 && d < SWITCH_BEARING_METERS) { d += metersApprox(points[j], points[j + 1]); j++; }
  if (d === 0) return null;
  return ((bearingOf(points[at], points[j]) - bearingOf(points[i], points[at]) + 540) % 360) - 180;
}

/** 指示の道路名（小文字・重なりなし）。`roadNames` が無ければ表示用の `roadName` を割る */
function namesOf(step) {
  const raw = Array.isArray(step.roadNames) && step.roadNames.length ? step.roadNames : String(step.roadName || "").split("／");
  return [...new Set(raw.map((x) => String(x).trim().toLowerCase()).filter(Boolean))];
}

/** 2つの指示が同じ道か（名前が1つでも重なる。どちらも名前が無ければ同じとみなす） */
function sameRoadOf(prev, head) {
  const a = namesOf(prev), b = namesOf(head);
  return a.length && b.length ? b.some((n) => a.includes(n)) : a.length === b.length;
}

/**
 * 切り替え地点の「出発」を、前の指示に足さずに曲がる指示として残すなら、その Valhalla の種類。足すなら null。
 *
 * ・**下道から高速に入る**（出発が高速の上）: 名前に関わらず残す。右へ曲がれば 18（分岐を右）、
 *   左なら 19、まっすぐなら 8（直進）。⚠️ 17（分岐を直進）は使わない。アプリは左右（`forkSide`）を
 *   別に測って「左車線に入ります」と言う種類で、ここでは測れない
 * ・**道路名が変わって曲がる**（前と1つも重ならない・30°以上）: 曲がりの大きさで 9/16・10/15・11/14
 * ・同じ道が続く・まっすぐ名前が変わるだけ: 足す（今までどおり）。⚠️ 名前が変わるだけの所は Valhalla も指示を出さない
 *   ことが多い（阪南IC の入口の手前・鹿沼IC の出口の先。1回で引くと指示が無い）。聞けていないのに「直進です」を足すと余計に喋る
 * @param {number|null} turn 切り替え地点の曲がり（`turnAtSwitch`）
 */
function switchManeuver(prev, head, turn) {
  const enters = head.roadKind === "expressway" && prev.roadKind !== "expressway";
  const t = Number.isFinite(turn) ? turn : 0;
  const straight = Math.abs(t) < SWITCH_STRAIGHT_DEGREES;
  if (!enters && (sameRoadOf(prev, head) || straight)) return null;
  if (straight) return 8;
  if (enters) return t > 0 ? 18 : 19;
  if (Math.abs(t) < 60) return t > 0 ? 9 : 16;
  if (Math.abs(t) < 150) return t > 0 ? 10 : 15;
  return t > 0 ? 11 : 14;
}

/** 切り替え地点の手前と先をこれだけ取って、Valhalla に指示を聞く（m）。
 *  ⚠️ **先は長めに取ること。** Valhalla はランプの先が高速なら入口（18/19）、そうでなければ出口（20/21）と言うので、
 *  行き先がランプの上だと入口を「出口」と言う。実測（入口6か所）: 先 500m では伊勢原IC 以外の5か所が出口、
 *  1000m でも横浜町田・久喜・海老名（手前の指示）が出口、1500m 以上で6か所とも1回で引いたときと同じになった。
 *  それでも出口と言われたら `switchFromProbe` で読み替える */
const SWITCH_PROBE_BACK_METERS = 150;
const SWITCH_PROBE_AHEAD_METERS = 2000;
/** 聞いた指示の始まりを、切り替え地点と同じ所とみなす距離（m）。
 *  ⚠️ **広げないこと。** 入口・出口の点は交差点の節点なので、指示はちょうどそこで始まる（伊勢原IC・東京IC で 0m）。
 *  20m にしていたら、秦野中井IC で 9m 手前の「分岐を右方向」（前のまとまりの指示と同じもの）を拾い、2回言う形になった。
 *  前の指示の始まりのほうが近い指示も拾わない（`prevBegin`）。どちらか片方でもこの形は防げるが、両方で守る */
const SWITCH_MATCH_METERS = 5;
/** 聞いた経路が、切り替え地点の先でつないだ線と同じ道を通っているかを見る所（m 先）と、ずれてよい距離（m） */
const SWITCH_FOLLOW_METERS = 40;
const SWITCH_FOLLOW_TOLERANCE = 15;
/** Valhalla の「そのまま進む」指示（8: 直進・22: 道なり）。同じ道なら言うことが無い */
const STRAIGHT_TYPES = new Set([8, 22]);

/** 線を `from` から `step`（+1 先へ・-1 手前へ）にたどり、`meters` 進んだ点の番号（端で止まる） */
function walk(points, from, step, meters, limit) {
  let i = from, d = 0;
  while (i + step >= 0 && i + step < points.length && (limit === undefined || i !== limit) && d < meters) {
    d += metersApprox(points[i], points[i + step]);
    i += step;
  }
  return i;
}

/** 点 p から線（点の並び）までのいちばん近い距離（m・線分に下ろす） */
function distanceToLine(line, p) {
  let best = Infinity;
  for (let i = 0; i < line.length; i++) {
    best = Math.min(best, metersApprox(line[i], p));
    if (i === 0) continue;
    const [a, b] = [line[i - 1], line[i]];
    const cos = Math.cos((p[1] * Math.PI) / 180);
    const ax = (a[0] - p[0]) * cos, ay = a[1] - p[1], bx = (b[0] - p[0]) * cos, by = b[1] - p[1];
    const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
    const t = len > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
    best = Math.min(best, Math.hypot((ax + t * dx) * 111320, (ay + t * dy) * 110540));
  }
  return best;
}

/**
 * 切り替え地点の指示を Valhalla に聞く。前のまとまりの最後の150m から次のまとまりの最初の2km までを、
 * 次のまとまりの条件で引き、切り替え地点で始まる指示（出発・到着でないもの）を `at` に返す。
 * 前のまとまりの最後の走る指示がこの中で始まっていれば、そこで始まる指示も `prev` に返す
 * （前のまとまりは行き先がランプの上なので、入口を「出口」と言っていることがある＝海老名IC）。
 *
 * ⚠️ **線の形だけでは右か左か決められない**（実測・伊勢原IC: 県道63号からランプが右へゆるく分かれ、
 *    30m 先で 9° しか曲がらない。Valhalla は「分岐を右方向です」と言う）。Valhalla は交差点のほかの道と比べて決めるので、聞く
 * ⚠️ 聞いた経路が切り替え地点の先でつないだ線から外れたら使わない（別の道へ曲がる指示になる）
 * ⚠️ **指示が無いと答えたら、それに従う**（null・つなぐときは前の指示へ足す）。名前が変わるだけの所で
 *    「直進です」と言わない（鹿沼IC の出口の先・阪南IC の入口の手前。1回で引くと指示が無い）
 * @param {number[]} [prevBegin] 前のまとまりの最後の走る指示の始まり。そこで始まる指示は前の指示と同じものなので `at` に拾わない
 * @returns {Promise<{at:{type:number, instruction:string}|null, prev:{type:number, instruction:string}|null}|undefined>}
 *          指示が無ければ null、聞けなければ undefined
 */
async function probeSwitch(prevPoints, nextPoints, run, opts, prevBegin) {
  try {
    const at = prevPoints.length - 1;
    const from = walk(prevPoints, at, -1, SWITCH_PROBE_BACK_METERS);
    const to = walk(nextPoints, 0, 1, SWITCH_PROBE_AHEAD_METERS);
    if (from === at || to === 0) return undefined;
    const switchPoint = prevPoints[at];
    const { costing, variantOptions } = costingOptionsFor({ ...opts, avoidTolls: run.avoidTolls, avoidHighways: run.avoidHighways });
    const loc = (p, heading) => ({ lat: p[1], lon: p[0], heading, heading_tolerance: 45 });
    const followAt = walk(nextPoints, 0, 1, SWITCH_FOLLOW_METERS, to);
    const body = {
      // ⚠️ **切り替え地点の少し先を通るだけの点にする**（through は指示を作らない）。無いと、先の行き先へ別の道で
      //    向かうことがある（阪南IC: いいとこ取りは入口の点まで下道を来るので、40m 先で 151m 離れた道を通った）
      locations: [loc(prevPoints[from], bearingOf(prevPoints[from], prevPoints[from + 1])),
                  { ...loc(nextPoints[followAt], bearingOf(nextPoints[followAt - 1], nextPoints[followAt])), type: "through" },
                  loc(nextPoints[to], bearingOf(nextPoints[to - 1], nextPoints[to]))],
      costing, units: "kilometers", language: opts.language || "ja-JP",
      costing_options: { [costing]: variantOptions },
    };
    const res = await fetch(`${opts.baseUrl || BASE}/route`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
    });
    const json = await res.json();
    const leg = json && json.trip && json.trip.legs && json.trip.legs[0];
    if (!leg) return undefined;
    const shape = decode6(leg.shape || "");
    if (distanceToLine(shape, nextPoints[followAt]) > SWITCH_FOLLOW_TOLERANCE) return undefined;
    const moves = (leg.maneuvers || []).filter((x) => shape[x.begin_shape_index] && MANEUVER[x.type]
      && !DEPARTURE_TYPES.has(x.type) && !ARRIVAL_TYPES.has(x.type));
    const pick = (x) => (x ? { type: x.type, instruction: x.instruction || "" } : null);
    const atSwitch = moves.find((x) => {
      const d = metersApprox(shape[x.begin_shape_index], switchPoint);
      return d <= SWITCH_MATCH_METERS && !(prevBegin && metersApprox(shape[x.begin_shape_index], prevBegin) <= d);
    });
    const atPrev = prevBegin && metersApprox(prevBegin, switchPoint) > SWITCH_MATCH_METERS
      ? moves.find((x) => metersApprox(shape[x.begin_shape_index], prevBegin) <= SWITCH_MATCH_METERS) : null;
    return { at: pick(atSwitch), prev: pick(atPrev) };
  } catch (e) {
    return undefined;
  }
}

/**
 * Valhalla に聞いた指示を、つなぐ指示の種類と文にする。足すなら null。
 * ・同じ道を「直進」「道なり」: 言うことが無いので足す
 * ・⚠️ **一般道から有料・高速へ入るのに「出口」（20/21）**: 入口の「分岐を右／左」（18/19）に読み替える。聞いた経路の
 *   行き先がまだランプの上だと Valhalla は出口と言う（東京IC: 経路全体で引くと「E1を右方向です。その先横浜/静岡方面です。」＝18）。
 *   アプリは 20/21 を高速の出口として読む（`ValhallaRouteService.exitTypes`）。
 *   ⚠️ 入る先が一般道なら本物の出口（宇都宮環状道路→国道119号の「119出口です」は1回で引いても 21）なので読み替えない
 */
function switchFromProbe(probe, prev, head) {
  if (STRAIGHT_TYPES.has(probe.type) && sameRoadOf(prev, head)) return null;
  if ((probe.type === 20 || probe.type === 21) && prev.roadKind === "surface" && head.roadKind !== "surface") {
    const type = probe.type === 20 ? 18 : 19;
    return { type, instruction: switchInstruction(type, head) };
  }
  return { type: probe.type, instruction: probe.instruction };
}

/** 残した指示の文（Valhalla の日本語の言い方に合わせる。道の分かれ目で分けるとき＝`splitStepsAtRoadForks` と同じ形） */
const SWITCH_WORDS = { 8: "直進", 9: "右方向", 10: "右方向", 11: "右方向", 14: "左方向", 15: "左方向", 16: "左方向",
                       18: "分岐を右方向", 19: "分岐を左方向" };
function switchInstruction(type, head) {
  const toward = (head.towardNames || []).filter(Boolean);
  const names = (head.roadNames || []).filter(Boolean);
  const tail = toward.length ? `その先${toward.join("/")}方面です。` : names.length ? `その先${names.join("/")}です。` : "";
  return `${SWITCH_WORDS[type]}です。${tail}`;
}

/**
 * まとまりごとの結果を1本につなぐ。
 * @param {object[]} parts `routeWithValhalla` の結果（まとまりの順）
 * @param {boolean[]} stopAfter まとまり k の終わりが立ち寄り先か（長さは parts.length - 1）
 * @param {object[]} [runs] まとまりの条件（`splitRuns` の結果）。避けられなかった有料を数えるのに使う
 * @param {Array<{at:object|null, prev:object|null}|undefined>} [probes] 切り替え地点ごとに Valhalla に聞いた指示
 *        （`probeSwitch`・長さは parts.length - 1）。聞いていない所は線の形と道路名で決める（`switchManeuver`）
 */
function mergeRuns(parts, stopAfter, runs, probes) {
  const points = [];
  const steps = [];
  const kindSpans = [];
  const jamSpans = [];
  const narrowSpans = [];
  const tollCompact = [];
  const wastefulLoopSpans = [];
  let classSpans = [];
  const shift = (sp, offset) => ({ ...sp, begin: sp.begin + offset, end: sp.end + offset });

  parts.forEach((part, k) => {
    // ⚠️ **先頭の点は前の終点と同じ。** 足さないぶん、番号を1つ手前へずらす
    const offset = k === 0 ? 0 : points.length - 1;
    points.push(...(k === 0 ? part.points : part.points.slice(1)));
    let own = part.steps.map((s) => ({ ...s, beginIndex: s.beginIndex + offset, endIndex: s.endIndex + offset }));

    if (k > 0 && !stopAfter[k - 1]) {
      // 前のまとまりの「到着」を消す（切り替え地点は着く場所ではない）
      const tail = steps[steps.length - 1];
      if (tail && ARRIVAL_TYPES.has(tail.valhallaType)) steps.pop();
      const probe = (probes || [])[k - 1];
      // ⚠️ **前のまとまりの最後の「出口」を、聞いた経路が入口（18/19）と言えば直す。** 前のまとまりは行き先が
      //    ランプの上なので、入口を出口と言う（海老名IC: 国道129号から「東名/圏央道方面、E1/C4出口です」。
      //    1回で引くと「E1/C4を東名/圏央道方面です」＝19）
      const last = steps[steps.length - 1];
      if (last && probe && probe.prev && (last.valhallaType === 20 || last.valhallaType === 21)
          && (probe.prev.type === 18 || probe.prev.type === 19)) {
        steps[steps.length - 1] = { ...last, valhallaType: probe.prev.type, maneuver: MANEUVER[probe.prev.type],
                                    instruction: probe.prev.instruction };
      }
      // 次のまとまりの「出発」を、前の走る指示へ足す
      const head = own[0];
      const prev = steps[steps.length - 1];
      // ⚠️ **切り替え地点に曲がる指示があるなら、足さずに残す。** Valhalla に聞けていればその指示
      //    （ただし同じ道を「直進」なら言うことが無いので足す）、聞けていなければ道路名と線の形で決める（`switchManeuver`）
      let type = null, instruction = null;
      if (head && prev && DEPARTURE_TYPES.has(head.valhallaType)) {
        if (probe) {
          ({ type, instruction } = (probe.at && switchFromProbe(probe.at, prev, head)) || {});
        } else {
          type = switchManeuver(prev, head, turnAtSwitch(points, offset));
          instruction = type && switchInstruction(type, head);
        }
      }
      if (type) {
        own[0] = {
          ...head,
          valhallaType: type,
          maneuver: MANEUVER[type],
          instruction,
          // 出発のときは手前の線が無かったので、つないだ線で手前300mの信号を数え直す
          signalsBefore: trafficSignals.signalsBefore(points, head.beginIndex, { atSignal: !!head.atSignal }),
        };
      } else if (head && prev && DEPARTURE_TYPES.has(head.valhallaType)) {
        const longer = (head.distanceMeters || 0) > (prev.distanceMeters || 0) ? head : prev;
        steps[steps.length - 1] = {
          ...prev,
          endIndex: head.endIndex,
          distanceMeters: (prev.distanceMeters || 0) + (head.distanceMeters || 0),
          durationSeconds: (prev.durationSeconds || 0) + (head.durationSeconds || 0),
          tollMeters: (prev.tollMeters || 0) + (head.tollMeters || 0),
          expresswayMeters: (prev.expresswayMeters || 0) + (head.expresswayMeters || 0),
          tollExpresswayMeters: (prev.tollExpresswayMeters || 0) + (head.tollExpresswayMeters || 0),
          // ⚠️ 道の種別は長く走るほうに合わせる（1つの指示に1つしか持てない）
          roadKind: longer.roadKind,
          isCurvyAhead: !!(prev.isCurvyAhead || head.isCurvyAhead),
          // ⚠️ **足した出発のあいだに通り過ぎる分かれ道も持ち越す**（指示の頭からの距離なので前の長さだけずらす）。
          //    落としていたため、切り替え地点から先の側道の案内が無かった
          ...(prev.passForks || head.passForks ? {
            passForks: [...(prev.passForks || []),
                        ...(head.passForks || []).map((f) => ({ ...f, meters: f.meters + (prev.distanceMeters || 0) }))],
          } : {}),
          // 直進のまま道の名前が変わる所（`roadChanges`）も同じ直し方で持ち越す
          ...(prev.roadChanges || head.roadChanges ? {
            roadChanges: [...(prev.roadChanges || []),
                          ...(head.roadChanges || []).map((c) => ({ ...c, meters: c.meters + (prev.distanceMeters || 0) }))],
          } : {}),
        };
        own = own.slice(1);
      }
    }
    steps.push(...own);
    kindSpans.push(...(part.kindSpans || []).map((sp) => shift(sp, offset)));
    // 混みやすい区間（平日の朝夕・`lib/censusTraffic.js`）も番号をずらしてつなぐ
    jamSpans.push(...(part.jamSpans || []).map((sp) => shift(sp, offset)));
    // 細い区間（車道 5.5m 未満・設計書 app repo docs/census-narrow-winter-plan.md 4.1）も同じく
    narrowSpans.push(...(part.narrowSpans || []).map((sp) => shift(sp, offset)));
    // 高速料金の辺も番号をずらして連ねる（⚠️ まとまりの境に「切れ目」を入れない＝高速の上の切り替えでも1回の走行）
    tollCompact.push(...tollFee.shiftCompact(part.tollCompact || [], offset));
    wastefulLoopSpans.push(...(part.wastefulLoopSpans || []).map((sp) => shift(sp, offset)));
    // 道路クラスの区間は、どれか1つでも取れていなければ出さない（中途半端に塗らない）
    if (classSpans && Array.isArray(part.classSpans)) classSpans.push(...part.classSpans.map((sp) => shift(sp, offset)));
    else classSpans = null;
  });

  const sum = (key) => parts.reduce((a, p) => a + (Number(p[key]) || 0), 0);
  const uniqueById = (list) => {
    const seen = new Set();
    return list.filter((x) => {
      const id = x && (x.id || JSON.stringify(x));
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  };
  const last = parts[parts.length - 1];
  const kindMeters = kindSpans.length
    ? kindSpans.reduce((acc, sp) => { acc[sp.kind] += sp.meters; return acc; },
                       { expressway: 0, toll: 0, surface: 0 })
    : steps.reduce((acc, x) => { acc[x.roadKind] += x.distanceMeters; return acc; },
                   { expressway: 0, toll: 0, surface: 0 });
  return {
    ...last,
    // ⚠️ まとまりごとに実際に効いた設定を残す（画面・調べもの用）
    costingOptions: parts.map((p) => p.costingOptions),
    segments: parts.length,
    highwayTries: sum("highwayTries"),
    ferryTries: sum("ferryTries"),
    ferryMeters: sum("ferryMeters"),
    restrictionTries: sum("restrictionTries"),
    restrictionHits: uniqueById(parts.flatMap((p) => p.restrictionHits || [])),
    restrictionSkipped: uniqueById(parts.flatMap((p) => p.restrictionSkipped || [])),
    restrictionPrefectures: [...new Set(parts.flatMap((p) => p.restrictionPrefectures || []))],
    // ⚠️ **避けきれなかったスマートIC はまとまりごとに足し合わせること。** `...last` のままだと
    //    前のまとまりで通るスマートICを黙って落とす（ETCが無いと出入りできない）
    ...(parts.some((p) => Array.isArray(p.etcOnlyIcs)) ? {
      etcOnlyTries: sum("etcOnlyTries"),
      etcOnlyIcs: [...new Set(parts.flatMap((p) => p.etcOnlyIcs || []))],
    } : {}),
    lengthMeters: sum("lengthMeters"),
    durationSeconds: steps.reduce((a, s) => a + (Number(s.durationSeconds) || 0), 0),
    timeAdjust: parts.reduce((acc, p) => {
      for (const [key, value] of Object.entries(p.timeAdjust || {})) {
        if (typeof value === "number") acc[key] = (acc[key] || 0) + value;
      }
      return acc;
    }, {}),
    points,
    polyline: encode(points),
    steps,
    uTurns: steps.filter((s) => String(s.maneuver).startsWith("uturn")).length,
    wastefulLoops: sum("wastefulLoops"),
    wastefulLoopsDropped: sum("wastefulLoopsDropped"),
    wastefulLoopSpans,
    // ⚠️ **経由地をずらした記録は、まとまりごとに足し合わせること。** `...last` のままだと
    //    最後のまとまりの分しか残らず、アプリが前のまとまりのマーカーを元の位置に描く。
    //    `via` はまとまりの中の番号なので、アプリは `from`（元の座標）で突き合わせる
    viaLoops: {
      found: parts.reduce((a, p) => a + ((p.viaLoops && p.viaLoops.found) || 0), 0),
      left: parts.reduce((a, p) => a + ((p.viaLoops && p.viaLoops.left) || 0), 0),
      fixes: parts.flatMap((p) => (p.viaLoops && p.viaLoops.fixes) || []),
      redraws: parts.reduce((a, p) => a + ((p.viaLoops && p.viaLoops.redraws) || 0), 0),
    },
    falseExitsMerged: sum("falseExitsMerged"),
    classSpans,
    // ⚠️ **有料を避けるまとまりの分だけ数える。** `routeWithValhalla` は避けたかどうかに
    //    関わらず有料の距離を返すので、そのまま足すと、有料を使ってよい区間の有料まで
    //    「避けられなかった」ことになり、アプリが有料を禁止して引き直してしまう
    tollUnavoidableMeters: parts.reduce((a, p, k) =>
      a + (!runs || runs[k].avoidTolls ? (Number(p.tollUnavoidableMeters) || 0) : 0), 0),
    classMeters: (classSpans || []).reduce((acc, sp) => {
      acc[sp.roadClass] = (acc[sp.roadClass] || 0) + sp.meters;
      return acc;
    }, {}),
    kindSpans,
    jamSpans,
    jamSummary: censusTraffic.jamSummary(jamSpans),
    narrowSpans,
    narrowSummary: censusTraffic.narrowSummary(narrowSpans),
    tollFee: tollFee.feeOf(tollCompact),
    tollCompact,
    kindMeters,
    // ⚠️ 区間ごとの問い合わせでは別の道は頼まない（立ち寄り先がある形なので返らない）
    alternates: [],
  };
}

/**
 * 区間ごとに条件が違うルートを引く。条件がそろっていれば、いつもの引き方と同じ。
 *
 * @param opts `routeWithValhalla` と同じ。加えて `legConditions`（区間ごとの条件）
 */
async function routeWithValhallaSegmented(from, to, opts = {}) {
  const vias = Array.isArray(opts.vias) ? opts.vias : [];
  const conditions = Array.isArray(opts.legConditions) ? opts.legConditions : [];
  const { legConditions, ...rest } = opts;
  // ⚠️ **数が合わなければ区間ごとには引かない。** ずれた条件で引くと、
  //    利用者が避けたい区間で有料・高速に乗せることになる
  if (conditions.length !== vias.length + 1 || !hasMixedConditions(conditions)) {
    return withLegAlternates(await routeWithValhalla(from, to, rest), from, to, rest);
  }
  const runs = splitRuns(conditions);
  const stopAt = Array.isArray(opts.stopAt) ? opts.stopAt : [];
  // ⚠️ **番号を振り直すこと。** まとまりごとに経由地を切り出すので、
  //    元の番号のまま渡すと**別の立ち寄り先**が通り抜けになる
  const throughStopAt = Array.isArray(opts.throughStopAt) ? opts.throughStopAt : [];
  const viaHeadings = Array.isArray(opts.viaHeadings) ? opts.viaHeadings : [];
  const pointAt = (i) => (i < 0 ? from : i >= vias.length ? to : vias[i]);

  const parts = [];
  let heading = opts.heading;
  for (const [r, run] of runs.entries()) {
    const inner = [];
    const innerStops = [];
    const innerThrough = [];
    const innerHeadings = [];
    for (let p = run.firstLeg; p < run.lastLeg; p++) {
      inner.push(vias[p]);
      innerHeadings.push(viaHeadings[p]);
      if (stopAt.includes(p)) innerStops.push(inner.length - 1);
      if (throughStopAt.includes(p)) innerThrough.push(inner.length - 1);
    }
    const isLast = r === runs.length - 1;
    const runOpts = {
      ...rest,
      vias: inner,
      stopAt: innerStops,
      throughStopAt: innerThrough,
      viaHeadings: innerHeadings,
      avoidTolls: run.avoidTolls,
      avoidHighways: run.avoidHighways,
      // ⚠️ **有料の禁止は、有料を避けるまとまりにだけ効かせる。** 使ってよい区間まで
      //    塞ぐと、利用者が選んだ有料道路を通らない遠回りになる
      excludeTolls: run.avoidTolls ? rest.excludeTolls : false,
      heading,
      // ⚠️ 最初のまとまりだけ、呼んだ側の許容角を使う（引き直しの向き）
      headingTolerance: r === 0 ? opts.headingTolerance : undefined,
      startRadius: r === 0 ? opts.startRadius : undefined,
      startOnExpressway: r === 0 ? opts.startOnExpressway : undefined,
      // ⚠️ **着く側の寄せは最後だけ。** 切り替え地点で寄せると、そこへ回り込む遠回りになる
      arriveOnNearSide: isLast ? opts.arriveOnNearSide : false,
      alternates: 0,
    };
    const start = pointAt(run.firstLeg - 1);
    const end = pointAt(run.lastLeg);
    let part = await routeWithValhalla(start, end, runOpts);
    if ((!part || part.error) && r > 0 && Number.isFinite(heading)) {
      // 向きで縛って引けなかった。縛らずにもう一度
      part = await routeWithValhalla(start, end, { ...runOpts, heading: undefined });
    }
    if (!part || part.error) return part || { error: "経路が引けません" };
    parts.push(part);
    heading = endBearing(part.points);
  }
  const stopAfter = runs.slice(0, -1).map((run) => stopAt.includes(run.lastLeg));
  // ⚠️ **切り替え地点の指示を Valhalla に聞く**（`probeSwitch`）。立ち寄り先で切り替える所は出発をそのまま残すので聞かない
  const probes = await Promise.all(parts.slice(1).map((part, i) => {
    const head = part.steps && part.steps[0];
    if (stopAfter[i] || !head || !DEPARTURE_TYPES.has(head.valhallaType)) return undefined;
    const prevStep = (parts[i].steps || []).filter((s) => !ARRIVAL_TYPES.has(s.valhallaType)).pop();
    return probeSwitch(parts[i].points, part.points, runs[i + 1], rest,
                       prevStep ? parts[i].points[prevStep.beginIndex] : undefined);
  }));
  return mergeRuns(parts, stopAfter, runs, probes);
}

/**
 * 経由地（立ち寄り先・おすすめ道路）がある経路に、**最初の経由地までの行き方違い**を足す。
 *
 * ⚠️ **Valhalla は経由地があると代替を返さない**（2点のときだけ）。利用者の要望（2026-09-26）:
 *    「ルートが1つしか出ないことがある。おすすめ道路でも複数出てほしい」。
 *    実測（新座から12か所・行き先1つ）: 代替は24回中22回返る（候補の平均 2.6〜2.9本）。
 *    1本になるのは経由地があるとき（おすすめ道路を行き先にすると入口・中継点が経由地になる）。
 * 【作り方】最初の経由地まで（2点）を代替つきで引き、最初の経由地から先を1回引いて、
 *    代替ごとにつなぐ（`mergeRuns`。区間ごとの条件と同じつなぎ方）。
 * ⚠️ **最初の経由地へは本命と同じ向きで着かせる**（`toHeading`）。つないだ先は、その向きで出発する
 * ⚠️ **つないだ先が本命と食い違ったら足さない。** 最初の経由地から出発させると、別の道に吸い付くことがある
 *    （実測・高崎神流秩父線: 入口から先が林道東御荷鉾線6.2km・123分を通り、代替が本命の2.3倍の時間になった）。
 *    入口までと入口から先の合計が本命より2割（＋2分）以上長ければ、本命だけ返す（`TAIL_SLACK`）
 * ⚠️ **本命より多くUターンする代替は落とす。** 入口の向きに合わせるため、入口を通り過ぎて
 *    戻ってくる代替がある（実測・犬掛館山線・甲府山梨線・御坂みち）
 * ⚠️ 引けなければ本命だけ返す（今までどおり）。区間ごとに条件が違う経路では足さない
 * @param main 経由地つきで引いた本命（`routeWithValhalla` の結果）
 * @param route 経路を引く関数（検査で差し替える）
 */
async function withHeadAlternates(main, from, to, opts = {}, route = routeWithValhalla) {
  const vias = Array.isArray(opts.vias) ? opts.vias : [];
  const want = Number(opts.alternates) || 0;
  if (!main || main.error || want <= 0 || !vias.length) return main;
  if (Array.isArray(main.alternates) && main.alternates.length) return main;
  const stopAt = Array.isArray(opts.stopAt) ? opts.stopAt : [];
  const throughStopAt = Array.isArray(opts.throughStopAt) ? opts.throughStopAt : [];
  const viaHeadings = Array.isArray(opts.viaHeadings) ? opts.viaHeadings : [];
  const later = (list) => list.filter((i) => Number.isInteger(i) && i > 0).map((i) => i - 1);
  const head = await route(from, vias[0], {
    ...opts, vias: [], stopAt: [], throughStopAt: [], viaHeadings: [],
    toHeading: viaHeadings[0],
    // ⚠️ 着く側の寄せは最後だけ（経由地で寄せると、そこへ回り込む遠回りになる）
    arriveOnNearSide: false,
    alternates: want,
  });
  if (!head || head.error || !Array.isArray(head.alternates) || !head.alternates.length) return main;
  const tail = await route(vias[0], to, {
    ...opts,
    vias: vias.slice(1), stopAt: later(stopAt), throughStopAt: later(throughStopAt),
    viaHeadings: viaHeadings.slice(1),
    // ⚠️ **最初の経由地で折り返させない。** 着いた向きのまま出発する
    heading: Number.isFinite(viaHeadings[0]) ? viaHeadings[0] : endBearing(head.points),
    headingTolerance: undefined,
    alternates: 0,
  });
  if (!tail || tail.error) return main;
  const seconds = (r) => Number(r.durationSeconds) || 0;
  if (seconds(head) + seconds(tail) > seconds(main) * TAIL_SLACK.ratio + TAIL_SLACK.seconds) return main;
  const stopAfter = [stopAt.includes(0)];
  const alternates = head.alternates
    .map((alt) => ({ ...mergeRuns([alt, tail], stopAfter), alternates: [] }))
    .filter((alt) => (alt.uTurns || 0) <= (main.uTurns || 0));
  return alternates.length ? { ...main, alternates } : main;
}
/** つないだ本命（入口まで＋入口から先）が、経由地つきの本命よりこれ以上長ければつながない */
const TAIL_SLACK = { ratio: 1.2, seconds: 120 };

/**
 * 立ち寄り先が**複数**ある経路に、**区間ごとの行き方違い**を作って組み合わせた候補を足す。
 *
 * ⚠️ 利用者の要望（2026-10-01）:「複数のスポット選択でもルートの複数生成がやりたい」。判断: 区間ごとに作って組み合わせる。
 *    立ち寄り先で区切った区間ごとに代替を頼み（おすすめ道路の区間は入口までの行き方違い＝`withHeadAlternates`）、
 *    j 本目の候補は「各区間の j 本目の代替（無ければ本命）」をつなぐ。
 * ⚠️ 実測（書き出してもらった経路6本×排気量2通り＝16回・手元の Valhalla）:
 *      16回とも2本出た・所要は本命の0.98〜1.13倍・本命と重ならない部分27〜81%。
 *      本命よりUターンの多い案が2回あった（落とす）。引く時間は1.5〜2.2倍（Valhalla が3〜9回増える）
 * ⚠️ **おすすめ道路の中（入口から終点まで）は変えない。** 変えるのは立ち寄り先から次の入口・立ち寄り先までの行き方
 * ⚠️ 立ち寄り先が無ければ（おすすめ道路1本だけなど）、今までどおり最初の経由地までの行き方違い
 * @param route 経路を引く関数（検査で差し替える）
 */
async function withLegAlternates(main, from, to, opts = {}, route = routeWithValhalla) {
  const vias = Array.isArray(opts.vias) ? opts.vias : [];
  const want = Number(opts.alternates) || 0;
  if (!main || main.error || want <= 0 || !vias.length) return main;
  if (Array.isArray(main.alternates) && main.alternates.length) return main;
  const stopAt = Array.isArray(opts.stopAt) ? opts.stopAt : [];
  const stops = [...new Set(stopAt)].filter((i) => Number.isInteger(i) && i >= 0 && i < vias.length).sort((a, b) => a - b);
  if (!stops.length) return withHeadAlternates(main, from, to, opts, route);
  const throughStopAt = Array.isArray(opts.throughStopAt) ? opts.throughStopAt : [];
  const viaHeadings = Array.isArray(opts.viaHeadings) ? opts.viaHeadings : [];
  const pointAt = (i) => (i < 0 ? from : i >= vias.length ? to : vias[i]);
  const bounds = [-1, ...stops, vias.length];
  const parts = [];
  for (let k = 0; k + 1 < bounds.length; k++) {
    const a = bounds[k], b = bounds[k + 1];
    const isLast = b >= vias.length;
    const inside = (list) => list.filter((i) => Number.isInteger(i) && i > a && i < b).map((i) => i - a - 1);
    // ⚠️ **引き返させない立ち寄り先（おすすめ道路の終点）からは、着いた向きのまま出る。** 縛らないと来た道を戻る
    const heading = k === 0 ? opts.heading
      : throughStopAt.includes(a) && parts[k - 1] ? endBearing(parts[k - 1].points) : undefined;
    const partOpts = {
      ...opts,
      vias: vias.slice(a + 1, b), stopAt: inside(stopAt), throughStopAt: inside(throughStopAt),
      viaHeadings: viaHeadings.slice(a + 1, b),
      heading, headingTolerance: k === 0 ? opts.headingTolerance : undefined,
      // ⚠️ 着く側の寄せは最後だけ（立ち寄り先で寄せると、そこへ回り込む遠回りになる）
      arriveOnNearSide: isLast ? opts.arriveOnNearSide : false,
      alternates: want,
    };
    let part = await route(pointAt(a), pointAt(b), partOpts);
    if ((!part || part.error) && Number.isFinite(heading)) {
      part = await route(pointAt(a), pointAt(b), { ...partOpts, heading: undefined });
    }
    if (!part || part.error) return main;
    if (partOpts.vias.length) part = await withHeadAlternates(part, pointAt(a), pointAt(b), partOpts, route);
    // ⚠️ **区間ごとに、条件に合わない行き方違いを先に外す。** つないでから外すと、どこか1区間が
    //    合わないだけで候補ごと落ちる（実機で報告 2026-11-22: 修善寺→熱海→新座・有料と高速を避ける。
    //    最後の区間の行き方違いが高速1.3km・有料22.7kmを通り、つないだ2本ともサーバの
    //    `alternateFilter` で外れて候補が1本だけになっていた）。外した区間は本命の行き方でつなぐ
    if (Array.isArray(part.alternates) && part.alternates.length) {
      const leg = part;
      const kept = leg.alternates.filter((alt) => keepsLegAlternate(alt, leg, opts));
      const dropped = leg.alternates.filter((alt) => !keepsLegAlternate(alt, leg, opts));
      // ⚠️ **外したぶんは補う**（`alternateRefill.js`。利用者の報告 2026-11-23「二つしかでてこない」:
      //    行き先の1つ目が出発地と同じ所（野火止）で立ち寄り先になり、経路全体の補いが効かなかった。
      //    新座→パラグライダー駐車場の区間の代替が箱根ターンパイク（高速 1.6km）で外れて2本だった）。
      //    経由地のある区間は頼み直しても代替が返らないので補わない（`withHeadAlternates` の受け持ち）
      let refilled = [];
      try {
        refilled = await refillAlternates({
          from: pointAt(a), to: pointAt(b), opts: partOpts, main: leg, kept, dropped, want,
          keeps: (r) => keepsLegAlternate(r, leg, opts),
          draw: (f, t, o) => route(f, t, o),
        });
      } catch (_) {
        // ⚠️ 補えなくても、補う前の行き方違いでつなぐ
      }
      part = { ...leg, alternates: [...kept, ...refilled] };
    }
    parts.push(part);
  }
  // ⚠️ 区切りはどれも立ち寄り先（着いたら区間が分かれる）
  const stopAfter = parts.slice(0, -1).map(() => true);
  const seconds = (r) => Number(r.durationSeconds) || 0;
  const alternates = [];
  // ⚠️ **重なりは相手の線を格子にして測る。** 総当たりだと 200km どうしで1回1秒前後かかり、
  //    区間の補い（`alternateRefill`）で候補が増えると数秒延びた（2.9→6.3秒）
  const indexes = new Map();
  const indexOf = (r) => { if (!indexes.has(r)) indexes.set(r, indexLine(r.points)); return indexes.get(r); };
  const overlapWith = (r, k) => (k.points && k.points.length >= 2 ? overlapRatio(r.points, k.points, indexOf(k)) : 0);
  for (let j = 0; j < want; j++) {
    if (!parts.some((p) => Array.isArray(p.alternates) && p.alternates[j])) continue;
    const merged = { ...mergeRuns(parts.map((p) => (p.alternates || [])[j] || p), stopAfter), alternates: [] };
    // ⚠️ 本命よりUターンが多い・本命より大幅に遅い案は出さない（別の道筋と同じ上限）
    if ((merged.uTurns || 0) > (main.uTurns || 0)) continue;
    if (seconds(merged) > seconds(main) * LEG_MAX_TIME_RATIO) continue;
    // ⚠️ 本命とほぼ同じ線なら出さない（区間の代替がどれも本命と重なっていた）
    if (overlapWith(merged, main) >= LEG_SAME_OVERLAP) continue;
    // ⚠️ 先に足した案とほぼ同じ線なら出さない（区間ごとに外したあと、残った行き方違いが同じになることがある）
    if (alternates.some((x) => overlapWith(merged, x) >= LEG_SAME_OVERLAP)) continue;
    alternates.push(merged);
  }
  return alternates.length ? { ...main, alternates } : main;
}
/**
 * 区間の行き方違いが、その区間の本命と比べて条件に合うか。
 * ⚠️ **余裕（300m）を見ないこと。** つないだ案はサーバ（`service/lib/alternateFilter.js`）とアプリ（`NavAlternateFilter`）で
 *    経路全体を本命＋300m と比べ直す。区間ごとに300mずつ許すと、区間が多いと全体で超えて結局落ちる
 */
function keepsLegAlternate(alt, part, opts = {}) {
  const expressway = (r) => Number(r && r.kindMeters && r.kindMeters.expressway) || 0;
  const tollLeft = (r) => Number(r && r.tollUnavoidableMeters) || 0;
  if (opts.avoidHighways && expressway(alt) > expressway(part)) return false;
  if (opts.avoidTolls && tollLeft(alt) > tollLeft(part)) return false;
  return true;
}
/** 区間の行き方違いをつないだ案の所要の上限（本命の何倍まで）。別の道筋（`corridorAlternates.MAX_TIME_RATIO`）と同じ */
const LEG_MAX_TIME_RATIO = 1.25;
/** 本命とこれ以上重なっていれば同じ案とみなす */
const LEG_SAME_OVERLAP = 0.95;

module.exports = {
  routeWithValhallaSegmented, withHeadAlternates, withLegAlternates, keepsLegAlternate, mergeRuns, splitRuns, hasMixedConditions, endBearing,
  ARRIVAL_TYPES, DEPARTURE_TYPES, LEG_MAX_TIME_RATIO, LEG_SAME_OVERLAP,
  switchManeuver, switchFromProbe, turnAtSwitch, probeSwitch, sameRoadOf, SWITCH_STRAIGHT_DEGREES,
};
