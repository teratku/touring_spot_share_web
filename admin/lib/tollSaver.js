"use strict";
/**
 * **いいとこ取り**（高速・有料と下道を混ぜて、料金を少なくする）。
 * 利用者の要望（2026-12-06）「高速道路と有料道路と一般のいいとこ取りでルート生成できるようにしたい（料金を少なくしたい）」。
 * 設計書: app repo `docs/toll-route-plan.md` 7章（考え方）・10章（決めたこと）・15章（作ったもの）。
 *
 * 【やり方】
 * 1. 高速を使う経路 R（ふつうに引いたもの）の上の出口・入口を並べる（`toll-ramps.json`。同じ向きで通る点だけ）。
 *    R そのものの乗った所・降りた所も入れる（「高速多め」を同じ形で表せるように）
 * 2. 下道の所要時間を見積もる:
 *    - 近い組（一直線 60km 以内）は Valhalla の所要時間の表（`sources_to_targets`・高速と有料を避ける重み）
 *    - ⚠️ 遠い組は表が返らない（実測: 一直線 100km あたりから null）→ **下道だけの経路 R0 に沿った時間**で見積もる
 *      （点から R0 のいちばん近い点まで一直線×1.35 を 40km/h で＋R0 の上の時間）
 *    - 下道の時間は 45km/h を上限にする（`lib/realisticTime.js` と同じ。表の時間は楽観的）
 * 3. **動的計画法**: 「入口の手前の一般道にいる」「出口の先の一般道にいる」を状態にして、
 *    費用 = 時間（時）× 時間の値段 λ ＋ 料金。高速の i→j は R の上の時間と、R の有料の辺を切り取った料金
 *    （`tollFee.feeOf`。降りて乗り直すと固定額・逓減・80km が数え直しになるのが自然に入る）
 * 4. λ を 1,000・2,000・3,000 円/時（10章）で解き、違う答えだけ経路にする（入口・出口を経由地にして、
 *    下道の区間は高速と有料を避ける条件で引く＝`segmentedRoute.js` の区間ごとの条件）
 *
 * ⚠️ 経由地（立ち寄り先・おすすめ道路）があるときは、経由地で区切った区間ごとに解く（高速の走行は経由地をまたがない）。
 *    区間ごとの条件で有料・高速を避けている区間は R が下道なので出口・入口が無く、そのまま残る
 */
const fs = require("fs");
const path = require("path");
const tollFee = require("./tollFee");

const FILE = path.join(__dirname, "..", "data", "toll-ramps.json");
const BASE = process.env.VALHALLA_URL || "http://localhost:8002";

//: 時間の値段（円/時）。10章「1,000・2,000・3,000」
const LAMBDAS = [1000, 2000, 3000];
//: 表で引く下道の組（一直線 km）。これより遠い組は R0 に沿って見積もる
const DIRECT_KM = 60;
//: 出口・入口が経路の上にあるとみなす距離（km）と向きの差（度）
const ON_ROUTE_KM = 0.03;
const BEARING_TOLERANCE = 45;
//: 下道の上限速度（km/h・`realisticTime.js` の SURFACE_CAP_KMH）
const SURFACE_CAP_KMH = 45;
//: R0 に寄せる道のりの見込み（一直線の何倍・何 km/h）
const ANCHOR_DETOUR = 1.35;
const ANCHOR_KMH = 40;
//: 降りて乗り直す手間（秒）。わずかな得のために何度も降りる案を出さない
const REENTRY_PENALTY_SECONDS = 300;
//: 料金の分からない有料の道の見込み（円/km）
const UNKNOWN_YEN_PER_KM = 30;
//: 乗り降りの点のそばの U ターンを見る範囲（km）と、別の IC で解き直す回数
//: ⚠️ 実機で報告（2026-12-06）「若干ルートとしては変なルート」: 海老名IC（圏央道の南行き）の入口の点へ、
//:    県道46号を南から来ると入口を通り過ぎて 400m 先の交差点で 8m の脇道に入って U ターンし、戻って乗っていた
//:    （入口の点は道の交差点。その向きからはランプへ曲がれない）。そういう入口・出口は外して解き直す
//: ⚠️ 2026-12-09 に 1.0 → 2.0km。実機で報告「Uターン路が発生してしまっている」: 小金井→熱海の案（厚木西IC→高速）で、
//:    国道129号を南へ来て船子北谷を右に曲がれず（車でも曲がらない）、130m 先で U ターンして戻り左折していた。
//:    U ターンの所は厚木西IC の入口の点から 1.18km で、1km では拾えなかった。外して解き直すと伊勢原IC から乗る案
//:    （同じ 800円・+4分・U ターンなし）になる
const UTURN_NEAR_KM = 2.0;
const UTURN_RETRIES = 2;

