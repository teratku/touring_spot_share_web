const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const D = require("../lib/corridorDrafts");
const C = require("../lib/corridorAlternates");
const { encode6, BASE } = require("../lib/valhallaRoute");
const { distanceToLine } = require("../lib/restrictionOverlap");

/**
 * 「別の道筋を探す」の下書き（`lib/corridorDrafts.js`）。
 *
 * 利用者の報告（2026-12-29）「ルート生成で別の道を生成したが、タイムアウトしてしまった」。関東→大阪・高速を使う。
 * 本番は66〜91秒（アプリは60秒で待つのをやめる）で、しかも1本も出ていなかった。
 */

// MARK: 作り物の道（経度・緯度。1度＝約91km・111km）

/** 点を 500m ほどの間隔で並べた線 */
function line(...corners) {
  const out = [corners[0]];
  for (let c = 1; c < corners.length; c++) {
    const [a, b] = [corners[c - 1], corners[c]];
    const n = Math.max(1, Math.round(Math.hypot((b[0] - a[0]) * 91000, (b[1] - a[1]) * 111000) / 500));
    for (let i = 1; i <= n; i++) out.push([a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n]);
  }
  return out;
}
const lengthOf = (p) => p.slice(1).reduce((n, q, i) => n + Math.hypot((q[0] - p[i][0]) * 111.32 * Math.cos(q[1] * Math.PI / 180), (q[1] - p[i][1]) * 110.54), 0);
/** 区間をつないだ Valhalla の答え。`kmh` は速さ */
function tripOf(parts) {
  const points = [], maneuvers = [];
  let time = 0, length = 0;
  for (const { p, kmh = 80, ...flags } of parts) {
    const begin = Math.max(0, points.length - 1);
    points.push(...(points.length ? p.slice(1) : p));
    const km = lengthOf(p);
    maneuvers.push({ type: 1, begin_shape_index: begin, end_shape_index: points.length - 1, length: km, time: km / kmh * 3600, ...flags });
    time += km / kmh * 3600; length += km;
  }
  return { summary: { length, time }, legs: [{ shape: encode6(points), maneuvers }] };
}
const A = [137.0, 35.0], Z = [140.0, 35.0];
const IN = [137.1, 35.0], OUT = [139.9, 35.0];
/** 出発から目的地まで、緯度 `lat` を通る高速で行く */
const highwayAt = (lat, kmh, more = {}) => tripOf([{ p: line(A, IN), kmh: 40 },
  { p: line(IN, [137.3, lat], [139.7, lat], OUT), kmh, highway: true, ...more }, { p: line(OUT, Z), kmh: 40 }]);
const NEW_TOMEI = highwayAt(35.0, 100), TOMEI = highwayAt(34.9, 90), CHUO = highwayAt(35.5, 95);
/** 仕上げた経路の形 */
const full = (trip, more = {}) => { const { trip: _, ...r } = D.lightRoute(trip); return { ...r, uTurns: 0, costing: "motorcycle", ...more }; };
/** 緯度 `lat` を通る下道 */
const slow = (lat) => tripOf([{ p: line(A, [137.3, lat], [139.7, lat], Z), kmh: 40 }]);
const nearLat = (lat) => (p) => Math.abs(p[1] - lat) < 0.01;

// MARK: 部品

test("線だけの経路: 点・長さ・時間・船・有料・高速を、指示の旗から数える", () => {
  const trip = tripOf([{ p: line(A, IN), kmh: 40 }, { p: line(IN, OUT), kmh: 80, highway: true, toll: true }, { p: line(OUT, Z), type: 28 }]);
  const r = D.lightRoute(trip);
  const whole = lengthOf(line(A, IN, OUT, Z)) * 1000;
  assert.ok(Math.abs(r.lengthMeters - whole) < 100 && r.trip === trip);
  assert.ok(Math.abs(r.points[0][0] - A[0]) < 1e-5 && Math.abs(r.points.at(-1)[0] - Z[0]) < 1e-5, "点の向きか桁が違う");
  assert.ok(Math.abs(r.kindMeters.expressway - lengthOf(line(IN, OUT)) * 1000) < 100);
  assert.strictEqual(r.tollUnavoidableMeters, r.kindMeters.expressway);
  assert.ok(Math.abs(r.ferryMeters - lengthOf(line(OUT, Z)) * 1000) < 100, "船を数えていない");
  assert.ok(r.durationSeconds > 0);
});

