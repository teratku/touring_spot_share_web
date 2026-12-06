"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const { FILES, FLAG, load, compactEdges, shiftCompact, taperedKm, priceTrip, priceLocal, feeOf, r10 } = require("../lib/tollFee");

/**
 * ルート候補の高速料金の目安（軽自動車等＝二輪）の数え方（Valhalla 不要）。
 * 利用者の要望（2026-12-06）「料金を表示できるようにしたい（ETC・その他）」。
 * 設計書 app repo docs/toll-route-plan.md 段階1。
 */

const rates = JSON.parse(fs.readFileSync(FILES.rates, "utf8"));
const calendar = JSON.parse(fs.readFileSync(FILES.calendar, "utf8"));

/** 道の表（`load` の結果と同じ形） */
const names = ["東北自動車道", "東名高速道路", "首都高速3号渋谷線", "阪神高速3号神戸線", "福岡高速環状線",
               "瀬戸中央自動車道", "沖縄自動車道", "道央自動車道", "名神高速道路", "伊勢湾岸自動車道;伊勢湾岸道路",
               "名古屋第二環状自動車道", "中央自動車道", "名古屋高速1号楠線", "神戸淡路鳴門自動車道"];
const data = {
  names,
  rates,
  calendar,
  ways: new Map([
    ["n1", ["N", 0, 0]],                                  // 東北道（地方部）
    ["n2", ["N", FLAG.urban | FLAG.noHoliday, 1]],        // 東名（大都市近郊）
    ["s1", ["S", 0, 2]],
    ["h1", ["H", 0, 3]],
    ["f1", ["F", 0, 4]],
    ["u1", ["U", 0, 5]],                                  // 本四（料金不明）
    ["ok", ["N", FLAG.noHoliday | FLAG.noMoto, 6]],       // 沖縄道
    ["hk", ["N", FLAG.hokkaido, 7]],                      // 道央道
    ["hb", ["N", FLAG.hokkaido | FLAG.splitEtc, 7]],      // 道央道 札幌本線料金所
    ["c1", ["N", FLAG.urban, 8]],                         // 名神 小牧～養老（中京圏・1.2倍で休日割引あり）
    ["iw", ["N", 0, 9, 4.7]],                             // 伊勢湾岸道路（名港の橋）
    ["n4", ["N", FLAG.urban | FLAG.noHoliday | FLAG.ownTrip, 10]], // 名二環
    ["cb", ["N", FLAG.urban | FLAG.noHoliday | FLAG.splitCash, 11]], // 中央道 八王子本線料金所
    ["cu", ["N", FLAG.urban | FLAG.noHoliday, 11]],       // 中央道 高井戸～八王子
    ["cr", ["N", 0, 11]],                                 // 中央道 八王子より先
    ["g1", ["G", 0, 12]],                                 // 名古屋高速
    ["kb", ["N", FLAG.noHoliday | FLAG.noMoto | FLAG.cashUnknown, 13]],             // 本四（陸上部）
    ["kk", ["N", FLAG.noHoliday | FLAG.noMoto | FLAG.cashUnknown, 13, 2.444]],      // 本四 明石海峡
  ]),
};
const 有料 = (w, km, b = 0) => ({ w, km, b, e: b + 1 });
const 無印 = (km, b = 0) => ({ free: km, b, e: b + 1 });
const 一般道 = { brk: true };

test("10円単位の四捨五入", () => {
  assert.strictEqual(r10(2124), 2120);
  assert.strictEqual(r10(2125), 2130);
  assert.strictEqual(r10(2129.9), 2130);
});

test("長距離逓減: 100km まで 1・200km まで 0.75・その先 0.7", () => {
  const t = rates.nexco.taper;
  assert.strictEqual(taperedKm(80, t), 80);
  assert.strictEqual(taperedKm(150, t), 100 + 50 * 0.75);
  assert.ok(Math.abs(taperedKm(250, t) - (100 + 75 + 50 * 0.7)) < 1e-9);
});

