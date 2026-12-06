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
 *   - ⚠️ 名前の無い有料の辺（ランプ・JCT のつなぎ）は**走行を切らず、距離にも数えない**
 *     （NEXCO の距離は IC の間。ランプを数えると1回あたり 20円ほど高くなる）
 *   - ⚠️ 有料でない高速の辺が 5km 以下挟まっても走行を切らない（JCT のつなぎに有料の印が無いことがある。
 *     切ると固定額を二重に数える）。続きの有料の辺が来たら、挟まった分は走った距離に足す
 *   - 料金は場面ごとに全部返す（アプリが走る日・ETC の有無・二輪車定率割引の申し込みで選ぶ）:
 *     `cash` 現金 / `etc` ETC / `etcHoliday` ETC＋休日割引 / `etcMoto` ETC＋二輪車定率割引（80km 以下は null）
 *   - 表に無い有料の道（県の道路公社・本四・名古屋高速など）は `unknown` に名前と距離だけ（合計に入れない）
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
};

const FLAG = { urban: 1, noHoliday: 2, hokkaido: 4, noMoto: 8 };
//: 料金を計算できる仕組み
const PRICED = new Set(["N", "S", "H", "F", "K"]);
//: 走行を切らない「有料でない高速の辺」の長さ（km）
const MAX_FREE_MOTORWAY_GAP_KM = 5;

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
    data = { ways, names: w.names || [], rates, calendar };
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
      out.push({ w: e.way_id != null ? String(e.way_id) : null, km, b: e.begin_shape_index, e: e.end_shape_index });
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

/** 1回の走行の料金（場面ごと） */
function priceTrip(trip, rates) {
  const tax = rates.taxRate || 1.1;
  if (trip.system === "N") {
    const n = rates.nexco;
    const km = trip.km;
    const weighted = trip.km - trip.urbanKm + trip.urbanKm * n.urbanFactor;
    const factor = km > 0 ? taperedKm(km, n.taper) / km : 1;
    const variable = n.perKm * weighted * factor;
    const etc = r10((n.terminalCharge + variable) * tax);
    // 休日割引は地方部（大都市近郊・休日割引なしの区間を除く）の分だけ
    const eligibleKm = Math.max(0, trip.km - trip.noHolidayKm);
    const share = weighted > 0 ? eligibleKm / weighted : 0;
    const etcHoliday = r10(etc - etc * n.holidayDiscount * Math.min(1, share));
    // 二輪車定率割引は1回 80km 超（対象外の道は割り引かないが距離には数える）
    const motoShare = trip.km > 0 ? Math.max(0, trip.km - trip.noMotoKm) / trip.km : 0;
    const etcMoto = trip.km > n.motoMinKm ? r10(etc - etc * n.motoDiscount * motoShare) : null;
    return { cash: etc, etc, etcHoliday, etcMoto };
  }
  if (trip.system === "S" || trip.system === "H") {
    const r = trip.system === "S" ? rates.shutoko : rates.hanshin;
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
 *   { trips: [{ system, names, km, urbanKm, hokkaido, begin, end, cash, etc, etcHoliday, etcMoto }],
 *     unknown: [{ name, km, begin, end }], total: { cash, etc }, ratesAsOf, calendar }
 */
function feeOf(compact, data = load()) {
  if (!data || !compact || !compact.length) return null;
  const trips = [];
  const unknown = [];
  let cur = null;
  let freeGap = 0;
  let unk = null;
  const close = () => {
    if (cur && cur.km > 0.05) trips.push(cur);
    cur = null;
    freeGap = 0;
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
      // 名前の無い有料の辺（ランプ・JCT のつなぎ）: 切らない・数えない
      if (cur) cur.end = x.e;
      continue;
    }
    const [system, flags, nameIdx] = info;
    const name = data.names[nameIdx] || "";
    if (!PRICED.has(system)) {
      close();
      if (unk && unk.name !== name) closeUnknown();
      if (!unk) unk = { name, km: 0, begin: x.b, end: x.e };
      unk.km += x.km;
      unk.end = x.e;
      continue;
    }
    closeUnknown();
    if (cur && cur.system !== system) close();
    if (!cur) {
      cur = { system, names: [], km: 0, urbanKm: 0, noHolidayKm: 0, noMotoKm: 0, hokkaido: false,
              lastFlags: 0, begin: x.b, end: x.e };
    }
    // ⚠️ 同じ走行の続きに挟まった「有料の印の無い高速」は走った距離に足す（名神 京都南の手前 2.7km
    //    に印が無かった。2026-12-06）。区分は前後とも同じときだけ移す
    if (freeGap > 0) {
      cur.km += freeGap;
      if ((flags & FLAG.urban) && cur.lastFlags & FLAG.urban) cur.urbanKm += freeGap;
      if ((flags & FLAG.noHoliday) && cur.lastFlags & FLAG.noHoliday) cur.noHolidayKm += freeGap;
      if ((flags & FLAG.noMoto) && cur.lastFlags & FLAG.noMoto) cur.noMotoKm += freeGap;
    }
    freeGap = 0;
    cur.lastFlags = flags;
    cur.end = x.e;
    cur.km += x.km;
    if (flags & FLAG.urban) cur.urbanKm += x.km;
    if (flags & FLAG.noHoliday) cur.noHolidayKm += x.km;
    if (flags & FLAG.noMoto) cur.noMotoKm += x.km;
    if (flags & FLAG.hokkaido) cur.hokkaido = true;
    if (name && cur.names[cur.names.length - 1] !== name && !cur.names.includes(name)) cur.names.push(name);
  }
  close();
  closeUnknown();
  if (!trips.length && !unknown.length) return null;
  const priced = trips.map((t) => {
    const p = priceTrip(t, data.rates);
    const round1 = (v) => Math.round(v * 10) / 10;
    return {
      system: t.system, names: t.names.slice(0, 3), km: round1(t.km), urbanKm: round1(t.urbanKm),
      hokkaido: t.hokkaido, begin: t.begin, end: t.end, ...p,
    };
  });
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

module.exports = { FILES, FLAG, load, compactEdges, shiftCompact, taperedKm, priceTrip, feeOf, r10 };