test("高速で行く経路だけ（30km以上・道のりの4割以上）", () => {
  const light = (expressway, lengthMeters) => ({ lengthMeters, kindMeters: { expressway } });
  assert.strictEqual(D.ridesHighways(light(40_000, 80_000)), true);
  assert.strictEqual(D.ridesHighways(light(20_000, 30_000)), false, "短い高速で探した");
  assert.strictEqual(D.ridesHighways(light(40_000, 200_000)), false, "ほとんど下道なのに探した");
});

test("塞ぐ点は、高速の両端1割を除いた所に、上限まで等間隔に置く。高速の道だけに吸い付かせる", () => {
  const main = D.lightRoute(NEW_TOMEI), blocks = D.blocksOn(main, 20);
  assert.ok(blocks.length >= 19 && blocks.length <= 20, `${blocks.length}点`);
  assert.ok(blocks.every((b) => b.search_filter.min_road_class === "motorway"), "横の国道まで塞ぐ");
  assert.ok(blocks.every((b) => b.lon > 137.37 && b.lon < 139.63), "出発地・目的地のそばの高速まで塞いだ");
  const gaps = blocks.slice(1).map((b, i) => b.lon - blocks[i].lon);
  assert.ok(Math.max(...gaps) < Math.min(...gaps) * 1.3, "間がそろっていない");
  assert.ok(D.blocksOn(main, 500).length < 100, "2.5km より細かく置いた");
  assert.ok(D.blocksOn(main, 3).length === 3 && D.blocksOn(main, 0).length === 0, "上限を超えた");
  assert.deepStrictEqual(D.blocksOn(D.lightRoute(tripOf([{ p: line(A, Z) }])), 20), [], "高速が無いのに塞いだ");
});

test("見つけた道筋を保つ点は3つ。本命から離れて走る高速の上に、走る向きをつけて置く", () => {
  const chuo = D.lightRoute(CHUO), a = D.anchorsOn(chuo, nearLat(35.0));
  assert.strictEqual(a.vias.length, 3, "点が1つだと、途中で高速を降りて国道を走る");
  assert.ok(a.vias.every((v) => distanceToLine(v, chuo.points) < 5 && v[1] > 35.05), "本命のそばに置いた");
  assert.ok(a.headings.every((h) => h > 0 && h < 180), `東へ走るのに向きが違う: ${a.headings}`);
  assert.ok(a.vias[1][0] - a.vias[0][0] > 0.5 && a.vias[2][0] - a.vias[1][0] > 0.5, "点が寄っている");
  assert.strictEqual(D.anchorsOn(D.lightRoute(NEW_TOMEI), nearLat(35.0)), null, "本命と同じ道に置いた");
});

test("高速から高速へそのまま続くならひと続き、間に下道があれば別に数える", () => {
  const half = [138.5, 35.5];
  const joined = D.lightRoute(tripOf([{ p: line([137.3, 35.5], half), highway: true }, { p: line(half, [139.7, 35.5]), highway: true }]));
  const split = D.lightRoute(tripOf([{ p: line([137.3, 35.5], half), highway: true }, { p: line(half, [138.6, 35.5]) }, { p: line([138.6, 35.5], [139.7, 35.5]), highway: true }]));
  const never = () => false;
  assert.ok(D.anchorsOn(joined, never).meters > 210_000);
  const s = D.anchorsOn(split, never);
  assert.ok(s.meters > 100_000 && s.meters < 115_000, "下道をはさんでつないだ");
  assert.ok(s.vias.every((v) => v[0] < 138.5), "短いほうに置いた");
});

