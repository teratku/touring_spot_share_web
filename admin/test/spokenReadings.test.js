"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { plausible, readingAt, namesOfStep, readingsForRoute, MAX_PER_ROUTE } = require("../lib/spokenReadings");

/**
 * 経路の名前に OSM の読み仮名を添える（設計書 app repo docs/nav-spoken-reading-plan.md）。
 * 利用者の報告（2026-12-07）「ナビの音声案内で地名や道路名、交差点名などが言い間違いが発生する」→ 判断「A OSM の読み仮名を送る」。
 */

const table = {
  cellDegrees: 0.5,
  names: {
    "芝浦4丁目": "しばうらよんちょうめ",
    "海老名": "えびな",
    "川越": "かわごえ",
    "圏央道": "しゅとけんちゅうおうれんらくじどうしゃどう",   // 本物の OSM にあった（略称に正式名の読み）
    // 場所で読みが違う（神戸市＝こうべ・三重の神戸＝かんべ）
    "神戸": [["69,270", "こうべ"], ["69,272", "かんべ"]],
    "中町": [["71,279", "なかまち"]],
  },
};

test("読みが1つの名前はどこでも・場所で違う名前はそのセル（無ければ隣で1つに決まるとき）だけ", () => {
  assert.strictEqual(readingAt(table, "芝浦4丁目", 35.64, 139.75), "しばうらよんちょうめ");
  assert.strictEqual(readingAt(table, "神戸", 34.69, 135.19), "こうべ");      // 69,270
  assert.strictEqual(readingAt(table, "神戸", 34.85, 136.45), "かんべ");      // 69,272
  assert.strictEqual(readingAt(table, "神戸", 34.69, 134.9), "こうべ", "隣のセル（69,269 の隣は 69,270 だけ）で決まらない");
  assert.strictEqual(readingAt(table, "神戸", 34.69, 135.6), null, "隣に2つの読みがあるのに決めた（69,271 は 69,270 と 69,272 の間）");
  assert.strictEqual(readingAt(table, "中町", 33.0, 130.0), null, "遠いセルの読みを使った");
  assert.strictEqual(readingAt(table, "無い名前", 35, 139), null);
});

test("名前に見合わない長さの読みは使わない（圏央道に正式名の読みが付いていた）", () => {
  assert.strictEqual(readingAt(table, "圏央道", 35.6, 139.3), null, "アプリの「けんおうどう」より長い正式名の読みが勝つ");
  assert.ok(plausible("芝浦4丁目", "しばうらよんちょうめ"));
  assert.ok(plausible("海老名JCT", "えびなじゃんくしょん"));
  assert.ok(!plausible("圏央道", "しゅとけんちゅうおうれんらくじどうしゃどう"));
  assert.ok(!plausible("神戸", ""));
  assert.ok(!plausible("甲州街道(本宿交番前)", "こうしゅうかいどう"), "括弧の中を読まずに消す");
  assert.ok(!plausible("京都縦貫自動車道;綾部宮津道路", "きょうとじゅうかんじどうしゃどう"));
});

test("名前の数字を読んでいない読みは使わない（環状4号に「はらじゅくむつうらせん」が付いていた）", () => {
  // 本物の OSM にあった取り違え（2026-12-08・全国で39件）
  assert.ok(!plausible("環状4号", "はらじゅくむつうらせん"));
  assert.ok(!plausible("国道107号", "くちないばいぱす"));
  assert.ok(!plausible("国道247号", "こくどうひゃくごじゅうごう"), "別の番号の読み");
  assert.ok(!plausible("国道9号", "ふるいちばばし"));
  // 数字を読んでいるもの（促音・連濁・全角・数字のまま）は使う
  assert.ok(plausible("西新宿1丁目", "にししんじゅく1ちょうめ"));
  assert.ok(plausible("4条東鷹栖通", "しじょうひがしたかすどおり"));
  assert.ok(plausible("１６号道路", "じゅうろくごうどうろ"));
  assert.ok(plausible("10線道路", "じゅっせんどうろ"));
  assert.ok(plausible("国道300号", "こくどうさんびゃくごう"));
  assert.ok(plausible("国道800号", "こくどうはっぴゃくごう"));
  assert.ok(plausible("1線道路", "いっせんどうろ"));
  // 漢数字は見ない（地名の読みが決まっていない）
  assert.ok(plausible("九段下", "くだんした"));
  assert.ok(plausible("八王子", "はちおうじ"));
  // 場所で引くときも同じ
  assert.strictEqual(readingAt({ cellDegrees: 0.5, names: { "環状4号": "はらじゅくむつうらせん" } }, "環状4号", 35.5, 139.5), null);
});

test("指示の名前の欄を全部見る・IC と JCT は前の部分でも引く・漢字の無い名前と英語は見ない", () => {
  const names = namesOfStep({
    roadName: "国道20号", intersectionName: "芝浦4丁目", towardPlaces: ["川越", "Kawagoe"],
    exitNames: ["海老名JCT"], towardNames: ["R246"], branchNames: [" 圏央道 "],
    roadChanges: [{ meters: 500, spokenRoad: "富士川街道", roadName: "富士川街道／42", roadNames: ["富士川街道", "42"] }],
  });
  assert.deepStrictEqual(names, ["国道20号", "芝浦4丁目", "川越", "海老名JCT", "海老名", "圏央道",
    "富士川街道／42", "富士川街道", "富士川街道"]);
});

test("経路の名前のうち、読みの分かったものだけを返す（線の番号の点で場所を決める）", () => {
  const points = [[139.75, 35.64], [135.19, 34.69], [136.45, 34.85]];
  const steps = [
    { beginIndex: 0, intersectionName: "芝浦4丁目", exitNames: ["海老名JCT"] },
    { beginIndex: 1, towardPlaces: ["神戸", "Kobe"] },
    { beginIndex: 2, towardPlaces: ["神戸"] },   // 2つ目は最初に決めた読みのまま（同じ名前は1つ）
  ];
  assert.deepStrictEqual(readingsForRoute(steps, points, table),
    { "芝浦4丁目": "しばうらよんちょうめ", "海老名": "えびな", "神戸": "こうべ" });
  assert.deepStrictEqual(readingsForRoute(steps, points, null), {}, "材料が無いのに何か返した");
  assert.ok(MAX_PER_ROUTE >= 100);
});

test("アプリへの応答に readings を入れ、経路サーバの箱に材料を入れている", () => {
  const root = path.join(__dirname, "..", "..");
  const build = fs.readFileSync(path.join(root, "service", "lib", "buildRoute.js"), "utf8");
  assert.ok(build.includes("readings: readingsForRoute(route.steps, route.points),"), "応答に入れていない");
  const docker = fs.readFileSync(path.join(root, "service", "Dockerfile"), "utf8");
  assert.ok(docker.includes("COPY admin/data/spoken-readings.json /app/admin/data/spoken-readings.json"), "箱に入れていない");
});
