"use strict";
/**
 * **無料の自動車専用道を通る案**（「高速を避ける」のまま、札を付けた候補として1本だけ足す）。
 *
 * 利用者の報告（2026-12-29）「ルート生成で静岡方面が出ないのはなぜか？」。関東→大阪を、有料・高速を避けて引くと
 * 諏訪・飯田回りの 584km・15時間00分 で、国道1号の静岡回り（12時間43分）が出なかった。原因は2つ重なっていた:
 *   1. Valhalla は制限速度の入っていない国道を時速90km で数える（`realisticTime.js`）。山の国道回りが 8.5時間、
 *      静岡回りが 8.6時間に見えて負ける。`realisticTime` と信号で直すと逆になるが、直すのは道が決まったあと
 *   2. 国道1号の藤枝・浜名・潮見バイパス（計27km）は無料だが、地図では高速（motorway）。「高速を避ける」で落ちる
 *
 * 利用者の判断（2026-12-29「はい、その案で直す」）:
 *   - 「高速を避ける」の意味は変えない（本命・別の道は今までどおり高速を通らない。2026-10-14 の判断のまま）
 *   - 無料の自動車専用道を通ると**大きく早くなるときだけ**、候補を1本足す
 *   - 探すときは、国道の速さを時速60km までで見る。125cc 以下（自動車専用道を走れない）では出さない
 *
 * 【やり方】
 *   1. 「有料は避ける・高速は避けない」で2通り引く（いつもの速さ・時速60km まで）。それぞれ別の道も2本まで
 *   2. 有料を通らず、自動車専用道を本命より長く通るものを、2通りからいちばん早いもの1本ずつ選ぶ
 *   3. **自動車専用道の入口の手前を「通るだけの点」にして、いつもの条件で引き直す。** 見つけた道からずれた所には
 *      点を足してもう一度（2回まで）。出すのは引き直した経路
 *      ⚠️ 点が無いと、保存を開き直したとき・ナビで引き直したときに、上の 1 のせいで山の国道へ戻ってしまう
 *      （アプリは `NavTollSaverPlan` と同じ形で受け取り、行き先の並びに点を挟む）
 *   4. 引き直した経路で「有料なし・大きく早い・Uターンが増えない」を確かめ、いちばん早いものを1本だけ出す
 *      ⚠️ 時速60km までで引いた経路の時間は、同じ道でも長めに出る（大阪→広島で約30分）。**見つけた時点の時間で
 *         早さを決めないこと。** 比べてよいのは、いつもの条件で引き直した時間どうしだけ
 *
 * ⚠️ **頼まれたときだけ**（`/v1/route` の `freeExpressway: true`）。アプリは候補を出したあとに裏で頼む
 */
const { viaIndices, cumKm, uturnCount } = require("./tollSaver");
const { signalTimeOf } = require("./signalTime");
const { overlapRatio } = require("./corridorAlternates");
const { indexLine, distanceToIndexed } = require("./restrictionOverlap");
const { DISPLACEMENTS } = require("./valhallaRoute");

const BASE = process.env.VALHALLA_URL || "http://localhost:8002";

/** 探すときの速さの上限（km/h） */
const SEARCH_TOP_SPEED_KMH = 60;
/** これだけ早くならなければ出さない（秒と、本命に対する割合の両方） */
const MIN_SAVED_SECONDS = 15 * 60;
const MIN_SAVED_RATIO = 0.05;
/** 本命がこれより短ければ探さない（m）。15分早くなる余地が無い */
const MIN_MAIN_METERS = 20_000;
/** 本命より有料をこれ以上多く通るものは「無料」と呼べない（m・`alternateFilter.SLACK_METERS` と同じ） */
const TOLL_SLACK_METERS = 300;
/** 自動車専用道を本命よりこれ以上長く通るものだけ（m）。短い立体交差だけの違いは別の話 */
const MIN_EXPRESSWAY_METERS = 1_000;
/** 切れ目がこれ以下の自動車専用道は、ひと続きとみなす（m） */
const MERGE_GAP_METERS = 3_000;
/** 「通るだけの点」を入口のどれだけ手前に置くか（m）と、点の数の上限 */
const ENTRY_BEFORE_METERS = 300;
const MAX_ENTRIES = 8;
/** 見つけた道から、これより離れて、これより長く走ったら「ずれた」（m）。1回に足す点の数と、引き直す回数の上限 */
const STRAY_NEAR_METERS = 60;
const MIN_STRAY_METERS = 3_000;
const MAX_ANCHORS_PER_ROUND = 3;
const MAX_REDRAWS = 3;
/** 行き先の並びの点の上限（元の経由地も数える）。⚠️ Valhalla は50点まで */
const MAX_STOPS = 40;
/** これ以上重なる2本は同じ道とみなす */
const SAME_OVERLAP = 0.95;