test("下書きの頼み方: 本命の条件と塞いだ所を引き継ぎ、点は通るだけ・向きつき。代わりの道は頼まない", async (t) => {
  let sent, answer = { trip: NEW_TOMEI };
  // ⚠️ 差し替えは1回だけ。2回重ねると元の fetch に戻らず、下の「実際の経路」が黙って飛ばされる
  t.mock.method(globalThis, "fetch", async (url, o) => { sent = { url, body: JSON.parse(o.body) }; return { json: async () => answer }; });
  const request = { locations: [{ lat: 35, lon: 137, heading: 90 }, { lat: 36, lon: 138, type: "through" }, { lat: 35, lon: 140, preferred_side: "same" }],
    costing: "motorcycle", costing_options: { motorcycle: { use_ferry: 0, use_highways: 0.5 } }, alternates: 2,
    exclude_locations: [{ lat: 1, lon: 1 }], exclude_polygons: [[[0, 0]]] };
  const before = JSON.stringify(request);
  const r = await D.makeDraft("http://x")(request, { vias: [[138, 35.5]], headings: [89.6], blocks: [{ lat: 2, lon: 2 }], costing: { use_highways: 1 } });
  assert.strictEqual(sent.url, "http://x/route");
  assert.deepStrictEqual(sent.body.locations, [request.locations[0], { lon: 138, lat: 35.5, type: "through", heading: 90, heading_tolerance: 45 }, request.locations[2]]);
  assert.deepStrictEqual(sent.body.exclude_locations, [{ lat: 1, lon: 1 }, { lat: 2, lon: 2 }], "本命で塞いだ所を忘れた");
  assert.deepStrictEqual(sent.body.costing_options, { motorcycle: { use_ferry: 0, use_highways: 1 } }, "ほかの重みを消した");
  assert.deepStrictEqual(sent.body.exclude_polygons, request.exclude_polygons, "規制の囲いを忘れた");
  assert.ok(!("alternates" in sent.body) && r.points.length > 10);
  assert.strictEqual(JSON.stringify(request), before, "元の頼み方を書き換えた（次の下書きに残る）");
  await D.makeDraft("http://x")(request, { vias: [[138, 35.5]] });
  assert.ok(!("heading" in sent.body.locations[1]) && sent.body.costing_options.motorcycle.use_highways === 0.5);
  answer = { error: "No path" };
  assert.strictEqual(await D.makeDraft("http://x")(request, {}), null);
});

test("「高速を避ける」下書きが高速に乗ったら、その区間だけを塞いで引き直す（2回まで）", async () => {
  const main = D.lightRoute(tripOf([{ p: line(A, Z), kmh: 40 }])), request = { exclude_locations: [] };
  const on = D.lightRoute(tripOf([{ p: line(A, [138, 35.3]) }, { p: line([138, 35.3], [138.05, 35.3]), highway: true }, { p: line([138.05, 35.3], Z) }]));
  const calls = [];
  const draft = (answers) => async (_, o) => { calls.push(o); return answers[Math.min(calls.length, answers.length) - 1]; };
  assert.strictEqual(await D.draftOffHighways(draft([on, main]), request, main, [138, 35.3]), main, "高速に乗ったまま返した");
  assert.ok(calls.length === 2 && !calls[0].blocks && calls[1].blocks.every((b) => Math.abs(b.lat - 35.3) < 0.01) && calls[1].vias.length === 1);
  calls.length = 0;
  assert.strictEqual(await D.draftOffHighways(draft([on]), request, main, [138, 35.3]), on);
  assert.strictEqual(calls.length, 3, "いつまでも塞ぎ続ける");
  calls.length = 0;
  assert.strictEqual(await D.draftOffHighways(draft([null]), request, main, [138, 35.3]), null);
  await D.draftOffHighways(draft([on]), request, on, [138, 35.3]);
  assert.strictEqual(calls.length, 2, "本命も通っている高速を塞いだ");
});

// MARK: 探し方（作り物の道で）

test("高速の道筋違いは早い順。本命とほとんど同じ道は後まわし", () => {
  const main = full(NEW_TOMEI);
  const chuo = { route: full(CHUO), id: "中央道" }, tomei = { route: full(TOMEI), id: "東名" };
  // 前の3割だけ別の道を走り、あとは本命と同じ
  const start = { route: full(tripOf([{ p: line(A, IN), kmh: 40 }, { p: line(IN, [137.3, 35.1], [137.8, 35.1], [138.0, 35.0], OUT), kmh: 105, highway: true }, { p: line(OUT, Z), kmh: 40 }])), id: "入口だけ" };
  // 後半に戻るのが早い東名（終わりの1割は本命と同じ）でも、早ければ先
  const early = { route: full(tripOf([{ p: line(A, IN), kmh: 40 }, { p: line(IN, [137.3, 34.8], [139.2, 34.8], [139.4, 35.0], OUT), kmh: 110, highway: true }, { p: line(OUT, Z), kmh: 40 }])), id: "早く戻る" };
  const pick = (o) => C.pickDistinct(main, [chuo, start, tomei, early], { maxTimeRatio: 2, limit: 4, ...o }).map((p) => p.id);
  assert.deepStrictEqual(pick({ byTime: true }), ["早く戻る", "東名", "中央道", "入口だけ"]);
  assert.strictEqual(pick({}).indexOf("早く戻る") > pick({}).indexOf("東名"), true, "下道では、ゴール寄りまで別の道を先に");
});

