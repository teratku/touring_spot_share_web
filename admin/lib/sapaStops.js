/**
 * sapaStops.js
 *
 * **立ち寄り先が、上り・下りの両方がある1つの敷地の SA/PA のとき、寄れる側の駐車場に合わせる。**
 *
 * 利用者の報告（2026-12-30・新東名の下りで岡崎SA のあと、豊田東JCT から東海環状道へ案内されそうになった）を調べて見つけた。
 * ⚠️ 利用者は SA を立ち寄り先に入れていなかった。その件の元は引き直しの出発点（下の段落）で、こちらは調べる途中で見つけた別の誤り。
 * 岡崎SA は上りと下りの駐車場が1つの敷地にあり、車では行き来できない。検索で選んだ点（敷地の真ん中）が
 * **上り側の駐車場**に吸い付き、SA の前を通り過ぎて豊田松平IC で折り返し、上り側へ入る道になっていた。
 *   実測（静岡駅→岡崎SA→大阪駅）: 真ん中の点 375.7km・262分 → 下り側 333.9km・235分（寄らなければ 332.0km）
 *
 * 【決め方】もらった点と敷地の中の点をそれぞれ通して引き、いちばん早い側を選ぶ。
 *   実測（全国の高速34区間の両方向・寄る場面40通り）: 5km を超える無駄な寄り道 19通り → 4通り・悪くなった場面 0。
 *   残る4通りは、その向きからは入れない所（京丹波PA など）
 * ⚠️ **もらった点で十分なら変えない**（`WORTH_SECONDS` 以上早くなるときだけ）。
 * ⚠️ **距離で選ばないこと。** スマートIC で一般道へ下りる短いが遅い道を選ぶ（双葉SA）。
 * ⚠️ **ETC車載器の無い人には、スマートICを通る側を選ばない**（`avoidEtcOnly`）。
 * ⚠️ **名前に向きのある SA/PA（足柄SA（上り）など）は変えない。** 敷地が別なので、利用者が選んだ向きのまま。
 * ⚠️ **通るだけの点は変えない**（止まる場所だけ）。
 * ⚠️ 引けない・答えが来ないときは、もらった点のまま（経路は止めない）。
 *
 * **ナビの引き直しの出発点**も同じ（`alignSapaStart`）。岡崎SA（下り）で休んで出たら
 * 豊田東JCT へ下ろされそうになった。建物まで歩くと「外れた」とみなし、上り側の駐車場から引き直していた。
 */
"use strict";

const sapa = require("./sapa");
const smartIcGates = require("./smartIcGates");
const { DISPLACEMENTS } = require("./valhallaRoute");

//: これ以上（秒）早くなるときだけ変える。中の道の取り回しの差（1〜2分）では変えない。反対側は +5分以上
const WORTH_SECONDS = 180;
const CONCURRENCY = 4;
const TIMEOUT_MS = 8_000;

const toLoc = ([lon, lat]) => ({ lat, lon });

/** その点が入っている、上り・下りの両方がある敷地（無ければ null） */
function sharedAreaAt([lon, lat], areas = sapa.load()) {
  return (areas || []).find((a) => sapa.servesBothSides(a)
    && Math.abs(a.lat - lat) < 0.02 && Math.abs(a.lon - lon) < 0.02
    && sapa.pointInRing(lat, lon, a.ring)) || null;
}

