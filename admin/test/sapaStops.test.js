"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { alignSapa, alignSapaStops, alignSapaStart, sharedAreaAt } = require("../lib/sapaStops");
const sapa = require("../lib/sapa");
const { buildRouteResponse } = require("../../service/lib/buildRoute");

/**
 * 立ち寄り先が、上り・下りの両方がある1つの敷地の SA/PA のとき、寄れる側の駐車場に合わせる
 * （利用者の報告 2026-12-30: 岡崎SA のあと、豊田東JCT から東海環状道へ案内されそうになった。それを調べて見つけた）。
 */
const FROM = [139.0, 35.0], TO = [139.1, 35.0];
const LAT = 35.002, LON = 139.05;
const box = (lat, lon) => [[lon - 0.001, lat - 0.001], [lon + 0.001, lat - 0.001], [lon + 0.001, lat + 0.001], [lon - 0.001, lat + 0.001]];
const SHARED = { name: "岡崎SA", kind: "SA", fuel: "unknown", lat: LAT, lon: LON, ring: box(LAT, LON) };
const UP = { ...SHARED, name: "足柄SA (上り)" };

function encode6(points) {
  let out = "", lat = 0, lng = 0;
  const push = (v) => { let x = v < 0 ? ~(v << 1) : (v << 1); while (x >= 0x20) { out += String.fromCharCode((0x20 | (x & 0x1f)) + 63); x >>= 5; } out += String.fromCharCode(x + 63); };
  for (const [lo, la] of points) { const a = Math.round(la * 1e6), o = Math.round(lo * 1e6); push(a - lat); push(o - lng); lat = a; lng = o; }
  return out;
}
/** 敷地の北半分だけが寄れる側。南半分に着く点は折り返して +1,500秒 */
function fakeFetch(sent, { gateOnNorth = false, fail = false } = {}) {
  return async (_url, init) => {
    const body = JSON.parse(init.body);
    sent.push(body);
    if (fail) throw new Error("落ちている");
    const p = body.locations.map((l) => [l.lon, l.lat]);
    const at = p[1], north = at[1] > LAT + 0.0001;
    const extra = gateOnNorth && north ? [[139.07, 35.003]] : [];
    const legs = p.length === 3 ? [{ shape: encode6([p[0], at]) }, { shape: encode6([at, ...extra, p[2]]) }] : [{ shape: encode6([p[0], at]) }];
    return { json: async () => ({ trip: { legs, summary: { length: 10, time: north ? 700 : 2200 } } }) };
  };
}
const opts = (more = {}) => ({ displacement: "medium250", vias: [[LON, LAT]], stopAt: [0], ...more });
const align = async (o, more = {}, to = TO) => {
  const sent = [];
  const out = await alignSapaStops(FROM, to, o, { areas: more.areas || [SHARED], gates: more.gates, fetch: fakeFetch(sent, more) });
  return { out, sent };
};

test("反対側の駐車場に着く点は、寄れる側へ動かして知らせる", async () => {
  const given = opts();
  const { out } = await align(given);
  assert.ok(out.opts.vias[0][1] > LAT, "反対側のまま");
  assert.strictEqual(out.moved.length, 1);
  assert.deepStrictEqual(out.moved[0].from, [LON, LAT]);
  assert.deepStrictEqual(out.moved[0].to, out.opts.vias[0]);
  assert.ok(out.moved[0].meters > 0 && out.moved[0].meters < 300);
  assert.deepStrictEqual(given.vias, [[LON, LAT]], "もらった条件を書き換えた");
  assert.deepStrictEqual(out.to, TO);
});

test("もらった点で寄れるなら動かさない", async () => {
  const at = [LON, LAT + 0.0005];
  const { out } = await align(opts({ vias: [at] }));
  assert.deepStrictEqual(out.opts.vias, [at]);
  assert.deepStrictEqual(out.moved, []);
});

test("ゴールが SA のときも寄れる側へ合わせる", async () => {
  const { out, sent } = await align(opts({ vias: [], stopAt: [] }), {}, [LON, LAT]);
  assert.ok(out.to[1] > LAT, "ゴールが反対側のまま");
  assert.ok(sent.every((b) => b.locations.length === 2));
});

