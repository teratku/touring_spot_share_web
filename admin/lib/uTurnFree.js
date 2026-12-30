"use strict";
/**
 * ナビ中の引き直しで、**Uターンさせない道**を選ぶ。
 *
 * ⚠️ **利用者の要望（2026-12-28）**:「リルートですが、google map を見習いたい。信号や交差点でUターンを指示が
 *    よくあって、それはユーザーにとってだいぶ負担が大きい。そこで、Uターンはせずに、google map みたいに
 *    部分的にルートを作り替えて繋げたい」。
 *
 * 【起きていたこと】 Valhalla は同じ線の上では折り返さないが、上下線が別の線になっている大きな道では、
 *    交差点で反対側の線へ移れる。「早く戻れる」ので、よくそれを選ぶ。12都市で数えると（2026-12-28）、
 *    曲がり損ねた97場面のうち40、ルートと逆向きに出た89場面のうち22に、Uターンが入っていた。
 *    向き（`heading`）を渡しても、効くのは出だしの線だけで、次の交差点の折り返しは止められない。
 *
 * 【直し方】
 *  1. **真後ろへ出発する経路は、出発の道を選び直す**（`settleStart`）。上下線が別の線の国道では、GPS が数m ずれて
 *     反対側の線に吸い付くと、向きの合う出方が無いので `heading` が無視される（186場面中48。選び直すと0）
 *  2. 折り返す所があったら、**折り返した先の道**を塞いで引き直す（`withoutUTurns`）。いまのアプリの頼み方にも効く
 *  3. 元の経路に繋ぐ所を何か所か渡されたら（`rejoin`）、それぞれへ引いて、いちばん良い所を選ぶ（`drawRejoin`）
 *  4. 繋ぐ所へは、曲がる回数を減らした道も引いて比べる。⚠️ Valhalla は時間ではなく点数で選び、細かい交差点の多い道を
 *     嫌うので、まっすぐ行くほうが早くても右左折の多い道を返す（秋葉原: まっすぐなら171秒・2回、返したのは187秒・6回）
 *
 * ⚠️ **形だけで見分けないこと。** 峠のヘアピンも線が折り返す。指示（曲がる所）のそばだけを見る
 * ⚠️ **Uターンを避けるために余分にかけてよいのは `PENALTY_SECONDS` まで。** 初めは5分にしていたが、
 *    「5分以上の余分にかかっても良い」（利用者の判断 2026-12-28）で15分にした。限りなくにはしない
 *    （山や川沿いの一本道では、折り返すほうが正しいことがある。上限を40分にすると、33分・21km の遠回りを選んだ）
 */
const { distance: metersBetween } = require("./routeLoops");
const { NARROW } = require("./narrowRoads");

/** 頭からこれより先は見ない（m）。引き直しで困るのは、これから走る所。⚠️ 元の道に繋ぐまでの道（`drawRejoin`）は全部見る */
const SEARCH_METERS = 10_000;
/** 立ち寄り先・行き先のこれより近くは見ない（m）。寄って戻る形はわざと */
const NEAR_STOP_METERS = 80;
/** 折り返しを見るとき、前後にどれだけ離れた所の向きを比べるか（m） */
const ARM_METERS = 30;
/** これ以上向きが変わったら折り返し（度） */
const REVERSAL_DEGREES = 150;
/** 折り返しの前と後の道が、これより離れていたら折り返しではない（m）。街区を回った形 */
const REVERSAL_GAP_METERS = 40;
/** 曲がる指示から、これより離れた折り返しは道なり（ヘアピン）とみなす（m） */
const NEAR_TURN_METERS = 60;
/** 塞ぐ点が、来た道からこれより近ければ、来た道の上とみなす（m）と、来た道をどこまで見るか（m） */
const BESIDE_METERS = 1.5;
const BESIDE_LOOK_METERS = 120;
/** 折り返した先のこれらの所（m）が、来た線からこれより近ければ、同じ道を戻っているとみなす（m） */
const ALONGSIDE_AT = [40, 70, 100];
const ALONGSIDE_METERS = 20;
/** ふつうのルート作りで、折り返し1回を避けるために余分にかけてよい時間（秒）と、塞いで引き直す回数。
 *  ⚠️ 引き直し（15分）より短くする。走る前なら、少し先の折り返しは落ち着いてできる。所要時間が延びるほうが目立つ */
