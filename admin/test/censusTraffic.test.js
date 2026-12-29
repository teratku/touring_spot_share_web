"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { JAM, NARROW, load, valuesOf, isJam, jamRunsOf, jamSummary, isNarrow, narrowRunsOf, narrowSummary } =
  require("../lib/censusTraffic");

/**
 * ルート候補の「混みやすい区間」（平日の朝夕・道路交通センサス）を数える判断（Valhalla 不要）。
 * 利用者の判断（2026-12-06）「段階Aの作り込みに進む」。設計書 1.3 段階A: 出すだけで避けない。
 */

/** 道ごとの数字（`load` の結果と同じ形） */
const ways = new Map([
  ["1", valuesOf([150, 120, 250])],   // 混雑度1.5・朝夕12km/h → 混む
  ["2", valuesOf([130, 180, 300])],   // 1.3・18km/h → 混む
  ["3", valuesOf([140, 260, 300])],   // 1.4 だが朝夕26km/h → 混まない
  ["4", valuesOf([90, 100, 200])],    // 0.9（10km/h でも混雑度が低い）→ 混まない
  ["5", valuesOf([200, -1, 300])],    // 朝夕の速さが無い → 混まない
]);

/** 辺（長さ m・Valhalla の速さ km/h・線の番号 i→i+1） */
const 辺 = (i, way_id, meters, speed = 40) => ({ way_id, length: meters / 1000, speed,
                                                   begin_shape_index: i, end_shape_index: i + 1 });

test("混みやすい道は、混雑度 1.25 以上かつ朝夕の旅行速度 20km/h 未満", () => {
  assert.ok(isJam(ways.get("1")));
  assert.ok(isJam(ways.get("2")));
  assert.ok(!isJam(ways.get("3")), "朝夕に 26km/h 出る道を混むとした");
  assert.ok(!isJam(ways.get("4")), "混雑度の低い道を混むとした");
  assert.ok(!isJam(ways.get("5")), "朝夕の速さが無い道を混むとした");
  assert.ok(!isJam(null));
  assert.strictEqual(JAM.minKonz, 1.25);
  assert.strictEqual(JAM.maxPeakKmh, 20);
});

test("数字の形は [混雑度×100, 朝夕×10, 昼間×10]（-1 は値なし）", () => {
  assert.deepStrictEqual(valuesOf([125, 199, 300]),
                         { konz: 1.25, peakKmh: 19.9, dayKmh: 30, narrow: false, narrowWidth: null });
  assert.deepStrictEqual(valuesOf([-1, -1, -1]),
                         { konz: null, peakKmh: null, dayKmh: null, narrow: false, narrowWidth: null });
});

test("混む辺の塊を数え、短い途切れ（150m 以下）はつなぐ・長い途切れでは分ける", () => {
  const edges = [
    辺(0, 9, 500),                  // 混まない道
    辺(1, 1, 400), 辺(2, 2, 300),   // 混む 700m
    辺(3, 9, 100),                  // 100m の途切れ（交差点など）→ つなぐ
    辺(4, 1, 500),                  // 混む 500m
    辺(5, 9, 400),                  // 400m の途切れ → 分ける
    辺(6, 2, 600),                  // 混む 600m
  ];
  const runs = jamRunsOf(edges, ways);
  assert.strictEqual(runs.length, 2);
  assert.deepStrictEqual([runs[0].begin, runs[0].end, runs[0].meters], [1, 5, 1300], "途切れをつないでいない");
  assert.deepStrictEqual([runs[1].begin, runs[1].end, runs[1].meters], [6, 7, 600]);
  assert.strictEqual(runs[0].konz, 1.5, "塊の混雑度は最大");
  // 朝夕の速さは混む辺の長さの重み付き平均（12km/h×900m・18km/h×300m）
  assert.strictEqual(runs[0].peakKmh, 13.5);
});

test("短い塊（300m 未満）は出さない（交差点ひとつぶんを混みやすい区間と言わない）", () => {
  assert.deepStrictEqual(jamRunsOf([辺(0, 9, 500), 辺(1, 1, 250), 辺(2, 9, 500)], ways), []);
  assert.strictEqual(jamRunsOf([辺(0, 1, 300)], ways).length, 1);
});

test("末尾の途切れは塊に入れない", () => {
  const runs = jamRunsOf([辺(0, 1, 500), 辺(1, 9, 100)], ways);
  assert.deepStrictEqual([runs[0].end, runs[0].meters], [1, 500]);
});