let cached = null;

/** 出口・入口の表（無ければ null＝いいとこ取りをしない） */
function loadRamps(file = FILE) {
  if (cached && cached.file === file) return cached.data;
  let data = null;
  try {
    const doc = JSON.parse(fs.readFileSync(file, "utf8"));
    const grid = new Map();
    const put = (kind, r) => {
      const rec = { kind, lat: r[0], lon: r[1], brg: r[2], local: [r[3], r[4]], name: doc.names[r[5]] || "", smart: !!(r[6] & 1) };
      const key = `${Math.floor(r[0] / 0.01)}:${Math.floor(r[1] / 0.01)}`;
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key).push(rec);
    };
    for (const r of doc.exits || []) put("exit", r);
    for (const r of doc.entries || []) put("entry", r);
    data = { grid };
  } catch (_) {
    data = null;
  }
  cached = { file, data };
  return data;
}

function kmBetween(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b[0] - a[0]) / 2) ** 2
    + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(rad(b[1] - a[1]) / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.sqrt(h));
}

function bearingOf(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const y = Math.sin(rad(b[1] - a[1])) * Math.cos(rad(b[0]));
  const x = Math.cos(rad(a[0])) * Math.sin(rad(b[0])) - Math.sin(rad(a[0])) * Math.cos(rad(b[0])) * Math.cos(rad(b[1] - a[1]));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

const angleDiff = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };
/** 経路の点（[経度, 緯度]）→ [緯度, 経度] */
const ll = (pt) => [pt[1], pt[0]];

/** 点ごとの累積距離（km） */
function cumKm(points) {
  const out = [0];
  for (let i = 1; i < points.length; i++) out.push(out[i - 1] + kmBetween(ll(points[i - 1]), ll(points[i])));
  return out;
}

/** 点ごとの累積時間（秒）。指示（beginIndex・endIndex・durationSeconds）の時間を距離で按分する */
function cumSeconds(points, steps, cum = cumKm(points)) {
  const out = new Array(points.length).fill(null);
  out[0] = 0;
  let t = 0;
  for (const st of steps || []) {
    const b = st.beginIndex, e = st.endIndex;
    if (b == null || e == null || e <= b) continue;
    const len = cum[e] - cum[b];
    const dur = Number(st.durationSeconds) || 0;
    for (let i = b; i <= e; i++) {
      const v = t + (len > 0 ? dur * ((cum[i] - cum[b]) / len) : 0);
      if (out[i] == null || i > b) out[i] = v;
    }
    t += dur;
  }
  // 埋まらなかった点は前の値
  for (let i = 1; i < out.length; i++) if (out[i] == null) out[i] = out[i - 1];
  return out;
}

