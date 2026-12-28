"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const R = require("../../public/route-maker-lib.js");

/**
 * Web のルート作成で「現在地から」作った道を、始まりを切ってからアプリへ渡す（public/route-maker-lib.js の withoutCurrentLocation）。
 * ⚠️ 利用者の判断（2026-12-26）:「線の始まりを切って保存するように直す」。出発地の欄を空にしても、線の始まりが現在地のまま
 *    残っていた。プライバシーポリシー1（9）は「現在地から」の出発地を保存しないと書いている
 */

const LAT = 1.002 / 111320;                   // 1m ぶんの緯度（⚠️ ちょうど 500m だと丸めで内側にも外側にもなるので、少し伸ばす）
const at = (m, east = 0) => ({ lat: 35 + m * LAT, lng: 139 + (east * LAT) / Math.cos((35 * Math.PI) / 180) });
const meters = (a, b) => Math.hypot((a.lat - b.lat) * 111320, (a.lng - b.lng) * 111320 * Math.cos((a.lat * Math.PI) / 180));
const step = (begin, end, extra) => ({ maneuver: "turn-right", instruction: "右折です。", roadName: null, spokenRoad: null, roadNames: [],
  intersectionName: null, towardNames: [], valhallaType: 10, distanceMeters: (end - begin) * 100, durationSeconds: (end - begin) * 10,
  atSignal: true, signalsBefore: [100], passForks: [], roadChanges: [], turnChoice: { count: 2, position: 1 }, approachLaneCount: 2, twoStageRightTurn: true,
  roadKind: "surface", tollMeters: 0, expresswayMeters: 0, tollExpresswayMeters: 0, beginIndex: begin, endIndex: end, isLegEnd: false, ...extra });

/** 北へ 100m おきに点を置いた 4km の道。0〜300m が自宅のそばの通り、300m〜3km が国道、3km の所が最初の立ち寄り先 */
function sample(extra = {}) {
  const points = Array.from({ length: 41 }, (_, i) => at(i * 100));
  return {
    totalDistanceMeters: 4000, totalDurationSeconds: 400, polyline: R.encodePolyline(points),
    steps: [
      step(0, 3, { maneuver: "straight", valhallaType: 1, instruction: "自宅前通りを北方向です。", roadName: "自宅前通り" }),
      step(3, 20, { roadName: "国道1号", spokenRoad: "国道1号線", roadNames: ["国道1号"], intersectionName: "自宅前交差点", towardNames: ["自宅方面"],
        prefecture: "埼玉県", laneCount: 2, passForks: [{ meters: 150, side: "left", kind: "branch" }, { meters: 900, side: "left", kind: "sideRoad" }],
        tollMeters: 1650, expresswayMeters: 40, tollExpresswayMeters: 40 }),
      step(20, 30, { roadName: "県道2号", intersectionName: "県庁前" }),
      step(30, 30, { maneuver: "", valhallaType: 4, isLegEnd: true, signalsBefore: [] }),
      step(30, 40, { roadName: "県道3号" }),
      step(40, 40, { maneuver: "", valhallaType: 4, isLegEnd: true, signalsBefore: [] }),
    ],
    kindSpans: [{ begin: 0, end: 4, kind: "surface", meters: 400 }, { begin: 4, end: 14, kind: "toll", meters: 1000 }, { begin: 14, end: 40, kind: "surface", meters: 2600 }],
    jamSpans: [{ begin: 0, end: 10, meters: 1000, extraSeconds: 100 }], narrowSpans: [{ begin: 1, end: 3, meters: 200, widthM: 4 }, { begin: 22, end: 24, meters: 200, widthM: 5 }],
    wastefulLoopSpans: [{ begin: 21, end: 25, meters: 400 }],
    readings: { "自宅前通り": "じたくまえどおり", "国道1号": "こくどういちごう", "県庁前": "けんちょうまえ" },
    tollFee: { trips: [{ system: "N", begin: 2, end: 30, cash: 500, etc: 400 }], unknown: [{ name: "橋", km: 1, begin: 25, end: 28 }], ratesAsOf: "2026-10-01" },
    restrictionHits: [{ id: "a", name: "自宅のそば", spans: [{ begin: 1, end: 3 }] }, { id: "b", name: "峠", spans: [{ begin: 3, end: 4 }, { begin: 22, end: 25 }] }, { id: "c", name: "場所が分からない", spans: [] }],
    movedVias: [], tollUnavoidableMeters: 1000, ferryMeters: 0, arrivedSide: "left", etcOnlyIcs: ["所沢SIC"],
    ...extra,
  };
}

