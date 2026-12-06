/**
 * tollFee.js
 *
 * **ルート候補の高速料金の目安**（軽自動車等＝二輪）を数える純ロジック（通信はしない）。
 *
 * 利用者の要望（2026-12-06）「料金を表示できるようにしたい（ETC・その他）」。
 * 設計書 app repo `docs/toll-route-plan.md`（段階1 料金の目安・5章）。
 *
 * 【材料】
 *   - `admin/data/toll-fee-ways.json` … OSM の道 ID → [仕組み, 区分, 名前の番号]（`admin/buildTollFees.py`）
 *   - `admin/data/toll-rates.json` … 単価（改定のたびに直す）
 *   - `admin/data/toll-calendar.json` … 休日割引の適用除外日・二輪車定率割引の期間（毎年3月に足す）
 *   無ければ料金を出さないだけ（経路は止めない）。
 *
 * 【数え方】
 *   - 経路の辺のうち有料の辺が続くあいだを**1回の走行**にする。仕組み（NEXCO・首都高…）が変わる所・
 *     一般道に降りた所で切る。⚠️ NEXCO 東・中・西のつなぎは切らない（1回の走行＝固定額は1回）
 *   - ⚠️ 名前の無い有料の辺（ランプ・JCT のつなぎ）は**走行を切らない**。距離は、前後に有料の辺がある
 *     ＝JCT のつなぎのときだけ数える（入口・出口のランプは数えない。NEXCO の距離は IC の間で、
 *     ランプを数えると1回あたり 20円ほど高くなる。JCT のつなぎを数えないと大月JCT で 4km 足りなかった）
 *   - ⚠️ 単価は区分で変わる（1.2倍＝大都市近郊・中京圏・圏央道の一部／伊勢湾岸道路は道の倍率）。
 *     休日割引は「休日割引ありの道の料金の割合」だけ割り引く（中京圏は1.2倍でも割引あり）
 *   - ⚠️ 名二環（区分 16）は前後の NEXCO と別の走行。札幌本線料金所（32）で走行が切れる。
 *     首都圏の本線料金所（64）は現金だけ切れる（ETC は起終点の一体の料金。2026-12-06 ドラぷらで確かめた）
 *   - ⚠️ 有料でない高速の辺が 5km 以下挟まっても走行を切らない（JCT のつなぎに有料の印が無いことがある。
 *     切ると固定額を二重に数える）。続きの有料の辺が来たら、挟まった分は走った距離に足す
 *   - 料金は場面ごとに全部返す（アプリが走る日・ETC の有無・二輪車定率割引の申し込みで選ぶ）:
 *     `cash` 現金 / `etc` ETC / `etcHoliday` ETC＋休日割引 / `etcMoto` ETC＋二輪車定率割引（80km 以下は null）
 *   - 表に無い有料の道（県の道路公社・広島高速など）は `unknown` に名前と距離だけ（合計に入れない）
 *   - 名古屋高速（G）は対距離（290〜1,110円）。本四は NEXCO と同じ式に海峡部の倍率（ETC だけ合う・現金は `cashKnown: false`）
 *   - **一般有料道路・観光道路（L）**は `toll-local-*.json` の道ごとの表（利用者の要望 2026-12-06「料金不明の部分を
 *     深掘りし修正できるようにする・定額の有料道路も」）。決め方は道ごとに3つ:
 *       `pairs` 入口と出口の IC の組の料金（ドラぷらで全部の組を引いた表。料金所ごとの定額の足し算や
 *               ETC 特別料金が組で違うので、式ではなく組の表）。入口・出口は走行の最初と最後の辺の端に
 *               いちばん近い IC（`points`）
 *       `sections` 料金所の間ごとの料金の足し算（伊豆スカイライン）。`points` を結んだ線に走行の両端を
 *               寄せ、通った区間（半分以上か 1km 以上）を足す
 *       `flat` 1回いくら（箱根スカイライン・芦ノ湖スカイライン…）
 *     料金は [現金, ETC, ETC＋休日割引] か数（3つとも同じ）。`etc: false` は ETC が使えない道（ETC でも現金と同じ額）。
 *     `motorcycle: "no"` は二輪が通れない道（料金を出さず `unknown` に理由つきで入れる）
 *
 * ⚠️ **目安**。距離は走った道の長さで、NEXCO の営業キロ（IC の間）や首都高の最短距離とは少し違う。
 *    公式の料金表との突き合わせは `admin/test/tollFee.test.js`。
 */
