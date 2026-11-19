"use strict";
const test = require("node:test");
const assert = require("node:assert");
const M = require("../../public/michinoeki-map.js");

/**
 * Web の道の駅マップ。アプリの MichiNoEkiMapDataTests と同じ例。
 * ⚠️ 利用者の要望（2026-10-30）:「道の駅マップ」→「webも同じようにしたい」
 */
const eki = (id, admin, lat = "36.0", lng = "139.0") => ({ id, name: "駅" + (id || ""), lat, lng, admin, comment: null, images: [] });
const d1 = Date.parse("2023-11-14T22:13:20Z");
const d2 = d1 + 86400000;

test("訪問記録の ID で訪問済みになり、日付は古い順", () => {
  const items = M.items([eki("1", "北海道"), eki("2", "北海道")], [{ id: "2", name: "", visitDates: [d2, d1] }]);
  assert.deepStrictEqual(items.map(M.isVisited), [false, true]);
  assert.deepStrictEqual(items[1].visitDates, [d1, d2]);
});

test("座標が読めない・(0,0)・ID が無い・同じ ID の2行目は出さない", () => {
  const items = M.items([eki("1", "青森県", null), eki("2", "青森県", "0", "0"), eki(null, "青森県"), eki("3", "青森県", "abc"),
                         eki("4", "青森県"), eki("4", "青森県")], []);
  assert.deepStrictEqual(items.map((i) => i.id), ["4"]);
});

test("同じ ID の空の行が先にあっても、あとのちゃんとした行を出す（本番の 1147 佐賀関）", () => {
  const items = M.items([{ id: "1147", name: null, lat: null, lng: null, admin: null, images: [] },
                         { id: "1147", name: "道の駅佐賀関", lat: "33.2472111", lng: "131.8284304", admin: "大分県", images: [] }], []);
  assert.deepStrictEqual(items.map((i) => i.name), ["道の駅佐賀関"]);
});

test("日付が空の記録は訪問済みにしない", () => {
  assert.strictEqual(M.isVisited(M.items([eki("1", "岩手県")], [{ id: "1", name: "", visitDates: [] }])[0]), false);
});

test("都道府県は一覧の順・県名の無いものは数えない・全部行けば達成", () => {
  const items = M.items([eki("1", "北海道"), eki("2", "青森県"), eki("3", "北海道"), eki("4", null), eki("5", "青森県")],
                        [{ id: "2", visitDates: [d1] }, { id: "5", visitDates: [d1] }, { id: "3", visitDates: [d1] }]);
  const prefs = M.prefectures(items);
  assert.deepStrictEqual(prefs.map((p) => [p.name, p.visited, p.total, p.complete]),
                         [["北海道", 1, 2, false], ["青森県", 2, 2, true]]);
});

test("絞り込み", () => {
  const items = M.items([eki("1", "秋田県"), eki("2", "秋田県")], [{ id: "1", visitDates: [d1] }]);
  assert.deepStrictEqual(items.filter((i) => M.shows("visited", i)).map((i) => i.id), ["1"]);
  assert.deepStrictEqual(items.filter((i) => M.shows("unvisited", i)).map((i) => i.id), ["2"]);
  assert.strictEqual(items.filter((i) => M.shows("all", i)).length, 2);
});

test("バックアップの文字列（アプリの encodeBackup と同じ ISO8601）を読む・読めないものは null", () => {
  // アプリの MichiNoEkiWebSyncTests.testBackupRoundTripISO8601 と同じ日時
  const v = M.parseBackup('[{"id":"292","name":"道の駅季の里天栄","visitDates":["2023-11-14T22:13:20Z","bad"]}]');
  assert.deepStrictEqual(v, [{ id: "292", name: "道の駅季の里天栄", visitDates: [d1] }]);
  assert.strictEqual(M.parseBackup("not json"), null);
  assert.strictEqual(M.parseBackup(undefined), null);
});

test("新しい訪問から", () => {
  const items = M.items([eki("1", "秋田県"), eki("2", "秋田県")], [{ id: "1", visitDates: [d1, d2] }, { id: "2", visitDates: [d1 + 1000] }]);
  assert.deepStrictEqual(M.recent(items, 2).map((r) => [r.id, r.date]), [["1", d2], ["2", d1 + 1000]]);
});

// ---- 訪問した道の駅の一覧（アプリの MichiNoEkiVisitListTests と同じ例）・プランに追加 ----
// 利用者の要望（2026-11-19）:「webの道の駅もアプリと同じ内容に合わせたい」

/** 日本の暦の年（テストを動かす機械の時間帯によらない） */
const tokyoYear = (t) => new Date(t + 9 * 3600000).getUTCFullYear();
const jst = (y, m, d, h = 12, min = 0) => Date.UTC(y, m - 1, d, h - 9, min);
const it = (id, pref, dates) => ({ id, name: "駅" + id, prefecture: pref, lat: 35, lng: 139, visitDates: dates.slice().sort((a, b) => a - b) });
/** 一覧の順（北海道から）。B は 2025 と 2026、C は 2026 だけ、D は行っていない、E は県名なし */
const list = [it("A", "北海道", [jst(2024, 8, 1)]),
              it("B", "福島県", [jst(2025, 10, 10), jst(2026, 5, 3), jst(2026, 9, 21)]),
              it("D", "福島県", []),
              it("C", "埼玉県", [jst(2026, 11, 7)]),
              it("E", "", [jst(2026, 1, 2)])];