/** 番号と長さのつじつま（アプリは番号で線を切り出す。ずれると別の場所を案内する） */
function checkWhole(out) {
  const n = R.decodePolyline(out.polyline).length;
  assert.strictEqual(out.steps[0].beginIndex, 0, "指示が線の始まりから始まっていない");
  out.steps.forEach((s, i) => {
    assert.ok(s.beginIndex >= 0 && s.endIndex < n && s.beginIndex <= s.endIndex, `指示${i}の番号が線の外（アプリがその指示を捨てる）`);
    if (i) assert.strictEqual(s.beginIndex, out.steps[i - 1].endIndex, `指示${i}が前の指示の続きになっていない`);
  });
  assert.strictEqual(out.steps[out.steps.length - 1].endIndex, n - 1, "線の終わりまで指示が届いていない");
  for (const key of ["kindSpans", "jamSpans", "narrowSpans", "wastefulLoopSpans"]) {
    out[key].forEach((sp) => assert.ok(sp.begin >= 0 && sp.end > sp.begin && sp.end < n, `${key} の番号が線の外`));
  }
  const sum = (k) => out.steps.reduce((a, s) => a + s[k], 0);
  assert.strictEqual(out.totalDistanceMeters, sum("distanceMeters"));
  assert.strictEqual(out.totalDurationSeconds, sum("durationSeconds"));
}

test("現在地から500m の線・指示・名前を残さず、残りの道の番号と長さが合う", () => {
  const route = sample(), before = JSON.stringify(route);
  const out = R.withoutCurrentLocation(route, at(0, 20));
  assert.strictEqual(JSON.stringify(route), before, "画面で使っている候補を書き換えた");
  const line = R.decodePolyline(out.polyline);
  assert.strictEqual(line.length, 36, "切る場所が違う（500m の点の 25m 先から残す）");
  assert.ok(Math.abs(meters(line[0], at(0)) - 526) < 3, `線の始まりが ${Math.round(meters(line[0], at(0)))}m（点の上でなく、まっすぐな所の途中で切る）`);
  line.forEach((p) => assert.ok(meters(p, at(0)) >= 499, "現在地から500m以内の線が残った"));
  checkWhole(out);
  const text = JSON.stringify(out);
  for (const word of ["自宅前通り", "自宅前交差点", "自宅方面", "自宅のそば"]) assert.ok(!text.includes(word), `現在地のそばの名前「${word}」が残った`);
  assert.deepStrictEqual(out.readings, { "国道1号": "こくどういちごう", "県庁前": "けんちょうまえ" });
  assert.strictEqual(R.CURRENT_LOCATION_CUT_METERS, 500);
});

test("途中から始まる指示は「この道を進む」だけにする（もう過ぎた曲がり角を案内しない）", () => {
  const out = R.withoutCurrentLocation(sample(), at(0)), head = out.steps[0];
  assert.strictEqual(head.maneuver, "straight", "過ぎた所の右折を案内する");
  assert.strictEqual(head.instruction, "国道1号を直進します。", "「通る道」の一覧は指示の文から道の名前を読む");
  assert.deepStrictEqual([head.roadName, head.spokenRoad, head.laneCount, head.prefecture], ["国道1号", "国道1号線", 2, "埼玉県"]);
  assert.deepStrictEqual([head.distanceMeters, head.durationSeconds], [1475, 148]);
  assert.deepStrictEqual(head.passForks, [{ meters: 675, side: "left", kind: "sideRoad" }], "通り過ぎる側道の位置がずれた・過ぎた側道が残った");
  assert.deepStrictEqual([head.tollMeters, head.expresswayMeters, head.tollExpresswayMeters], [1475, 40, 40], "有料の長さが指示より長い");
  for (const key of ["atSignal", "signalsBefore", "turnChoice", "approachLaneCount", "twoStageRightTurn", "intersectionName", "towardNames"]) {
    assert.ok(!head[key], `過ぎた曲がり角の ${key} が残った`);
  }
  assert.strictEqual(head.signalSeconds, 0, "信号の秒が無い道（前に作った道）で数でない値になる");
  const lit = sample();
  lit.steps[1].signalSeconds = 36;
  assert.strictEqual(R.withoutCurrentLocation(lit, at(0)).steps[0].signalSeconds, 31, "切った分の信号の秒が残った（所要時間の内数）");
  assert.deepStrictEqual(out.steps[1], { ...sample().steps[2], beginIndex: 15, endIndex: 25 }, "切っていない指示まで変えた");
});