"use strict";

const fs = require("fs");
const path = require("path");

const DATA = path.join(__dirname, "..", "data");
const FILES = {
  ways: path.join(DATA, "toll-fee-ways.json"),
  rates: path.join(DATA, "toll-rates.json"),
  calendar: path.join(DATA, "toll-calendar.json"),
  // 一般有料道路・観光道路の表（観光道路は手で書く・ドラぷらの IC の組は料金検索で引く。手順は app repo docs/toll-route-plan.md 14章）
  local: [path.join(DATA, "toll-local-scenic.json"), path.join(DATA, "toll-local-driveplaza.json")],
};

const FLAG = { urban: 1, noHoliday: 2, hokkaido: 4, noMoto: 8, ownTrip: 16, splitEtc: 32, splitCash: 64, cashUnknown: 128 };
//: 料金を計算できる仕組み
const PRICED = new Set(["N", "S", "H", "G", "F", "K"]);
//: 走行を切らない「有料でない高速の辺」の長さ（km）
const MAX_FREE_MOTORWAY_GAP_KM = 5;
//: 同じ一般有料道路の走行が割れたとき1回にまとめる切れ目の長さ（km・前の出口から次の入口まで一直線）
const LOCAL_JOIN_GAP_KM = 1;

let cached = null;

/** 材料を読む（1回だけ）。どれか無ければ null（料金を出さない） */
function load(files = FILES) {
  if (cached && cached.files === files) return cached.data;
  let data = null;
  try {
    const w = JSON.parse(fs.readFileSync(files.ways, "utf8"));
    const rates = JSON.parse(fs.readFileSync(files.rates, "utf8"));
    const calendar = JSON.parse(fs.readFileSync(files.calendar, "utf8"));
    const ways = new Map();
    for (const [id, v] of Object.entries(w.ways || {})) ways.set(String(id), v);
    // 一般有料道路の表は無くてもよい（無ければ料金不明のまま）
    const local = new Map();
    for (const f of [].concat(files.local || [])) {
      try {
        const doc = JSON.parse(fs.readFileSync(f, "utf8"));
        for (const r of doc.roads || []) local.set(r.id, r);
      } catch (e) {
        // 無い表は飛ばす（その道は料金不明のまま）
      }
    }
    data = { ways, names: w.names || [], rates, calendar, local };
  } catch (e) {
    data = null;
  }
  cached = { files, data };
  return data;
}

/**
 * `/trace_attributes` の辺 → 料金に要るものだけの短い並び（区間をつなぐときにそのまま連ねられる）。
 * 有料の辺は { w, km, b, e }、有料でない高速の辺は { free: km, b, e }、それ以外は { brk: true }（続けて1つ）
 * @param edges [{ way_id, length(km), toll, road_class, begin_shape_index, end_shape_index }]
 */