test("NEXCO 地方部は (150 + 19.68×km)×1.1 を10円に丸める（公式の料金表と合わせた式）", () => {
  // 東北道 浦和→宇都宮ではなく、地方部だけの 50km
  const p = priceTrip({ system: "N", km: 50, urbanKm: 0, noHolidayKm: 0, noMotoKm: 0 }, rates);
  assert.strictEqual(p.etc, r10((150 + 19.68 * 50) * 1.1));   // 1,250円
  assert.strictEqual(p.etc, 1250);
  assert.strictEqual(p.cash, p.etc, "軽・二輪の現金は ETC と同じ");
  assert.strictEqual(p.etcHoliday, r10(1250 * 0.7));
  assert.strictEqual(p.etcMoto, null, "80km 以下は二輪車定率割引なし");
});

test("大都市近郊は単価1.2倍・休日割引なし（近郊の分だけ割り引かない）", () => {
  // 東京→御殿場: 83.7km のうち東京→厚木 35.0km が近郊。公式 2,130円
  const p = priceTrip({ system: "N", km: 83.7, urbanKm: 35.0, noHolidayKm: 35.0, noMotoKm: 0 }, rates);
  assert.strictEqual(p.etc, 2130);
  // 休日割引は近郊を除く 48.7km 分の割合だけ
  const weighted = 83.7 + 35.0 * 0.2;
  assert.strictEqual(p.etcHoliday, r10(2130 - 2130 * 0.3 * (48.7 / weighted)));
  assert.ok(p.etcHoliday > r10(2130 * 0.7), "近郊も含めて3割引きにした");
  // 二輪車定率割引は近郊も含めて 37.5%
  assert.strictEqual(p.etcMoto, r10(2130 * 0.625));
});

test("長距離は逓減がかかる（高井戸→松本 約 200km）", () => {
  const p = priceTrip({ system: "N", km: 198.1, urbanKm: 19.1, noHolidayKm: 19.1, noMotoKm: 0 }, rates);
  const weighted = 198.1 + 19.1 * 0.2;
  const expect = r10((150 + 19.68 * weighted * (taperedKm(198.1, rates.nexco.taper) / 198.1)) * 1.1);
  assert.strictEqual(p.etc, expect);
  assert.ok(p.etc < r10((150 + 19.68 * weighted) * 1.1), "逓減がかかっていない");
});

test("首都高・阪神高速は距離制で上限と下限がある。現金は上限の額", () => {
  const short = priceTrip({ system: "S", km: 3 }, rates);
  assert.strictEqual(short.etc, 280, "首都高の下限");
  assert.strictEqual(short.cash, 1740);
  const mid = priceTrip({ system: "S", km: 20 }, rates);
  assert.strictEqual(mid.etc, r10((150 + 25.978 * 20) * 1.1));
  assert.strictEqual(priceTrip({ system: "S", km: 80 }, rates).etc, 1740, "首都高の上限");
  assert.strictEqual(priceTrip({ system: "H", km: 80 }, rates).etc, 1590, "阪神高速の上限");
  assert.strictEqual(mid.etcHoliday, mid.etc, "首都高に休日割引は無い");
  assert.strictEqual(mid.etcMoto, null);
});

test("福岡・北九州は均一料金", () => {
  assert.deepStrictEqual(priceTrip({ system: "F", km: 12 }, rates), { cash: 630, etc: 630, etcHoliday: 630, etcMoto: null });
  assert.strictEqual(priceTrip({ system: "K", km: 12 }, rates).etc, 520);
});

test("二輪車定率割引は1回 80km 超から。対象外の道は割り引かない（沖縄道）", () => {
  assert.strictEqual(priceTrip({ system: "N", km: 80, urbanKm: 0, noHolidayKm: 0, noMotoKm: 0 }, rates).etcMoto, null);
  const p = priceTrip({ system: "N", km: 81, urbanKm: 0, noHolidayKm: 0, noMotoKm: 0 }, rates);
  assert.strictEqual(p.etcMoto, r10(p.etc * 0.625));
  const f = feeOf([有料("ok", 90)], data);
  assert.strictEqual(f.trips[0].etcMoto, f.trips[0].etc, "沖縄道を二輪車定率割引で割り引いた");
  assert.strictEqual(f.trips[0].etcHoliday, f.trips[0].etc, "沖縄道を休日割引で割り引いた");
});