test("年は訪問がある年だけを新しい年から", () => {
  assert.deepStrictEqual(M.years(list, tokyoYear), [2026, 2025, 2024]);
  assert.deepStrictEqual(M.years([it("D", "福島県", [])], tokyoYear), []);
});

test("全期間は行った駅すべてを新しい訪問から・はじめては付けない", () => {
  const rows = M.visitRows(list, "all", tokyoYear);
  assert.deepStrictEqual(rows.map((r) => r.id), ["C", "B", "E", "A"]);
  assert.strictEqual(rows.find((r) => r.id === "B").dates.length, 3);
  assert.ok(!rows.some((r) => r.isFirstVisit));
  assert.deepStrictEqual(M.visitSummary(rows), { stations: 4, visits: 6, firstVisits: 0 });
});

test("年で見るとその年の訪問だけ・前の年に行った駅ははじめてにしない", () => {
  const rows = M.visitRows(list, 2026, tokyoYear);
  assert.deepStrictEqual(rows.map((r) => r.id), ["C", "B", "E"]);
  const b = rows.find((r) => r.id === "B");
  assert.deepStrictEqual(b.dates, [jst(2026, 9, 21), jst(2026, 5, 3)], "その年の分だけ・新しい順");
  assert.strictEqual(b.isFirstVisit, false, "2025年に行っている");
  assert.strictEqual(rows.find((r) => r.id === "C").isFirstVisit, true);
  assert.deepStrictEqual(M.visitSummary(rows), { stations: 3, visits: 4, firstVisits: 2 });
  const y2025 = M.visitRows(list, 2025, tokyoYear);
  assert.deepStrictEqual(y2025.map((r) => [r.id, r.isFirstVisit, r.dates.length]), [["B", true, 1]]);
  assert.deepStrictEqual(M.visitRows(list, 2023, tokyoYear), []);
});

test("年の境目は暦で分ける（日本の 1/1 0:30 は世界時では前の年）", () => {
  const late = it("X", "東京都", [jst(2025, 12, 31, 23, 30), jst(2026, 1, 1, 0, 30)]);
  assert.deepStrictEqual(M.visitRows([late], 2025, tokyoYear)[0].dates, [jst(2025, 12, 31, 23, 30)]);
  assert.deepStrictEqual(M.visitRows([late], 2026, tokyoYear)[0].dates, [jst(2026, 1, 1, 0, 30)]);
  assert.deepStrictEqual(M.years([late], tokyoYear), [2026, 2025]);
});

test("都道府県ごとは一覧の順で県名の無い駅は最後・新しい順は1つ", () => {
  const rows = M.visitRows(list, "all", tokyoYear);
  const sections = M.visitSections(rows, "prefecture", list);
  assert.deepStrictEqual(sections.map((s) => s.prefecture), ["北海道", "福島県", "埼玉県", ""]);
  assert.strictEqual(sections.reduce((n, s) => n + s.rows.length, 0), rows.length, "県名が無くても捨てない");
  const newest = M.visitSections(rows, "newest", list);
  assert.strictEqual(newest.length, 1);
  assert.strictEqual(newest[0].prefecture, null);
  assert.deepStrictEqual(newest[0].rows, rows);
  assert.deepStrictEqual(M.visitSections([], "prefecture", list), []);
});

test("プランに入れる名前は「道の駅」を付け、印（カスタムピン）で県名を住所にする", () => {
  assert.strictEqual(M.planName({ name: "道の駅佐賀関" }), "道の駅佐賀関");
  assert.strictEqual(M.planName({ name: " 季の里天栄 " }), "道の駅 季の里天栄");
  assert.deepStrictEqual(M.planSpot({ name: "道の駅佐賀関", prefecture: "大分県", lat: 33.2, lng: 131.8 }, 2),
                         { name: "道の駅佐賀関", lat: 33.2, lng: 131.8, isCustomPin: true, order: 2, address: "大分県" });
  const noPref = M.planSpot({ name: "x", prefecture: "", lat: 1, lng: 2 }, 0);
  assert.ok(!("address" in noPref) && !("spotId" in noPref) && !("id" in noPref));
});

test("プランに入っているかは 100m 以内の印・スポットで見て、道は見ない", () => {
  const st = { lat: 35, lng: 139 };
  assert.strictEqual(M.isInPlan(st, [{ lat: 35.0005, lng: 139 }]), true, "約56m");
  assert.strictEqual(M.isInPlan(st, [{ lat: 35.002, lng: 139 }]), false, "約222m");
  assert.strictEqual(M.isInPlan(st, [{ lat: 35, lng: 139, isRoad: true }]), false);
  assert.strictEqual(M.isInPlan(st, []), false);
});