const PLANNED_EXTRA_SECONDS = 300;
const PLANNED_ROUNDS = 4;
/** そのためにかけてよい待ち時間（ミリ秒）。過ぎたら、次の引き直しを始めない */
const PLANNED_BUDGET_MS = 2_000;
/** 塞いで引き直す回数の上限 */
const MAX_ROUNDS = 4;
/** 引き直しに使ってよい時間（ms）。走行中に待たせない */
const BUDGET_MS = 4_000;
/** 1回のUターンを、これだけの遅れとみなして比べる（秒）。＝ 折り返さないために余分にかけてよい時間 */
const PENALTY_SECONDS = 900;
/** 真後ろへ出発するのは、Uターン何回ぶんに数えるか（その場で向きを変えさせるのは、先の交差点の折り返しより悪い）。＝ 20分 */
const BACKWARD_WEIGHT = 4 / 3;
/** 真後ろへ出発するとき、その先を塞ぐ所（m）。何か所も塞ぐのは、1か所だと次の角で抜けて同じ形に戻るから */
const BEHIND_METERS = [80, 160, 300];
/** 塞いだせいで出発の道まで塞がり、別の道に載ったとみなす距離（m） */
const MAX_SNAP_METERS = 30;
/** 出発の道を選び直すとき、向きの合う道を探す範囲（m）。狭い方から試す（広いと横の別の道に乗る） */
const START_RADII = [15, 30];
/** 高速の上で出発の道を選び直すときの範囲（m）。上下線は13〜30m ほど離れている。⚠️ 高速の道だけから選ぶ */
const EXPRESSWAY_RADII = [30, 60];
/** 高速を走っていると分かっているとき（`fromExpressway`）の範囲（m）。⚠️ 広げないこと。分かれ道で間違えたほうの道にいるのに、
 *  元の本線（50m より離れている）に乗せてしまう */
const ON_EXPRESSWAY_RADIUS = 30;
/** 選び直した出発点が、範囲よりこれだけ外なら使わない（m）。⚠️ Valhalla は範囲の中に無いと、遠くの高速まで探しに行く */
const START_SLACK_METERS = 10;
/** 出だしの向きを見る所（m）と、真後ろとみなす角度（度） */
const START_LOOK_METERS = 20;
const BACKWARD_DEGREES = 100;
/** 元の経路に繋ぐ所は、いちばん早い案よりこれだけ遅くても、手前を選ぶ（秒）。選んだ道をなるべく残す */
const NEAR_FIRST_SECONDS = 60;
/** 繋ぐ所へ着けたとみなす離れ（m）と向きの違い（度）。⚠️ アプリの `NavRouteSplice` の許し幅と同じ（違うと、選んだのに繋がない） */
const REACH_METERS = 40;
const REACH_DEGREES = 60;
/** 繋ぐ所の数の上限 */
const MAX_REJOIN = 5;
/** 曲がる回数を減らして引くときの、曲がり1回の重さ（秒）。⚠️ Valhalla の点数の中だけの値。選ぶときは `TURN_SECONDS` で比べる */
const FEWER_TURNS_PENALTY = 90;
/** 曲がり1回を、何秒の遅れと同じに数えるか */
const TURN_SECONDS = 15;
/** 曲がる回数を減らすために、元の道をここまでとばしてよい（元の道での所要・秒） */
const SKIP_FOR_TURNS_SECONDS = 120;
/** 曲がる回数を減らすために、細い道が増えてよい長さ（m） */
const CRAMPED_SLACK_METERS = 100;