test("NEXCO が続くあいだは1回の走行（固定額は1回）。一般道に降りたら別の走行", () => {
  const one = feeOf([有料("n2", 30), 有料("n1", 20)], data);
  assert.strictEqual(one.trips.length, 1);
  assert.strictEqual(one.trips[0].km, 50);
  assert.strictEqual(one.trips[0].urbanKm, 30);
  assert.deepStrictEqual(one.trips[0].names, ["東名高速道路", "東北自動車道"]);
  const two = feeOf([有料("n1", 20), 一般道, 有料("n1", 20)], data);
  assert.strictEqual(two.trips.length, 2);
  assert.strictEqual(two.total.etc, two.trips[0].etc * 2);
});

test("仕組みが変わる所で切る（首都高→東名）", () => {
  const f = feeOf([有料("s1", 10), 有料("n2", 30)], data);
  assert.deepStrictEqual(f.trips.map((t) => t.system), ["S", "N"]);
  assert.strictEqual(f.total.etc, f.trips[0].etc + f.trips[1].etc);
  assert.strictEqual(f.total.cash, 1740 + f.trips[1].cash);
});

test("名前の無い有料の辺は走行を切らず、入口・出口のランプは数えず JCT のつなぎだけ数える", () => {
  const f = feeOf([有料(null, 0.8), 有料("n1", 40), 有料("ramp", 1.2), 有料("n1", 10), 有料(null, 0.5)], data);
  assert.strictEqual(f.trips.length, 1);
  assert.strictEqual(f.trips[0].km, 51.2);
  // 頭と尻のランプだけなら数えない
  const g = feeOf([有料(null, 0.8), 有料("n1", 40), 有料(null, 0.5)], data);
  assert.strictEqual(g.trips[0].km, 40);
});

test("5km 以下の有料の印の無い高速は走行を切らず、続きがあれば距離に足す", () => {
  const f = feeOf([有料("n1", 20), 無印(2.7), 有料("n1", 10)], data);
  assert.strictEqual(f.trips.length, 1);
  assert.strictEqual(f.trips[0].km, 32.7);
  // 近郊どうしに挟まれたら近郊の距離にも足す
  const u = feeOf([有料("n2", 20), 無印(2), 有料("n2", 10)], data);
  assert.strictEqual(u.trips[0].urbanKm, 32);
  // 5km を超えたら別の走行
  const g = feeOf([有料("n1", 20), 無印(3), 無印(3), 有料("n1", 10)], data);
  assert.strictEqual(g.trips.length, 2);
  // 尻の無印は足さない
  const tail = feeOf([有料("n1", 20), 無印(2)], data);
  assert.strictEqual(tail.trips[0].km, 20);
});

test("料金の分からない有料の道は unknown に名前と距離だけ（合計に入れない）", () => {
  const f = feeOf([有料("n1", 20), 有料("u1", 5), 有料("u1", 8), 有料("n1", 20)], data);
  assert.deepStrictEqual(f.unknown.map((u) => [u.name, u.km]), [["瀬戸中央自動車道", 13]]);
  assert.strictEqual(f.trips.length, 2, "料金不明の道をはさんだ NEXCO を1回にした");
  assert.strictEqual(f.total.etc, f.trips[0].etc + f.trips[1].etc);
  const only = feeOf([有料("u1", 5)], data);
  assert.strictEqual(only.trips.length, 0);
  assert.strictEqual(only.total.etc, 0);
});

test("北海道の印は走行に移す（二輪車定率割引の期間が短い）", () => {
  const f = feeOf([有料("hk", 98)], data);
  assert.strictEqual(f.trips[0].hokkaido, true);
  assert.strictEqual(feeOf([有料("n1", 98)], data).trips[0].hokkaido, false);
});

test("有料を通らない・材料が無いときは null", () => {
  assert.strictEqual(feeOf([], data), null);
  assert.strictEqual(feeOf([有料("n1", 10)], null), null);
  assert.strictEqual(feeOf([有料("n1", 0.01)], data), null, "かすっただけの有料を走行にした");
});