test("関係の無いときは1回も引かない（待ち時間を増やさない）", async () => {
  for (const [why, o, more] of [
    ["SA の外の立ち寄り先", opts({ vias: [[139.03, 35.01]] })],
    ["名前に向きのある SA（利用者が選んだ向きのまま）", opts(), { areas: [UP] }],
    ["通るだけの点", opts({ stopAt: [] })],
    ["高速に乗れない排気量", opts({ displacement: "small125" })],
    ["高速を避ける", opts({ avoidHighways: true })],
    ["その区間だけ高速を避ける", opts({ legConditions: [{ avoidTolls: false, avoidHighways: true }, { avoidTolls: false, avoidHighways: false }] })],
  ]) {
    const { out, sent } = await align(o, more);
    assert.strictEqual(sent.length, 0, `${why}で引いた`);
    assert.strictEqual(out.opts, o, why);
  }
});

test("走っている向きは最初の区間にだけ渡し、敷地の点だけ中の道に寄せる", async () => {
  const { sent } = await align(opts({ heading: -30, headingTolerance: 60 }));
  assert.ok(sent.every((b) => b.locations[0].heading === 330 && b.locations[0].heading_tolerance === 60));
  assert.strictEqual(sent.filter((b) => !b.locations[1].search_filter).length, 1, "もらった点は本番の引き方と同じにする");
  const far = await align(opts({ vias: [[139.01, 35.0], [LON, LAT]], stopAt: [0, 1], heading: 90 }));
  assert.ok(far.sent.every((b) => b.locations[0].heading === undefined), "2つ目の区間に向きを渡した");
});

test("ETC車載器が無い人には、スマートIC を通る側を選ばない", async () => {
  const gates = require("../lib/smartIcGates").index([{ lat: 35.003, lon: 139.07, half: 20, ic: "試しスマートIC" }]);
  const etc = await align(opts(), { gateOnNorth: true, gates });
  assert.strictEqual(etc.out.moved.length, 1);
  const none = await align(opts({ avoidEtcOnly: true }), { gateOnNorth: true, gates });
  assert.strictEqual(none.out.moved[0] ? none.out.moved[0].to[1] > LAT + 0.0001 : false, false, "ETC の要る側を選んだ");
});

test("経路サーバが落ちていても、もらった点のまま返す", async () => {
  const { out } = await align(opts(), { fail: true });
  assert.deepStrictEqual(out.opts.vias, [[LON, LAT]]);
  assert.deepStrictEqual(out.moved, []);
});

// MARK: 引き直しの出発点

/** 敷地の北半分から出ると700秒。南半分からは折り返して2,200秒 */
function fakeStart(sent, { fail = false } = {}) {
  return async (_url, init) => {
    const body = JSON.parse(init.body);
    sent.push(body);
    if (fail) throw new Error("落ちている");
    const [a, b] = body.locations.map((l) => [l.lon, l.lat]);
    const north = a[1] > LAT + 0.0001;
    return { json: async () => ({ trip: { legs: [{ shape: encode6([a, [a[0] - 0.001, a[1]], b]) }], summary: { time: north ? 700 : 2200 } } }) };
  };
}
const startAt = async (o = {}, more = {}, rejoin = []) => {
  const sent = [];
  const out = await alignSapaStart(more.from || [LON, LAT], TO, { displacement: "large", heading: 90, ...o }, rejoin,
                                   { areas: more.areas || [SHARED], fetch: fakeStart(sent, more) });
  return { out, sent };
};

test("引き直しの出発点が反対側の駐車場なら、行き先へ早く行ける側から引く", async () => {
  // ⚠️ 走行シミュレーターで再現（利用者の報告 2026-12-30）: 建物まで歩いて上り側に近づき、そこから引き直して静岡へ戻る経路に替わった
  const { out, sent } = await startAt();
  assert.ok(out && out.from[1] > LAT, "反対側の駐車場のまま");
  assert.strictEqual(out.heading, 270, "向きは、選んだ側から出る道の向きにする（コンパスの向きを残さない）");
  assert.strictEqual(sent.filter((b) => !b.locations[0].search_filter).length, 1, "もらった点は本番の引き方と同じにする");
  // もう寄れる側に居るなら動かさない
  assert.strictEqual((await startAt({}, { from: [LON, LAT + 0.0005] })).out, null);
});

test("繋ぐ所の候補があるときは、そこへ早く行ける側を選ぶ", async () => {
  const rejoin = [1, 2, 3].map((n) => ({ to: [LON + n / 100, LAT], heading: 80, restSeconds: 10 }));
  const { sent } = await startAt({}, {}, rejoin);
  assert.ok(sent.every((b) => b.locations[1].lon === LON + 0.03 && b.locations[1].heading === 80), JSON.stringify(sent[0].locations[1]));
});