test("直進のまま道の名前が変わる所は、切った分だけ近づける。もう過ぎた名前なら、いまの道の名前にする", () => {
  const change = (meters, n) => ({ meters, spokenRoad: `国道${n}号線`, roadName: `国道${n}号／${n}` });
  const headOf = (...roadChanges) => {
    const r = sample();
    r.steps[1] = { ...r.steps[1], roadChanges };
    return R.withoutCurrentLocation(r, at(0)).steps[0];
  };
  const later = headOf(change(100, 2), change(1000, 3));   // 切るのは 225m
  assert.deepStrictEqual([later.roadName, later.spokenRoad, later.roadNames], ["国道2号／2", "国道2号線", ["国道2号", "2"]]);
  assert.strictEqual(later.instruction, "国道2号／2を直進します。");
  assert.deepStrictEqual(later.roadChanges, [{ ...change(1000, 3), meters: 775 }]);
  assert.strictEqual(headOf(change(1000, 3)).roadName, "国道1号", "まだ先の名前にした");
});

test("区間（色・混みやすい・細い）は残った分だけ・料金の額はそのまま・規制は切った所のものだけ外す", () => {
  const out = R.withoutCurrentLocation(sample(), at(0));
  assert.deepStrictEqual(out.kindSpans, [{ begin: 0, end: 9, kind: "toll", meters: 875 }, { begin: 9, end: 35, kind: "surface", meters: 2600 }]);
  assert.deepStrictEqual(out.jamSpans, [{ begin: 0, end: 5, meters: 475, extraSeconds: 48 }]);
  assert.deepStrictEqual(out.narrowSpans, [{ begin: 17, end: 19, meters: 200, widthM: 5 }]);
  assert.deepStrictEqual(out.wastefulLoopSpans, [{ begin: 16, end: 20, meters: 400 }]);
  assert.deepStrictEqual(out.tollFee.trips, [{ system: "N", begin: 0, end: 25, cash: 500, etc: 400 }], "入口から出口までの料金が変わった");
  assert.deepStrictEqual(out.tollFee.unknown, [{ name: "橋", km: 1, begin: 20, end: 23 }]);
  assert.strictEqual(out.tollFee.ratesAsOf, "2026-10-01");
  assert.deepStrictEqual(out.restrictionHits.map((h) => [h.id, h.spans]), [["b", [{ begin: 17, end: 20 }]], ["c", []]], "避けられなかった規制を黙って消した");
  assert.deepStrictEqual([out.tollUnavoidableMeters, out.arrivedSide, out.etcOnlyIcs], [1000, "left", ["所沢SIC"]]);
  assert.strictEqual(R.withoutCurrentLocation(sample({ tollFee: null }), at(0)).tollFee, null);
});

test("曲がり角の上では切らない（横の通りから入ってきて、始まりに繋げない）", () => {
  const route = sample();
  route.steps.splice(1, 1, step(3, 5, { roadName: "市道" }), step(5, 20, { roadName: "国道1号", intersectionName: "国道入口" }));
  const out = R.withoutCurrentLocation(route, at(0));
  assert.deepStrictEqual([out.steps[0].maneuver, out.steps[0].roadName, out.steps[0].distanceMeters], ["straight", "国道1号", 1475], "角の上で切った・過ぎた角の右折が残った");
  assert.ok(!JSON.stringify(out).includes("国道入口"));
  checkWhole(out);
});

/** 点の位置だけ決めて、1つの指示と到着だけの道を作る */
function plain(points) {
  const n = points.length - 1, len = Math.round(points.slice(1).reduce((a, p, i) => a + meters(points[i], p), 0));
  return sample({ polyline: R.encodePolyline(points), totalDistanceMeters: len, totalDurationSeconds: n * 10, kindSpans: [], jamSpans: [], narrowSpans: [], wastefulLoopSpans: [],
    tollFee: null, restrictionHits: [], steps: [step(0, n, { distanceMeters: len }), step(n, n, { maneuver: "", isLegEnd: true })] });
}