/** 有料の辺の並び（`tollFee.compactEdges` の形）を点の番号 [i0, i1] で切り取る。km は重なった距離の割合で */
function sliceCompact(compact, i0, i1, cum) {
  const out = [];
  for (const x of compact || []) {
    if (x.brk) {
      if (out.length) out.push(x);
      continue;
    }
    const b = Math.max(x.b, i0), e = Math.min(x.e, i1);
    if (e <= b) continue;
    const whole = cum[x.e] - cum[x.b];
    const part = cum[e] - cum[b];
    const ratio = whole > 0 ? part / whole : (e - b) / Math.max(1, x.e - x.b);
    if (x.free != null) {
      out.push({ free: x.free * ratio, b, e });
    } else {
      const y = { ...x, km: x.km * ratio, b, e };
      if (b !== x.b && y.p) y.p = null;
      if (e !== x.e && y.q) y.q = null;
      out.push(y);
    }
  }
  while (out.length && out[out.length - 1].brk) out.pop();
  return out;
}

/** 料金（円）。ETC が無ければ現金。料金の分からない道は km あたりの見込み */
function yenOf(fee, etc) {
  if (!fee) return 0;
  const priced = etc ? fee.total.etc : fee.total.cash;
  return priced + (fee.unknown || []).reduce((a, u) => a + u.km * UNKNOWN_YEN_PER_KM, 0);
}

/**
 * 経路 R の上の出口・入口（同じ向きで通るもの・有料の辺の範囲の中）＋R が乗った所・降りた所
 * @returns {Array<{kind:"exit"|"entry", at:number, local:[number,number], name:string, smart:boolean, own?:boolean}>}
 *          `at` は R の点の番号。`local` は一般道の側の点 [緯度, 経度]
 */
function eventsOnRoute(points, compact, ramps, opts = {}) {
  const tollItems = (compact || []).filter((x) => x.free == null && !x.brk);
  if (!tollItems.length) return [];
  const inToll = (i) => tollItems.some((x) => x.b <= i && i <= x.e);
  const out = [];
  if (ramps) {
    for (let i = 0; i + 1 < points.length; i++) {
      if (!inToll(i)) continue;
      const a = ll(points[i]);
      const key = `${Math.floor(a[0] / 0.01)}:${Math.floor(a[1] / 0.01)}`;
      const list = ramps.grid.get(key);
      if (!list) continue;
      const brg = bearingOf(a, ll(points[Math.min(points.length - 1, i + 1)]));
      for (const r of list) {
        if (opts.etc === false && r.smart) continue;
        if (kmBetween(a, [r.lat, r.lon]) > ON_ROUTE_KM) continue;
        if (angleDiff(brg, r.brg) > BEARING_TOLERANCE) continue;
        out.push({ kind: r.kind, at: i, local: r.local, name: r.name, smart: r.smart });
      }
    }
  }
  // R が乗った所・降りた所（有料の辺の塊ごと）。表に無い IC（関越の練馬など）でも「高速多め」を表せるように
  const runs = [];
  for (const x of compact || []) {
    if (x.brk) { runs.push(null); continue; }
    if (x.free != null) continue;
    const last = runs[runs.length - 1];
    if (last) last.e = x.e; else runs.push({ b: x.b, e: x.e });
  }
  for (const r of runs.filter(Boolean)) {
    const before = Math.max(0, r.b - 1), after = Math.min(points.length - 1, r.e + 1);
    out.push({ kind: "entry", at: r.b, local: ll(points[before]), name: "", smart: false, own: true });
    out.push({ kind: "exit", at: r.e, local: ll(points[after]), name: "", smart: false, own: true });
  }
  // 同じ種類で同じ所（100m 以内）は1つに（名前のあるほう）
  out.sort((x, y) => x.at - y.at || (x.kind === "entry" ? -1 : 1));
  const kept = [];
  for (const ev of out) {
    const dup = kept.find((k) => k.kind === ev.kind && Math.abs(k.at - ev.at) <= 3 && kmBetween(k.local, ev.local) < 0.1);
    if (dup) { if (!dup.name && ev.name) dup.name = ev.name; if (ev.own) dup.own = true; continue; }
    kept.push(ev);
  }
  // 名前の無い出来事（R が乗った所・降りた所）には近くの IC の名前（1.5km 以内）
  for (const ev of kept) {
    if (ev.name || !ramps) continue;
    const a = ll(points[ev.at]);
    let best = null, bd = 1.5;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        for (const r of ramps.grid.get(`${Math.floor(a[0] / 0.01) + dy}:${Math.floor(a[1] / 0.01) + dx}`) || []) {
          const d = kmBetween(a, [r.lat, r.lon]);
          if (r.name && d < bd) { bd = d; best = r.name; }
        }
      }
    }
    if (best) ev.name = best;
  }
  return kept;
}