function compactEdges(edges) {
  const out = [];
  for (const e of edges || []) {
    const km = Number(e.length) || 0;
    if (e.toll === true) {
      const x = { w: e.way_id != null ? String(e.way_id) : null, km, b: e.begin_shape_index, e: e.end_shape_index };
      // 辺の端の座標（[経度, 緯度] → [緯度, 経度]）。一般有料道路の入口・出口を決めるのに使う
      const ll = (pt) => (Array.isArray(pt) ? [Math.round(pt[1] * 1e5) / 1e5, Math.round(pt[0] * 1e5) / 1e5] : null);
      if (e.begin_point) x.p = ll(e.begin_point);
      if (e.end_point) x.q = ll(e.end_point);
      out.push(x);
    } else if (e.road_class === "motorway") {
      out.push({ free: km, b: e.begin_shape_index, e: e.end_shape_index });
    } else if (!out.length || !out[out.length - 1].brk) {
      out.push({ brk: true });
    }
  }
  // 頭と尻の「切れ目」は要らない
  while (out.length && out[0].brk) out.shift();
  while (out.length && out[out.length - 1].brk) out.pop();
  return out;
}

/** 並びの番号をずらす（区間をつなぐとき） */
function shiftCompact(list, offset) {
  return (list || []).map((x) => (x.brk ? x : { ...x, b: x.b + offset, e: x.e + offset }));
}

const r10 = (x) => Math.floor(x / 10 + 0.5) * 10;

/** NEXCO の長距離逓減（100km まで 1・200km まで 0.75・その先 0.7）をかけた距離 */
function taperedKm(km, taper) {
  let rest = km;
  let prev = 0;
  let sum = 0;
  for (const [upTo, factor] of taper) {
    const span = upTo == null ? rest : Math.min(rest, upTo - prev);
    if (span <= 0) break;
    sum += span * factor;
    rest -= span;
    prev = upTo == null ? prev : upTo;
    if (rest <= 0) break;
  }
  return sum;
}

/** 料金の書き方（数か [現金, ETC, ETC＋休日割引]）→ 3つの値 */
function feeTriple(v) {
  if (Array.isArray(v)) {
    const cash = v[0];
    const etc = v[1] != null ? v[1] : cash;
    return { cash, etc, etcHoliday: v[2] != null ? v[2] : etc };
  }
  return { cash: v, etc: v, etcHoliday: v };
}

/** 2点の距離（km）。点は [緯度, 経度] */
function kmBetween(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b[0] - a[0]) / 2) ** 2
    + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(rad(b[1] - a[1]) / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.sqrt(h));
}

/** いちばん近い点の番号（`skip` は除く） */
function nearestPoint(points, at, skip = -1) {
  let best = -1, bestD = Infinity;
  points.forEach((pt, i) => {
    if (i === skip) return;
    const d = kmBetween(at, [pt[1], pt[2]]);
    if (d < bestD) { bestD = d; best = i; }
  });
  return best;
}

/** 点を結んだ線の上の位置（km・始めの点から）。線のいちばん近い所に寄せる */
function positionOn(points, at) {
  const lat0 = points[0][1];
  const kx = 111.32 * Math.cos((lat0 * Math.PI) / 180), ky = 110.57;
  const xy = (la, lo) => [(lo - points[0][2]) * kx, (la - lat0) * ky];
  const [px, py] = xy(at[0], at[1]);
  let best = { d: Infinity, pos: 0 }, acc = 0;
  for (let i = 0; i + 1 < points.length; i++) {
    const [ax, ay] = xy(points[i][1], points[i][2]);
    const [bx, by] = xy(points[i + 1][1], points[i + 1][2]);
    const len = Math.hypot(bx - ax, by - ay);
    const t = len > 0 ? Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / (len * len))) : 0;
    const d = Math.hypot(ax + (bx - ax) * t - px, ay + (by - ay) * t - py);
    if (d < best.d) best = { d, pos: acc + t * len };
    acc += len;
  }
  return best.pos;
}