const RAD = Math.PI / 180;
const bearing = (a, b) => (Math.atan2((b[0] - a[0]) * Math.cos(a[1] * RAD), b[1] - a[1]) / RAD + 360) % 360;
const turnBetween = (a, b) => Math.abs(((b - a + 540) % 360) - 180);

/** `point` から、`heading` の真後ろへ `meters` の点 */
const behindPoint = ([lng, lat], heading, meters) =>
  [lng - (meters * Math.sin(heading * RAD)) / (111_320 * Math.cos(lat * RAD)), lat - (meters * Math.cos(heading * RAD)) / 111_320];

/** 線の頭から `upTo` までの、頭からの m */
function cumulative(points, upTo = Infinity) {
  const cum = [0];
  for (let i = 1; i < points.length && cum[i - 1] < upTo; i++) cum.push(cum[i - 1] + metersBetween(points[i - 1], points[i]));
  return cum;
}

/** 頭から `meters` の所の点 */
function pointAt(points, cum, meters) {
  let lo = 1, hi = cum.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < meters) lo = mid + 1; else hi = mid; }
  const a = points[lo - 1], b = points[lo], span = cum[lo] - cum[lo - 1];
  const t = span > 0 ? Math.max(0, Math.min(1, (meters - cum[lo - 1]) / span)) : 0;
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/** `point` と、線の `from`〜`to`（頭からの m）との離れ（m） */
function offLine([lng, lat], points, cum, from, to) {
  const kx = 111_320 * Math.cos(lat * RAD), xy = (p) => [(p[0] - lng) * kx, (p[1] - lat) * 111_320];
  let least = Infinity;
  for (let i = 1; i < cum.length && cum[i - 1] < to; i++) {
    if (cum[i] <= from) continue;
    const a = xy(points[i - 1]), b = xy(points[i]);
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]], len = dx * dx + dy * dy;
    const t = len > 0 ? Math.max(0, Math.min(1, -(a[0] * dx + a[1] * dy) / len)) : 0;
    least = Math.min(least, Math.hypot(a[0] + t * dx, a[1] + t * dy));
  }
  return least;
}

/**
 * 経路の頭のほうにある、折り返す所。
 *
 * @param {{points:Array, steps:Array}} route 引いた経路
 * @param {Array<[number,number]>} stops 立ち寄り先・行き先（そのそばは見ない）
 * @param {number} within 頭からここまでを見る（m）
 * @param {number} [riding] 走っている向き（度）。渡すと、**出発してすぐの折り返し**も見つける
 * @returns {Array<{meters:number, block:[number,number]}>} 頭からの m と、塞ぐ点（折り返した先の道の上）
 */