/**
 * 動的計画法。出来事（出口・入口）は R の上の順。
 * @param {object} p
 *   - events: eventsOnRoute の結果（`s` 累積 km・`t` 累積秒を足したもの）
 *   - lam: 時間の値段（円/時）
 *   - local(a, b): 下道の秒（a, b は "O"・"D"・出来事の番号）。見積もれなければ null
 *   - fee(k, j): 入口 k から出口 j まで高速を走る料金（円）
 * @returns {{cost:number, legs:Array<[number, number]>}} legs は [入口の番号, 出口の番号]（無ければ下道だけ）
 */
function solve({ events, lam, local, fee }) {
  const perSec = lam / 3600;
  const A = new Map(), B = new Map();      // 入口の手前・出口の先にいる費用（と来た道）
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (ev.kind === "entry") {
      let best = null;
      const o = local("O", i);
      if (o != null) best = { cost: o * perSec, from: null };
      for (const [j, bj] of B) {
        if (events[j].s >= ev.s) continue;
        const x = local(j, i);
        if (x == null) continue;
        const c = bj.cost + (x + REENTRY_PENALTY_SECONDS) * perSec;
        if (!best || c < best.cost) best = { cost: c, from: j };
      }
      if (best) A.set(i, best);
    } else {
      let best = null;
      for (const [k, ak] of A) {
        if (events[k].s >= ev.s - 0.5) continue;
        const f = fee(k, i);
        if (f == null) continue;
        const c = ak.cost + (ev.t - events[k].t) * perSec + f;
        if (!best || c < best.cost) best = { cost: c, from: k };
      }
      if (best) B.set(i, best);
    }
  }
  let best = null;
  const od = local("O", "D");
  if (od != null) best = { cost: od * perSec, from: null };
  for (const [j, bj] of B) {
    const x = local(j, "D");
    if (x == null) continue;
    const c = bj.cost + x * perSec;
    if (!best || c < best.cost) best = { cost: c, from: j };
  }
  if (!best) return null;
  const legs = [];
  let j = best.from;
  while (j != null) {
    const k = B.get(j).from;
    legs.unshift([k, j]);
    j = A.get(k).from;
  }
  return { cost: best.cost, legs };
}

/** Valhalla の所要時間の表（秒・km）。取れなければ null の表 */
async function matrix(sources, targets, costing, costingOptions, baseUrl) {
  if (!sources.length || !targets.length) return [];
  try {
    const res = await fetch(`${baseUrl || BASE}/sources_to_targets`, {
      method: "POST",
      body: JSON.stringify({
        sources: sources.map(([lat, lon]) => ({ lat, lon })),
        targets: targets.map(([lat, lon]) => ({ lat, lon })),
        costing,
        costing_options: { [costing]: { ...(costingOptions || {}), use_highways: 0, use_tolls: 0 } },
      }),
    });
    const j = await res.json();
    if (!j.sources_to_targets) return sources.map(() => targets.map(() => null));
    return j.sources_to_targets.map((row) => row.map((x) => (x && x.time != null ? { sec: x.time, km: x.distance } : null)));
  } catch (_) {
    return sources.map(() => targets.map(() => null));
  }
}

