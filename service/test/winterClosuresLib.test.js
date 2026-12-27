"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const W = require("../../public/winter-closures-lib.js");

/**
 * Web の冬季閉鎖（winter-closures.html）。アプリの WinterClosureListTests と同じ例で、同じ答えになるか。
 * ⚠️ 利用者の要望（2026-10-25）:「webにも表示できるようにしたい」
 */

const winter = (name, from, to, extra = {}) => Object.assign({
  id: name + (from || ""), kind: "winterClosure", name, prefecture: "長野県",
  activePeriod: from ? { from, to } : null, activeMonths: null, checkedAt: "2026-10-24",
}, extra);
const day = (y, m, d) => new Date(y, m - 1, d, 12);

test("閉鎖中・まもなく・通れるの順に並べ日数を出す（アプリと同じ）", () => {
  const list = W.entries([
    winter("志賀草津道路", "12-20", "04-22"),
    winter("ビーナスライン", "11-16", "04-24"),
    winter("乗鞍岳線", "11-01", "06-30"),
    { id: "x", kind: "noMotorcycle", name: "二輪禁止の道" },
  ], day(2026, 11, 3));
  assert.deepStrictEqual(list.map((e) => e.name), ["乗鞍岳線", "ビーナスライン", "志賀草津道路"]);
  assert.deepStrictEqual(list.map((e) => e.status), ["closed", "soon", "open"]);
  assert.strictEqual(list[0].reopens, "7/1");
  assert.strictEqual(list[0].days, 240);
  assert.strictEqual(list[1].days, 13);
  assert.strictEqual(list[1].schedule, "11/16〜4/24");
  assert.strictEqual(list[2].days, 47);
});

