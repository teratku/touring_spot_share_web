"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { buildRouteResponse, buildCorridorResponse } = require("../lib/buildRoute");
const { isSellable } = require("../../admin/lib/restrictionOrigin");
const { decode } = require("../../admin/lib/polyline");

/**
 * 配信APIの応答。
 *
 * ⚠️ **実際に叩くには Firebase の ID トークンが要り、手元では作れない**
 *    （サービスアカウント鍵が無いと custom token に署名できない）。
 *    通信の入口（認証）は手で確かめ、中身はここで確かめる。
 */
const BASE = process.env.VALHALLA_URL || "http://127.0.0.1:8002";
async function skipIfDown(t) {
  try {
    const r = await fetch(`${BASE}/status`, { signal: AbortSignal.timeout(2000) });
    if (r.ok) return false;
  } catch (e) { /* 落ちている */ }
  t.skip(`Valhalla が居ない（${BASE}）`);
  return true;
}

const TOKYO = [139.7671, 35.6812];
const HAKONE = [139.1069, 35.2324];
// ⚠️ 雁坂トンネル（有料6.8km）を通らないと着けない。有料回避の検査に使う
const OTAKI  = [138.93776, 35.94965];
const HIROSE = [138.76376, 35.83867];

test("両端が無ければ断る", async () => {
  for (const body of [{}, { from: TOKYO }, { from: TOKYO, to: [1] }, { from: "x", to: HAKONE }]) {
    const out = await buildRouteResponse(body, {});
    assert.strictEqual(out.status, 400, `${JSON.stringify(body)} を通している`);
  }
});

test("出典を必ず入れる", async (t) => {
  if (await skipIfDown(t)) return;
  // ⚠️ **義務。** OSM は ODbL で表示が要り、JARTIC は規約が出典と加工の明記を求めている。
  //    ⚠️ 配信物のファイルには入っていなかった（Firestore へ上げるときだけ付いていた）
  const out = await buildRouteResponse(
    { from: TOKYO, to: HAKONE, guidance: false }, { baseUrl: BASE });
  assert.strictEqual(out.status, 200, out.body.error);
  const text = (out.body.attribution || []).join("\n");
  assert.ok(/OpenStreetMap contributors/.test(text), "OSM の表示が無い");
  assert.ok(/ODbL/.test(text), "ODbL の記載が無い");
  assert.ok(/日本道路交通情報センター/.test(text), "JARTIC の出典が無い");
  assert.ok(/加工/.test(text), "加工した旨が無い");
});

test("アプリが読む形で返す", async (t) => {
  if (await skipIfDown(t)) return;
  const out = await buildRouteResponse(
    { from: TOKYO, to: HAKONE, displacement: "large" }, { baseUrl: BASE });
  assert.strictEqual(out.status, 200, out.body.error);
  const r = out.body.route;
  for (const key of ["totalDistanceMeters", "totalDurationSeconds", "polyline", "steps"]) {
    assert.ok(r[key] != null, `${key} が無い`);
  }
  const step = r.steps[0];
  for (const key of ["maneuver", "instruction", "roadName", "spokenRoad", "distanceMeters"]) {
    assert.ok(key in step, `steps に ${key} が無い`);
  }
  assert.ok(Array.isArray(out.body.guidance) && out.body.guidance.length > 0, "案内が付いてこない");
});

test("高速の方面と、出口を見分ける番号をアプリへ返す", async (t) => {
  if (await skipIfDown(t)) return;
  // ⚠️ **詰め直しで落としていた。** `admin/lib` の指示には載っているのに、
  //    ここで項目を選び直すときに入れ忘れ、アプリに届いていなかった。
  //    用賀 → 厚木（東名・海老名JCT）。高速を通るよう大型で引く
  const out = await buildRouteResponse(
    { from: [139.6335, 35.6262], to: [139.3640, 35.4420], displacement: "large",
      guidance: false },
    { baseUrl: BASE });
  assert.strictEqual(out.status, 200, out.body.error);
  const steps = out.body.route.steps;
  for (const s of steps) {
    assert.ok(Array.isArray(s.towardNames), `方面の欄が無い: ${s.instruction}`);
    assert.strictEqual(typeof s.valhallaType, "number", `種類番号が無い: ${s.instruction}`);
  }
  const named = steps.filter((s) => s.towardNames.length > 0);
  assert.ok(named.length > 0, "方面がひとつも届いていない");
  assert.ok(steps.some((s) => s.roadKind === "expressway"), "材料が悪い: 高速を通っていない");
  // 出口（20/21）はアプリでは ramp-* として届く。番号が無いと入口と見分けられない
  const exits = steps.filter((s) => s.valhallaType === 20 || s.valhallaType === 21);
  assert.ok(exits.length > 0, "材料が悪い: 出口を通っていない");
  for (const e of exits) assert.match(e.maneuver, /^ramp/, `出口の値が変わった: ${e.maneuver}`);
});

test("区間ごとに条件が違うルートも Valhalla で引く", async (t) => {
  if (await skipIfDown(t)) return;
  // ⚠️ **ナビは Valhalla 一択**（利用者の判断）。区間ごとの有料・下道も自前で引く。
  //    新座 → 箱根。前半は高速あり、高速の上（厚木の手前）で切り替えて後半は下道のみ。
  // ⚠️ **全体の条件は「両方避ける」にしておく**（アプリは一番厳しい組み合わせを送る）。
  //    区間ごとの条件を無視して全体の条件で引くと、前半でも高速を使わないので、
  //    「前半で高速を使った」ことが区間ごとに引いた証拠になる
  const switchPoint = [139.467012, 35.486613];
  const out = await buildRouteResponse({
    from: [139.5693, 35.7936], to: HAKONE, vias: [switchPoint], displacement: "large",
    guidance: false, avoidTolls: true, avoidHighways: true,
    legConditions: [{ avoidTolls: false, avoidHighways: false }, { avoidTolls: true, avoidHighways: true }],
  }, { baseUrl: BASE });
  assert.strictEqual(out.status, 200, out.body.error);
  const r = out.body.route;
  const pts = decode(r.polyline);
  const k = pts.findIndex(([lng, lat]) =>
    Math.hypot((lng - switchPoint[0]) * 91000, (lat - switchPoint[1]) * 111000) < 30);
  assert.ok(k > 0, "材料が悪い: 切り替え地点を通っていない");
  assert.ok(r.kindSpans.some((s) => s.end <= k && s.kind === "expressway"),
    "高速ありの区間で高速を使っていない（区間ごとの条件が効いていない）");
  // 切り替え地点は立ち寄り先ではない
  assert.strictEqual(r.steps.filter((s) => s.isLegEnd).length, 1, "切り替え地点が立ち寄り先になっている");
  // 後半は、いったん下道に降りたら高速に戻らない
  const after = r.kindSpans.filter((s) => s.begin >= k);
  const down = after.findIndex((s) => s.kind === "surface" && s.meters > 500);
  assert.ok(down >= 0, "後半で下道に降りていない");
  assert.deepStrictEqual(after.slice(down).filter((s) => s.kind === "expressway"), [],
    "下道のみの区間で、また高速に乗った");
});

test("区間ごとの条件が崩れていたら使わず、全体の条件で引く", async (t) => {
  if (await skipIfDown(t)) return;
  // ⚠️ 崩れた値で区間ごとに引くと、避けたい区間で有料・高速に乗せる
  for (const legConditions of [
    [{ avoidTolls: "yes", avoidHighways: false }, { avoidTolls: false, avoidHighways: false }],
    [null, { avoidTolls: false, avoidHighways: false }],
    "下道",
  ]) {
    const out = await buildRouteResponse({
      from: [139.5693, 35.7936], to: HAKONE, vias: [[139.114793, 35.235292]], displacement: "large",
      guidance: false, avoidTolls: true, avoidHighways: true, legConditions,
    }, { baseUrl: BASE });
    assert.strictEqual(out.status, 200, out.body.error);
    assert.strictEqual(out.body.route.kindMeters.expressway, 0,
      `崩れた条件 ${JSON.stringify(legConditions)} で高速に乗った（全体の条件を使っていない）`);
  }
});

/**
 * `buildRouteResponse` が経路の関数へ渡した中身を覗く。
 * ⚠️ **読み込み時に関数を取り込んでいる**ので、差し替えたら読み直すこと
 */
async function optsSent(body) {
  const seg = require("../../admin/lib/segmentedRoute");
  const original = seg.routeWithValhallaSegmented;
  let sent = null;
  delete require.cache[require.resolve("../lib/buildRoute")];
  seg.routeWithValhallaSegmented = async (from, to, opts) => { sent = opts; return { error: "見るだけ" }; };
  try {
    const fresh = require("../lib/buildRoute");
    await fresh.buildRouteResponse(body, { baseUrl: BASE });
  } finally {
    seg.routeWithValhallaSegmented = original;
    delete require.cache[require.resolve("../lib/buildRoute")];
  }
  return sent;
}