/** 塞がれていない中でいちばん速い高速を返す、作り物の経路のソフト。`via` があればそれを通るもの */
function world(roads, { finish = full, slowMs = 0 } = {}) {
  const log = { full: [], drafts: [], located: 0 };
  const answer = ({ vias = [], blocks = [] }) => roads.find((trip) => {
    const p = D.lightRoute(trip).points;
    return vias.every((v) => distanceToLine(v, p) < 600) && !blocks.some((b) => distanceToLine([b.lon, b.lat], p) < 300);
  });
  const request = { locations: [{ lat: 35, lon: 137 }, { lat: 35, lon: 140 }], costing: "motorcycle", exclude_locations: [] };
  return { log,
    routeFn: async (f, t, o) => {
      log.full.push(o);
      if (slowMs) await new Promise((r) => setTimeout(r, slowMs));
      const trip = (o.vias || []).length ? answer({ vias: o.vias }) : roads[0];
      if (!trip) return { error: "No path" };
      if (o.onDrawn && !(o.vias || []).length) o.onDrawn({ request, trip });
      return finish(trip);
    },
    draftFn: async (r, o) => { assert.strictEqual(r, request); log.drafts.push(o); const trip = answer(o); return trip ? D.lightRoute(trip) : null; },
    locateFn: async (p) => { log.located++; return p; } };
}

test("高速で行く長い経路: 通っている高速を塞いで別の高速を見つけ、仕上げるのは選んだ2本だけ", async () => {
  const w = world([NEW_TOMEI, TOMEI, CHUO]);
  const out = await C.corridorAlternates(A, Z, { avoidFerries: true }, w);
  assert.strictEqual(out.alternates.length, 2);
  assert.ok(out.alternates[0].vias.every((v) => Math.abs(v[1] - 34.9) < 0.11) && out.alternates[1].vias.some((v) => v[1] > 35.4), "東名と中央道のはず");
  assert.ok(out.alternates[0].timeRatio < out.alternates[1].timeRatio, "早い順でない");
  assert.deepStrictEqual([w.log.full.length, w.log.located, out.round, out.nextRound], [3, 0, 0, 1], "仕上げすぎ、または国道へずらした");
  assert.ok(w.log.full.slice(1).every((o) => o.vias.length === 3 && o.viaHeadings.length === 3 && !o.stopAt.length && !o.onDrawn));
  assert.ok(w.log.drafts.filter((o) => o.blocks).every((o) => o.costing.use_highways === 1 && o.blocks.length <= 50));
  assert.ok(w.log.drafts.filter((o) => o.vias).every((o) => !o.blocks && !o.costing), "道筋を確かめるときまで塞いだ");
  // もう出ている道は出さない
  const seenAgain = world([NEW_TOMEI, TOMEI, CHUO]);
  const again = await C.corridorAlternates(A, Z, {}, seenAgain, { shown: [D.lightRoute(TOMEI).points] });
  assert.strictEqual(again.alternates.length, 1);
  assert.ok(again.alternates[0].vias.some((v) => v[1] > 35.4), "出ている東名をまた出した");
  assert.strictEqual(seenAgain.log.full.length, 2, "出ている道まで仕上げた");
});

test("別の高速が何本あっても、仕上げるのは2本。遅い道筋は後の回で出す", async () => {
  const many = world([NEW_TOMEI, TOMEI, CHUO, highwayAt(34.5, 90), highwayAt(35.8, 100)]);
  const out = await C.corridorAlternates(A, Z, {}, many);
  assert.deepStrictEqual([out.alternates.length, many.log.full.length], [2, 3], "控えまで先に仕上げた");
  // 本命の1.5倍を超えて1.7倍までの道筋は、2回目で出る（高速の少ない回から飛ばさない）
  const far = world([NEW_TOMEI, highwayAt(35.5, 76)]);
  const late = await C.corridorAlternates(A, Z, {}, far);
  assert.deepStrictEqual([late.alternates.length, late.round, late.nextRound], [1, 1, 2]);
  assert.ok(late.alternates[0].timeRatio > 1.55 && late.alternates[0].timeRatio < 1.7, `${late.alternates[0].timeRatio}`);
  // 2倍より遅い道筋しか残っていなければ、もう塞いで探さない
  const crawl = world([NEW_TOMEI, highwayAt(35.5, 40), highwayAt(34.5, 40), highwayAt(35.8, 40)]);
  await C.corridorAlternates(A, Z, {}, crawl);
  assert.strictEqual(crawl.log.drafts.filter((o) => o.blocks).length, 1, "遅い道を探し続けた");
});