test("切り口は、まっすぐ50m以上ある所の25m先。無ければ、いちばん長い所の途中", () => {
  // 500m を出たあと 20m おきの点が続き、580m から 100m まっすぐ
  const bends = [0, 520, 540, 560, 580, 680, 900, 2000].map((m) => at(m));
  assert.ok(Math.abs(meters(R.decodePolyline(R.withoutCurrentLocation(plain(bends), at(0)).polyline)[0], at(0)) - 606) < 3, "短い所で切った");
  // ずっと細かい点の山道（500m のあいだに 50m 以上の所が無い）。いちばん長い 40m の所の真ん中
  const hills = [0, 200, 400]; for (let m = 520; m < 800; m += 20) hills.push(m); hills.push(800, 840); for (let m = 860; m <= 1200; m += 20) hills.push(m); hills.push(2000);
  assert.ok(Math.abs(meters(R.decodePolyline(R.withoutCurrentLocation(plain(hills.map((m) => at(m))), at(0)).polyline)[0], at(0)) - 822) < 3, "いちばん長い所を選んでいない");
  // ⚠️ 点と点のあいだが現在地に近づく所では切らない（両端は 500m 離れていても、入ってすぐ 500m 以内になる）
  const inward = plain([at(0), at(0, 505), at(-505, 0), at(-3000, 0)]);
  const cut = R.decodePolyline(R.withoutCurrentLocation(inward, at(0)).polyline);
  assert.ok(meters(cut[0], at(0)) >= 499, "切り口が現在地から500m 以内");
  checkWhole(R.withoutCurrentLocation(inward, at(0)));
  // 立ち寄り先の先のほうがまっすぐでも、立ち寄り先の手前で切る
  const stopNear = plain([0, 520, 540, 900, 2000].map((m) => at(m)));
  stopNear.steps = [step(0, 2, { distanceMeters: 540 }), step(2, 2, { maneuver: "", isLegEnd: true }), step(2, 4, { distanceMeters: 1460 }), step(4, 4, { maneuver: "", isLegEnd: true })];
  const kept = R.withoutCurrentLocation(stopNear, at(0));
  assert.deepStrictEqual(kept && kept.steps.map((s) => s.isLegEnd), [false, true, false, true], "立ち寄り先の先で切ろうとして、線を渡さない");
});

test("離れたあとにまた現在地の近くを通るなら、そこまで切る（3km まで・立ち寄り先は越えない）", () => {
  const back = [0, 300, 600, 700, 600, 400, 300, 400, 600, 800, 3000];               // 700m まで行って 300m まで戻り、また離れる
  const line = R.decodePolyline(R.withoutCurrentLocation(plain(back.map((m) => at(m))), at(0)).polyline);
  assert.strictEqual(line.length, 3);
  line.forEach((p) => assert.ok(meters(p, at(0)) >= 499, "戻ってきた所の線が残った"));
  // 3km より先で戻る道（立ち寄らずに一周して戻る）は、そこまでは切らない
  const far = [0, 300, 600, 2500, 4000, 2500, 400, 600, 3000];
  assert.strictEqual(R.decodePolyline(R.withoutCurrentLocation(plain(far.map((m) => at(m))), at(0)).polyline).length, 7);
  // 行き先が現在地のそばでも、はじめに離れた所からの線は渡す
  const home = [0, 300, 600, 1000, 600, 400, 300];
  assert.ok(R.withoutCurrentLocation(plain(home.map((m) => at(m))), at(0)), "行き先が近いだけで線を渡さない");
});

test("線の始まりと現在地の両方から500m 離す（線は道に載った所から始まるので、現在地とはずれる）", () => {
  const out = R.withoutCurrentLocation(sample(), at(350));
  R.decodePolyline(out.polyline).forEach((p) => assert.ok(meters(p, at(350)) >= 499 && meters(p, at(0)) >= 499, "現在地から500m以内の線が残った"));
  assert.strictEqual(R.decodePolyline(out.polyline).length, 32);
  assert.strictEqual(R.decodePolyline(R.withoutCurrentLocation(sample(), null).polyline).length, 36, "現在地が分からないときに切らなかった");
  assert.strictEqual(R.decodePolyline(R.withoutCurrentLocation(sample(), at(-200)).polyline).length, 36, "現在地からの距離しか見ていない（線の始まり＝いちばん近い道が残る）");
});