/** 点を通して引いた時間（秒）と、点が吸い付いた先。引けない・通せない（ETC が要る）なら null */
async function through(point, { prev, next, heading, headingTolerance, inside, costing, gates, ask }) {
  const start = toLoc(prev);
  if (Number.isFinite(heading)) {
    start.heading = ((heading % 360) + 360) % 360;
    start.heading_tolerance = Number.isFinite(headingTolerance) ? headingTolerance : 45;
  }
  const at = { ...toLoc(point), type: "break" };
  // ⚠️ 敷地の点は中の道に寄せる（寄せないと本線に吸い付く）。もらった点は、本番の引き方と同じ（寄せない）
  if (inside) at.search_filter = { max_road_class: "service_other" };
  const locations = next ? [start, at, toLoc(next)] : [start, at];
  const json = await ask({ locations, costing, directions_type: "none" }).catch(() => null);
  if (!json || !json.trip || !Array.isArray(json.trip.legs) || !json.trip.legs.length) return null;
  const lines = json.trip.legs.map((l) => sapa.decode6(l.shape || ""));
  if (gates && smartIcGates.gatesOnRoute(lines.flat(), gates).length) return null;
  return { seconds: json.trip.summary.time || 0, at: lines[0][lines[0].length - 1] || point };
}

/** 1つの立ち寄り先に、寄れる側の点を選ぶ。変えなくてよければ null */
async function betterSide(point, area, context) {
  const tries = [{ point, inside: false },
    ...sapa.trialPoints(area, point).map((p) => ({ point: [p.lon, p.lat], inside: true }))];
  const got = new Array(tries.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, tries.length) }, async () => {
    while (next < tries.length) {
      const i = next++;
      got[i] = await through(tries[i].point, { ...context, inside: tries[i].inside });
    }
  }));
  const best = got.slice(1).filter(Boolean).sort((a, b) => a.seconds - b.seconds)[0];
  if (!best) return null;
  if (got[0] && got[0].seconds - best.seconds < WORTH_SECONDS) return null;
  return best.at.map((x) => Number(x.toFixed(6)));
}

/**
 * 立ち寄り先とゴールのうち、上り・下りの両方がある SA/PA を寄れる側へ合わせる。
 * @param opts 経路を引く条件（`routeOptionsFromBody`）。変えずに、変えた写しを返す
 * @returns {{to, opts, moved: Array<{from, to, meters}>}} `moved` は変えた点（アプリが印を動かすのに使う）
 */
async function alignSapaStops(from, to, opts, deps = {}) {
  const same = { to, opts, moved: [] };
  const bike = DISPLACEMENTS[opts.displacement];
  if (bike && !bike.canUseExpressway) return same;
  const vias = opts.vias || [];
  const stops = new Set(opts.stopAt || []);
  const points = [...vias, to];
  const areas = deps.areas || sapa.load();
  // ⚠️ 高速を避ける区間の先の SA は触らない（高速の上なので、引いて比べると条件に合わない道で決める）
  const avoids = (i) => {
    const c = Array.isArray(opts.legConditions) ? opts.legConditions[[...stops].filter((s) => s < i).length] : null;
    return c ? c.avoidHighways : !!opts.avoidHighways;
  };
  const targets = points
    .map((p, i) => ({ i, area: (i === vias.length || stops.has(i)) && !avoids(i) ? sharedAreaAt(p, areas) : null }))
    .filter((t) => t.area);
  if (!targets.length) return same;

  const fetchImpl = deps.fetch || globalThis.fetch;
  const base = opts.baseUrl || process.env.VALHALLA_URL || "http://localhost:8002";
  const ask = async (body) => (await fetchImpl(`${base}/route`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS),
  })).json();

  const out = [...points];
  const moved = [];
  for (const { i, area } of targets) {
    const at = await betterSide(points[i], area, {
      prev: i > 0 ? out[i - 1] : from, next: points[i + 1] || null,
      heading: i === 0 ? opts.heading : undefined, headingTolerance: opts.headingTolerance,
      costing: (bike && bike.costing) || "motorcycle", ask,
      gates: opts.avoidEtcOnly ? deps.gates || smartIcGates.load() : null,
    });
    if (!at) continue;
    out[i] = at;
    moved.push({ from: points[i], to: at,
                 meters: Math.round(sapa.meters(points[i][1], points[i][0], at[1], at[0])) });
  }
  if (!moved.length) return same;
  return { to: out[out.length - 1], opts: { ...opts, vias: out.slice(0, -1) }, moved };
}