test("おすすめ道路の終点を、立ち寄るが引き返さない扱いで渡す", async () => {
  // ⚠️ **窓口で落とすと、実機のUターンが直らない。** 渡した番号がそのまま届くこと
  const sent = await optsSent({ from: TOKYO, to: HAKONE, vias: [[139.4, 35.4]], stopAt: [0],
    throughStopAt: [0], displacement: "large" });
  assert.deepStrictEqual(sent.throughStopAt, [0], "通り抜けの番号を渡していない");
  assert.deepStrictEqual(sent.stopAt, [0], "立ち寄り先の番号を渡していない");
});

test("崩れた通り抜けの番号は捨てる", async () => {
  // ⚠️ 崩れた番号で引くと、別の立ち寄り先が通り抜けになる
  for (const throughStopAt of ["0", { 0: true }, undefined]) {
    const sent = await optsSent({ from: TOKYO, to: HAKONE, vias: [[139.4, 35.4]], stopAt: [0],
      throughStopAt, displacement: "large" });
    assert.deepStrictEqual(sent.throughStopAt, [], `${JSON.stringify(throughStopAt)} を通している`);
  }
  const mixed = await optsSent({ from: TOKYO, to: HAKONE, vias: [[139.4, 35.4]], stopAt: [0],
    throughStopAt: [0, "1", 2.5, null], displacement: "large" });
  assert.deepStrictEqual(mixed.throughStopAt, [0], "数でない番号を通している");
});

test("信号のある交差点かをアプリへ渡す", async (t) => {
  // ⚠️ **窓口で落とすと、案内が「この交差点で」にならない。**
  //    Valhalla は信号を持っていないので、ここが唯一の伝え口
  if (await skipIfDown(t)) return;
  const out = await buildRouteResponse(
    { from: [139.5693, 35.7936], to: [139.4683, 35.7996], displacement: "large", guidance: false },
    { baseUrl: BASE });
  assert.strictEqual(out.status, 200, out.body.error);
  const steps = out.body.route.steps;
  assert.ok(steps.every((s) => typeof s.atSignal === "boolean"), "印が付いていない指示がある");
  assert.ok(steps.some((s) => s.atSignal), "信号のある交差点を1つも渡していない");
  // ⚠️ **全部に印を付けないこと。** 信号の無い交差点は今までどおりの言い方
  assert.ok(steps.some((s) => !s.atSignal), "全部の指示を信号ありにしている");
});

test("道の種別ごとの距離を返す", async (t) => {
  // ⚠️ **アプリが読む先が無かった。** `ValhallaRouteService.hasTolls` は
  //    `kindMeters` を読むが応答に入っておらず、常に false に落ちていた
  //    （自前エンジンで「有料」の札が一度も出ない）。
  // ⚠️ 高速・有料・下道を**分けたまま**返すこと。足して1つにしない
  if (await skipIfDown(t)) return;
  const out = await buildRouteResponse(
    { from: TOKYO, to: HAKONE, displacement: "large" }, { baseUrl: BASE });
  assert.strictEqual(out.status, 200, out.body.error);
  const km = out.body.route.kindMeters;
  assert.ok(km, "kindMeters が無い");
  for (const key of ["expressway", "toll", "surface"]) {
    assert.ok(typeof km[key] === "number", `kindMeters に ${key} が無い`);
  }
  const sum = km.expressway + km.toll + km.surface;
  assert.ok(Math.abs(sum - out.body.route.totalDistanceMeters) < 1000,
    `内訳の合計(${sum})が総距離(${out.body.route.totalDistanceMeters})と合わない`);
});

test("避けきれなかった有料の距離をアプリへ返す", async (t) => {
  // ⚠️ **実機で報告された形。**「有料を避ける」にしたのに雁坂トンネルを通り、
  //    画面は何も言わなかった。`use_tolls: 0` は**重みであって禁止ではない**ので、
  //    代替路が無ければ通る。**通ったことを黙らせない。**
  if (await skipIfDown(t)) return;
  const out = await buildRouteResponse(
    { from: OTAKI, to: HIROSE, displacement: "small125", avoidTolls: true },
    { baseUrl: BASE });
  assert.strictEqual(out.status, 200, out.body.error);
  const m = out.body.route.tollUnavoidableMeters;
  assert.ok(typeof m === "number", "避けきれなかった有料の距離を返していない");
  // 材料の確認: この区間は実際に避けられないこと
  assert.ok(m > 5_000 && m < 9_000, `雁坂トンネルは約6.8kmのはず: ${m}m`);
});

test("遠回りしてでも有料を避けられる", async (t) => {
  // ⚠️ 実測（道の駅大滝温泉→広瀬ダム）: 約30km → 143.6km。
  //    **既定にしてはいけない。** 遠回りを承知の利用者が選んだときだけ通す
  if (await skipIfDown(t)) return;
  const [ふつう, 塞ぐ] = await Promise.all([
    buildRouteResponse({ from: OTAKI, to: HIROSE, displacement: "small125",
                         avoidTolls: true }, { baseUrl: BASE }),
    buildRouteResponse({ from: OTAKI, to: HIROSE, displacement: "small125",
                         avoidTolls: true, excludeTolls: true }, { baseUrl: BASE }),
  ]);
  assert.strictEqual(塞ぐ.status, 200, 塞ぐ.body.error);
  assert.ok(ふつう.body.route.tollUnavoidableMeters > 0,
    "前提: 塞がなければ有料を通るはずの区間で試すこと");
  assert.strictEqual(塞ぐ.body.route.tollUnavoidableMeters, 0,
    `塞いだのに有料が ${塞ぐ.body.route.tollUnavoidableMeters}m 残っている`);
  assert.ok(塞ぐ.body.route.totalDistanceMeters > ふつう.body.route.totalDistanceMeters * 2,
    "遠回りになっていない");
});

// MARK: フェリーを避ける（アプリの「避ける」に並ぶボタン）

const YOKOSUKA = [139.672, 35.2814];   // 久里浜の近く（東京湾フェリー）
const TATEYAMA = [139.87, 34.997];
const NIIZA = [139.57396996069144, 35.79681016815063];
const MARUGAME = [133.90515, 34.23266667000001];
const KIRISHIMA = [130.85135, 31.863625];

test("フェリーは既定で避け、避けないと言えば乗る（横須賀→館山）", async (t) => {
  // ⚠️ **既定は避ける。** 古いアプリは avoidFerries を渡してこない。
  //    渡されなければこれまでどおり避けること
  if (await skipIfDown(t)) return;
  const [既定, 乗る] = await Promise.all([
    buildRouteResponse({ from: YOKOSUKA, to: TATEYAMA, displacement: "large" }, { baseUrl: BASE }),
    buildRouteResponse({ from: YOKOSUKA, to: TATEYAMA, displacement: "large", avoidFerries: false },
                       { baseUrl: BASE }),
  ]);
  assert.strictEqual(既定.status, 200, 既定.body.error);
  assert.strictEqual(乗る.status, 200, 乗る.body.error);
  assert.strictEqual(既定.body.route.ferryMeters, 0, "渡さなかったのに船に乗っている");
  assert.ok(乗る.body.route.ferryMeters > 5_000, "避けないと言ったのに東京湾フェリーに乗らない");
  assert.ok(乗る.body.route.totalDistanceMeters < 60_000,
    `船に乗れば 47km のはず: ${乗る.body.route.totalDistanceMeters}m`);
});

test("原付でフェリーを避けないときも、長距離フェリーを乗り継がない（新座→丸亀）", async (t) => {
  // ⚠️ 原付は幹線を避ける重みで陸の費用が膨らみ、use_ferry 0.5 のままだと
  //    東京九州フェリーで新門司へ行き、阪九フェリーで神戸へ戻った（船1,539km・43.8時間。
  //    `FERRY_WEIGHT_WHEN_ALLOWED` の説明を読むこと）
  if (await skipIfDown(t)) return;
  const out = await buildRouteResponse({ from: NIIZA, to: MARUGAME, displacement: "moped50",
                                         avoidHighways: true, avoidFerries: false }, { baseUrl: BASE });
  assert.strictEqual(out.status, 200, out.body.error);
  assert.ok(out.body.route.ferryMeters > 0, "材料が悪い: 避けないのに船に乗らない");
  assert.ok(out.body.route.ferryMeters < 200_000,
    `船に ${(out.body.route.ferryMeters / 1000).toFixed(0)}km 乗っている（長距離フェリーを乗り継いでいる）`);
});

test("原付でフェリーを避けるなら、遠回りでもしまなみを渡る（新座→丸亀）", async (t) => {
  // ⚠️ 実機で報告（2026-09-23）: 3候補とも宇野－直島－高松の船に乗った。
  //    陸路（しまなみ）は Valhalla の費用では船より高く、費用で比べて弾いていた
  if (await skipIfDown(t)) return;
  const out = await buildRouteResponse({ from: NIIZA, to: MARUGAME, displacement: "moped50",
                                         avoidHighways: true, alternates: 2 }, { baseUrl: BASE });
  assert.strictEqual(out.status, 200, out.body.error);
  assert.strictEqual(out.body.route.ferryMeters, 0,
    `船に ${out.body.route.ferryMeters}m 乗っている`);
});