const tollMetersOf = (r) => (Number(r && r.tollUnavoidableMeters) || 0);
const expresswayMetersOf = (r) => (Number(r && r.kindMeters && r.kindMeters.expressway) || 0);
/** 画面に出る時間（信号で止まる時間も足す） */
const secondsOf = (r) => (Number(r && r.durationSeconds) || 0) + signalTimeOf(r).totalSeconds;

/** 大きく早くなるか */
function savesEnough(seconds, mainSeconds) {
  const saved = mainSeconds - seconds;
  return saved >= MIN_SAVED_SECONDS && saved >= mainSeconds * MIN_SAVED_RATIO;
}

/**
 * この条件で出せるか。
 * ⚠️ 排気量が分からなければ出さない（125cc 以下は自動車専用道を走れない）
 * ⚠️ 区間ごとに条件が違うとき（どの区間の話か分からなくなる）・ナビの引き直し（向きつき）・通らない点があるときは出さない
 */
function applies(opts, { mixedLegs = false } = {}) {
  const bike = opts && DISPLACEMENTS[opts.displacement];
  return !!(bike && bike.canUseExpressway && opts.avoidHighways && !mixedLegs
    && !Number.isFinite(opts.heading) && !(opts.avoidPoints || []).length);
}

/** 無料の自動車専用道を通る経路か（本命と比べる） */
function isFreeExpresswayRoute(r, main) {
  return !!r && !r.error && Array.isArray(r.points)
    && tollMetersOf(r) <= tollMetersOf(main) + TOLL_SLACK_METERS
    && (Number(r.ferryMeters) || 0) <= (Number(main.ferryMeters) || 0)
    && expresswayMetersOf(r) >= expresswayMetersOf(main) + MIN_EXPRESSWAY_METERS
    && uturnCount(r) <= uturnCount(main);
}

/** 探すときの条件（有料は避ける・高速は避けない） */
const searchOptions = (opts) => ({
  ...opts, avoidTolls: true, avoidHighways: false, excludeTolls: true, legConditions: undefined,
});

/**
 * 2通りで引いて、出てきた経路を返す（本命は知らなくてよい＝本命と同時に引ける）。
 * @param draw `(from, to, opts) => 経路`
 * @returns 引き方ごとの経路の並び（`[[いつもの速さ…], [時速60km まで…]]`）
 */
async function search(from, to, opts, draw) {
  // ⚠️ **探すあいだだけ、高速の好みをいちばん上げる**（`use_highways: 1`。有料は塞いであるので無料の道だけ）。
  //    いつもの 0.5 だと東京→名古屋で藤枝バイパスなど 22km しか拾えず 9時間24分、1 なら 40km・8時間03分
  const tuning = { variants: { [opts.variant || "normal"]: { use_highways: 1 } } };
  const base = { ...searchOptions(opts), alternates: (opts.vias || []).length ? 0 : 2 };
  const drawn = await Promise.all([
    draw(from, to, { ...base, tuning }).catch(() => null),
    draw(from, to, { ...base, tuning: { ...tuning, topSpeed: SEARCH_TOP_SPEED_KMH } }).catch(() => null),
  ]);
  return drawn.map((r) => (r && !r.error ? [r, ...(r.alternates || [])] : []));
}

/** 自動車専用道のまとまり（点の番号と長さ）。短い切れ目はつなぐ */
function stretchesOf(route) {
  const out = [];
  let gap = Infinity;
  for (const s of route.kindSpans || []) {
    if (s.kind !== "expressway") { gap += s.meters; continue; }
    const last = out[out.length - 1];
    if (last && gap <= MERGE_GAP_METERS) { last.end = s.end; last.meters += s.meters; } else {
      out.push({ begin: s.begin, end: s.end, meters: s.meters });
    }
    gap = 0;
  }
  return out;
}