test("途中で長く高速を降りる道・遅すぎる道は、高速の道筋違いとして出さない", async () => {
  const half = tripOf([{ p: line(A, IN), kmh: 40 }, { p: line(IN, [137.3, 35.5], [138.6, 35.5]), kmh: 90, highway: true },
    { p: line([138.6, 35.5], [139.7, 35.5], OUT), kmh: 90 }, { p: line(OUT, Z), kmh: 40 }]);
  for (const other of [half, highwayAt(35.5, 40)]) {
    const w = world([NEW_TOMEI, other]);
    await C.corridorAlternates(A, Z, {}, w);
    assert.ok(w.log.full.every((o) => !(o.vias || []).length || o.vias.length === 1), "高速の道筋違いとして仕上げた");
    assert.ok(w.log.located > 0, "見つからないのに、国道へずらす探し方へ進まない");
  }
});

test("高速を避けるときは、高速の道筋違いを探さない", async () => {
  const w = world([NEW_TOMEI, TOMEI]);
  await C.corridorAlternates(A, Z, { avoidHighways: true }, w);
  assert.ok(w.log.drafts.every((o) => (o.vias || []).length === 1), "塞いで探した");
});

test("「高速を避ける」長い経路の下書きは、乗ってしまった高速を塞いで引き直してから選ぶ", async () => {
  const north = (more) => tripOf([{ p: line(A, [137.3, 35.2], [138.4, 35.2]), kmh: 40 }, { p: line([138.4, 35.2], [138.5, 35.2]), kmh: 40, ...more },
    { p: line([138.5, 35.2], [139.7, 35.2], Z), kmh: 40 }]);
  const w = world([slow(35.0), north({ highway: true })]);
  // 塞がれたら、同じ所を下道で行く
  const draftFn = async (r, o) => (o.blocks ? D.lightRoute(north({})) : w.draftFn(r, o));
  const routeFn = async (f, t, o) => ((o.vias || []).length ? full(north({})) : w.routeFn(f, t, o));
  const out = await C.corridorAlternates(A, Z, { avoidHighways: true }, { routeFn, draftFn, locateFn: async (p) => [p[0], 35.2] });
  assert.deepStrictEqual([out.alternates.length, out.round], [1, 0], "塞げば使える案を捨てた");
});

test("仕上げた経路が決まりに外れたら出さず、控えを仕上げる", async () => {
  const roads = [NEW_TOMEI, TOMEI, CHUO, highwayAt(34.5, 90)];
  const w = world(roads, { finish: (trip) => full(trip, { uTurns: trip === TOMEI ? 1 : 0 }) });
  const out = await C.corridorAlternates(A, Z, {}, w);
  assert.strictEqual(out.alternates.length, 2, "控えを使っていない");
  assert.ok(out.alternates.every((a) => a.route.uTurns === 0), "折り返す案を出した");
  assert.strictEqual(w.log.full.length, 4, "1本目 ＋ 2本 ＋ 控え1本のはず");
});

test("200km を超える下道は下書きで選び、横へずらす距離も道のりに合わせる。200km までは1本ずつ仕上げる", async () => {
  const w = world([slow(35.0), slow(35.2), slow(34.8)]);
  const seen = [];
  const locateFn = async (p) => { seen.push(p); return [p[0], p[1] > 35 ? 35.2 : 34.8]; };
  const out = await C.corridorAlternates(A, Z, { avoidHighways: true }, { ...w, locateFn });
  assert.strictEqual(out.alternates.length, 2);
  assert.strictEqual(w.log.full.length, 3, "選んでいないものまで仕上げた");
  assert.strictEqual(w.log.drafts.length, 12);
  const far = Math.max(...seen.map((p) => Math.abs(p[1] - 35) * 111));
  assert.ok(far > 18 && far < 23, `15km のまま、または遠すぎる: ${far.toFixed(1)}km`);   // 273km ÷ 200km × 15km
  // 短い経路は、下書きを使わない（出る道を変えない）
  const B = [138.5, 35.0], shortMain = tripOf([{ p: line(A, B), kmh: 40 }]);
  const s = world([shortMain]);
  await C.corridorAlternates(A, B, { avoidHighways: true }, s);
  assert.strictEqual(s.log.drafts.length, 0, "短い経路で下書きを使った");
  assert.ok(s.log.full.length > 12);
});