test("フェリーを避けるなら、船に乗る別の道も返さない（新座→霧島市）", async (t) => {
  // ⚠️ 実機で報告（2026-09-23）: 本命は船0kmなのに、代替が船 88.7km を通り、
  //    アプリが「いちばん速くて短い」として先頭に出した
  if (await skipIfDown(t)) return;
  const out = await buildRouteResponse({ from: NIIZA, to: KIRISHIMA, displacement: "moped50",
                                         avoidHighways: true, alternates: 2 }, { baseUrl: BASE });
  assert.strictEqual(out.status, 200, out.body.error);
  assert.strictEqual(out.body.route.ferryMeters, 0, "材料が悪い: 本命が船に乗っている");
  assert.ok(out.body.alternates.length > 0, "材料が悪い: 別の道が返らない");
  for (const a of out.body.alternates) {
    assert.strictEqual(a.ferryMeters, 0, `別の道が船に ${a.ferryMeters}m 乗っている`);
  }
});

test("案内は要らないと言えば付けない", async (t) => {
  if (await skipIfDown(t)) return;
  const out = await buildRouteResponse(
    { from: TOKYO, to: HAKONE, guidance: false }, { baseUrl: BASE });
  assert.strictEqual(out.body.guidance, undefined);
});

test("線は5桁で返す（10倍ずれない）", async (t) => {
  if (await skipIfDown(t)) return;
  // ⚠️ Valhalla は6桁。そのまま渡すと座標が10倍ずれる（過去に踏んだ）
  const { decode } = require("../../admin/lib/polyline");
  const out = await buildRouteResponse(
    { from: TOKYO, to: HAKONE, guidance: false }, { baseUrl: BASE });
  const points = decode(out.body.route.polyline);
  const first = points[0];
  assert.ok(Math.abs(first[0] - TOKYO[0]) < 0.05 && Math.abs(first[1] - TOKYO[1]) < 0.05,
    `始点が ${JSON.stringify(first)}（渡したのは ${JSON.stringify(TOKYO)}）`);
});

test("規制を読んだ県を返す", async (t) => {
  if (await skipIfDown(t)) return;
  // ⚠️ 見落としが起きていないか、呼ぶ側が確かめられるように
  const seen = [];
  const out = await buildRouteResponse(
    { from: TOKYO, to: HAKONE, guidance: false },
    { baseUrl: BASE,
      restrictionsFor: (points) => {
        seen.push(points.length);
        return { restrictions: [], prefectures: ["東京都", "神奈川県"] };
      } });
  assert.deepStrictEqual(out.body.route.restrictionPrefectures, ["東京都", "神奈川県"]);
  assert.ok(seen[0] > 100, "経路の点が渡っていない");
});

test("避けきれなかった規制を隠さない", async (t) => {
  if (await skipIfDown(t)) return;
  // ⚠️ **黙って通させない。** 塞ぎきれなかったことは呼ぶ側に伝える
  const out = await buildRouteResponse(
    { from: TOKYO, to: HAKONE, guidance: false }, { baseUrl: BASE });
  const r = out.body.route;
  assert.ok(Array.isArray(r.restrictionHits), "残った規制の欄が無い");
  assert.ok(Array.isArray(r.restrictionSkipped), "渡せなかった規制の欄が無い");
  assert.ok(Number.isFinite(r.restrictionTries), "引き直した回数が無い");
});

test("売ってよい出どころだけを通す", () => {
  // ⚠️ **二普協由来と、記録の無いものは載せない**（`admin/lib/restrictionOrigin.js`）
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  assert.ok(server.includes(".filter(isSellable)"),
    "配信側で出どころを絞っていない");
  assert.strictEqual(isSellable({ origin: "jmpsa" }), false);
  assert.strictEqual(isSellable({ origin: null }), false);
});