test("余計にかかる時間: 混む辺は朝夕の旅行速度で走る。Valhalla のほうが遅ければそちら", () => {
  // 1,200m を 40km/h（108秒）→ 朝夕 12km/h（360秒）
  const [a] = jamRunsOf([辺(0, 1, 1200, 40)], ways);
  assert.strictEqual(a.normalSeconds, 108);
  assert.strictEqual(a.peakSeconds, 360);
  // Valhalla が 10km/h（432秒）なら、朝夕の 12km/h より遅いのでそのまま（短く見積もらない）
  const [b] = jamRunsOf([辺(0, 1, 1200, 10)], ways);
  assert.strictEqual(b.peakSeconds, b.normalSeconds);
  assert.deepStrictEqual(jamSummary([a, b]), { meters: 2400, extraSeconds: 252 });
  // 途切れの辺は普段の速さのまま
  const [c] = jamRunsOf([辺(0, 1, 1200, 40), 辺(1, 9, 100, 36), 辺(2, 1, 600, 40)], ways);
  assert.strictEqual(c.peakSeconds - c.normalSeconds, (360 - 108) + (180 - 54));
});

test("道 ID の無い辺・数字の無い道は混まない", () => {
  assert.deepStrictEqual(jamRunsOf([{ length: 1, speed: 40, begin_shape_index: 0, end_shape_index: 1 }], ways), []);
  assert.deepStrictEqual(jamRunsOf([辺(0, 777, 1000)], ways), []);
  assert.deepStrictEqual(jamRunsOf(null, ways), []);
});

test("材料のファイルを読む。無ければ空（経路は止めない）", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "census-"));
  const file = path.join(dir, "census-ways.json");
  fs.writeFileSync(file, JSON.stringify({ ways: { 123: [150, 120, 250], 456: "壊れた値" } }));
  const got = load(file);
  assert.deepStrictEqual(got.get("123"), { konz: 1.5, peakKmh: 12, dayKmh: 25, narrow: false, narrowWidth: null });
  assert.ok(!got.has("456"));
  assert.strictEqual(load(path.join(dir, "無い.json")).size, 0);
});

test("経路づくりにつながっている（同じ1回の /trace_attributes で道 ID を取り、全体の番号に直して返す）", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "lib", "valhallaRoute.js"), "utf8");
  assert.ok(src.includes('...(withJam ? ["edge.way_id", "edge.speed"] : [])'), "道 ID を頼んでいない");
  assert.ok(src.includes("{ withForks: true, withJam: true }"), "アプリへ返す経路で数えていない");
  assert.ok(src.includes("jamSpans,\n    jamSummary: censusTraffic.jamSummary(jamSpans),"), "結果に入れていない");
  const seg = fs.readFileSync(path.join(__dirname, "..", "lib", "segmentedRoute.js"), "utf8");
  assert.ok(seg.includes("jamSpans.push(...(part.jamSpans || []).map((sp) => shift(sp, offset)));"),
            "区間ごとに引いた経路で番号をずらしていない");
  const app = fs.readFileSync(path.join(__dirname, "..", "..", "service", "lib", "buildRoute.js"), "utf8");
  assert.ok(app.includes("jamSpans: (route.jamSpans || []).map((sp, i) => ({"), "アプリへ返していない");
  // 材料を入れ忘れると黙って出さない（経路は止めない）ので、配信の箱に入れているかを見る
  const docker = fs.readFileSync(path.join(__dirname, "..", "..", "service", "Dockerfile"), "utf8");
  assert.ok(docker.includes("COPY admin/data/census-ways.json /app/admin/data/census-ways.json"),
            "配信の箱に材料を入れていない");
});

test("センサスの CSV: 頭の 0 が落ちた10桁の区間番号（北海道〜栃木）を11桁に戻して読む", (t) => {
  const { spawnSync } = require("child_process");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "census-csv-"));
  const csvPath = path.join(dir, "kasyo03.csv");
  fs.writeFileSync(csvPath, [
    "交通調査基本区間番号,道路種別,路線番号,起点側／交通調査基本区間番号,終点側／交通調査基本区間番号",
    "3300450010,3,45,4300450710,3300451710",   // 岩手（03）・国道45号・起点は宮城（04）
    "13403180150,4,318,,13110100010",          // 東京は元から11桁
  ].join("\n"));
  const script = path.join(__dirname, "..", "buildCensusTraffic.py");
  const py = [
    "import importlib.util, json, sys",
    "spec = importlib.util.spec_from_file_location('b', sys.argv[1])",
    "b = importlib.util.module_from_spec(spec); spec.loader.exec_module(b)",
    "print(json.dumps(b.read_census(sys.argv[2]), ensure_ascii=False))",
  ].join("\n");
  const out = spawnSync("python3", ["-I", "-B", "-c", py, script, csvPath], { encoding: "utf8" });
  if (out.error) return t.skip("python3 が無い");
  assert.strictEqual(out.status, 0, out.stderr);
  const rows = JSON.parse(out.stdout);
  assert.strictEqual(rows[0]["交通調査基本区間番号"], "03300450010");
  assert.strictEqual(rows[0]["起点側／交通調査基本区間番号"], "04300450710", "隣の県の番号が読めない（県境の目印が取れない）");
  assert.strictEqual(rows[0]["終点側／交通調査基本区間番号"], "03300451710", "交わる道の種別・路線番号を1桁ずれて読む");
  assert.strictEqual(rows[1]["交通調査基本区間番号"], "13403180150");
  assert.strictEqual(rows[1]["起点側／交通調査基本区間番号"], "", "空の番号を 0 で埋めた");
});