/** 表の時間を下道の上限速度で直す（`realisticTime.js` と同じ考え） */
const realistic = (x) => (x ? Math.max(x.sec, (x.km / SURFACE_CAP_KMH) * 3600) : null);

/**
 * 1区間（経由地をまたがない）を解く。
 * @param R  高速を使う経路（`points`・`steps`・`tollCompact`）。区間は点の番号 [i0, i1]
 * @param R0 下道だけの経路（`points`・`steps`）。同じ区間は点の番号 [j0, j1]
 * @returns {Array<{lam, legs:[{entry, exit}], cost}>} λ ごとの答え（legs が空なら下道だけ）
 */
async function solveLeg(R, [i0, i1], R0, [j0, j1], opts = {}, deps = {}) {
  const ramps = deps.ramps !== undefined ? deps.ramps : loadRamps();
  const data = deps.feeData !== undefined ? deps.feeData : tollFee.load();
  if (!data) return [];
  const cum = deps.cum || cumKm(R.points);
  const secs = deps.secs || cumSeconds(R.points, R.steps, cum);
  const compact = sliceCompact(R.tollCompact, i0, i1, cum);
  const banned = opts.banned || null;
  const events = eventsOnRoute(R.points, compact, ramps, opts)
    .filter((ev) => ev.at >= i0 && ev.at <= i1)
    // ⚠️ 乗り降りの点のそばで U ターンした入口・出口は使わない（`suggest`・`UTURN_NEAR_KM`）
    .filter((ev) => !banned || !banned.has(localKey(ev.local)))
    .map((ev) => ({ ...ev, s: cum[ev.at], t: secs[ev.at] }));
  if (!events.some((e) => e.kind === "entry") || !events.some((e) => e.kind === "exit")) return [];

  // R0 に沿った見積もり（区間の中だけ）
  const p0 = R0.points.map(ll);
  const cum0 = deps.cum0 || cumKm(R0.points);
  const secs0 = deps.secs0 || cumSeconds(R0.points, R0.steps, cum0);
  const anchor = (x) => {
    let best = j0, bd = Infinity;
    for (let i = j0; i <= j1; i += 1) {
      const d = kmBetween(x, p0[i]);
      if (d < bd) { bd = d; best = i; }
    }
    return { i: best, sec: ((bd * ANCHOR_DETOUR) / ANCHOR_KMH) * 3600 };
  };
  const from = ll(R.points[i0]), to = ll(R.points[i1]);
  const pointOf = (k) => (k === "O" ? from : k === "D" ? to : events[k].local);
  const anchors = new Map();
  const anchorOf = (k) => { if (!anchors.has(k)) anchors.set(k, anchor(pointOf(k))); return anchors.get(k); };
  const alongR0 = (a, b) => {
    const A = a === "O" ? { i: j0, sec: 0 } : anchorOf(a);
    const Bn = b === "D" ? { i: j1, sec: 0 } : anchorOf(b);
    if (A.i > Bn.i) return null;
    return A.sec + (secs0[Bn.i] - secs0[A.i]) + Bn.sec;
  };

  // 近い組は表で引く
  const direct = new Map();
  const key = (a, b) => `${a}>${b}`;
  const near = (a, b) => kmBetween(pointOf(a), pointOf(b)) <= DIRECT_KM;
  const entries = events.map((e, i) => i).filter((i) => events[i].kind === "entry");
  const exits = events.map((e, i) => i).filter((i) => events[i].kind === "exit");
  const mx = deps.matrix || matrix;
  const ask = async (srcKeys, dstKeys) => {
    if (!srcKeys.length || !dstKeys.length) return;
    const rows = await mx(srcKeys.map(pointOf), dstKeys.map(pointOf), opts.costing || "motorcycle", opts.costingOptions, opts.baseUrl);
    srcKeys.forEach((a, r) => dstKeys.forEach((b, c) => {
      const v = realistic(rows[r] && rows[r][c]);
      if (v != null) direct.set(key(a, b), v);
    }));
  };
  await ask(["O"], entries.filter((i) => near("O", i)));
  await ask(exits.filter((j) => near(j, "D")), ["D"]);
  // 出口 → その先の入口（近い組だけ）。出口を 25 ずつまとめて引く
  for (let c = 0; c < exits.length; c += 25) {
    const src = exits.slice(c, c + 25);
    await ask(src, entries.filter((k) => src.some((j) => events[k].s > events[j].s && near(j, k))));
  }
  const local = (a, b) => {
    const d = direct.get(key(a, b));
    if (d != null) return d;
    return alongR0(a, b);
  };
  const feeCache = new Map();
  const fee = (k, j) => {
    const kk = `${k}:${j}`;
    if (!feeCache.has(kk)) {
      const f = (deps.feeOf || tollFee.feeOf)(sliceCompact(compact, events[k].at, events[j].at, cum), data);
      feeCache.set(kk, f ? yenOf(f, opts.etc !== false) : 0);
    }
    return feeCache.get(kk);
  };
  const out = [];
  for (const lam of deps.lambdas || LAMBDAS) {
    const r = solve({ events, lam, local, fee });
    if (!r) continue;
    out.push({ lam, cost: r.cost, legs: r.legs.map(([k, j]) => ({ entry: events[k], exit: events[j] })) });
  }
  return out;
}