test("日付の材料（休日・適用除外日・二輪車定率割引の期間）をそのまま返す", () => {
  const f = feeOf([有料("n1", 10)], data);
  assert.strictEqual(f.ratesAsOf, rates.asOf);
  assert.strictEqual(f.calendar.knownUntil, calendar.knownUntil);
  assert.ok(f.calendar.noHolidayDiscount.some((r) => r.label === "年末年始" && r.from === "2026-12-26"));
  assert.ok(f.calendar.noHolidayDiscount.some((r) => r.label === "3連休"), "3連休の適用除外が無い");
  assert.deepStrictEqual(f.calendar.moto, { from: calendar.moto.from, to: calendar.moto.to, hokkaidoTo: calendar.moto.hokkaidoTo });
});

test("辺の並びを短くする: 有料・有料でない高速・それ以外（続けて1つ・頭と尻は消す）", () => {
  const e = (toll, road_class, km, i, way_id = 1) => ({ toll, road_class, length: km, way_id, begin_shape_index: i, end_shape_index: i + 1 });
  const c = compactEdges([
    e(false, "primary", 1, 0), e(true, "motorway", 2, 1, 11), e(false, "motorway", 0.5, 2),
    e(false, "primary", 1, 3), e(false, "secondary", 1, 4), e(true, "motorway", 3, 5, 12), e(false, "tertiary", 1, 6),
  ]);
  assert.deepStrictEqual(c, [
    { w: "11", km: 2, b: 1, e: 2 }, { free: 0.5, b: 2, e: 3 }, { brk: true }, { w: "12", km: 3, b: 5, e: 6 },
  ]);
  assert.deepStrictEqual(shiftCompact(c, 10)[0], { w: "11", km: 2, b: 11, e: 12 });
  assert.deepStrictEqual(shiftCompact(c, 10)[2], { brk: true });
});

test("配信する材料が読めて、道の表に東名と首都高がある", () => {
  const d = load();
  assert.ok(d, "材料が読めない");
  assert.ok(d.ways.size > 30000);
  for (const n of ["東名高速道路", "東北自動車道", "首都高速中央環状線"]) assert.ok(d.names.includes(n), n);
  // 年度の表は休日と適用除外日を持つ
  assert.ok(d.calendar.holidays.length > 10);
  assert.ok(d.calendar.knownUntil >= "2027-03-31");
});

test("中京圏の1.2倍の道は休日割引あり（ドラぷら 一宮→岐阜羽島 13.1km ETC 510円・休日 360円）", () => {
  const f = feeOf([有料("c1", 13.1)], data);
  assert.strictEqual(f.trips[0].etc, 510);
  assert.strictEqual(f.trips[0].etcHoliday, 360);
});

test("近郊（休日割引なし）と中京圏をまたぐと、割引は休日割引ありの道の料金の割合だけ", () => {
  const f = feeOf([有料("n2", 20), 有料("c1", 20), 有料("n1", 20)], data);
  const t = f.trips[0];
  // 重み 24＋24＋20＝68 のうち割引ありは 44
  const etc = r10((150 + 19.68 * 68) * 1.1);
  assert.strictEqual(t.etc, etc);
  assert.strictEqual(t.etcHoliday, r10(etc - etc * 0.3 * (44 / 68)));
});

test("伊勢湾岸道路は道の倍率で数える（名港の橋の割増）", () => {
  const f = feeOf([有料("n1", 20), 有料("iw", 6.2), 有料("n1", 10)], data);
  assert.strictEqual(f.trips.length, 1);
  assert.strictEqual(f.trips[0].etc, r10((150 + 19.68 * (30 + 6.2 * 4.7)) * 1.1));
});

test("名二環は前後の NEXCO とつながっても別の走行（ドラぷら 名古屋→京都東: 名二環 590円＋伊勢湾岸から 3,160円）", () => {
  const f = feeOf([有料("n4", 16.3), 有料("n1", 50)], data);
  assert.strictEqual(f.trips.length, 2);
  assert.strictEqual(f.trips[0].etc, 590);
  assert.strictEqual(f.trips[0].etcHoliday, 590, "名二環は休日割引なし");
});