/** IC の組の表から料金（組が無ければ、乗り直しでつないだいちばん安い道のり） */
function pairFee(pairs, a, b) {
  const direct = pairs[`${a}|${b}`] != null ? pairs[`${a}|${b}`] : pairs[`${b}|${a}`];
  if (direct != null) return feeTriple(direct);
  // ⚠️ 表に無い組（ドラぷらが別の道を通る組など）: 途中の IC で降りて乗り直した料金の合計で代える
  const edges = new Map();
  for (const [k, v] of Object.entries(pairs)) {
    const [x, y] = k.split("|");
    const f = feeTriple(v);
    for (const [u, w] of [[x, y], [y, x]]) {
      if (!edges.has(u)) edges.set(u, []);
      edges.get(u).push([w, f]);
    }
  }
  const dist = new Map([[a, { cash: 0, etc: 0, etcHoliday: 0 }]]);
  const todo = [a];
  const done = new Set();
  while (todo.length) {
    todo.sort((x, y) => dist.get(x).cash - dist.get(y).cash);
    const u = todo.shift();
    if (done.has(u)) continue;
    done.add(u);
    if (u === b) return dist.get(u);
    for (const [w, f] of edges.get(u) || []) {
      const cur = dist.get(u);
      const next = { cash: cur.cash + f.cash, etc: cur.etc + f.etc, etcHoliday: cur.etcHoliday + f.etcHoliday };
      if (!dist.has(w) || dist.get(w).cash > next.cash) { dist.set(w, next); todo.push(w); }
    }
  }
  return null;
}

/**
 * 一般有料道路・観光道路の1回の走行の料金（`toll-local-*.json` の道）。決められなければ null（料金不明に回す）
 * @returns {{cash, etc, etcHoliday, from, to}|null}
 */
function priceLocal(trip, road) {
  if (!road) return null;
  if (road.flat != null) return { ...feeTriple(road.flat), from: null, to: null };
  const pts = road.points || [];
  if (pts.length < 2 || !trip.p || !trip.q) return null;
  if (road.pairs) {
    const a = nearestPoint(pts, trip.p);
    let b = nearestPoint(pts, trip.q);
    // 両端が同じ IC に寄ったとき（短い走行）は、出口を次に近い IC にする
    if (a === b) b = nearestPoint(pts, trip.q, a);
    const f = pairFee(road.pairs, pts[a][0], pts[b][0]);
    return f ? { ...f, from: pts[a][0], to: pts[b][0] } : null;
  }
  if (road.sections) {
    const s1 = positionOn(pts, trip.p), s2 = positionOn(pts, trip.q);
    const lo = Math.min(s1, s2), hi = Math.max(s1, s2);
    let acc = 0;
    const sum = { cash: 0, etc: 0, etcHoliday: 0 };
    let used = [], bestI = -1, bestOver = -1;
    road.sections.forEach((v, i) => {
      const len = kmBetween([pts[i][1], pts[i][2]], [pts[i + 1][1], pts[i + 1][2]]);
      const over = Math.max(0, Math.min(hi, acc + len) - Math.max(lo, acc));
      // ⚠️ 区間の半分以上か 1km 以上を走ったら、その区間の料金所を通ったとみなす
      if (over >= Math.min(1, len * 0.5)) used.push(i);
      if (over > bestOver) { bestOver = over; bestI = i; }
      acc += len;
    });
    if (!used.length && bestI >= 0) used = [bestI];
    for (const i of used) {
      const f = feeTriple(road.sections[i]);
      sum.cash += f.cash; sum.etc += f.etc; sum.etcHoliday += f.etcHoliday;
    }
    return { ...sum, from: pts[used[0]][0], to: pts[used[used.length - 1] + 1][0] };
  }
  return null;
}