test("県の切り出しは境の関係を丸ごと入れる（海の上の境が切れると「県の中か」が偽になる）", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "buildCensusTraffic.py"), "utf8");
  assert.ok(src.includes('"-S", "types=boundary", "-S", "tags=admin_level=4,admin_level=7",'),
            "県・市区町村の境を丸ごと入れていない（岩手で主要地方道が全部外れた）");
});

// ---- 細い区間（設計書 app repo docs/census-narrow-winter-plan.md 4.1）----

test("細い区間の道は4つ目（車道幅員×10）がある道だけ。0 は幅が分からない細い道", () => {
  assert.deepStrictEqual(valuesOf([-1, -1, -1, 40]),
                         { konz: null, peakKmh: null, dayKmh: null, narrow: true, narrowWidth: 4 });
  assert.deepStrictEqual(valuesOf([120, 300, 350, 0]),
                         { konz: 1.2, peakKmh: 30, dayKmh: 35, narrow: true, narrowWidth: null });
  assert.ok(isNarrow(valuesOf([-1, -1, -1, 35])));
  assert.ok(!isNarrow(valuesOf([150, 120, 250])), "3つの道を細いとした");
  assert.ok(!isNarrow(valuesOf([150, 120, 250, -1])), "-1 を細いとした");
  assert.ok(!isNarrow(null));
});

test("細い辺の塊を数え、150m 以下の途切れはつなぎ、300m 未満の塊は出さない。幅は塊の中の最小", () => {
  const narrowWays = new Map([
    ["n4", valuesOf([-1, -1, -1, 40])],
    ["n3", valuesOf([-1, -1, -1, 30])],
    ["n0", valuesOf([-1, -1, -1, 0])],
    ["w", valuesOf([100, 300, 400])],
  ]);
  const edges = [
    辺(0, "w", 500),
    辺(1, "n4", 400), 辺(2, "n3", 200),   // 細い 600m
    辺(3, "w", 120),                        // 120m の途切れ → つなぐ
    辺(4, "n4", 300),                       // 細い 300m
    辺(5, "w", 400),                        // 400m の途切れ → 分ける
    辺(6, "n0", 250),                       // 細い 250m（300m 未満 → 出さない）
    辺(7, "w", 1000),
    辺(8, "n0", 350),                       // 細い 350m（幅が分からない）
  ];
  const runs = narrowRunsOf(edges, narrowWays);
  assert.deepStrictEqual(runs, [
    { begin: 1, end: 5, meters: 1020, widthM: 3 },
    { begin: 8, end: 9, meters: 350, widthM: null },
  ]);
  assert.deepStrictEqual(narrowSummary(runs), { meters: 1370 });
  assert.deepStrictEqual(narrowSummary([]), { meters: 0 });
  assert.strictEqual(NARROW.minRunMeters, 300);
});

test("途切れの後に細い道が続かなければ、途切れは塊に入れない", () => {
  const narrowWays = new Map([["n", valuesOf([-1, -1, -1, 40])]]);
  const runs = narrowRunsOf([辺(0, "n", 500), 辺(1, "w", 100), 辺(2, "w", 100)], narrowWays);
  assert.deepStrictEqual(runs, [{ begin: 0, end: 1, meters: 500, widthM: 4 }]);
});

test("細い区間を経路の結果・区間のつなぎ・アプリへの応答に通している", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "lib", "valhallaRoute.js"), "utf8");
  assert.ok(src.includes("for (const n of r.censusNarrow || []) legNarrows.push({ legShape: sh, ...n });"), "区間ごとに控えていない");
  assert.ok(src.includes("const narrowSpans = toRouteSpans(legNarrows);"), "全体の番号に直していない");
  assert.ok(src.includes("narrowSpans,\n    narrowSummary: censusTraffic.narrowSummary(narrowSpans),"), "結果に入れていない");
  const seg = fs.readFileSync(path.join(__dirname, "..", "lib", "segmentedRoute.js"), "utf8");
  assert.ok(seg.includes("narrowSpans.push(...(part.narrowSpans || []).map((sp) => shift(sp, offset)));"), "区間をつなぐときに番号をずらしていない");
  const api = fs.readFileSync(path.join(__dirname, "..", "..", "service", "lib", "buildRoute.js"), "utf8");
  assert.ok(api.includes("narrowSpans: (route.narrowSpans || []).map((sp) => ({"), "アプリへ返していない");
});