test("札幌本線料金所で走行が切れ、印の付いた道が続いても1回だけ（ドラぷら 札幌南→旭川北 320＋2,880円）", () => {
  const f = feeOf([有料("hk", 7.0), 有料("hb", 0.2), 有料(null, 0.3), 有料("hb", 0.2), 有料("hk", 133.4)], data);
  assert.strictEqual(f.trips.length, 2);
  assert.strictEqual(f.trips[0].etc, 320);
  assert.ok(Math.abs(f.trips[1].km - 134.1) < 0.05, "料金所の道・つなぎからあとが2回目");
});

test("八王子本線料金所は現金だけ切れる（ETC は一体の料金）", () => {
  const f = feeOf([有料("cu", 18), 有料("cb", 0.5), 有料("cr", 100)], data);
  assert.strictEqual(f.trips.length, 1);
  const t = f.trips[0];
  const one = (km, urbanKm) => r10((150 + 19.68 * (km + urbanKm * 0.2) * taperedKm(km, rates.nexco.taper) / km) * 1.1);
  assert.strictEqual(t.etc, one(118.5, 18));
  assert.strictEqual(t.cash, one(18, 18) + one(100.5, 0));
});

test("名古屋高速は (250 + 23.616×km)×1.1・290〜1,110円・現金は最大の 1,110円", () => {
  const f = feeOf([有料("g1", 13.9)], data);
  assert.strictEqual(f.trips[0].system, "G");
  assert.strictEqual(f.trips[0].etc, 640);
  assert.strictEqual(f.trips[0].cash, 1110);
  assert.strictEqual(feeOf([有料("g1", 0.5)], data).trips[0].etc, 290);
  assert.strictEqual(feeOf([有料("g1", 40)], data).trips[0].etc, 1110);
});

test("本四は海峡部の倍率で ETC を数え、現金は不明（cashKnown: false・cash は ETC と同じ値）", () => {
  const f = feeOf([有料("kk", 8.3), 有料("kb", 71.9)], data);
  const t = f.trips[0];
  assert.strictEqual(t.etc, r10((150 + 19.68 * (8.3 * 2.444 + 71.9)) * 1.1));
  assert.strictEqual(t.cashKnown, false);
  assert.strictEqual(t.cash, t.etc);
  assert.strictEqual(t.etcHoliday, t.etc, "本四の休日割引は当てない");
  // 印の無い道だけなら cashKnown は付かない
  assert.strictEqual(feeOf([有料("n1", 10)], data).trips[0].cashKnown, undefined);
});

/* ---------- 一般有料道路・観光道路（L・toll-local-*.json） ---------- */

const real = load();
const 道 = (id) => real.local.get(id);
/** 道の点（IC・料金所）の位置 [緯度, 経度] */
const 点 = (road, name) => { const pt = 道(road).points.find((x) => x[0] === name); return [pt[1], pt[2]]; };
/** 一般有料道路の表を足した道の表（`load` と同じ形） */
const localData = {
  ...data,
  names: [...names, "小田原厚木道路", "西湘バイパス", "芦ノ湖スカイライン", "芦ノ湖スカイライン湖尻線", "白山白川郷ホワイトロード"],
  ways: new Map([...data.ways,
    ["oa", ["L", 0, names.length, 0, "odawara-atsugi"]],
    ["sb", ["L", 0, names.length + 1, 0, "seisho-bypass"]],
    ["as", ["L", 0, names.length + 2, 0, "ashinoko-skyline"]],
    ["ak", ["L", 0, names.length + 3, 0, "ashinoko-kojiri"]],
    ["wr", ["L", 0, names.length + 4, 0, "hakusan-white-road"]],
  ]),
  local: real.local,
};
/** 一般有料道路の辺（入口 p・出口 q の座標つき） */
const 有料L = (w, km, p, q, b = 0) => ({ w, km, b, e: b + 1, p, q });

test("一般有料道路の表が読めて、どの道も料金の決め方を1つ持つ（組・区間・定額・二輪不可・料金なし）", () => {
  assert.ok(real.local.size >= 30, `道が少ない: ${real.local.size}`);
  for (const [id, r] of real.local) {
    assert.ok(Array.isArray(r.routes) && r.routes.length, `${id} に路線名が無い`);
    const kinds = ["pairs", "sections", "flat"].filter((k) => r[k] != null);
    assert.ok(kinds.length <= 1, `${id} の決め方が2つ: ${kinds}`);
    if (r.pairs) {
      const pts = new Set(r.points.map((x) => x[0]));
      for (const k of Object.keys(r.pairs)) for (const n of k.split("|")) assert.ok(pts.has(n), `${id} の ${n} に位置が無い`);
    }
    if (r.sections) assert.strictEqual(r.sections.length, r.points.length - 1, `${id} の区間の数`);
  }
});