test("出発点を触らないとき（1回も引かない）", async () => {
  for (const [why, o, more] of [
    ["ルート作り（向きを渡さない）", { heading: undefined }],
    ["高速を避ける", { avoidHighways: true }],
    ["高速に乗れない排気量", { displacement: "small125" }],
    ["敷地の外", {}, { from: [139.03, 35.01] }],
    ["名前に向きのある SA", {}, { areas: [UP] }],
  ]) {
    const { out, sent } = await startAt(o, more);
    assert.deepStrictEqual([out, sent.length], [null, 0], why);
  }
  assert.strictEqual((await startAt({}, { fail: true })).out, null, "落ちているのに動かした");
});

test("窓口: 出発点と立ち寄り先をまとめて合わせ、落ちていればもらったまま返す", async () => {
  const o = { displacement: "large", heading: 90, fromExpressway: true, vias: [], stopAt: [] };
  const got = await alignSapa([LON, LAT], TO, o, [], { areas: [SHARED], fetch: fakeStart([]) });
  assert.ok(got.from[1] > LAT);
  assert.deepStrictEqual([got.opts.heading, got.opts.fromExpressway, got.to], [270, false, TO], "SA の中から、高速の上として引いている");
  assert.deepStrictEqual([o.heading, o.fromExpressway], [90, true], "もらった条件を書き換えた");
  const down = await alignSapa([LON, LAT], TO, o, [], { areas: [SHARED], fetch: fakeStart([], { fail: true }) });
  assert.deepStrictEqual(down, { from: [LON, LAT], to: TO, opts: o, moved: [] });
});

test("実際の Valhalla: 岡崎SA の上り側の駐車場から引き直しても、名古屋行きは西へ出る", async (t) => {
  const BASE = process.env.VALHALLA_URL || "http://127.0.0.1:8002";
  const up = await fetch(`${BASE}/status`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
  if (!up) return t.skip(`Valhalla が居ない（${BASE}）`);
  const NAGOYA = [136.8815, 35.1709], meters = [];
  for (const from of [[137.2217, 35.0335], [137.2219, 35.034], [137.22133, 35.03512]]) for (const heading of [0, 90, 180, 270]) {
    const { body } = await buildRouteResponse({ from, to: NAGOYA, displacement: "large", heading, guidance: false }, { baseUrl: BASE });
    meters.push(body.route.totalDistanceMeters);
  }
  // ⚠️ 反対側から出ると、岡崎東まで行って折り返す（+16km 以上）
  assert.ok(Math.max(...meters) - Math.min(...meters) < 3000, meters.join(" / "));
});

test("配る一覧: 岡崎SA は両方ある敷地・足柄SA は向きごと", () => {
  assert.strictEqual((sharedAreaAt([137.221643, 35.034442]) || {}).name, "岡崎SA");
  assert.ok(sapa.load().filter((a) => /足柄SA/.test(a.name)).every((a) => !sapa.servesBothSides(a)));
});

test("実際の Valhalla: 新東名の下りで岡崎SA に寄っても、東海環状道で折り返さない", async (t) => {
  const BASE = process.env.VALHALLA_URL || "http://127.0.0.1:8002";
  const up = await fetch(`${BASE}/status`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
  if (!up) return t.skip(`Valhalla が居ない（${BASE}）`);
  const SHIZUOKA = [138.389, 34.9717], NAGOYA = [136.8815, 35.1709], OKAZAKI = [137.221643, 35.034442];
  const ask = (vias, from = SHIZUOKA, to = NAGOYA) => buildRouteResponse({ from, to, vias, stopAt: vias.map((_, i) => i),
    displacement: "medium250", guidance: false }, { baseUrl: BASE });
  for (const [from, to] of [[SHIZUOKA, NAGOYA], [NAGOYA, SHIZUOKA]]) {
    const plain = (await ask([], from, to)).body.route, stop = (await ask([OKAZAKI], from, to)).body.route;
    const extra = stop.totalDistanceMeters - plain.totalDistanceMeters;
    assert.ok(extra < 5000, `岡崎SA に寄るだけで +${(extra / 1000).toFixed(1)}km`);
    assert.ok(!stop.steps.some((s) => /豊田松平|岡崎東/.test((s.exitNames || []).join())), "折り返している");
  }
  const moved = (await ask([OKAZAKI])).body.route.movedVias;
  assert.deepStrictEqual(moved[0].from, OKAZAKI, "動かした先をアプリに知らせていない");
});