function uTurnSpots(route, stops = [], within = SEARCH_METERS, riding = undefined) {
  const drawn = route.points || [], steps = route.steps || [];
  if (drawn.length < 3) return [];
  // ⚠️ **出発点の手前に、いま走ってきた道を足すこと。** 折り返しは前後の道の向きを比べて見つけるので、足さないと
  //    頭の60m ほどが見えない。引き直しは角の手前から引くことが多く、ちょうどそこで折り返していた
  //    （2026-12-28。曲がり損ね47回のうち、残っていた8回の多くがこれ）
  const lead = Number.isFinite(riding) && !startsBackward(route, riding) ? 2 * ARM_METERS : 0;
  const points = lead ? [behindPoint(drawn[0], riding, lead), ...drawn] : drawn;
  const cum = cumulative(points, within + lead + 200), total = cum[cum.length - 1];
  const begins = (s) => cum[s.beginIndex + (lead ? 1 : 0)];
  const heading = (from, to) => bearing(pointAt(points, cum, Math.max(0, from)), pointAt(points, cum, Math.min(total, to)));
  const turns = steps.slice(1).filter((s) => !s.isLegEnd && begins(s) !== undefined).map(begins);
  const found = steps.filter((s) => /^uturn/.test(String(s.maneuver)) && begins(s) !== undefined).map(begins);
  for (let m = ARM_METERS; m < total - ARM_METERS; m += 10) {
    const a = pointAt(points, cum, m - ARM_METERS), b = pointAt(points, cum, m + ARM_METERS);
    if (metersBetween(a, b) >= REVERSAL_GAP_METERS) continue;
    if (turnBetween(heading(m - 2 * ARM_METERS, m - ARM_METERS), heading(m + ARM_METERS, m + 2 * ARM_METERS)) < REVERSAL_DEGREES) continue;
    if (!turns.some((t) => Math.abs(t - m) <= NEAR_TURN_METERS)) continue;
    if (found.some((t) => Math.abs(t - m) < 2 * NEAR_TURN_METERS)) continue;
    found.push(m);
  }
  const out = [];
  for (const m of found.sort((x, y) => x - y)) {
    if (m - lead > within) continue;
    const here = pointAt(points, cum, m);
    if (stops.some((p) => metersBetween(p, here) <= NEAR_STOP_METERS)) continue;
    // 折り返しきった所の少し先＝戻る側の道
    const before = heading(m - 2 * ARM_METERS, m - ARM_METERS);
    let k = m;
    while (k < m + 80 && turnBetween(before, heading(k, k + 10)) < REVERSAL_DEGREES) k += 5;
    // ⚠️ **来た道の上を塞がないこと。** 上下線がすぐ1本に戻る所では、折り返した先が来た道と同じ線になる。そこを塞ぐと
    //    前へも進めなくなり、真後ろへ出る経路が返る（東京タワー通り 2026-12-28）。手前の、離れている所まで戻す
    const onTheWay = (d) => offLine(pointAt(points, cum, d), points, cum, m - BESIDE_LOOK_METERS, m) < BESIDE_METERS;
    let at = Math.min(total, k + 15);
    while (at > m && onTheWay(at)) at -= 1;
    if (at <= m) at = Math.min(total, k + 15);
    out.push({ meters: Math.max(0, m - lead), block: pointAt(points, cum, at) });
  }
  return out;
}

/**
 * ふつうのルート作りの経路にある、本当の折り返し（1区間ぶん。立ち寄り先で向きを変えるのは区間の切れ目なので入らない）。
 *
 * ⚠️ **`uTurnSpots` をそのまま使わないこと。** 引き直しでは見逃さないほうに倒してあり、駅前の広場を回る形・V字の合流・山道の
 *    鋭い角まで数える（全国137本で、数えた折り返しの3分の2がこれ。2026-12-28）。塞ぐと出られなくなる・大回りになる。
 *    ここでは「Uターンの指示が付く所」と「同じ名前の道を、来た線に沿って戻る所」だけにする
 * @param {{points:Array, steps:Array<{maneuver:string, beginIndex:number, isLegEnd?:boolean, names?:Array<string>}>}} route
 */
function plannedUTurns(route) {
  const spots = uTurnSpots(route, [], Infinity);
  if (!spots.length) return [];
  const cum = cumulative(route.points), total = cum[cum.length - 1];
  const steps = route.steps.filter((s) => !s.isLegEnd);
  const namesAt = (m) => (steps.filter((s) => cum[s.beginIndex] <= Math.max(0, m)).pop() || {}).names || [];
  return spots.filter(({ meters }) => {
    const near = steps.filter((s, i) => i > 0 && Math.abs(cum[s.beginIndex] - meters) <= NEAR_TURN_METERS).map((s) => String(s.maneuver));
    if (near.some((m) => /^uturn/.test(m))) return true;
    if (near.some((m) => /^(ramp|keep|merge)/.test(m))) return false;
    const after = namesAt(meters + ALONGSIDE_AT[1]);
    if (!namesAt(meters - ALONGSIDE_AT[1]).some((n) => after.includes(n))) return false;
    return ALONGSIDE_AT.every((d) => meters + d < total
      && offLine(pointAt(route.points, cum, meters + d), route.points, cum, meters - 2 * BESIDE_LOOK_METERS, meters - 15) <= ALONGSIDE_METERS);
  });
}