test("IC の組の表: 小田厚 平塚→小田原東 は現金 640・ETC 540・休日 340（ドラぷら）", () => {
  const f = priceLocal({ p: 点("odawara-atsugi", "平塚"), q: 点("odawara-atsugi", "小田原東") }, 道("odawara-atsugi"));
  assert.deepStrictEqual(f, { cash: 640, etc: 540, etcHoliday: 340, from: "平塚", to: "小田原東" });
  // 逆向きも同じ組を使う
  const g = priceLocal({ p: 点("odawara-atsugi", "小田原東"), q: 点("odawara-atsugi", "平塚") }, 道("odawara-atsugi"));
  assert.strictEqual(g.etc, 540);
  assert.strictEqual(g.from, "小田原東");
});

test("IC の組の表: 入口と出口は線の上のいちばん近い IC（少しずれた座標でも同じ組）", () => {
  const [la, lo] = 点("odawara-atsugi", "平塚");
  const f = priceLocal({ p: [la + 0.003, lo - 0.002], q: 点("odawara-atsugi", "厚木") }, 道("odawara-atsugi"));
  assert.strictEqual(f.from, "平塚");
  assert.strictEqual(f.cash, 320);
});

test("IC の組の表: 両端が同じ IC に寄ったら出口は次に近い IC・表に無い組は乗り直しの合計", () => {
  const road = { points: [["A", 35, 139], ["B", 35.05, 139], ["C", 35.1, 139]], pairs: { "A|B": 100, "B|C": [200, 150, 100] } };
  assert.deepStrictEqual(priceLocal({ p: [35, 139], q: [35.1, 139] }, road), { cash: 300, etc: 250, etcHoliday: 200, from: "A", to: "C" });
  const same = priceLocal({ p: [35.0001, 139], q: [35.0002, 139] }, road);
  assert.deepStrictEqual([same.from, same.to, same.cash], ["A", "B", 100]);
  assert.strictEqual(priceLocal({ p: [35, 139], q: [35.1, 139] }, { points: road.points, pairs: { "A|B": 100 } }), null, "つながらない組を出した");
});

test("区間ごとの料金所: 伊豆スカイライン 熱海峠→天城高原 900円・熱海峠→亀石峠 350円（ETC は使えない）", () => {
  const r = 道("izu-skyline");
  assert.deepStrictEqual(priceLocal({ p: 点("izu-skyline", "熱海峠"), q: 点("izu-skyline", "天城高原") }, r),
    { cash: 900, etc: 900, etcHoliday: 900, from: "熱海峠", to: "天城高原" });
  const f = priceLocal({ p: 点("izu-skyline", "熱海峠"), q: 点("izu-skyline", "亀石峠") }, r);
  assert.deepStrictEqual([f.cash, f.from, f.to], [350, "熱海峠", "亀石峠"]);
  // 区間の端をかすっただけ（数百 m）なら次の区間は数えない
  const [la, lo] = 点("izu-skyline", "亀石峠");
  assert.strictEqual(priceLocal({ p: 点("izu-skyline", "熱海峠"), q: [la - 0.002, lo] }, r).cash, 350);
});

test("走行の料金: 一般有料道路は道ごとに1回。小田厚→西湘は別々に払う", () => {
  const f = feeOf([
    有料L("oa", 14.4, 点("odawara-atsugi", "平塚"), 点("odawara-atsugi", "小田原東")),
    有料L("sb", 9, 点("seisho-bypass", "国府津"), 点("seisho-bypass", "箱根口")),
  ], localData);
  assert.deepStrictEqual(f.trips.map((t) => [t.system, t.road, t.from, t.to, t.cash, t.etc, t.etcHoliday]), [
    ["L", "odawara-atsugi", "平塚", "小田原東", 640, 540, 340],
    ["L", "seisho-bypass", "国府津", "箱根口", 110, 110, 80],
  ]);
  assert.strictEqual(f.total.etc, 650);
  assert.strictEqual(f.trips[0].etcMoto, null, "一般有料道路に二輪車定率割引を当てた");
});