/** 経由地が線のどの点か（順に・前の経由地より先で一番近い点） */
function viaIndices(points, vias) {
  const out = [];
  let from = 0;
  for (const v of vias || []) {
    const at = [v[1], v[0]];
    let best = from, bd = Infinity;
    for (let i = from; i < points.length; i++) {
      const d = kmBetween(at, ll(points[i]));
      if (d < bd) { bd = d; best = i; }
    }
    out.push(best);
    from = best;
  }
  return out;
}

/**
 * いいとこ取りの案を作る（経路まで引く）。
 * @param from, to [経度, 緯度]
 * @param opts 経路の条件（`buildRoute.js` の `routeOptionsFromBody`）。高速を使う条件のもの
 * @param main 高速を使う経路 R（`routeWithValhallaSegmented` の結果）
 * @param deps { route(from, to, opts) 経路を引く関数, matrix, ramps, feeData }
 * @returns {Promise<Array<{lams:number[], legs:Array<{entry:string, exit:string}>, route:object}>>}
 */
async function suggest(from, to, opts, main, deps = {}) {
  if (!main || !main.tollCompact || !main.tollCompact.length || !main.points) return [];
  const route = deps.route;
  const vias = Array.isArray(opts.vias) ? opts.vias : [];
  // 下道だけの経路 R0（区間ごとの条件も全部下道にする）
  const localCond = { avoidTolls: true, avoidHighways: true };
  const R0 = await route(from, to, {
    ...opts, avoidTolls: true, avoidHighways: true, excludeTolls: false, alternates: 0,
    legConditions: vias.length ? vias.map(() => localCond).concat([localCond]) : undefined,
  });
  if (!R0 || R0.error || !R0.points) return [];
  const iv = viaIndices(main.points, vias), jv = viaIndices(R0.points, vias);
  const bounds = [0, ...iv, main.points.length - 1], bounds0 = [0, ...jv, R0.points.length - 1];
  const cum = cumKm(main.points), secs = cumSeconds(main.points, main.steps, cum);
  const cum0 = cumKm(R0.points), secs0 = cumSeconds(R0.points, R0.steps, cum0);
  const ctx = { ...deps, cum, secs, cum0, secs0 };
  const userCond = Array.isArray(opts.legConditions) && opts.legConditions.length === vias.length + 1
    ? opts.legConditions : vias.map(() => ({ avoidTolls: !!opts.avoidTolls, avoidHighways: !!opts.avoidHighways }))
      .concat([{ avoidTolls: !!opts.avoidTolls, avoidHighways: !!opts.avoidHighways }]);
  const out = [];
  const tried = new Set();
  // ⚠️ **乗り降りの点のそばで U ターンする案は出さず、その入口・出口を外して解き直す**（`UTURN_NEAR_KM`）
  const banned = new Set();
  let lambdas = deps.lambdas || LAMBDAS;
  for (let attempt = 0; attempt <= UTURN_RETRIES && lambdas.length; attempt++) {
    const sOpts = { etc: opts.avoidEtcOnly ? false : true, costing: main.costing, costingOptions: main.costingOptions,
                    baseUrl: opts.baseUrl, banned };
    const perLeg = [];
    for (let L = 0; L + 1 < bounds.length; L++) {
      perLeg.push(await solveLeg(main, [bounds[L], bounds[L + 1]], R0, [bounds0[L], bounds0[L + 1]], sOpts,
                                 { ...ctx, lambdas }));
    }
    const plans = plansOf(perLeg, lambdas);
    const retry = [];
    for (const plan of plans.values()) {
      const key = plan.legs.map((l) => (l === null ? "R" : planKey(l))).join("/");
      if (tried.has(key)) continue;
      tried.add(key);
      const made = await buildPlan(plan);
      if (made && made.uturnAt.length) {
        for (const k of made.uturnAt) banned.add(k);
        retry.push(...plan.lams);
        continue;
      }
      if (made && made.result) out.push(made.result);
    }
    lambdas = retry;
  }
  return out;

  /** λ ごとに区間の答えを並べる。答えの無い区間は R のまま（その区間は高速を使う条件） */
  function plansOf(perLeg, lams) {
    const plans = new Map();
    for (const lam of lams) {
      const legs = perLeg.map((answers) => {
        const a = answers.find((x) => x.lam === lam);
        return a ? a.legs : null;
      });
      if (legs.every((l) => l === null)) continue;
      const k = legs.map((l) => (l === null ? "R" : planKey(l))).join("/");
      if (!plans.has(k)) plans.set(k, { lams: [], legs });
      plans.get(k).lams.push(lam);
    }
    return plans;
  }

  /**
   * 案の経路を引く。出さない案は result が無い。乗り降りの点のそばで U ターンしたら、その点の鍵を uturnAt に返す
   * @returns {Promise<{result?:object, uturnAt:string[]}|null>}
   */
  async function buildPlan(plan) {
    // ⚠️ R と同じ（どの区間も R の乗り降りそのまま）・下道だけ は別の候補があるので作らない
    const ownOnly = plan.legs.every((l) => l === null || (l.length > 0 && l.every((x) => x.entry.own && x.exit.own)));
    const allLocal = plan.legs.every((l) => l !== null && l.length === 0);
    if (ownOnly || allLocal) return null;
    // 経由地を組み直す: 元の経由地の間に入口・出口を差し込み、区間ごとの条件を付ける
    const nv = [], cond = [], stopMap = new Map(), headings = [], meta = [];
    for (let L = 0; L < plan.legs.length; L++) {
      const legs = plan.legs[L];
      if (legs === null) {
        cond.push(userCond[L]);
      } else {
        for (const x of legs) {
          cond.push(localCond);
          nv.push([x.entry.local[1], x.entry.local[0]]); headings.push(undefined);
          meta.push({ kind: "entry", name: x.entry.name || null, smart: !!x.entry.smart });
          cond.push({ avoidTolls: false, avoidHighways: false });
          nv.push([x.exit.local[1], x.exit.local[0]]); headings.push(undefined);
          meta.push({ kind: "exit", name: x.exit.name || null, smart: !!x.exit.smart });
        }
        cond.push(localCond);
      }
      if (L < vias.length) {
        stopMap.set(L, nv.length);
        nv.push(vias[L]);
        headings.push((opts.viaHeadings || [])[L]);
        meta.push({ kind: "via", via: L });
      }
    }
    const remap = (arr) => (Array.isArray(arr) ? arr.filter((i) => stopMap.has(i)).map((i) => stopMap.get(i)) : []);
    const r = await route(from, to, {
      ...opts, vias: nv, legConditions: cond, viaHeadings: headings, excludeTolls: false, alternates: 0,
      stopAt: remap(opts.stopAt), throughStopAt: remap(opts.throughStopAt),
    });
    if (!r || r.error || !r.points) return null;
    const uturnAt = uturnsNearStops(r, nv.filter((_, i) => meta[i].kind !== "via"));
    if (uturnAt.length) return { uturnAt };
    // ⚠️ **乗り降りの点から離れた所でも、本命より U ターンが多い案は出さない**（設計書 17.2「U ターンする案は出さない」。
    //    別の道筋・行き方違いと同じ決まり＝`segmentedRoute.js`）。そばに無いので、どの点を外せばよいかは分からない
    if (uturnCount(r) > uturnCount(main)) return { uturnAt: [] };
    // ⚠️ 引いてみたら高速多め（R）と同じだった（同じ料金で時間も3分以内）・有料を通らなかった案は出さない
    const yen = (x) => (x.tollFee ? x.tollFee.total.etc : 0);
    if (yen(r) === yen(main) && Math.abs(r.durationSeconds - main.durationSeconds) < 180) return { uturnAt: [] };
    if (!r.tollFee) return { uturnAt: [] };
    if (out.some((o) => yen(o.route) === yen(r) && Math.abs(o.route.durationSeconds - r.durationSeconds) < 180)) {
      return { uturnAt: [] };
    }
    return {
      uturnAt: [],
      result: {
        lams: plan.lams,
        legs: plan.legs.flatMap((l) => (l || []).map((x) => ({ entry: x.entry.name || null, exit: x.exit.name || null }))),
        // アプリが行き先の並び（NavLeg）を組み直すための材料。stops は経由地の並び（入口・出口・元の経由地）、
        // legConditions は「その点まで」の区間の条件（最後は目的地まで）。stops.length + 1 == legConditions.length
        plan: { stops: nv.map((c, i) => ({ lon: c[0], lat: c[1], ...meta[i] })), legConditions: cond },
        route: r,
      },
    };
  }
}