const secondsOf = (route) => route.durationSeconds || 0;
const usable = (route) => !!(route && !route.error && Array.isArray(route.points) && route.points.length >= 2);

/** 走っている向きの真後ろへ出発する経路か */
function startsBackward(route, heading) {
  if (!Number.isFinite(heading)) return false;
  const cum = cumulative(route.points, START_LOOK_METERS);
  const ahead = pointAt(route.points, cum, Math.min(START_LOOK_METERS, cum[cum.length - 1]));
  return metersBetween(route.points[0], ahead) > 1 && turnBetween(heading, bearing(route.points[0], ahead)) > BACKWARD_DEGREES;
}

/** 真後ろへ出発する経路を引かせないために塞ぐ点（出発した先の道の上）。⚠️ 経路より先の点は塞がない（着く所を塞ぐ） */
function behindBlocks(route) {
  const cum = cumulative(route.points, BEHIND_METERS[BEHIND_METERS.length - 1]), total = cum[cum.length - 1];
  return BEHIND_METERS.filter((m) => m < total - NEAR_STOP_METERS).map((m) => pointAt(route.points, cum, m));
}

/**
 * 1本目を引く。真後ろへ出発するなら、向きの合う道から出発し直す。
 *
 * ⚠️ **はじめから範囲を広げないこと。** 真後ろへ出発しないときまで広げると、横を並んで走る別の道に乗った（実測3件）
 * ⚠️ **高速では、高速の道だけから選び直す**（`{ radius, expressway: true }`）。範囲を広げるだけだと下の道に乗る。
 *    前は、上下線が離れているとみて選び直していなかった。実測（2026-12-31・新東名の下り）: 位置が対向側へ15m ずれると、
 *    向きを渡していても反対向きに出て、次の IC で折り返す道になった（+26km）
 * ⚠️ **高速を走っていると分かっているとき（`fromExpressway`）は、はじめから高速の道だけで選ぶ。** 並ぶ一般道に乗せない
 *    （実測: 高速の本線で横に15m ずれると、670回中72回、並ぶ一般道から引いた）
 * @param {(blocks:Array, start:(number|{radius:number, expressway:true}|undefined))=>Promise<object>} draw
 * @returns {Promise<{route:object, startRadius:(number|object|undefined)}>}
 */
async function settleStart(draw, heading, { from, fromExpressway = false } = {}) {
  const near = (route, radius) => !from || metersBetween(from, route.points[0]) <= radius + START_SLACK_METERS;
  const onExpressway = async (radius) => {
    const startRadius = { radius, expressway: true };
    let route;
    try { route = await draw([], startRadius); } catch (_) { return null; }
    return usable(route) && near(route, radius) && !startsBackward(route, heading) ? { route, startRadius } : null;
  };
  if (fromExpressway) {
    const settled = await onExpressway(ON_EXPRESSWAY_RADIUS);
    if (settled) return settled;
  }
  const first = await draw([], undefined);
  if (!usable(first) || !startsBackward(first, heading)) return { route: first };
  if (((first.steps || [])[0] || {}).roadKind === "expressway") {
    for (const radius of EXPRESSWAY_RADII) {
      const settled = await onExpressway(radius);
      if (settled) return settled;
    }
    return { route: first };
  }
  for (const startRadius of START_RADII) {
    let next;
    try { next = await draw([], startRadius); } catch (_) { break; }
    if (usable(next) && !startsBackward(next, heading)) return { route: next, startRadius };
  }
  return { route: first };
}

/** `settleStart` が選んだ出発の仕方を、経路を引く条件にする（`routeWithValhalla` の `startRadius`・`startOnExpressway`） */
const startOptions = (start) => (start && typeof start === "object"
  ? { startRadius: start.radius, startOnExpressway: true } : { startRadius: start });