/** 1回の走行の料金（場面ごと） */
function priceTrip(trip, rates) {
  const tax = rates.taxRate || 1.1;
  if (trip.system === "N") {
    const n = rates.nexco;
    const nexcoEtc = (t) => {
      const km = t.km;
      // 重みつきの距離（単価1.2倍・道の倍率）。無ければ近郊の距離から（検査・古い呼び方）
      const weighted = t.weightedKm != null ? t.weightedKm : t.km - t.urbanKm + t.urbanKm * n.urbanFactor;
      const factor = km > 0 ? taperedKm(km, n.taper) / km : 1;
      return { etc: r10((n.terminalCharge + n.perKm * weighted * factor) * tax), weighted };
    };
    const { etc, weighted } = nexcoEtc(trip);
    // 休日割引は休日割引ありの道の料金の割合だけ（大都市近郊・名二環・沖縄を除く。中京圏の1.2倍の道は割り引く）
    const eligible = trip.holidayWeightedKm != null ? trip.holidayWeightedKm : Math.max(0, trip.km - trip.noHolidayKm);
    const share = weighted > 0 ? eligible / weighted : 0;
    const etcHoliday = r10(etc - etc * n.holidayDiscount * Math.min(1, share));
    // 二輪車定率割引は1回 80km 超（対象外の道は割り引かないが距離には数える）
    const motoShare = trip.km > 0 ? Math.max(0, trip.km - trip.noMotoKm) / trip.km : 0;
    const etcMoto = trip.km > n.motoMinKm ? r10(etc - etc * n.motoDiscount * motoShare) : null;
    // 現金は首都圏の本線料金所で切れる（区切りごとに固定額）
    const parts = (trip.cashParts || []).filter((x) => x.km > 0.05);
    const cash = parts.length > 1 ? parts.reduce((a, x) => a + nexcoEtc(x).etc, 0) : etc;
    return { cash, etc, etcHoliday, etcMoto };
  }
  if (trip.system === "S" || trip.system === "H" || trip.system === "G") {
    const r = trip.system === "S" ? rates.shutoko : trip.system === "H" ? rates.hanshin : rates.nagoya;
    if (!r) return null;
    const etc = Math.min(r.maxFee, Math.max(r.minFee, r10((r.terminalCharge + r.perKm * trip.km) * tax)));
    return { cash: r.cashFee, etc, etcHoliday: etc, etcMoto: null };
  }
  if (trip.system === "F" || trip.system === "K") {
    const r = trip.system === "F" ? rates.fukuoka : rates.kitakyushu;
    return { cash: r.cash, etc: r.etc, etcHoliday: r.etc, etcMoto: null };
  }
  return null;
}

/**
 * 並び → 走行と料金。
 * @returns null（有料を通らない・材料が無い）または
 *   { trips: [{ system, names, km, urbanKm, hokkaido, begin, end, cash, etc, etcHoliday, etcMoto,
 *               （L だけ）road, from, to, etcAccepted, url }],
 *     unknown: [{ name, km, begin, end, reason? }], total: { cash, etc }, ratesAsOf, calendar }
 *   reason: "noMotorcycle"＝二輪は通れない道
 */