test("最初の立ち寄り先が近すぎて切れないときは線を渡さない（立ち寄り先を黙って消さない）", () => {
  const near = sample();
  near.steps = [step(0, 4), step(4, 4, { maneuver: "", isLegEnd: true }), step(4, 40), step(40, 40, { maneuver: "", isLegEnd: true })];
  assert.strictEqual(R.withoutCurrentLocation(near, at(0)), null, "立ち寄り先の先まで切った");
  const last = sample({ polyline: R.encodePolyline([at(0), at(200), at(400)]), steps: [step(0, 2), step(2, 2, { maneuver: "", isLegEnd: true })] });
  assert.strictEqual(R.withoutCurrentLocation(last, at(0)), null, "目的地まで500m 離れないのに線を渡した");
  // ⚠️ 立ち寄り先の手前に少しでも残るなら渡す
  near.steps = [step(0, 6), step(6, 6, { maneuver: "", isLegEnd: true }), step(6, 40), step(40, 40, { maneuver: "", isLegEnd: true })];
  assert.deepStrictEqual(R.withoutCurrentLocation(near, at(0)).steps.map((s) => s.isLegEnd), [false, true, false, true]);
  for (const bad of [null, {}, { polyline: "x" }]) assert.strictEqual(R.withoutCurrentLocation(bad, at(0)), null);
});

test("サーバの応答の項目は、残すか捨てるかを全部決めてある（足した項目が黙って漏れない・消えない）", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "lib", "buildRoute.js"), "utf8");
  const body = src.slice(src.indexOf("function toAppRoute("), src.indexOf("function routeOptionsFromBody("));
  const stepKeys = [...body.slice(0, body.indexOf("  return {")).matchAll(/^ {4}(\w+)(?::|,)/gm)].map((m) => m[1]);
  const routeKeys = [...body.slice(body.indexOf("  return {")).matchAll(/^ {8}(\w+)(?::|,)/gm)].map((m) => m[1]);
  assert.ok(stepKeys.length > 25 && routeKeys.length > 20, "サーバの応答を読めていない");
  // アプリが読まないので渡さない項目
  const notForApp = ["uTurns", "kindMeters", "restrictionTries", "restrictionSkipped", "restrictionPrefectures"];
  const out = R.withoutCurrentLocation(sample(), at(0));
  assert.deepStrictEqual(routeKeys.filter((k) => !(k in out) && !notForApp.includes(k)), [], "この項目を withoutCurrentLocation に入れるか、捨てるかを決めること");
  assert.deepStrictEqual(Object.keys(out).filter((k) => !routeKeys.includes(k)), []);
  // 曲がり角の案内なので、途中から始まる指示では捨てる項目
  const turnOnly = ["intersectionName", "towardNames", "towardPlaces", "exitNames", "exitNumbers", "branchNames", "atSignal", "signalsBefore",
    "forkSide", "turnChoice", "approachLaneCount", "twoStageRightTurn"];
  assert.deepStrictEqual(stepKeys.filter((k) => !(k in out.steps[0]) && !turnOnly.includes(k)), [], "この項目を headStep に入れるか、捨てるかを決めること");
});

test("画面: 現在地から作った道だけ切って送る・線を送らなかった理由を分けて伝える", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "..", "public", "route-maker.html"), "utf8");
  const send = html.slice(html.indexOf("async function sendToApp()"));
  assert.ok(send.includes("var sent = r.fromCurrent ? RM.withoutCurrentLocation(c, r.origin) : c;"), "現在地から作った道の始まりを切っていない");
  assert.ok(send.includes("var routeText = sent ? RM.routeForApp(sent) : null;"), "切る前の線を送っている");
  assert.ok(send.includes("最初の行き先が現在地のすぐ近くなので、線は送っていません"), "線を送らなかった理由が違う");
  assert.match(html, /\/route-maker-lib\.js\?v=\d{2,}"/, "ブラウザに古い route-maker-lib.js が残る（1年キャッシュ）");
});