/**
 * 折り返す所を塞ぎながら引く。
 *
 * @param {(blocks:Array<[number,number]>)=>Promise<object>} draw 塞ぐ点を受け取って1本引く
 * @param {object} o `first` もう引いてある1本目・`from` 出発点・`heading` 走っている向き・`stops` 立ち寄り先と行き先・`within` 折り返しを探す範囲（m）・`now` 時計（検査用）
 * @returns {Promise<{route:object, uTurns:number}>} いちばん良かった経路（引けなければ最初の答えのまま）
 */
async function withoutUTurns(draw, { first: given, from, heading, stops = [], within, now = Date.now, startedAt = now() } = {}) {
  const first = given || await draw([]);
  if (!usable(first)) return { route: first, uTurns: 0 };
  const score = (c) => secondsOf(c.route) + c.uTurns * PENALTY_SECONDS;
  // ⚠️ **真後ろへの出発も数えること。** 塞いだ結果、向きを変えて出るしか無くなった経路を「Uターン無し」と
  //    選んでしまう（実測6件）
  const candidateOf = (route, spots) => ({ route, uTurns: spots.length + (startsBackward(route, heading) ? BACKWARD_WEIGHT : 0) });
  // ⚠️ **真後ろへ出発したら、後ろの道も塞いで続けること。** 折り返す所を塞ぎきると真後ろへ出発する経路が返る。
  //    そこで止めると、少し遠回りすれば前へ抜けられる場面でも、折り返しが残る（実測6件のうち3件）
  const toBlock = (route, spots) => [...spots.map((s) => s.block), ...(startsBackward(route, heading) ? behindBlocks(route) : [])];
  const blocks = [];
  let current = first, spots = uTurnSpots(first, stops, within, heading);
  let best = candidateOf(first, spots);
  for (let round = 0; round < MAX_ROUNDS && now() - startedAt < BUDGET_MS; round++) {
    const more = toBlock(current, spots);
    if (!more.length) break;
    blocks.push(...more);
    let next;
    try { next = await draw(blocks.slice()); } catch (_) { break; }
    if (!usable(next)) break;
    // ⚠️ 出発の道まで塞いで、横の道に載った。その経路は走り出せない
    if (from && metersBetween(from, next.points[0]) > Math.max(MAX_SNAP_METERS, metersBetween(from, first.points[0]) + 5)) break;
    current = next;
    spots = uTurnSpots(next, stops, within, heading);
    const candidate = candidateOf(next, spots);
    if (score(candidate) < score(best)) best = candidate;
  }
  return best;
}

/** 右左折の数（分岐・側道の「左方向」「右方向」は数えない） */
const turnsOf = (route) => (route.steps || []).slice(1).filter((s) => /^turn(Sharp)?(Left|Right)$/.test(s.maneuver)).length;

/** 走りにくい細い道の長さ（m）。生活道路・農道と、車道 5.5m 未満の国道・主要地方道（センサス） */
const crampedMeters = (route) => (route.classSpans || []).filter((s) => NARROW.narrowClasses.includes(s.roadClass))
  .concat(route.narrowSpans || []).reduce((a, s) => a + (s.meters || 0), 0);

/** 繋ぐ所へ、元の経路と同じ向きで着いたか。⚠️ 向きを頼んでも、その向きの道が無い側に吸い付くと守られない（実測11件） */
function reaches(option, route) {
  const end = route.points[route.points.length - 1];
  if (metersBetween(end, option.to) > REACH_METERS) return false;
  if (!Number.isFinite(option.heading)) return true;
  let i = route.points.length - 1;
  while (i > 0 && metersBetween(route.points[i], end) < START_LOOK_METERS) i--;
  return metersBetween(route.points[i], end) < 1 || turnBetween(option.heading, bearing(route.points[i], end)) <= REACH_DEGREES;
}