const RAD = Math.PI / 180;
/** 線の出だしの向き（20m ほど先を見る） */
function startBearing(line) {
  const [a] = line;
  const b = line.find((p) => sapa.meters(a[1], a[0], p[1], p[0]) >= 20) || line[line.length - 1];
  return (Math.atan2((b[0] - a[0]) * Math.cos(a[1] * RAD), b[1] - a[1]) / RAD + 360) % 360;
}

/**
 * ナビの引き直しの出発点が、上り・下りの両方がある SA/PA の中なら、行き先へ早く行ける側の駐車場に合わせる。
 *
 * ⚠️ 走っている向き（`heading`）は当てにしない。歩いているあいだはコンパスの向き
 * ⚠️ **引き直しだけ**（`heading` つき）。ルート作りの出発点は、利用者が選んだ所のまま
 * @param rejoin 元の経路に繋ぐ所の候補（`uTurnFree.sanitizeRejoin`）。あれば、そこへ早く行ける側を選ぶ
 * @returns {{from, heading}|null} 変えなくてよければ null
 */
async function alignSapaStart(from, to, opts, rejoin = [], deps = {}) {
  if (!Number.isFinite(opts.heading) || opts.avoidHighways) return null;
  const bike = DISPLACEMENTS[opts.displacement];
  if (bike && !bike.canUseExpressway) return null;
  const area = sharedAreaAt(from, deps.areas || sapa.load());
  if (!area) return null;

  const option = rejoin[Math.min(2, rejoin.length - 1)];
  const goal = toLoc(option ? option.to : (opts.vias || [])[0] || to);
  if (option && Number.isFinite(option.heading)) Object.assign(goal, { heading: option.heading, heading_tolerance: 45 });
  const fetchImpl = deps.fetch || globalThis.fetch;
  const base = opts.baseUrl || process.env.VALHALLA_URL || "http://localhost:8002";
  const draw = async (start) => {
    try {
      const json = await (await fetchImpl(`${base}/route`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ locations: [start, goal], costing: (bike && bike.costing) || "motorcycle", directions_type: "none" }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })).json();
      const line = sapa.decode6(json.trip.legs[0].shape);
      return line.length > 1 ? { seconds: json.trip.summary.time || 0, line } : null;
    } catch (_) { return null; }
  };
  const [given, ...sides] = await Promise.all([
    draw({ ...toLoc(from), heading: ((opts.heading % 360) + 360) % 360, heading_tolerance: 45 }),
    // ⚠️ 中の道に寄せる（寄せないと本線に吸い付いて、どちらの側か分からない）
    ...sapa.trialPoints(area, from).map((p) => draw({ lat: p.lat, lon: p.lon, search_filter: { max_road_class: "service_other" } })),
  ]);
  const best = sides.filter(Boolean).sort((a, b) => a.seconds - b.seconds)[0];
  if (!best || !given || given.seconds - best.seconds < WORTH_SECONDS) return null;
  return { from: best.line[0], heading: Math.round(startBearing(best.line)) % 360 };
}

/**
 * 立ち寄り先・ゴールと、引き直しの出発点を、まとめて寄れる側へ合わせる。**経路を引く窓口はこれを通す。**
 * ⚠️ 失敗しても、もらったまま返す（経路は止めない）
 * @returns {{from, to, opts, moved}}
 */
async function alignSapa(from, to, opts, rejoin = [], deps = {}) {
  const stops = await alignSapaStops(from, to, opts, deps).catch(() => ({ to, opts, moved: [] }));
  const start = await alignSapaStart(from, stops.to, stops.opts, rejoin, deps).catch(() => null);
  // ⚠️ 側を替えた出発点は SA の中の道。高速の上から始めさせない
  return start ? { ...stops, from: start.from, opts: { ...stops.opts, heading: start.heading, fromExpressway: false } } : { ...stops, from };
}

module.exports = { alignSapa, alignSapaStops, alignSapaStart, betterSide, sharedAreaAt, WORTH_SECONDS };