test("時間が掛かったら新しい回を始めず、続きは次に押したときにする（アプリは60秒で待つのをやめる）", async (t) => {
  assert.ok(C.BUDGET_MS <= 50_000, "60秒に収まらない");
  // 1本目に3秒、1回ごとに `each` ミリ秒かかる
  const run = async (each) => {
    let now = 1_000_000;
    const clock = t.mock.method(Date, "now", () => now);
    const w = world([slow(35.0)]);
    let located = 0;
    const out = await C.corridorAlternates(A, Z, { avoidHighways: true }, { ...w,
      routeFn: async (...a) => { now += 3_000; return w.routeFn(...a); },
      locateFn: async (p) => { if (located++ % 12 === 0) now += each; return p; } });
    clock.mock.restore();
    assert.deepStrictEqual(out.alternates, []);
    return [out.round, out.nextRound, (now - 1_000_000) / 1000];
  };
  assert.deepStrictEqual(await run(30_000), [0, 1, 33], "1回30秒なのに、2回目を始めた（63秒で時間切れ）");
  assert.deepStrictEqual(await run(18_000), [1, 2, 39]);
  assert.deepStrictEqual(await run(12_000), [2, null, 39], "いまの回ではなく、最初からの時間で見積もった");
  assert.deepStrictEqual(await run(5_000), [2, null, 18], "間に合うのに途中でやめた");
  // 仕上げに時間が掛かったら、控えは仕上げない
  let now = 1_000_000;
  const clock = t.mock.method(Date, "now", () => now);
  const w = world([NEW_TOMEI, TOMEI, CHUO, highwayAt(34.5, 90)], { finish: (trip) => full(trip, { uTurns: trip === TOMEI ? 1 : 0 }) });
  const out = await C.corridorAlternates(A, Z, {}, { ...w, routeFn: async (...a) => { now += 14_000; return w.routeFn(...a); } });
  clock.mock.restore();
  assert.deepStrictEqual([out.alternates.length, w.log.full.length], [1, 3], "間に合わないのに控えを仕上げた");
});

// MARK: 窓口と、実際の経路で

test("配信APIと調整ツールの両方が、下書きを渡す", () => {
  const read = (...p) => fs.readFileSync(path.join(__dirname, "..", "..", ...p), "utf8");
  assert.ok(read("service", "lib", "buildRoute.js").includes("draftFn: deps.draftFn || makeDraft(opts.baseUrl || DEFAULT_VALHALLA),"));
  assert.ok(read("admin", "server.js").includes("draftFn: makeDraft(VALHALLA_URL) }"));
});

async function up() {
  try { return (await fetch(`${BASE}/status`, { signal: AbortSignal.timeout(2000) })).ok; } catch (e) { return false; }
}

test("実際の経路: 川越→枚方（高速を使う）で、東名まわりと中央道まわりが出る（Valhalla）", async (t) => {
  if (!(await up())) return t.skip(`Valhalla が居ない（${BASE}）`);
  const { buildCorridorResponse } = require("../../service/lib/buildRoute");
  const { decode } = require("../lib/polyline");
  const real = globalThis.fetch;
  let asked = 0;
  t.mock.method(globalThis, "fetch", (...a) => { if (String(a[0]).endsWith("/route")) asked++; return real(...a); });
  const { body } = await buildCorridorResponse({ from: [139.483, 35.907], to: [135.647, 34.815], displacement: "large", arriveOnNearSide: true },
    { baseUrl: BASE, restrictionsFor: async () => ({ restrictions: [], prefectures: [] }) });
  const passes = (at) => body.routes.some((r) => distanceToLine(at, decode(r.polyline)) < 3000);
  assert.strictEqual(body.routes.length, 2);
  assert.ok(passes([137.82, 35.50]), "中央道（飯田）を通る案が無い");
  assert.ok(passes([138.29, 34.87]), "東名（焼津）を通る案が無い");
  assert.ok(asked < 60, `経路を ${asked} 回も引いた（直す前は373回）`);
  assert.deepStrictEqual([body.round, body.nextRound], [0, 1]);
});