test("走行の料金: 入口の座標は最初の辺・出口は最後の辺から取る", () => {
  const mid = [35.33, 139.28];
  const f = feeOf([
    有料L("oa", 7, 点("odawara-atsugi", "平塚"), mid),
    有料L("oa", 7, mid, 点("odawara-atsugi", "小田原東"), 1),
  ], localData);
  assert.strictEqual(f.trips.length, 1);
  assert.deepStrictEqual([f.trips[0].from, f.trips[0].to, f.trips[0].cash], ["平塚", "小田原東", 640]);
});

test("定額の道: 芦ノ湖スカイラインは本線と湖尻線を通しで走ると本線の 500円だけ（ETC は使えない）", () => {
  const f = feeOf([有料L("as", 10, [35.2, 139.0], [35.25, 139.0]), 有料L("ak", 1.6, [35.25, 139.0], [35.26, 139.0], 1)], localData);
  assert.deepStrictEqual(f.trips.map((t) => [t.road, t.cash, t.etcAccepted]), [["ashinoko-skyline", 500, false]]);
  assert.strictEqual(f.trips[0].url, "http://www.ashinoko-skyline.co.jp/");
  // 湖尻線だけなら 200円
  assert.strictEqual(feeOf([有料L("ak", 1.6, [35.25, 139.0], [35.26, 139.0])], localData).total.cash, 200);
});

test("二輪が通れない道（白山白川郷ホワイトロード）は料金不明に「二輪は通れない」と出す", () => {
  const f = feeOf([有料L("wr", 33, [36.2, 136.8], [36.25, 136.9])], localData);
  assert.strictEqual(f.trips.length, 0);
  assert.deepStrictEqual(f.unknown.map((u) => [u.name, u.reason]), [["白山白川郷ホワイトロード", "noMotorcycle"]]);
});

test("座標の無い一般有料道路の走行（IC の組の表）は料金不明に回す", () => {
  const f = feeOf([{ w: "oa", km: 14.4, b: 0, e: 1 }], localData);
  assert.strictEqual(f.trips.length, 0);
  assert.deepStrictEqual(f.unknown.map((u) => u.name), ["小田原厚木道路"]);
});

test("辺の並びを短くするとき、有料の辺に入口 p・出口 q の座標（[緯度, 経度]・5桁）を付ける", () => {
  const c = compactEdges([{ toll: true, road_class: "trunk", length: 2, way_id: 7, begin_shape_index: 0, end_shape_index: 3,
    begin_point: [139.304012345, 35.360221111], end_point: [139.2, 35.3] }]);
  assert.deepStrictEqual(c, [{ w: "7", km: 2, b: 0, e: 3, p: [35.36022, 139.30401], q: [35.3, 139.2] }]);
  assert.deepStrictEqual(shiftCompact(c, 5)[0].p, [35.36022, 139.30401]);
});

test("同じ一般有料道路が短い切れ目（有料の印の抜け）で割れても1回の走行（鬼押ハイウェーの途中 0.4km）", () => {
  const d = { ...localData, ways: new Map([...localData.ways, ["oh", ["L", 0, 0, 0, "onioshi-highway"]]]) };
  const f = feeOf([
    有料L("oh", 5.2, 点("onioshi-highway", "峰の茶屋"), [36.44221, 138.5392]),
    一般道,
    有料L("oh", 2.3, [36.44557, 138.53801], 点("onioshi-highway", "三原"), 2),
  ], d);
  assert.deepStrictEqual(f.trips.map((t) => [t.from, t.to, t.cash]), [["峰の茶屋", "三原", 400]]);
  // 離れた所で乗り直したら別々
  const g = feeOf([
    有料L("oh", 5, 点("onioshi-highway", "峰の茶屋"), 点("onioshi-highway", "鬼押出し")),
    一般道,
    有料L("oh", 5, 点("onioshi-highway", "峰の茶屋"), 点("onioshi-highway", "鬼押出し"), 2),
  ], d);
  assert.strictEqual(g.trips.length, 2);
});