test("管理の窓口を載せていない", () => {
  // ⚠️ 規制の編集・取り込み・道路データの生成は admin の仕事。外に出さない
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const routes = [...server.matchAll(/app\.(get|post|put|delete)\("([^"]+)"/g)].map((m) => m[2]);
  // ⚠️ `/v1/snap` はアプリの「なぞる」が使う（道路に載せるだけ。管理の窓口ではない）
  // ⚠️ `/v1/sapa` はアプリの SA/PA の一覧が使う（経路から寄れる SA/PA を返すだけ。`docs/sapa-plan.md`）
  // ⚠️ `/v1/route/corridors` はアプリの「別の道筋を探す」が使う（経路を返すだけ。2026-09-28）
  // ⚠️ `/v1/michinoeki` はアプリの「道の駅で休憩」が使う（経路から寄る道の駅を返すだけ。2026-10-03）
  // ⚠️ `/v1/web/route` は Web の「ルートを作る」が使う（経路を返すだけ・サブスク確認つき。2026-10-08）
  // ⚠️ `/v1/michinoeki/ahead` はアプリのナビ中の「道の駅」が使う（この先の道の駅を返すだけ。2026-10-18）
  assert.deepStrictEqual(routes.sort(), ["/health", "/v1/michinoeki", "/v1/michinoeki/ahead", "/v1/route", "/v1/route/corridors", "/v1/sapa", "/v1/snap",
                                         "/v1/web/route"],
    `余計な窓口が載っている: ${routes.join(", ")}`);
});

test("認証を外していない", () => {
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  assert.ok(/app\.post\("\/v1\/route", requireAuth/.test(server),
    "ルート生成に認証が掛かっていない");
  assert.ok(/verifyIdToken/.test(server), "トークンを確かめていない");
});

test("外から繋がる待ち方をしている", () => {
  // ⚠️ Cloud Run は 0.0.0.0 で待つこと。127.0.0.1 だと外から繋がらない
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  assert.ok(/const HOST = "0\.0\.0\.0"/.test(server), "0.0.0.0 で待っていない");
});

test("立ち寄り先があっても、アプリが指示を1つも捨てない", async (t) => {
  // ⚠️ **アプリは範囲外の指示を黙って捨てる。**
  //    `ValhallaRouteService.parseStep` は
  //    `begin >= 0, end < full.count, begin <= end` を満たさないと nil を返し、
  //    エラーも警告も出ない。区間の先頭の点は前の区間の終点と同じで足されないのに、
  //    足す前の長さを番号の起点にしていたため2区間目以降が丸ごと1つずれ、
  //    **最後の2指示が消えていた**（実測: 点1868に対し最大の番号1868。
  //    消えた中に1,618mの走る指示があり、最後の1.6kmが無案内だった）
  if (await skipIfDown(t)) return;
  const out = await buildRouteResponse({
    from: TOKYO, vias: [[139.4, 35.45]], to: HAKONE, stopAt: [0], guidance: false,
  }, {});
  assert.strictEqual(out.status, 200, JSON.stringify(out.body));
  const n = decode(out.body.route.polyline).length;
  const steps = out.body.route.steps;
  assert.ok(steps.length > 2, "指示が少なすぎる（材料が悪い）");
  const dropped = steps.filter((s) =>
    !(s.beginIndex >= 0 && s.endIndex < n && s.beginIndex <= s.endIndex));
  assert.deepStrictEqual(dropped.map((s) => s.instruction), [],
    `アプリが捨てる指示がある（線は${n}点）`);
  assert.strictEqual(steps[steps.length - 1].endIndex, n - 1,
    "最後の指示が線の終わりに届いていない");
});

test("止まる場所を言えば、区間の切れ目が2つになる", async (t) => {
  // ⚠️ **`stopAt` が空だと経由地は「通るだけ」になり、着いても知らせられない**
  //    （実機で報告: 立ち寄り先を設定したのに通過しても何も起きなかった）
  if (await skipIfDown(t)) return;
  const body = { from: TOKYO, vias: [[139.4, 35.45]], to: HAKONE, guidance: false };
  const stop = await buildRouteResponse({ ...body, stopAt: [0] }, {});
  const through = await buildRouteResponse(body, {});
  const ends = (o) => o.body.route.steps.filter((s) => s.isLegEnd).length;
  assert.strictEqual(ends(stop), 2, "立ち寄り先が区間の終わりになっていない");
  assert.strictEqual(ends(through), 1, "通るだけの経由地まで区間の終わりにしている");
});

test("到着の指示は距離0で、その手前が走る指示", async (t) => {
  // ⚠️ **アプリの言い換えがこの形に乗っている。**
  //    到着は距離0の独立した指示なので、走っている最中の現在ステップは
  //    `isLegEnd` ではない。現在ステップだけを見ていたため、実機で
  //    「300メートル先、直進です」のままだった（`NavigationEngine.arrivalStepAhead`）
  if (await skipIfDown(t)) return;
  const out = await buildRouteResponse({
    from: TOKYO, vias: [[139.4, 35.45]], to: HAKONE, stopAt: [0], guidance: false,
  }, {});
  const steps = out.body.route.steps;
  const ends = steps.map((s, i) => [i, s]).filter(([, s]) => s.isLegEnd);
  assert.strictEqual(ends.length, 2, "区間の切れ目が2つでない（材料が悪い）");
  for (const [i, s] of ends) {
    assert.strictEqual(s.distanceMeters, 0, `指示${i} の到着に距離が付いている`);
    assert.ok(i > 0, "到着の手前に走る指示が無い");
    assert.ok(steps[i - 1].distanceMeters > 0,
      `指示${i} の手前が走る指示になっていない`);
    assert.strictEqual(steps[i - 1].isLegEnd, false,
      `指示${i - 1}（走る指示）にまで区間の終わりの印が付いている`);
  }
});

test("走っている向きを渡すと、その場で向きを変えさせない", async (t) => {
  // ⚠️ **これが引き直しの肝。** 渡さないと「いま来た道を逆向きに」と言われる。
  //    渡すと、そのまま進んで小道で回り込む形（コの字）になる。
  //    実測（新座・南1.3kmへ戻る）: 渡さない 1.80km「南西方向です」／
  //    北向きを渡す 2.48km「北東方向です → 左 → 左」
  if (await skipIfDown(t)) return;
  const from = [139.5666, 35.7867];
  const to = [139.5600, 35.7750];        // 南（＝走ってきた方向）
  const plain = await buildRouteResponse({ from, to, guidance: false }, {});
  const facing = await buildRouteResponse({ from, to, guidance: false, heading: 0 }, {});

  assert.strictEqual(plain.status, 200, JSON.stringify(plain.body));
  assert.strictEqual(facing.status, 200, JSON.stringify(facing.body));

  const first = (o) => o.body.route.steps[0].instruction;
  assert.ok(/南/.test(first(plain)),
    `渡さないときに南へ向かっていない（材料が変わった）: ${first(plain)}`);
  assert.ok(/北/.test(first(facing)),
    `向きを渡したのに、いきなり逆を向かせている: ${first(facing)}`);
  // 遠回りになるのは織り込み済み。ただし極端に伸びないこと
  const ratio = facing.body.route.totalDistanceMeters / plain.body.route.totalDistanceMeters;
  assert.ok(ratio < 3, `遠回りが大きすぎる（${ratio.toFixed(2)}倍）`);
});

test("許容角から外れる向きは効かない（渡す側が知っておくこと）", async (t) => {
  // ⚠️ **道の向きから45度以上ずれた値を渡すと、逆向きの経路が返る。**
  //    実測（水道道路・北東に伸びる道）: heading=0/10/45/60 は北東へ、
  //    heading=350 は「南西方向です」に戻った。
  //    走っている向きをそのまま渡すぶんには問題ないが、
  //    当て推量の値を渡すと**かえってUターンさせる**ことになる
  if (await skipIfDown(t)) return;
  const from = [139.5666, 35.7867];
  const to = [139.5600, 35.7750];
  const first = (o) => o.body.route.steps[0].instruction;

  const facing = await buildRouteResponse({ from, to, guidance: false, heading: 10 }, {});
  assert.ok(/北/.test(first(facing)), `向きが効いていない: ${first(facing)}`);

  const off = await buildRouteResponse({ from, to, guidance: false, heading: 350 }, {});
  assert.strictEqual(off.status, 200, "許容角から外れた値で失敗している（断らずに返すこと）");
});

test("経由地に進入方向を渡すと、行って戻らず回り込む", async (t) => {
  // ⚠️ **利用者が選んだ道は端まで走らせる。** 端まで行って戻るのが嫌だからと
  //    入口を落とすと、選んだ道を走らないことになる（実機の要望:
  //    「今回はユーザーがわざわざ選択したものなため」）。
  //    入口に「道に沿った向き」を渡すと、その向きで入れる道筋＝回り込みを探す。
  //    実測（新座→大野東松山線→赤城大沼）: 指定なし 往復11.1km → 指定あり 6.1km
  if (await skipIfDown(t)) return;
  const from = [139.5666, 35.7867], to = [139.1930, 36.5540];
  const via = [139.2000, 36.0300];
  const plain = await buildRouteResponse({ from, to, vias: [via], stopAt: [0], guidance: false }, {});
  const facing = await buildRouteResponse({ from, to, vias: [via], stopAt: [0],
                                            viaHeadings: [90], guidance: false }, {});
  assert.strictEqual(plain.status, 200, JSON.stringify(plain.body));
  assert.strictEqual(facing.status, 200, JSON.stringify(facing.body));
  // ⚠️ **経路が変わったことを確かめる。** 渡しても効いていなければ意味が無い
  assert.notStrictEqual(facing.body.route.polyline, plain.body.route.polyline,
    "進入方向を渡したのに経路が変わっていない");
});

test("経由地の進入方向は、間引いても番号がずれない", async (t) => {
  // ⚠️ **重なった経由地は間引かれる。** 向きを別の配列で持つと、
  //    間引いたぶんだけ番号がずれて**別の経由地の向き**が付く
  if (await skipIfDown(t)) return;
  const from = [139.5666, 35.7867], to = [139.1930, 36.5540];
  const via = [139.2000, 36.0300];
  // 同じ点を2つ並べる（2つ目は間引かれる）。3つ目に向きを付ける
  const out = await buildRouteResponse({
    from, to, vias: [via, via, [139.2930, 36.0100]],
    viaHeadings: [undefined, undefined, 90], guidance: false,
  }, {});
  assert.strictEqual(out.status, 200, JSON.stringify(out.body));
});

test("経由地をずらした先を、元の座標と組にしてアプリへ渡す（ツーリング3・125cc）", async (t) => {
  // ⚠️ 実機で報告（2026-09-24）:「一箇所だけマーカーが離れてしまっている」。Uターン路をほどくために
  //    国道286号の終点を道に沿って手前へずらしたので、元の位置のマーカーが線から419m離れて見えた。
  //    アプリはこれで地図のマーカーを実際に通る位置に描く（利用者の判断）
  if (await skipIfDown(t)) return;
  const F = require("../../admin/test/fixtures-via-loops.json")["ツーリング3"];
  const { distance } = require("../../admin/lib/routeLoops");
  const out = await buildRouteResponse({
    from: F["出発"], to: F["行き先"], vias: F["経由地"], stopAt: F["立ち寄り先の番号"],
    throughStopAt: F["通り抜けの番号"], displacement: "small125",
    avoidTolls: true, avoidHighways: true, avoidFerries: true, guidance: false,
  }, { baseUrl: BASE });
  assert.strictEqual(out.status, 200, JSON.stringify(out.body));
  const moved = out.body.route.movedVias;
  assert.ok(Array.isArray(moved), "ずらした経由地を渡していない");
  // ⚠️ **元の座標は届いたままの値で返す**（アプリは座標で突き合わせる。番号はずれる）
  const sent = F["経由地"].map((p) => JSON.stringify(p));
  for (const m of moved) {
    assert.ok(sent.includes(JSON.stringify(m.from)), `元の座標が届いた経由地のどれとも一致しない: ${m.from}`);
    assert.ok(m.meters > 0, "ずらしていないもの（向きを付けただけ）まで入れている");
    assert.ok(Math.abs(distance(m.from, m.to) - m.meters) <= 2, `距離が合わない: ${m.meters}m`);
  }
  // 国道286号の終点（9番）は道に沿って手前へ、国道347号の最初の通る点（10番）は先へずらしている
  const end286 = moved.find((m) => JSON.stringify(m.from) === JSON.stringify(F["経由地"][9]));
  assert.ok(end286, "国道286号の終点をずらした先を渡していない");
  assert.ok(end286.meters > 300 && end286.meters <= 1000, `終点のずらし幅: ${end286.meters}m`);
  const line = decode(out.body.route.polyline);
  const near = (p) => line.reduce((best, q) => Math.min(best, distance(q, p)), Infinity);
  assert.ok(near(end286.to) <= 30, `ずらした先が線の上に無い（${Math.round(near(end286.to))}m）`);
  assert.ok(near(end286.from) > 300, "材料が悪い: 元の終点が線から離れていない");
  assert.ok(moved.some((m) => JSON.stringify(m.from) === JSON.stringify(F["経由地"][10])),
            "国道347号の最初の通る点をずらした先を渡していない");
  // 向きを付けただけの国道347号の終点（19番）は入れない
  assert.ok(!moved.some((m) => JSON.stringify(m.from) === JSON.stringify(F["経由地"][19])),
            "ずらしていない経由地を入れている");
});

test("経由地のまわりの輪（Uターン路）を通らない経路をアプリへ返す（ツーリング3・125cc）", async (t) => {
  // ⚠️ 実機で報告（2026-09-23）:「250cc以上だとUターン路は生成されないが125cc以下で
  //    ルートのUターン路が生成されてしまう」。下の3点は輪の先で、ほどかない経路なら
  //    真上を通る（`admin/lib/viaLoops.js`）
  if (await skipIfDown(t)) return;
  const { routeWithValhalla } = require("../../admin/lib/valhallaRoute");
  const { distance } = require("../../admin/lib/routeLoops");
  const F = require("../../admin/test/fixtures-via-loops.json")["ツーリング3"];
  const 輪の先 = {
    "286号の終点の先（県道272の三角）": [140.39778, 38.23723],
    "347号の入口の先（銀山温泉入口の角）": [140.48535, 38.60179],
    "347号の終点の先（南の街区）": [140.743, 38.58252],
  };
  const 近さ = (line, p) => line.reduce((best, q) => Math.min(best, distance(q, p)), Infinity);

  // 材料の確認: ほどかなければ3点とも通る
  const raw = await routeWithValhalla(F["出発"], F["行き先"], {
    vias: F["経由地"], stopAt: F["立ち寄り先の番号"], throughStopAt: F["通り抜けの番号"],
    displacement: "small125", variant: "normal", avoidTolls: true, avoidHighways: true,
    avoidFerries: true, untangleVias: false, baseUrl: BASE });
  assert.ok(!raw.error, raw.error);
  for (const [name, p] of Object.entries(輪の先)) {
    assert.ok(近さ(raw.points, p) <= 20, `材料が悪い: ほどかない経路が ${name} を通らない`);
  }

  const out = await buildRouteResponse({
    from: F["出発"], to: F["行き先"], vias: F["経由地"], stopAt: F["立ち寄り先の番号"],
    throughStopAt: F["通り抜けの番号"], displacement: "small125",
    avoidTolls: true, avoidHighways: true, avoidFerries: true, guidance: false,
  }, { baseUrl: BASE });
  assert.strictEqual(out.status, 200, JSON.stringify(out.body));
  const line = decode(out.body.route.polyline);
  for (const [name, p] of Object.entries(輪の先)) {
    const d = 近さ(line, p);
    assert.ok(d >= 100, `アプリへ返す経路が ${name} を通っている（${Math.round(d)}m）`);
  }
  // ⚠️ **立ち寄り先の知らせを失わないこと。** 道の終点2つ＋最終目的地
  assert.strictEqual(out.body.route.steps.filter((s) => s.isLegEnd).length, 3, "区間の数が変わった");
});

test("アプリへ IC・JCTの名前・出口番号・その先の道路を渡す（高速の JCT・IC 案内）", async (t) => {
  // ⚠️ **詰め直すときに入れ忘れると、`admin/lib` が取り出していてもアプリに届かない**
  //    （方面 `towardNames` で実際に抜けていた）
  if (await skipIfDown(t)) return;
  // 用賀 → 厚木（東名・海老名JCT で圏央道へ分かれる所を通る）
  const out = await buildRouteResponse({ from: [139.6335, 35.6262], to: [139.364, 35.442],
    displacement: "large", guidance: false }, { baseUrl: BASE });
  assert.strictEqual(out.status, 200, JSON.stringify(out.body));
  const steps = out.body.route.steps;
  for (const s of steps) {
    for (const key of ["exitNames", "exitNumbers", "branchNames"]) {
      assert.ok(Array.isArray(s[key]), `${key} を渡していない指示がある: ${s.instruction}`);
    }
  }
  const jct = steps.find((s) => s.exitNames.includes("海老名JCT"));
  assert.ok(jct, "海老名JCT の名前をアプリへ渡していない");
  assert.deepStrictEqual(jct.exitNumbers, ["4-2"], "出口番号を渡していない・取り違えている");
  assert.deepStrictEqual(jct.branchNames.slice(0, 2), ["C4", "E20"], `その先の道路: ${jct.branchNames}`);
});

test("東京料金所（東名の下り）で本線の途中の出口をアプリへ返さない", async (t) => {
  // ⚠️ 料金所を通る本線の3車線が OSM で出口用の種別（motorway_link）になっていて、アプリが
  //    本線の上で「東名へ左の出口に進みます」と言っていた（`admin/lib/valhallaRoute.js` の `mergeFalseExits`）
  if (await skipIfDown(t)) return;
  const out = await buildRouteResponse({ from: [139.6335, 35.6262], to: [139.364, 35.442],
    displacement: "large", guidance: false }, { baseUrl: BASE });
  assert.strictEqual(out.status, 200, JSON.stringify(out.body));
  const steps = out.body.route.steps;
  const bogus = steps.filter((s) => [20, 21].includes(s.valhallaType) && s.distanceMeters <= 400
    && s.roadName.includes("東名高速道路"));
  assert.deepStrictEqual(bogus.map((s) => s.instruction), [], "本線の途中の出口をアプリへ返している");
  // 東京IC の入口の次が海老名JCT（間に「出口」「左寄り」を挟まない）
  const jct = steps.findIndex((s) => s.exitNames.includes("海老名JCT"));
  assert.ok(jct > 0, "材料が悪い: 海老名JCT を通っていない");
  assert.strictEqual(steps[jct - 1].valhallaType, 18, "海老名JCT の手前が東京IC の入口でない");
  assert.ok(steps[jct - 1].distanceMeters > 32000, `入口の指示が ${steps[jct - 1].distanceMeters}m しかない`);
});

test("種類17（分岐を直進）の左右をアプリへ渡す（新座の国道254号→浦和所沢バイパス）", async (t) => {
  if (await skipIfDown(t)) return;
  // ⚠️ アプリは「左車線に入ります」と言う（利用者の判断 2026-09-25）。詰め直すときに入れ忘れると届かない
  const out = await buildRouteResponse(
    { from: [139.5560, 35.8060], to: [139.5205, 35.8205], displacement: "large" }, { baseUrl: BASE });
  assert.strictEqual(out.status, 200, out.body.error);
  const steps = out.body.route.steps;
  const forks = steps.filter((x) => x.valhallaType === 17);
  assert.strictEqual(forks.length, 1, "材料が悪い: 浦和所沢バイパスへの分岐を通っていない");
  assert.strictEqual(forks[0].forkSide, "left");
  // 分からない・種類17でないものは null（古いアプリと同じ言い方になる）
  assert.deepStrictEqual([...new Set(steps.filter((x) => x.valhallaType !== 17).map((x) => x.forkSide))], [null]);
});

test("曲がる手前の車線数と原付の二段階右折をアプリへ渡す（則武一丁目）", async (t) => {
  if (await skipIfDown(t)) return;
  // ⚠️ アプリは車線数から「左折は左端・右折は右端」を推定して言い、原付には二段階右折と言う（2026-09-25）。
  //    詰め直すときに入れ忘れると届かない。⚠️ 大阪駅前西は小回りの標識がある（JARTIC）ので使わない
  for (const d of ["moped50", "large"]) {
    const out = await buildRouteResponse(
      { from: [136.87935, 35.1710], to: [136.8830, 35.1745], displacement: d }, { baseUrl: BASE });
    assert.strictEqual(out.status, 200, out.body.error);
    const steps = out.body.route.steps;
    const west = steps.find((x) => x.intersectionName === "則武一丁目");
    assert.ok(west, `材料が悪い（${d}）: 則武一丁目を通っていない`);
    assert.strictEqual(west.approachLaneCount, 3, d);
    assert.strictEqual(west.twoStageRightTurn, d === "moped50", d);
    // 判定の材料（標識）はアプリへ渡さない
    assert.ok(!("mopedTurnSign" in west), "判定の材料まで渡している");
    // どの指示にも項目がある（null / false）。古いアプリは読まないだけ
    assert.ok(steps.every((x) => "approachLaneCount" in x && typeof x.twoStageRightTurn === "boolean"));
  }
});

// MARK: ETC車載器なし（スマートIC は ETC 専用）

// 実測（2026-09-26）: 本庄の南から谷川岳PAへ。ふつうに引くと上里SAスマートIC（下り）から関越道に乗る
const KAMISATO_FROM = [139.13044, 36.2469];
const TANIGAWA = [138.93941, 36.78062];

test("ETC車載器なし（etc: false）なら、スマートICを通らない経路をアプリへ返す", async (t) => {
  if (await skipIfDown(t)) return;
  const gatesLib = require("../../admin/lib/smartIcGates");
  const gates = gatesLib.load();
  const [ふつう, 車載器なし] = await Promise.all([
    buildRouteResponse({ from: KAMISATO_FROM, to: TANIGAWA, displacement: "large", guidance: false }, { baseUrl: BASE }),
    buildRouteResponse({ from: KAMISATO_FROM, to: TANIGAWA, displacement: "large", guidance: false, etc: false },
                       { baseUrl: BASE }),
  ]);
  assert.strictEqual(車載器なし.status, 200, 車載器なし.body.error);
  const used = (r) => gatesLib.icNames(gatesLib.gatesOnRoute(decode(r.body.route.polyline), gates));
  assert.ok(used(ふつう).some((n) => /上里/.test(n)), `材料が悪い: ふつうに引いても上里SAスマートICを通らない（${used(ふつう)}）`);
  assert.deepStrictEqual(used(車載器なし), [], "車載器なしなのにスマートICを通る");
  // ⚠️ 避けきれなかったスマートICは必ず返す（ここでは避けられたので空）
  assert.deepStrictEqual(車載器なし.body.route.etcOnlyIcs, []);
  // 古いアプリ・車載器あり（etc を渡さない）は今までどおり。項目も返さない
  assert.strictEqual(ふつう.body.route.etcOnlyIcs, undefined);
  // ⚠️ `etc: true` や崩れた値で避けない（外すのは false を明示されたときだけ）
  const 車載器あり = await buildRouteResponse(
    { from: KAMISATO_FROM, to: TANIGAWA, displacement: "large", guidance: false, etc: "false" }, { baseUrl: BASE });
  assert.ok(used(車載器あり).some((n) => /上里/.test(n)), "false 以外の値でスマートICを避けた");
});

// MARK: 道筋の違う候補（アプリの「別の道筋を探す」。利用者の判断 2026-09-28）

const AKAGI = [139.184589, 36.548285];   // 赤城大沼
const NOBIDOME = [139.573984, 35.796818]; // 新座・野火止

test("道筋違い: 両端が無ければ断り、立ち寄り先があれば探さずに空で返す", async () => {
  assert.strictEqual((await buildCorridorResponse({ from: TOKYO }, {})).status, 400, "両端が無いのに通した");
  let called = 0;
  const out = await buildCorridorResponse({ from: TOKYO, to: HAKONE, vias: [[139.4, 35.4]] },
    { routeFn: async () => { called++; return {}; }, locateFn: async () => null });
  assert.strictEqual(out.status, 200);
  assert.deepStrictEqual(out.body.routes, [], "立ち寄り先があるのに探した");
  assert.strictEqual(out.body.skipped, "stops");
  assert.strictEqual(called, 0, "立ち寄り先があるのに Valhalla を引いた");
});

test("道筋違い: 本命が引けなければ 502・本命は代替を頼まない", async () => {
  const seen = [];
  const out = await buildCorridorResponse({ from: TOKYO, to: HAKONE, alternates: 2 },
    { routeFn: async (f, t, o) => { seen.push(o); return { error: "No path" }; }, locateFn: async () => null });
  assert.strictEqual(out.status, 502);
  assert.strictEqual(out.body.error, "No path");
  assert.strictEqual(seen[0].alternates, 0, "本命に Valhalla の代替まで頼んだ（使わないのに遅くなる）");
});

test("道筋違い: /v1/route と同じ形・出典つきで返す（赤城大沼→新座・251cc以上）", async (t) => {
  if (await skipIfDown(t)) return;
  const body = { from: AKAGI, to: NOBIDOME, displacement: "large", avoidTolls: true, avoidHighways: true, arriveOnNearSide: true };
  const out = await buildCorridorResponse(body, { baseUrl: BASE });
  assert.strictEqual(out.status, 200, out.body.error);
  assert.ok(out.body.routes.length >= 1, "道筋違いが1本も無い");
  const plain = await buildRouteResponse({ ...body, guidance: false }, { baseUrl: BASE });
  assert.deepStrictEqual(Object.keys(out.body.routes[0]).sort(), Object.keys(plain.body.route).sort(),
    "/v1/route の経路と形が違う（アプリが読めない）");
  assert.ok(decode(out.body.routes[0].polyline).length > 100, "線が読めない");
  assert.ok(/OpenStreetMap contributors/.test((out.body.attribution || []).join("\n")), "出典が無い");
});

test("道筋違い: 窓口は認証つきで、アプリと同じ規制で引く", () => {
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const at = server.indexOf('app.post("/v1/route/corridors", requireAuth,');
  assert.ok(at > 0, "認証つきの窓口が無い");
  const body = server.slice(at, server.indexOf("\n});", at));
  assert.ok(body.includes("buildCorridorResponse(req.body || {}, {"), "道筋違いの組み立てを使っていない");
  assert.ok(body.includes("baseUrl: VALHALLA_URL, restrictionsFor: restrictionsForRoute,"), "アプリと同じ規制で引いていない");
});

// MARK: ナビ中の「渋滞を避ける」（利用者の要望 2026-11-22: 町田付近の渋滞・Google マップに替えたら早かった）

test("avoidPoints の点の上を通らない経路を返す（いま走っている道の先を塞ぐ）", async (t) => {
  if (await skipIfDown(t)) return;
  // 相模原→八王子。本命は国道16号を北上する
  const from = [139.4386, 35.5420], to = [139.3380, 35.6560];
  const base = await buildRouteResponse({ from, to, displacement: "large", avoidTolls: true, avoidHighways: true,
                                          guidance: false }, { baseUrl: BASE });
  assert.strictEqual(base.status, 200);
  const pts = decode(base.body.route.polyline);
  const m = (a, b) => Math.hypot((b[1] - a[1]) * 110540, (b[0] - a[0]) * 111320 * Math.cos(a[1] * Math.PI / 180));
  // 本命の 1.5km 先から 500m おきに7点
  const avoid = [];
  let run = 0, next = 1500;
  for (let i = 1; i < pts.length && avoid.length < 7; i++) {
    run += m(pts[i - 1], pts[i]);
    if (run >= next) { avoid.push(pts[i]); next += 500; }
  }
  const out = await buildRouteResponse({ from, to, displacement: "large", avoidTolls: true, avoidHighways: true,
                                         guidance: false, avoidPoints: avoid }, { baseUrl: BASE });
  assert.strictEqual(out.status, 200, JSON.stringify(out.body).slice(0, 200));
  const got = decode(out.body.route.polyline);
  const passes = avoid.filter((p) => got.some((q) => m(p, q) < 15));
  assert.strictEqual(passes.length, 0, `塞いだ点を ${passes.length} か所通っている`);
});

test("avoidPoints が崩れていても、上限を超えていても経路は引ける", async (t) => {
  if (await skipIfDown(t)) return;
  const from = [139.4386, 35.5420], to = [139.3380, 35.6560];
  const junk = [null, [1], ["a", "b"], ...Array.from({ length: 60 }, (_, i) => [139.0 + i * 0.001, 36.5])];
  const out = await buildRouteResponse({ from, to, displacement: "large", guidance: false, avoidPoints: junk },
                                       { baseUrl: BASE });
  assert.strictEqual(out.status, 200, JSON.stringify(out.body).slice(0, 200));
});

// MARK: 外した代替を補う（利用者の報告 2026-11-23「二つしかでてこない」）

const KAWAZU = [138.99, 34.78];

test("有料・高速を避けて外した代替のぶんを補い、3本にする（新座→河津）", async (t) => {
  // ⚠️ Valhalla の代替は2本まで。うち1本が箱根ターンパイク・箱根伊豆連絡線（高速 1.6km）を通って外され、2本だった
  if (await skipIfDown(t)) return;
  const out = await buildRouteResponse({ from: NIIZA, to: KAWAZU, displacement: "large", avoidTolls: true,
    avoidHighways: true, alternates: 2, arriveOnNearSide: true, guidance: false }, { baseUrl: BASE });
  assert.strictEqual(out.status, 200, out.body.error);
  assert.strictEqual(out.body.alternates.length, 2, `代替が ${out.body.alternates.length} 本`);
  const main = out.body.route;
  for (const alt of out.body.alternates) {
    assert.ok((alt.kindMeters.expressway || 0) <= (main.kindMeters.expressway || 0) + 300,
      `補った代替が高速を ${alt.kindMeters.expressway}m 通る`);
  }
  const lens = [main, ...out.body.alternates].map((r) => Math.round(r.totalDistanceMeters / 100));
  assert.strictEqual(new Set(lens).size, 3, `同じ経路が並んでいる: ${lens}`);
});

test("補う: 何も外していなければ引き直さない・外したら高速の真ん中を塞いで頼み直す", async () => {
  const { refillAlternates } = require("../lib/buildRoute");
  const line = (lat0, n = 20) => Array.from({ length: n }, (_, i) => [139 + i * 0.01, lat0]);
  const route = (lat0, expressway = 0, steps = []) => ({ points: line(lat0), steps,
    kindMeters: { expressway }, tollUnavoidableMeters: 0 });
  const main = route(35.0);
  const kept = [route(35.2)];
  const cond = { avoidTolls: true, avoidHighways: true, mixedLegs: false };
  let calls = [];
  const draw = async (_f, _t, opts) => { calls.push(opts.avoidPoints);
    return { ...route(35.0), alternates: [route(35.4), route(35.6)] }; };
  // 外していない
  assert.deepStrictEqual(await refillAlternates([0, 0], [1, 1], { alternates: 2, avoidTolls: true, avoidHighways: true }, main, [...kept, route(35.3)], [], cond, draw), []);
  assert.strictEqual(calls.length, 0, "外していないのに引き直した");
  // 外した（高速の道の真ん中＝点 5）
  const bad = route(35.8, 2000, [{ roadKind: "surface", beginIndex: 0, endIndex: 4 },
                                  { roadKind: "expressway", beginIndex: 4, endIndex: 6 }]);
  const got = await refillAlternates([0, 0], [1, 1], { alternates: 2, avoidTolls: true, avoidHighways: true }, main, kept, [bad], cond, draw);
  assert.strictEqual(calls.length, 1);
  assert.deepStrictEqual(calls[0], [bad.points[5]], "高速の真ん中を塞いでいない");
  assert.strictEqual(got.length, 1, "1本だけ補うはず（足りない分だけ）");
  assert.strictEqual(got[0].points[0][1], 35.4, "本命と重なる経路を補った");
  // 立ち寄り先があるとき・区間ごとに条件が違うときはしない
  calls = [];
  await refillAlternates([0, 0], [1, 1], { alternates: 2, avoidTolls: true, avoidHighways: true, vias: [[0.5, 0.5]] }, main, kept, [bad], cond, draw);
  await refillAlternates([0, 0], [1, 1], { alternates: 2, avoidTolls: true, avoidHighways: true }, main, kept, [bad], { ...cond, mixedLegs: true }, draw);
  assert.strictEqual(calls.length, 0, "立ち寄り先・区間ごとの条件で引き直した");
});

test("高速のうち有料の分を指示ごとに返す（東名は有料・箱根新道は無料）", async (t) => {
  if (await skipIfDown(t)) return;
  // ⚠️ 利用者の要望 2026-11-24「表示を有料と高速切り分け、同時に出るなど表示をできるようにしたい」。
  //    `kindOfSpan` は有料の高速も「高速」と呼ぶので、`tollMeters` だけでは東名と箱根新道（無料の自動車専用道）を見分けられない
  const 東名 = (await buildRouteResponse({ from: [139.5693, 35.7936], to: [139.0245, 35.2329], displacement: "large",
    guidance: false, avoidTolls: false, avoidHighways: false }, { baseUrl: BASE })).body.route;
  const e1 = 東名.steps.find((s) => /E1/.test(s.instruction) && s.expresswayMeters > 10000);
  assert.ok(e1, "材料が悪い: 東名を通っていない");
  assert.strictEqual(e1.tollExpresswayMeters, e1.expresswayMeters, "東名を有料の高速と数えていない");
  for (const s of 東名.steps) {
    assert.ok((s.tollExpresswayMeters || 0) <= (s.expresswayMeters || 0), "高速の内数になっていない: " + s.instruction);
  }
  const 箱根新道 = (await buildRouteResponse({ from: [139.1530, 35.2560], to: [139.0300, 35.1770], displacement: "large",
    guidance: false, avoidTolls: true, avoidHighways: false }, { baseUrl: BASE })).body.route;
  const shindo = 箱根新道.steps.find((s) => /箱根新道/.test(s.instruction) && s.expresswayMeters > 5000);
  assert.ok(shindo, "材料が悪い: 箱根新道を通っていない");
  assert.strictEqual(shindo.tollExpresswayMeters, 0, "無料の箱根新道を有料の高速と数えた");
});

test("「ほかの道を探す」の回ともう出ている道を受け取り、次に頼む回を返す", async () => {
  const { encode } = require("../../admin/lib/polyline");
  let got = null;
  const C = require("../../admin/lib/corridorAlternates");
  const orig = C.corridorAlternates;
  // ⚠️ 受け取り方だけを見る（中身は admin/test/corridorAlternates.test.js）
  const line = [[139.0, 35.0], [139.0, 35.5]];
  const routeFn = async (f, t, o) => ({ points: (o.vias || []).length ? [[139.0, 35.0], [139.2, 35.25], [139.0, 35.5]] : line,
    lengthMeters: 55000, durationSeconds: 3600, uTurns: 0, steps: [], costing: "motorcycle" });
  const out = await buildCorridorResponse({ from: [139.0, 35.0], to: [139.0, 35.5], round: 2, shown: [encode(line), 12, "x".repeat(200001)] },
    { routeFn, locateFn: async (p) => { got = got || p; return p; } });
  assert.strictEqual(out.status, 200, out.body.error);
  assert.strictEqual(out.body.round, 2, "頼んだ回から探していない");
  assert.strictEqual(out.body.nextRound, null, "最後の回なのに次があることにした");
  assert.ok(C.corridorAlternates === orig);
});

// MARK: ナビの引き直し（Uターンさせない・元の道に繋ぐ。利用者の要望 2026-12-28）

const uTurns = (route) => route.steps.filter((s) => /^uturn/.test(s.maneuver || "")).length;
const { startsBackward } = require("../../admin/lib/uTurnFree");
/** 宇都宮の市街地で曲がり損ねた所。前は交差点で折り返して戻らせていた */
const MISSED = {
  from: [139.91322, 36.5577], to: [139.91683, 36.57525], heading: 94, displacement: "large",
  rejoin: [{ to: [139.915, 36.56105], heading: 33, restSeconds: 3165 }, { to: [139.91608, 36.5663], heading: 3, restSeconds: 3117 },
           { to: [139.91683, 36.57525], heading: 14, restSeconds: 3037 }, { to: [139.93284, 36.58763], heading: 48, restSeconds: 2877 },
           { to: [139.94876, 36.61139], heading: 351, restSeconds: 2532 }],
};

test("引き直し: 候補のどれかまでUターンせずに引いて、どこに繋いだかを返す", async (t) => {
  if (await skipIfDown(t)) return;
  const out = await buildRouteResponse(MISSED, { baseUrl: BASE });
  assert.strictEqual(out.status, 200, out.body.error);
  const { rejoinIndex, route } = out.body;
  assert.ok(Number.isInteger(rejoinIndex) && rejoinIndex >= 0 && rejoinIndex < 5, `どこに繋いだかを返していない: ${rejoinIndex}`);
  assert.strictEqual(uTurns(route), 0, "交差点でUターンさせている");
  const end = decode(route.polyline).pop(), to = MISSED.rejoin[rejoinIndex].to;
  assert.ok(Math.hypot((end[0] - to[0]) * 91_000, (end[1] - to[1]) * 111_000) < 40, "選んだ所まで引いていない");
});

test("引き直し: 候補を送らない今のアプリでも、向きがあればUターンを避ける", async (t) => {
  if (await skipIfDown(t)) return;
  const { rejoin, ...released } = MISSED;
  const [out, still] = await Promise.all([
    buildRouteResponse(released, { baseUrl: BASE }),
    // 向きの無い依頼（ふつうのルート作り・止まっているとき）は変えない
    buildRouteResponse({ ...released, heading: undefined }, { baseUrl: BASE }),
  ]);
  assert.strictEqual(uTurns(out.body.route), 0, "今のアプリの引き直しで、交差点のUターンが残っている");
  assert.strictEqual(out.body.rejoinIndex, undefined, "頼まれていないのに番号を返した");
  assert.strictEqual(still.status, 200);
  assert.strictEqual(still.body.rejoinIndex, undefined);
});

test("引き直し: 上下線が別の線の国道で、真後ろへ出発させない", async (t) => {
  if (await skipIfDown(t)) return;
  // 東へ走っているが、GPS は反対（西行き）の線の上。向きを渡しても、前は西へ出発する道を返した
  const body = {
    from: [139.82501, 36.5625], to: [139.80306, 36.56174], heading: 95, displacement: "large",
    rejoin: [{ to: [139.82062, 36.56191], heading: 276, restSeconds: 662 }, { to: [139.81397, 36.56212], heading: 258, restSeconds: 614 },
             { to: [139.80306, 36.56174], heading: 301, restSeconds: 534 }, { to: [139.7849, 36.56506], heading: 172, restSeconds: 374 }],
  };
  const out = await buildRouteResponse(body, { baseUrl: BASE });
  assert.strictEqual(out.status, 200, out.body.error);
  assert.ok(!startsBackward({ points: decode(out.body.route.polyline) }, body.heading), "走っている向きの真後ろへ出発させている");
});

test("引き直し: 高速を走っているさいちゅうの知らせを、経路を引く所まで渡す", () => {
  const { routeOptionsFromBody } = require("../lib/buildRoute");
  const body = { from: [139, 35], to: [140, 35], heading: 90, displacement: "large" };
  assert.strictEqual(routeOptionsFromBody({ ...body, fromExpressway: true }).fromExpressway, true);
  // ⚠️ 送らない今のアプリは、いつもの引き方のまま
  for (const v of [undefined, "true", 1]) assert.strictEqual(routeOptionsFromBody({ ...body, fromExpressway: v }).fromExpressway, false);
});

// MARK: 信号で止まる時間（1か所12秒。利用者の判断 2026-12-28）

const { SIGNAL_SECONDS, signalTimeOf } = require("../../admin/lib/signalTime");
const { routeWithValhallaSegmented } = require("../../admin/lib/segmentedRoute");
const { routeOptionsFromBody } = require("../lib/buildRoute");
const total = (steps, key) => steps.reduce((a, s) => a + s[key], 0);

test("所要時間に信号の時間を足す。指示の合計と全体がずれない・道は変えない・ほかの案にも足す", async (t) => {
  if (await skipIfDown(t)) return;
  // 東京駅 → 川越。下道で、混みやすい区間も通る
  const body = { from: TOKYO, to: [139.4857, 35.9251], displacement: "large", avoidTolls: true, avoidHighways: true,
    alternates: 2, guidance: false, signalTime: true };
  const [out, raw, plain] = await Promise.all([buildRouteResponse(body, { baseUrl: BASE }),
    routeWithValhallaSegmented(body.from, body.to, routeOptionsFromBody(body, { baseUrl: BASE })),
    buildRouteResponse({ ...body, signalTime: undefined }, { baseUrl: BASE })]);
  assert.strictEqual(out.status, 200, out.body.error);
  const route = out.body.route;
  assert.deepStrictEqual(route.steps.map((s) => s.distanceMeters), raw.steps.map((s) => s.distanceMeters), "足したことで道が変わった");
  assert.ok(total(route.steps, "signalSeconds") > 40 * SIGNAL_SECONDS, "材料が悪い: 信号の多い道を通っていない");
  route.steps.forEach((s, i) => {
    assert.strictEqual(s.durationSeconds - s.signalSeconds, raw.steps[i].durationSeconds, `指示${i}: 引いても走る時間に戻らない`);
    assert.strictEqual(s.signalSeconds % SIGNAL_SECONDS, 0);
  });
  assert.strictEqual(route.totalDurationSeconds, total(route.steps, "durationSeconds"), "指示の合計と全体がずれた");
  assert.ok(out.body.alternates.length > 0, "材料が悪い: ほかの案が無い");
  for (const alt of out.body.alternates) {
    assert.ok(total(alt.steps, "signalSeconds") > 0, "ほかの案に足していない（見た目の早さが比べられない）");
    assert.strictEqual(alt.totalDurationSeconds, total(alt.steps, "durationSeconds"));
  }
  // 混みやすい区間: 朝夕の速さは信号で止まる時間も入っているので、足した分は引く
  const inJam = signalTimeOf(raw).jamSeconds;
  assert.ok(inJam.some((s) => s > 0), "材料が悪い: 混みやすい区間に信号が無い");
  assert.deepStrictEqual(route.jamSpans.map((sp) => sp.extraSeconds),
    raw.jamSpans.map((sp, i) => Math.max(0, (sp.peakSeconds || 0) - (sp.normalSeconds || 0) - inJam[i])), "朝夕の分に信号の時間が二重に入る");
  // ⚠️ 頼まない（2.7.2 までのアプリ）なら、これまでどおり。足すと街なかで渋滞の見張りが効かなくなる
  for (const r of [plain.body.route, ...plain.body.alternates]) assert.strictEqual(total(r.steps, "signalSeconds"), 0);
  assert.strictEqual(plain.body.route.totalDurationSeconds, raw.durationSeconds);
  assert.deepStrictEqual(plain.body.route.steps.map((s) => s.durationSeconds), raw.steps.map((s) => s.durationSeconds));
  assert.deepStrictEqual(plain.body.route.jamSpans.map((sp) => sp.extraSeconds),
    raw.jamSpans.map((sp) => Math.max(0, (sp.peakSeconds || 0) - (sp.normalSeconds || 0))));
});

test("「ほかの道を探す」と「お得に」の案にも足す", async () => {
  // 引き方は差し替える。神奈川の西を横切る70km の直線（どこかで本物の信号の15m以内を通る）
  const seen = [];
  const points = [[139.0, 35.0], [139.2, 35.25], [139.0, 35.5]], line = [[139.0, 35.0], [139.0, 35.5]];
  const routeFn = async (f, to, o) => (o.vias || []).length
    ? { points, lengthMeters: 55000, durationSeconds: 100, uTurns: 0, kindSpans: [], costing: "motorcycle",
      steps: [{ maneuver: "straight", beginIndex: 0, endIndex: 2, distanceMeters: 55000, durationSeconds: 100 }] }
    : { points: line, lengthMeters: 55000, durationSeconds: 100, uTurns: 0, steps: [], costing: "motorcycle" };
  for (const signalTime of [true, undefined]) {
    const out = await buildCorridorResponse({ from: line[0], to: line[1], signalTime }, { routeFn, locateFn: async (p) => p });
    seen.push(out.body.routes.map((r) => r.totalDurationSeconds));
  }
  assert.ok(seen[0].length > 0, "材料が悪い: ほかの道が見つかっていない");
  assert.ok(seen[0].every((s) => s > 100) && seen[1].every((s) => s === 100), JSON.stringify(seen));
  const code = fs.readFileSync(path.join(__dirname, "..", "lib", "buildRoute.js"), "utf8");
  assert.ok(code.includes("route: withSapaMoves(toAppRoute(p.route, body))"), "「お得に」の案に頼みか、SA の動かした先を渡していない");
});

test("高速の区間には足さない（下の一般道の信号を拾わない）", async (t) => {
  if (await skipIfDown(t)) return;
  const out = await buildRouteResponse({ from: TOKYO, to: HAKONE, displacement: "large", guidance: false, signalTime: true }, { baseUrl: BASE });
  assert.ok(total(out.body.route.steps, "signalSeconds") > 0, "材料が悪い: 下道の信号も数えていない");
  const long = out.body.route.steps.filter((s) => s.expresswayMeters > 5000 && s.expresswayMeters >= s.distanceMeters * 0.99);
  assert.ok(long.length > 0, "材料が悪い: 高速を通っていない");
  assert.strictEqual(total(long, "signalSeconds"), 0);
});

// MARK: - 無料の自動車専用道を通る案（`freeExpressway: true`）

const SHIZUOKA = [138.389, 34.9717];
const NAGOYA = [136.8816, 35.1709];
const FREE = { from: SHIZUOKA, to: NAGOYA, displacement: "large", avoidTolls: true, avoidHighways: true,
               guidance: false, signalTime: true, freeExpressway: true };
const NO_RESTRICTIONS = { baseUrl: BASE, restrictionsFor: () => ({ restrictions: [], prefectures: [] }) };

test("高速を避けるとき、無料の自動車専用道を通ると大きく早い案を1本返す", async (t) => {
  if (await skipIfDown(t)) return;
  // 利用者の報告（2026-12-29）「ルート生成で静岡方面が出ないのはなぜか？」。国道1号の藤枝・浜名・潮見バイパスは
  // 無料だが地図では高速なので、「高速を避ける」と 6時間41分 の山回りしか出なかった
  const out = await buildRouteResponse(FREE, NO_RESTRICTIONS);
  assert.strictEqual(out.status, 200, out.body.error);
  const { route, alternates, freeExpressway: free } = out.body;
  assert.ok(free, "案が無い");
  // ⚠️ 「高速を避ける」の意味は変えない。本命と別の道は高速を通らない
  for (const r of [route, ...alternates]) assert.ok(r.kindMeters.expressway < 300, "本命・別の道に高速が混ざった");
  assert.ok(free.expresswayMeters > 10_000, `自動車専用道が ${free.expresswayMeters}m`);
  assert.strictEqual(free.route.tollUnavoidableMeters, 0, "無料の案が有料を通っている");
  assert.strictEqual(free.route.kindMeters.toll, 0);
  // ⚠️ カードに出る時間どうしの差と同じであること（信号で止まる時間も両方に入っている）
  assert.strictEqual(free.savedSeconds, route.totalDurationSeconds - free.route.totalDurationSeconds);
  assert.ok(free.savedSeconds > 3600, `${free.savedSeconds}秒しか早くない`);
  assert.ok(free.roads.some((n) => /バイパス/.test(n)), `道の名前が ${free.roads}`);
  // アプリが行き先の並びを組み直す形（`NavTollSaverPlan`）
  assert.ok(free.plan.stops.length >= 1);
  assert.ok(free.plan.stops.every((s) => s.kind === "entry" && Number.isFinite(s.lat) && Number.isFinite(s.lon)));
  assert.strictEqual(free.plan.legConditions.length, free.plan.stops.length + 1);
  // ⚠️ **保存を開き直したとき・ナビの引き直しと同じ頼み方で、同じ道になること**（点が無いと山の国道へ戻る）
  const again = await buildRouteResponse({ ...FREE, freeExpressway: undefined, avoidHighways: false, excludeTolls: true,
    vias: free.plan.stops.map((s) => [s.lon, s.lat]), stopAt: [], throughStopAt: [] }, NO_RESTRICTIONS);
  assert.ok(Math.abs(again.body.route.totalDistanceMeters - free.route.totalDistanceMeters) < 1000,
            `引き直すと ${again.body.route.totalDistanceMeters}m（案は ${free.route.totalDistanceMeters}m）`);
  assert.strictEqual(again.body.freeExpressway, undefined, "頼んでいないのに返している");
});

test("125cc 以下・高速を避けていないときは、自動車専用道の案を返さない", async (t) => {
  if (await skipIfDown(t)) return;
  for (const x of [{ displacement: "small125" }, { displacement: "large", avoidHighways: false }]) {
    const asked = [];
    const out = await buildRouteResponse({ ...FREE, to: HAMAMATSU, ...x },
      { ...NO_RESTRICTIONS, routeFn: async (...a) => { asked.push(a); return { error: "引かない" }; } });
    assert.strictEqual(out.status, 200, out.body.error);
    assert.strictEqual(out.body.freeExpressway, null, JSON.stringify(x));
    assert.strictEqual(asked.length, 0, "出さないのに探している");
  }
});
const HAMAMATSU = [137.735, 34.7038];
