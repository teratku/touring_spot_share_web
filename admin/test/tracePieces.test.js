"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { traceInPieces, tracePieces, encode6, decode6, routeWithValhalla, BASE } = require("../lib/valhallaRoute");

/**
 * 長い線の `/trace_attributes` を切って読む（`traceInPieces`）。
 *
 * ⚠️ 実機で報告（2026-12-06）: 新座→戸田峠の「別の道」206.3km だけ高速料金の目安が出なかった。
 *    新座の 254号→浦和所沢バイパスの分岐で `edge_walk` が失敗 → 線まるごとの `walk_or_snap` が
 *    Valhalla の上限（`trace.max_distance` 200km）で断られ、料金・色分け・混みやすい区間・車線が黙って消えていた。
 */

/** 北へまっすぐ伸びる線（1点 1km 弱） */
const 線 = (n) => Array.from({ length: n }, (_, i) => [139, 35 + i * 0.009]);

test("線を 100km ほどの切れに分け、切れ目の点は前後で共有する", () => {
  const pts = 線(251);   // 約 250km
  const pieces = tracePieces(pts);
  assert.ok(pieces.length >= 3, `切れが少ない: ${JSON.stringify(pieces)}`);
  assert.strictEqual(pieces[0][0], 0);
  assert.strictEqual(pieces[pieces.length - 1][1], pts.length - 1, "最後の点まで読んでいない");
  for (let k = 1; k < pieces.length; k++) {
    assert.strictEqual(pieces[k][0], pieces[k - 1][1], "切れ目の点を共有していない（間の辺が抜ける）");
  }
  // ⚠️ 1切れは地図合わせの上限 200km より十分短く
  for (const [a, b] of pieces) assert.ok(b - a <= 115, `長すぎる切れ ${a}→${b}`);
  // 短い線は1切れ
  assert.deepStrictEqual(tracePieces(線(30)), [[0, 29]]);
});

test("点の数でも切る（Valhalla の max_shape 16,000 より手前）", () => {
  // 1m 刻みの 20,000 点（20km）
  const pts = Array.from({ length: 20000 }, (_, i) => [139, 35 + i * 0.000009]);
  const pieces = tracePieces(pts);
  assert.ok(pieces.length >= 3);
  for (const [a, b] of pieces) assert.ok(b - a <= 8000);
});

test("ポリライン（小数6桁）は書いて読むと元に戻る", () => {
  const pts = [[139.5647, 35.798287], [138.83597, 34.972128], [-0.000001, 0.5]];
  assert.deepStrictEqual(decode6(encode6(pts)), pts);
});

/** 切れごとの返事を作る偽の Valhalla。`fail` に入れた切れの番号は edge_walk で失敗する */
function 偽の口(fail = new Set(), snapFail = new Set()) {
  const calls = [];
  const ask = async (shapeMatch, poly) => {
    const pts = decode6(poly);
    calls.push({ shapeMatch, poly });
    const piece = 切れの番号.get(poly);
    if (shapeMatch === "edge_walk" && fail.has(piece)) return { error_code: 443 };
    if (shapeMatch === "walk_or_snap" && snapFail.has(piece)) return { error_code: 154 };
    // 点ごとに1辺（最後の辺は次の交差点の節点を持つ）
    const edges = [];
    for (let i = 0; i + 1 < pts.length; i++) {
      edges.push({ way_id: 100 + piece, length: 0.9, toll: true, road_class: "motorway",
                   begin_shape_index: i, end_shape_index: i + 1,
                   end_node: { intersecting_edges: [{ begin_heading: 10, driveability: "forward", use: "ramp" }] } });
    }
    return { edges, shape: poly };
  };
  return { ask, calls };
}
const 切れの番号 = new Map();