/** 右の文言。⚠️ アプリの WinterClosureListTests と同じ例・同じ答え（アプリは日数の前で改行する） */
test("発表で確かめた日付だけ「開通予定」「あと◯日」と言い、ほかは「例年◯日ごろ」と言う（利用者の判断 2026-12-27）", () => {
  const text = (from, to, note, today) => W.statusText(W.entries([winter("道", from, to, { note })], today)[0]);
  const official = "2026〜27年は 11/11 13時〜4/21 10時（県の発表 2026/11/5）";
  assert.strictEqual(text("11-11", "04-20", official, day(2026, 12, 27)), "4/21 開通予定（あと115日）");
  assert.strictEqual(text("11-11", "04-20", official, day(2026, 10, 29)), "あと13日で閉鎖");
  assert.strictEqual(text("11-11", "04-20", official, day(2026, 11, 10)), "あと1日で閉鎖");
  // メモが無い・年が無い・前の冬の年・未発表・「頃」は、前の年の日付として出す
  assert.strictEqual(text("11-11", "04-20", "", day(2026, 12, 27)), "例年 4/21ごろ開通");
  assert.strictEqual(text("11-11", "04-20", undefined, day(2026, 10, 29)), "例年 11/11ごろ閉鎖");
  assert.strictEqual(text("11-11", "04-20", "11/11 13時〜4/21 10時", day(2026, 12, 27)), "例年 4/21ごろ開通");
  assert.strictEqual(text("11-11", "04-20", "2025〜26年は 11/11〜4/21", day(2026, 12, 27)), "例年 4/21ごろ開通");
  assert.strictEqual(text("11-11", "04-20", "2025〜26年は 11/11〜4/21。2026〜27年は未発表", day(2026, 12, 27)), "例年 4/21ごろ開通");
  assert.strictEqual(text("11-11", "04-20", "2026〜27年は 11/11〜4/21頃。解除は 4/21 頃", day(2026, 12, 27)), "例年 4/21ごろ開通");
  // 別の日付の一部に当てない（14/21・4/210）
  assert.strictEqual(text("11-11", "04-20", "2026〜27年は 11/11 から。14/21・4/210", day(2026, 12, 27)), "例年 4/21ごろ開通");
  // 閉鎖日だけ発表済み: 閉まる前は言い切り、閉まったあとの開通日は例年
  const closeOnly = "2026〜27年は 11/11 17時から";
  assert.strictEqual(text("11-11", "04-20", closeOnly, day(2026, 11, 1)), "あと10日で閉鎖");
  assert.strictEqual(text("11-11", "04-20", closeOnly, day(2026, 12, 27)), "例年 4/21ごろ開通");
  // 開通日だけ発表済み: 閉鎖日は言い切らない
  assert.strictEqual(text("11-11", "04-20", "2026〜27年は 4/21 10時まで", day(2026, 11, 1)), "例年 11/11ごろ閉鎖");
  // 次の冬になったら、前の冬の発表は使わない
  assert.strictEqual(text("11-11", "04-20", official, day(2027, 10, 29)), "例年 11/11ごろ閉鎖");
  // 当日
  assert.strictEqual(text("11-11", "04-20", official, day(2026, 11, 11)), "4/21 開通予定（あと161日）");
  // 年が明けてから閉まる道も、その前の年からの冬
  assert.strictEqual(text("01-10", "03-20", "2026〜27年は 1/10〜3/21", day(2026, 12, 31)), "あと10日で閉鎖");
  assert.strictEqual(text("01-10", "03-20", "2026〜27年は 1/10〜3/21", day(2027, 2, 1)), "3/21 開通予定（あと48日）");
  // 開通日が年でかなり違う道は、前の年に開いた日として出す
  const varies = "2026年は 6/12 に全線開通。開通日は年でかなり違う";
  assert.strictEqual(text("11-11", "06-11", varies, day(2026, 12, 27)), "2026年は 6/12 に開通");
  const both = varies + "。2026〜27年は 11/11〜6/12";
  assert.strictEqual(text("11-11", "06-11", both, day(2026, 12, 27)), "6/12 開通予定（あと167日）");
  assert.strictEqual(W.entries([winter("道", "11-11", "06-11", { note: both })], day(2026, 12, 27))[0].lastYear, null);
  // 月だけの登録は文言なし
  assert.strictEqual(W.statusText(W.entries([winter("月だけ", null, null, { activeMonths: [12, 1, 2] })], day(2026, 12, 27))[0]), "");
});

test("一覧と道のページで、発表済みかの判断は同じ部品を使う", () => {
  const page = fs.readFileSync(path.join(__dirname, "../../functions/winterPages.js"), "utf8");
  assert.match(page, /W\.certaintyOf\(note, close, reopen\)/);
  assert.doesNotMatch(page, /note\.includes\(season\)/, "ページの側に別の決まりがある（一覧と食い違う）");
});

test("閉鎖の最終日は閉鎖中・翌日の開通日は通れる", () => {
  const r = winter("ビーナスライン", "11-16", "04-24");
  const last = W.entries([r], day(2027, 4, 24))[0];
  assert.strictEqual(last.status, "closed");
  assert.strictEqual(last.reopens, "4/25");
  assert.strictEqual(last.days, 1);
  const reopen = W.entries([r], day(2027, 4, 25))[0];
  assert.strictEqual(reopen.status, "open");
  assert.strictEqual(reopen.days, 205);
});

test("同じ道の区間は1行・月だけの登録は日数を出さない", () => {
  const list = W.entries([
    winter("乗鞍岳線", "11-01", "06-30"), winter("乗鞍岳線", "11-01", "06-30"),
    winter("月だけの道", null, null, { activeMonths: [12, 1, 2, 3] }),
  ], day(2026, 12, 10));
  assert.strictEqual(list.filter((e) => e.name === "乗鞍岳線").length, 1);
  const monthsOnly = list.find((e) => e.name === "月だけの道");
  assert.strictEqual(monthsOnly.status, "closed");
  assert.strictEqual(monthsOnly.days, null);
  assert.strictEqual(monthsOnly.schedule, "12・1・2・3月");
});