function feeOf(compact, data = load()) {
  if (!data || !compact || !compact.length) return null;
  const newPart = () => ({ km: 0, urbanKm: 0, weightedKm: 0 });
  /** 走行に距離を足す（走行の合計と、現金の区切りの最後に） */
  const add = (t, km, flags, factor) => {
    t.km += km;
    t.weightedKm += km * factor;
    if (!(flags & FLAG.noHoliday)) t.holidayWeightedKm += km * factor;
    if (flags & FLAG.urban) t.urbanKm += km;
    if (flags & FLAG.noHoliday) t.noHolidayKm += km;
    if (flags & FLAG.noMoto) t.noMotoKm += km;
    const p = t.cashParts[t.cashParts.length - 1];
    p.km += km;
    p.weightedKm += km * factor;
    if (flags & FLAG.urban) p.urbanKm += km;
  };
  let lastW = null;
  const trips = [];
  const unknown = [];
  let cur = null;
  let freeGap = 0;
  let linkGap = 0;
  let unk = null;
  const close = () => {
    if (cur && cur.km > 0.05) trips.push(cur);
    cur = null;
    freeGap = 0;
    linkGap = 0;
  };
  const closeUnknown = () => {
    if (unk && unk.km > 0.05) unknown.push(unk);
    unk = null;
  };
  for (const x of compact) {
    if (x.brk) { close(); closeUnknown(); continue; }
    if (x.free != null) {
      if (cur) {
        freeGap += x.free;
        if (freeGap > MAX_FREE_MOTORWAY_GAP_KM) close();
      }
      closeUnknown();
      continue;
    }
    const info = x.w ? data.ways.get(x.w) : null;
    if (!info) {
      // 名前の無い有料の辺（ランプ・JCT のつなぎ）: 切らない。続きの有料の辺が来たら（＝JCT）距離に足す
      if (cur) { cur.end = x.e; linkGap += x.km; }
      continue;
    }
    const [system, flags, nameIdx] = info;
    const name = data.names[nameIdx] || "";
    // 一般有料道路・観光道路（L）は道ごとの表。二輪が通れない道・表に無い道は料金不明
    const road = system === "L" ? (data.local || new Map()).get(info[4]) || null : null;
    const banned = !!(road && road.motorcycle === "no");
    if (!(PRICED.has(system) || (road && !banned))) {
      close();
      if (unk && unk.name !== name) closeUnknown();
      if (!unk) unk = { name, km: 0, begin: x.b, end: x.e, ...(banned ? { reason: "noMotorcycle" } : {}) };
      unk.km += x.km;
      unk.end = x.e;
      continue;
    }
    closeUnknown();
    if (cur && (cur.system !== system || (cur.road || null) !== (road ? road.id : null))) close();
    // 名二環に出入りする所・札幌本線料金所（その道に入った所）で走行を切る
    if (cur && ((flags ^ cur.lastFlags) & FLAG.ownTrip)) close();
    const enteringWay = x.w !== lastW;
    lastW = x.w;
    // ⚠️ 料金所のあたりは印の付いた道が続く（ランプ＋本線）。印の無い道から入った所で1回だけ切る
    if (cur && enteringWay && (flags & FLAG.splitEtc) && !(cur.lastFlags & FLAG.splitEtc) && cur.km > 0.05) close();
    if (!cur) {
      cur = { system, names: [], km: 0, urbanKm: 0, noHolidayKm: 0, noMotoKm: 0, hokkaido: false,
              weightedKm: 0, holidayWeightedKm: 0, cashParts: [newPart()],
              lastFlags: flags, lastFactor: 1, begin: x.b, end: x.e,
              ...(road ? { road: road.id, p: x.p || null, q: x.q || null } : {}) };
    } else if (enteringWay && (flags & FLAG.splitCash) && !(cur.lastFlags & FLAG.splitCash)
               && cur.cashParts[cur.cashParts.length - 1].km > 0.05) {
      cur.cashParts.push(newPart());
    }
    // ⚠️ 同じ走行の続きに挟まった「有料の印の無い高速」は走った距離に足す（名神 京都南の手前 2.7km
    //    に印が無かった。2026-12-06）。区分は前後とも同じときだけ移す
    const factor = info[3] || ((flags & FLAG.urban) ? data.rates.nexco.urbanFactor : 1);
    const gap = freeGap + linkGap;
    if (gap > 0) {
      // 挟まった分の区分・倍率は前後とも同じときだけ移す（違えばふつうの単価）
      const same = (bit) => (flags & bit) && (cur.lastFlags & bit);
      add(cur, gap, (same(FLAG.urban) ? 1 : 0) | (same(FLAG.noHoliday) ? 2 : 0) | (same(FLAG.noMoto) ? 8 : 0),
          factor === cur.lastFactor ? factor : (same(FLAG.urban) ? data.rates.nexco.urbanFactor : 1));
    }
    freeGap = 0;
    linkGap = 0;
    cur.lastFlags = flags;
    cur.lastFactor = factor;
    cur.end = x.e;
    if (road) {
      if (!cur.p && x.p) cur.p = x.p;
      if (x.q) cur.q = x.q;
    }
    add(cur, x.km, flags, factor);
    if (flags & FLAG.hokkaido) cur.hokkaido = true;
    if (flags & FLAG.cashUnknown) cur.cashUnknown = true;
    if (name && cur.names[cur.names.length - 1] !== name && !cur.names.includes(name)) cur.names.push(name);
  }
  close();
  closeUnknown();
  // ⚠️ 同じ一般有料道路の走行が短い切れ目で割れたら1回にまとめる。OSM の有料の印が途中で
  //    抜けている（鬼押ハイウェーの途中 0.4km。2026-12-06）と、同じ区間の料金を2回数えていた
  for (let i = trips.length - 1; i > 0; i--) {
    const a = trips[i - 1], b = trips[i];
    if (b.road && a.road === b.road && a.q && b.p && kmBetween(a.q, b.p) <= LOCAL_JOIN_GAP_KM) {
      a.km += b.km;
      a.q = b.q || a.q;
      a.end = b.end;
      trips.splice(i, 1);
    }
  }
  const round1 = (v) => Math.round(v * 10) / 10;
  // ⚠️ 一般有料道路の「この道と一緒なら払わない」道（芦ノ湖スカイラインの湖尻線は本線の料金に含まれる）
  const roadsUsed = new Set(trips.filter((t) => t.road).map((t) => t.road));
  const priced = [];
  for (const t of trips) {
    if (t.system === "L") {
      const road = data.local.get(t.road);
      if (road.freeWith && roadsUsed.has(road.freeWith)) continue;
      const f = priceLocal(t, road);
      if (!f) {
        unknown.push({ name: t.names[0] || road.label || "", km: round1(t.km), begin: t.begin, end: t.end });
        continue;
      }
      priced.push({
        system: "L", names: [road.label || t.names[0] || ""], km: round1(t.km), urbanKm: 0, hokkaido: false,
        begin: t.begin, end: t.end, cash: f.cash, etc: f.etc, etcHoliday: f.etcHoliday, etcMoto: null,
        road: road.id, ...(f.from ? { from: f.from, to: f.to } : {}),
        ...(road.etc === false ? { etcAccepted: false } : {}),
        ...(road.url ? { url: road.url } : {}),
      });
      continue;
    }
    const p = priceTrip(t, data.rates);
    priced.push({
      system: t.system, names: t.names.slice(0, 3), km: round1(t.km), urbanKm: round1(t.urbanKm),
      hokkaido: t.hokkaido, begin: t.begin, end: t.end, ...p,
      // 現金の料金が分からない（本四）。cash は ETC と同じ値を入れておく（古いアプリが走行を捨てないように）
      ...(t.cashUnknown ? { cashKnown: false } : {}),
    });
  }
  unknown.sort((a, b) => a.begin - b.begin);
  if (!priced.length && !unknown.length) return null;
  const cal = data.calendar || {};
  return {
    trips: priced,
    unknown: unknown.map((u) => ({ ...u, km: Math.round(u.km * 10) / 10 })),
    total: {
      cash: priced.reduce((a, t) => a + (t.cash || 0), 0),
      etc: priced.reduce((a, t) => a + (t.etc || 0), 0),
    },
    ratesAsOf: data.rates.asOf || null,
    calendar: {
      knownFrom: cal.knownFrom || null,
      knownUntil: cal.knownUntil || null,
      holidays: cal.holidays || [],
      noHolidayDiscount: ((cal.noHolidayDiscount || {}).ranges || []).map(([from, to, label]) => ({ from, to, label })),
      moto: cal.moto ? { from: cal.moto.from, to: cal.moto.to, hokkaidoTo: cal.moto.hokkaidoTo } : null,
    },
  };
}

module.exports = { FILES, FLAG, load, compactEdges, shiftCompact, taperedKm, priceTrip, priceLocal, feeOf, r10 };