/**
 * 元の経路に繋ぐ所を何か所か試して、いちばん良い1本を返す。
 *
 * ⚠️ **「いちばん早い」だけで選ばないこと。** 先へ繋ぐほど早く着くことがあるが、そのぶん利用者が選んだ道
 *    （下道・景色の良い道）をとばす。Uターンが増えず、`NEAR_FIRST_SECONDS` 以内の遅れなら、手前の所に繋ぐ
 *
 * @param {Array<{to:[number,number], heading?:number, restSeconds?:number}>} options 手前から順
 * @param {(option:object, blocks:Array, startRadius:(number|undefined))=>Promise<object>} draw
 * @returns {Promise<{route:object, index:number, uTurns:number}|null>} どこへも引けなければ null
 */
async function drawRejoin(options, draw, { from, heading, fromExpressway = false, now = Date.now } = {}) {
  const startedAt = now();
  // ⚠️ 出発の道は1か所で決めて、ほかの所でも同じにする（1か所ずつ選び直すと、問い合わせが倍になる）。
  //    いちばん手前で決めないこと（近すぎて、出発し直しても真後ろへ出ることがある）
  const probe = Math.min(2, options.length - 1);
  let settled = { route: null };
  try { settled = await settleStart((blocks, radius) => draw(options[probe], blocks, radius), heading, { from, fromExpressway }); } catch (_) { /* 下で試す */ }
  const one = async (option, index, fewerTurns) => {
    try {
      // ⚠️ **繋ぐ所まで全部見ること。** 10km で切ると、遠回りした 15km 先で折り返す道を「Uターン無し」と選んだ（静岡）
      const got = await withoutUTurns((blocks) => draw(option, blocks, settled.startRadius, fewerTurns),
        { first: index === probe && !fewerTurns ? settled.route : null, from, heading, stops: [], within: Infinity, now, startedAt });
      if (!usable(got.route) || !reaches(option, got.route)) return null;
      return { ...got, index, seconds: secondsOf(got.route) + (option.restSeconds || 0),
               turns: turnsOf(got.route), cramped: crampedMeters(got.route) };
    } catch (_) {
      return null;
    }
  };
  const skipped = (index, from) => (options[from].restSeconds || 0) - (options[index].restSeconds || 0);
  const pairs = await Promise.all(options.map((option, index) => Promise.all(
    [one(option, index, false), skipped(index, 0) <= SKIP_FOR_TURNS_SECONDS ? one(option, index, true) : null])));
  /** 目的地までの曲がる回数（繋いだ先の分も）*/
  const allTurns = (c) => c.turns + (options[c.index].restTurns || 0);
  const effort = (c) => c.seconds + c.uTurns * PENALTY_SECONDS + allTurns(c) * TURN_SECONDS;
  const least = (list) => list.reduce((a, b) => (effort(b) < effort(a) ? b : a));
  // ⚠️ **曲がる回数のために、細い道へ入れないこと**（利用者 2026-12-28「確かに細い道だとユーザーの走行が窮屈か」）
  const roomy = (c, than) => c.cramped <= than.cramped + CRAMPED_SLACK_METERS;
  // ⚠️ Uターンが減るなら、細くてもよい（いつもの引き方では避けられなかった所。利用者の判断「遠回りしても折り返さない」）
  const ok = pairs.map(([usual, fewer]) => (usual && fewer && (fewer.uTurns < usual.uTurns || roomy(fewer, usual))
    ? least([usual, fewer]) : usual || fewer)).filter(Boolean);
  if (!ok.length) return null;
  const score = (c) => c.seconds + c.uTurns * PENALTY_SECONDS;
  const best = ok.reduce((a, b) => (score(b) < score(a) ? b : a));
  const near = ok.find((c) => c.uTurns <= best.uTurns && c.seconds <= best.seconds + NEAR_FIRST_SECONDS) || best;
  // 少し先に繋げば曲がる回数が減るなら、そちらにする（外堀通りをまっすぐ行けば2回で済むのに、手前に繋いで6回曲がらせていた）。
  // ⚠️ 残りの回数が届いていないと比べられない（手前ほど少なく見える）。おすすめ道路はとばさない
  if (options.some((o) => !Number.isFinite(o.restTurns))) return near;
  return least([near, ...ok.filter((c) => c.index > near.index && c.uTurns <= near.uTurns && !options[c.index].passesFunRoad
    && allTurns(c) < allTurns(near) && roomy(c, near) && skipped(c.index, near.index) <= SKIP_FOR_TURNS_SECONDS)]);
}