test("全国で見るときは県が違えば同じ名前でも別の行", () => {
  const list = W.entries([
    winter("八幡平アスピーテライン", "11-04", "04-14", { prefecture: "秋田県" }),
    winter("八幡平アスピーテライン", "11-04", "04-14", { prefecture: "岩手県" }),
  ], day(2026, 10, 25));
  assert.strictEqual(list.length, 2);
});

test("期間の決まりは調整ツール（restrictionTime.js）と同じ", () => {
  const T = require("../../admin/lib/restrictionTime.js");
  for (const p of [{ from: "11/15", to: "4-24" }, { from: "07-01", to: "10-31" }, { from: "04-24", to: "04-10" }, { from: "02-30", to: "03-01" }]) {
    assert.deepStrictEqual(W.normalizePeriod(p), T.normalizePeriod(p), JSON.stringify(p));
    assert.deepStrictEqual(W.monthsOfPeriod(p), T.monthsOfPeriod(p), JSON.stringify(p));
    assert.strictEqual(W.describePeriod(p), T.describePeriod(p), JSON.stringify(p));
  }
});

test("県名とローマ字は調整ツールと同じ", () => {
  assert.deepStrictEqual(W.ROMAJI, require("../../admin/lib/prefectureRomaji.js").ROMAJI);
});

test("いる場所の県", () => {
  const src = fs.readFileSync(path.join(__dirname, "../../public/conquest/prefecture-data.js"), "utf8");
  const PREFECTURES = new Function(src + "; return PREFECTURES;")();
  assert.strictEqual(W.prefectureAt(36.65, 138.18, PREFECTURES), "長野県");
  assert.strictEqual(W.prefectureAt(43.06, 141.35, PREFECTURES), "北海道");
  assert.strictEqual(W.prefectureAt(10, 10, PREFECTURES), null);
});

test("道ごとのページ: 県境の道は1本・同じ県の区間も1本・遠くの同じ名前は別（/winter/<slug>）", () => {
  const list = [
    winter("八幡平", "11-04", "04-14", { id: "winter-iwate-a", prefecture: "岩手県" }),
    winter("八幡平", "11-04", "04-14", { id: "winter-akita-a", prefecture: "秋田県" }),
    winter("分かれた道", "11-05", "04-15", { id: "winter-nagano-2" }), winter("分かれた道", "11-05", "05-20", { id: "winter-nagano-1" }),
    winter("国道9号", "12-01", "03-31", { id: "winter-tottori-9", prefecture: "鳥取県" }),
    winter("国道9号", "12-20", "03-10", { id: "winter-kyoto-9", prefecture: "京都府" }),
    { id: "x", kind: "noMotorcycle", name: "二輪禁止の道" },
  ];
  assert.deepStrictEqual(W.roads(list).map((r) => [r.slug, r.slugs, r.prefectures]), [
    ["akita-a", ["akita-a", "iwate-a"], ["秋田県", "岩手県"]],
    ["kyoto-9", ["kyoto-9"], ["京都府"]],
    ["nagano-1", ["nagano-1", "nagano-2"], ["長野県"]],
    ["tottori-9", ["tottori-9"], ["鳥取県"]],
  ]);
  assert.deepStrictEqual(W.roads([]), []);
});

test("一覧の道の名前から道のページへ行ける（県で絞っても住所が変わらない）", () => {
  const html = fs.readFileSync(path.join(__dirname, "../../public/winter-closures.html"), "utf8");
  assert.match(html, /W\.roads\(state\.all\)\.forEach/, "絞ったあとの道でまとめている（県境の道の住所が変わる）");
  assert.match(html, /href="\/winter\/' \+ encodeURIComponent\(pageOf\[e\.id\]\) \+ '" data-track="winter_road"/);
  assert.match(html, /winter-closures-lib\.js\?v=([2-9]|\d{2,})"/, "部品を変えたのに読み込みの版を上げていない");
});