test("切れごとに edge_walk → だめなら walk_or_snap。番号はつないだ線の番号にずらす", async () => {
  const pts = 線(251);
  const pieces = tracePieces(pts);
  切れの番号.clear();
  pieces.forEach(([a, b], k) => 切れの番号.set(encode6(pts.slice(a, b + 1)), k));
  const { ask, calls } = 偽の口(new Set([0]));
  const out = await traceInPieces(pts, ask);
  assert.ok(out, "読めなかった");
  assert.strictEqual(out.snapped, true, "地図合わせした切れがあるのに、番号を直さない扱いになっている");
  assert.strictEqual(out.points.length, pts.length, "切れ目の点を2回数えている");
  assert.strictEqual(out.edges.length, pts.length - 1, "辺が抜けた・重なった");
  out.edges.forEach((e, i) => {
    assert.strictEqual(e.begin_shape_index, i);
    assert.strictEqual(e.end_shape_index, i + 1);
  });
  // 1切れ目だけ地図合わせ
  assert.deepStrictEqual(calls.map((c) => [切れの番号.get(c.poly), c.shapeMatch]),
    [[0, "edge_walk"], [0, "walk_or_snap"], ...pieces.slice(1).map((_, k) => [k + 1, "edge_walk"])]);
  // ⚠️ 切れ目の辺は道の途中で割れている。終わりの節点で側道を数えない
  for (const [, b] of pieces.slice(0, -1)) {
    assert.strictEqual(out.edges[b - 1].end_node, undefined, `切れ目（${b}）の節点を残している`);
  }
  assert.ok(out.edges[out.edges.length - 1].end_node, "最後の辺の節点まで外している");
  assert.ok(out.edges[5].end_node, "切れ目でない節点を外している");
});

test("ぜんぶ edge_walk で読めたら、番号は経路の線の番号のまま（snapped にしない）", async () => {
  const pts = 線(251);
  切れの番号.clear();
  tracePieces(pts).forEach(([a, b], k) => 切れの番号.set(encode6(pts.slice(a, b + 1)), k));
  const out = await traceInPieces(pts, 偽の口().ask);
  assert.strictEqual(out.snapped, false);
});

test("1切れしかない（短い）線は edge_walk をやり直さず、地図合わせ1回（これまでと同じ）", async () => {
  const pts = 線(30);
  切れの番号.clear();
  切れの番号.set(encode6(pts), 0);
  const { ask, calls } = 偽の口(new Set([0]));
  const out = await traceInPieces(pts, ask);
  assert.ok(out);
  assert.deepStrictEqual(calls.map((c) => c.shapeMatch), ["walk_or_snap"]);
});

test("1切れでも読めなければ null（料金を少なく見せるより、出さない）", async () => {
  const pts = 線(251);
  切れの番号.clear();
  tracePieces(pts).forEach(([a, b], k) => 切れの番号.set(encode6(pts.slice(a, b + 1)), k));
  const out = await traceInPieces(pts, 偽の口(new Set([1]), new Set([1])).ask);
  assert.strictEqual(out, null);
});

test("アプリへ返す経路の材料は、edge_walk が失敗したら切って読む（経路を選ぶ判断はこれまでどおり）", () => {
  const src = fs.readFileSync(path.join(__dirname, "../lib/valhallaRoute.js"), "utf8");
  const i = src.indexOf("async function roadClassAndForks(");
  const body = src.slice(i, src.indexOf("\n}\n", i));
  assert.ok(/&& pieces\) \{[\s\S]*?traceInPieces\(decode6\(encodedShape\), ask\)/.test(body),
            "切って読んでいない（200km 超で断られる）");
  // アプリへ返す経路の材料（料金・色分け・混みやすい区間・車線・側道）を取る1回
  assert.ok(src.includes("roadClassAndForks(sh, costing, opts.baseUrl, { withForks: true, withJam: true, pieces: true })"),
            "アプリへ返す経路の材料で切って読んでいない");
  // ⚠️ 経路を選ぶ判断（大きな国道・細い道）は線まるごとのまま。広げると 125cc 以下の経路が変わる
  assert.strictEqual((src.match(/pieces: true/g) || []).length, 1, "経路を選ぶ判断まで切って読んでいる");
});

// MARK: 実際の Valhalla で

async function up() {
  try {
    const r = await fetch(`${BASE}/status`, { signal: AbortSignal.timeout(2000) });
    return r.ok;
  } catch (e) { return false; }
}

test("新座→戸田峠: 200km を超える別の道にも高速料金の目安と色分けが付く（実機で報告 2026-12-06）", async (t) => {
  if (!(await up())) return t.skip(`Valhalla が居ない（${BASE}）`);
  const r = await routeWithValhalla([139.564709, 35.798287], [138.83597, 34.97212833333333],
                                    { displacement: "large", alternates: 2, avoidFerries: true });
  assert.ok(!r.error, r.error);
  const all = [r, ...(r.alternates || [])];
  const long = all.filter((x) => x.lengthMeters > 200000);
  if (!long.length) return t.skip("材料が変わった: 200km を超える候補が無い");
  for (const x of long) {
    assert.ok((x.kindSpans || []).length > 0, `${Math.round(x.lengthMeters / 1000)}km の候補に色分けが無い`);
    assert.ok(x.tollFee && x.tollFee.trips.length > 0, `${Math.round(x.lengthMeters / 1000)}km の候補に料金の目安が無い`);
  }
});