/**
 * 自動車専用道の入口の手前の点（経路の上の点の番号）。長いまとまりから `MAX_ENTRIES` 個まで、並びは走る順。
 * ⚠️ 経路の線の上の点をそのまま使う（上下線が別の線の国道で、反対側に吸い付かないように）
 */
function entryIndices(route) {
  const cum = cumKm(route.points);
  return stretchesOf(route)
    .filter((s) => s.meters >= MIN_EXPRESSWAY_METERS)
    .sort((a, b) => b.meters - a.meters).slice(0, MAX_ENTRIES)
    .sort((a, b) => a.begin - b.begin)
    .map((s) => {
      let i = s.begin;
      while (i > 0 && (cum[s.begin] - cum[i]) * 1000 < ENTRY_BEFORE_METERS) i--;
      return i;
    })
    // 出発してすぐの入口には置かない（出発地と重なる）
    .filter((i) => i > 0 && cum[i] * 1000 >= ENTRY_BEFORE_METERS);
}

/**
 * 引き直した経路 `drawn` が、見つけた経路 `found` からずれた所の真ん中の点（`found` の点の番号・長い順に3つまで）
 */
function strayIndices(found, drawn) {
  const index = indexLine(drawn.points);
  const cum = cumKm(found.points);
  const runs = [];
  let begin = -1;
  for (let i = 0; i <= found.points.length; i++) {
    const away = i < found.points.length && distanceToIndexed(found.points[i], index) > STRAY_NEAR_METERS;
    if (away) { if (begin < 0) begin = i; continue; }
    if (begin >= 0) runs.push({ begin, end: i - 1, meters: (cum[i - 1] - cum[begin]) * 1000 });
    begin = -1;
  }
  return runs.filter((r) => r.meters >= MIN_STRAY_METERS)
    .sort((a, b) => b.meters - a.meters).slice(0, MAX_ANCHORS_PER_ROUND)
    .map((r) => {
      const middle = (cum[r.begin] + cum[r.end]) / 2;
      let i = r.begin;
      while (i < r.end && cum[i] < middle) i++;
      return i;
    });
}

/**
 * 元の経由地のあいだに通るだけの点を挟んだ並び。アプリが行き先の並びを組み直す材料（`plan`）と、引き直しの条件
 * @param at 点を置く所（`route` の点の番号）
 */
function planOf(route, opts, at = entryIndices(route)) {
  const vias = Array.isArray(opts.vias) ? opts.vias : [];
  const viaAt = viaIndices(route.points, vias);
  const marks = [
    ...vias.map((p, via) => ({ at: viaAt[via], via, point: p, heading: (opts.viaHeadings || [])[via] })),
    ...[...new Set(at)].slice(0, Math.max(0, MAX_STOPS - vias.length)).map((i) => ({ at: i, point: route.points[i] })),
  ];
  // ⚠️ 元の経由地の順は変えない（同じ所なら経由地が先）
  marks.sort((a, b) => a.at - b.at || (a.via ?? Infinity) - (b.via ?? Infinity));
  const placed = new Map(marks.map((m, i) => [m.via, i]).filter(([via]) => via !== undefined));
  const remap = (list) => (Array.isArray(list) ? list : []).filter((i) => placed.has(i)).map((i) => placed.get(i));
  const condition = { avoidTolls: true, avoidHighways: false };
  return {
    options: {
      ...searchOptions(opts), alternates: 0,
      vias: marks.map((m) => m.point), viaHeadings: marks.map((m) => m.heading),
      stopAt: remap(opts.stopAt), throughStopAt: remap(opts.throughStopAt),
    },
    plan: {
      stops: marks.map((m) => ({
        lon: m.point[0], lat: m.point[1],
        ...(m.via === undefined ? { kind: "entry", name: null, smart: false } : { kind: "via", via: m.via }),
      })),
      legConditions: [...marks.map(() => condition), condition],
    },
  };
}

/** 道の名前らしいもの（番号・英語の名前は使わない） */
const isRoadName = (n) => /[ぁ-んァ-ヶ一-龠]/.test(n || "") && !/^国道\d*号?$/.test(n);