/** 届いた「繋ぐ所」の形を確かめる。使えるものが無ければ空 */
function sanitizeRejoin(rejoin) {
  if (!Array.isArray(rejoin) || rejoin.length > MAX_REJOIN) return [];
  const ok = rejoin.every((r) => r && Array.isArray(r.to) && r.to.length === 2 && r.to.every(Number.isFinite));
  if (!ok) return [];
  return rejoin.map((r) => ({
    to: r.to, heading: Number.isFinite(r.heading) ? r.heading : undefined,
    restSeconds: Number.isFinite(r.restSeconds) && r.restSeconds > 0 ? r.restSeconds : 0,
    restTurns: Number.isInteger(r.restTurns) && r.restTurns >= 0 ? r.restTurns : undefined,
    passesFunRoad: r.passesFunRoad === true,
  }));
}

/**
 * 引き直しの1本を引く。**ナビの引き直しだけに効く**（走っている向き `heading` が渡されたとき）。
 *
 * @param routeFn `(from, to, opts) => 経路`（`routeWithValhallaSegmented`）
 * @param o.rejoin 元の経路に繋ぐ所（手前から順）。新しいアプリだけが送ってくる
 * @returns {Promise<{route:object, rejoinIndex:(number|null)}>}
 */
async function drawForReroute(from, to, opts, routeFn, { rejoin = [] } = {}) {
  const { heading, fromExpressway } = opts;
  if (rejoin.length) {
    // ⚠️ **繋ぐ所は着く場所ではない。** 渡らずに着ける側へ寄せると、そのために回り込む
    const base = { ...opts, arriveOnNearSide: false, avoidUTurns: false, vias: [], stopAt: [], throughStopAt: [], viaHeadings: undefined, alternates: 0 };
    const got = await drawRejoin(rejoin, (option, uTurnBlocks, startRadius, fewerTurns) =>
      routeFn(from, option.to, { ...base, toHeading: option.heading, uTurnBlocks, ...startOptions(startRadius),
                                 ...(fewerTurns ? { maneuverPenalty: FEWER_TURNS_PENALTY } : {}) }), { from, heading, fromExpressway });
    if (got) return { route: got.route, rejoinIndex: got.index };
    return { route: { error: "繋ぐ所まで引けません" }, rejoinIndex: null };
  }
  if (!Number.isFinite(heading)) return { route: await routeFn(from, to, opts), rejoinIndex: null };
  const draw = (uTurnBlocks, startRadius) => routeFn(from, to, { ...opts, avoidUTurns: false, uTurnBlocks, ...startOptions(startRadius) });
  const { route: first, startRadius } = await settleStart(draw, heading, { from, fromExpressway });
  const got = await withoutUTurns((blocks) => draw(blocks, startRadius),
    { first, from, heading, stops: [...(opts.vias || []), to] });
  return { route: got.route, rejoinIndex: null };
}

module.exports = {
  uTurnSpots, plannedUTurns, startsBackward, behindBlocks, reaches, turnsOf, crampedMeters, settleStart, withoutUTurns, drawRejoin, sanitizeRejoin, drawForReroute,
  SEARCH_METERS, NEAR_STOP_METERS, MAX_ROUNDS, PENALTY_SECONDS, NEAR_FIRST_SECONDS, MAX_REJOIN, BUDGET_MS,
  FEWER_TURNS_PENALTY, TURN_SECONDS, SKIP_FOR_TURNS_SECONDS, CRAMPED_SLACK_METERS,
  PLANNED_EXTRA_SECONDS, PLANNED_ROUNDS, PLANNED_BUDGET_MS, START_RADII, BEHIND_METERS, NEAR_TURN_METERS, REACH_METERS, REACH_DEGREES,
};