/** 入口・出口の点の鍵（`local` は [緯度, 経度]） */
const localKey = (local) => `${local[0].toFixed(6)},${local[1].toFixed(6)}`;

/**
 * 経路の U ターンのうち、乗り降りの点（[経度, 緯度]）から `UTURN_NEAR_KM` 以内のもの → その点の鍵
 * @param r 引いた経路（`steps`・`points`）
 */
function uturnsNearStops(r, stops) {
  const keys = new Set();
  for (const st of r.steps || []) {
    if (!String(st.maneuver || "").startsWith("uturn")) continue;
    const p = r.points[st.beginIndex];
    if (!p) continue;
    for (const c of stops) {
      if (kmBetween(ll(p), [c[1], c[0]]) <= UTURN_NEAR_KM) keys.add(localKey([c[1], c[0]]));
    }
  }
  return [...keys];
}

/** 経路の U ターンの指示の数 */
const uturnCount = (r) => (r && r.steps ? r.steps : []).filter((s) => String(s.maneuver || "").startsWith("uturn")).length;

/** 答えの見分け（同じ乗り降りなら同じ） */
const planKey = (legs) => legs.map((l) => `${l.entry.local.join(",")}>${l.exit.local.join(",")}`).join("|");

module.exports = {
  LAMBDAS, DIRECT_KM, UTURN_NEAR_KM, UTURN_RETRIES, loadRamps, localKey, uturnsNearStops, uturnCount, cumKm, cumSeconds, sliceCompact, eventsOnRoute, solve, solveLeg, matrix, planKey, yenOf,
  viaIndices, suggest,
};