/** 通る自動車専用道の名前（長い順）。名前が分からなければ空 */
async function roadNamesOf(route, baseUrl) {
  const spans = stretchesOf(route).filter((s) => s.meters >= MIN_EXPRESSWAY_METERS).slice(0, MAX_ENTRIES);
  const km = new Map();
  await Promise.all(spans.map(async (s) => {
    try {
      const res = await fetch(`${baseUrl || BASE}/trace_attributes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shape: route.points.slice(s.begin, s.end + 1).map(([lon, lat]) => ({ lat, lon })),
          costing: "motorcycle", shape_match: "walk_or_snap",
          filters: { attributes: ["edge.names", "edge.road_class", "edge.length"], action: "include" },
        }),
        signal: AbortSignal.timeout(10_000),
      });
      for (const e of (await res.json()).edges || []) {
        if (e.road_class !== "motorway") continue;
        const name = (e.names || []).find(isRoadName);
        if (name) km.set(name, (km.get(name) || 0) + e.length);
      }
    } catch (_) {
      // 名前が取れなくても案は出す
    }
  }));
  return [...km].sort((a, b) => b[1] - a[1]).map(([name]) => name);
}

/**
 * 見つけた道を、いつもの条件で引き直して保つ。引き直しのうち `ok` でいちばん早いものを返す（無ければ null）
 */
async function hold(from, to, opts, found, draw, ok) {
  const at = entryIndices(found);
  let best = null;
  for (let round = 0; round < MAX_REDRAWS; round++) {
    const { options, plan } = planOf(found, opts, at);
    const route = await draw(from, to, options).catch(() => null);
    if (!route || route.error || !route.points) break;
    const seconds = secondsOf(route);
    if (ok(route, seconds) && (!best || seconds < best.seconds)) best = { route, plan, seconds };
    const more = strayIndices(found, route).filter((i) => !at.includes(i));
    if (!more.length) break;
    at.push(...more);
  }
  return best;
}

/**
 * 出す案（無ければ null）。
 * @param found `search` の答え
 * @param main 本命（「高速を避ける」のまま引いたもの）
 * @returns {Promise<{plan:object, route:object, roads:string[], expresswayMeters:number, savedSeconds:number}|null>}
 */
async function pick(from, to, opts, main, found, draw, deps = {}) {
  if (!main || main.error || !(main.lengthMeters >= MIN_MAIN_METERS)) return null;
  const mainSeconds = secondsOf(main);
  // ⚠️ ここではまだ「大きく早い」を求めない（時速60km までで引いたものは時間が長めに出ている）
  const picked = [];
  for (const list of found) {
    const best = list.filter((r) => isFreeExpresswayRoute(r, main))
      .map((r) => ({ r, s: secondsOf(r) })).filter((x) => x.s < mainSeconds).sort((a, b) => a.s - b.s)[0];
    if (best && !picked.some((p) => overlapRatio(best.r.points, p.points, indexLine(p.points)) >= SAME_OVERLAP)) picked.push(best.r);
  }
  const ok = (r, seconds) => isFreeExpresswayRoute(r, main) && savesEnough(seconds, mainSeconds);
  const held = (await Promise.all(picked.map((r) => hold(from, to, opts, r, draw, ok)))).filter(Boolean);
  const best = held.sort((a, b) => a.seconds - b.seconds)[0];
  if (!best) return null;
  return {
    plan: best.plan, route: best.route,
    roads: await (deps.roadNames || roadNamesOf)(best.route, opts.baseUrl),
    expresswayMeters: Math.round(expresswayMetersOf(best.route)),
    savedSeconds: Math.round(mainSeconds - best.seconds),
  };
}

module.exports = {
  SEARCH_TOP_SPEED_KMH, MIN_SAVED_SECONDS, MIN_SAVED_RATIO, MIN_MAIN_METERS, MIN_EXPRESSWAY_METERS, MERGE_GAP_METERS,
  ENTRY_BEFORE_METERS, MAX_ENTRIES, STRAY_NEAR_METERS, MIN_STRAY_METERS, MAX_REDRAWS, MAX_STOPS,
  applies, savesEnough, isFreeExpresswayRoute, search, stretchesOf, entryIndices, strayIndices, planOf, hold, isRoadName, roadNamesOf, pick,
};
