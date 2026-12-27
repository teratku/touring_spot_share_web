"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const P = require("../winterPages.js");
const W = require("../shared/winter-closures-lib.js");

/**
 * 冬季閉鎖の道ごとのページ（/winter/<slug>・利用者の判断 2026-12-27）。
 * いちばん大事な約束: 発表で確かめた日付と、前の冬の日付のままの道を、同じ顔で出さない
 */

// 群馬県庁〜渋峠あたりの線（中身は何でもよい）
const LINE = "ytw}Ew`tiY??o}@o}@o}@o}@";
const closure = (id, name, from, to, note, extra = {}) => Object.assign({
  id: "winter-" + id, kind: "winterClosure", name, prefecture: "群馬県", polyline: LINE, note,
  activePeriod: from ? { from, to } : null, activeMonths: null, checkedAt: "2026-10-25",
}, extra);
const FIXED = closure("gunma-shiga", "志賀草津道路", "11-11", "04-20", "天狗山ゲート〜渋峠 17.9km。2026〜27年は 11/11 13時〜4/21 10時（群馬県 https://www.pref.gunma.jp/06/h2810053.html）。火山の規制が別にある");
const USUAL = closure("akita-aspite", "八幡平アスピーテライン", "11-04", "04-14", "2025〜26年は 11/4 17時〜4/15 10時（案内）。2026〜27年は未発表（2026-10-25）", { prefecture: "秋田県" });
const HALF = closure("fukushima-gold", "磐梯山ゴールドライン", "11-13", "04-20", "2026〜27年は 11/13 17時から・解除は4月下旬頃（福島県 https://example.jp/a.html）。終わりは2026年の開通 4/21 から", { prefecture: "福島県" });
const VARIES = closure("gifu-white", "白山白川郷ホワイトロード", "11-11", "06-11", "2026年は 11/10 まで通行の予定（6/12 に全線開通）。開通日は年でかなり違う（2025年は石川側 6/27）", { prefecture: "岐阜県" });
const JANUARY = closure("gunma-numata", "沼田赤城線", "01-04", "03-18", "2026〜27年は 1/4 14時〜3/19 10時（群馬県）");
const day = (y, m, d) => new Date(y, m - 1, d);
const at = (iso) => new Date(iso);

test("発表で確かめた日付は年と時刻まで言い、残りの日数を出す", () => {
  const s = P.seasonOf(FIXED, day(2026, 12, 27));
  assert.deepStrictEqual([s.status, s.season, s.closeFixed, s.openFixed, s.days], ["closed", "2026〜27年", true, true, 115]);
  assert.strictEqual(P.headline(s).main, "開通の予定は 2027年4月21日（水）10時");
  assert.strictEqual(P.titleOf({ name: "志賀草津道路" }, s), "志賀草津道路の冬季閉鎖はいつまで？ 4月21日に開通予定（2026〜27年）");
});

test("今冬の発表が無い道は「例年◯日ごろ」と言い、年も残りの日数も出さない", () => {
  const s = P.seasonOf(USUAL, day(2026, 12, 27)), h = P.headline(s);
  assert.deepStrictEqual([s.closeFixed, s.openFixed], [false, false]);
  assert.strictEqual(h.main, "開通は例年 4月15日ごろ");
  assert.match(h.sub, /確かめられていません/);
  assert.doesNotMatch(h.main + h.sub, /2027年|あと\d+日/, "確かでない日付を確かな顔で出している");
  assert.strictEqual(P.titleOf({ name: "道" }, s), "道の冬季閉鎖はいつまで？ 開通は例年4月15日ごろ");
});

test("閉鎖日だけ発表された道は、開通日を例年として出す（メモに同じ日付が前の年の話で出てくる）", () => {
  const s = P.seasonOf(HALF, day(2026, 12, 27));
  assert.deepStrictEqual([s.closeFixed, s.openFixed, s.closeHour], [true, false, "17時"]);
  assert.strictEqual(P.headline(s).main, "開通は例年 4月21日ごろ");
});

test("メモに書いていない日付・似ているだけの日付は、発表で確かめた日付にしない", () => {
  const f = (from, to, note) => { const s = P.seasonOf(closure("x", "道", from, to, note), day(2026, 12, 27)); return [s.closeFixed, s.openFixed, s.closeHour, s.openHour]; };
  assert.deepStrictEqual(f("11-11", "04-20", "2026〜27年は 4/21 10時に開通"), [false, true, "", "10時"], "書いていない閉鎖日を発表済みにしている");
  assert.deepStrictEqual(f("12-01", "04-01", "2026〜27年は 12/15 9時〜4/21 10時"), [false, false, "", ""], "4/21 を 4/2 と読んでいる");
  assert.deepStrictEqual(f("01-04", "03-18", "2026〜27年は 11/4 17時〜3/19 10時"), [false, true, "", "10時"], "11/4 を 1/4 と読んでいる");
});

test("開通日が年でかなり違う道は「例年」と言わず、前の年に開いた日を出す", () => {
  const s = P.seasonOf(VARIES, day(2026, 12, 27));
  assert.strictEqual(P.headline(s).main, "2026年の開通は 6月12日");
  assert.match(P.headline(s).sub, /年でかなり違います/);
  assert.strictEqual(P.titleOf({ name: "道" }, s), "道の冬季閉鎖はいつまで？ 2026年は6月12日に開通");
  // 次の年の夏: 去年の日付を今年のことのように「過ぎました」と言わない
  const summer = P.headline(P.seasonOf(VARIES, day(2027, 7, 1)));
  assert.strictEqual(summer.main, "2026年の開通は 6月12日");
  assert.match(summer.sub, /2027年に開通した日は確かめられていません/);
  assert.doesNotMatch(summer.sub, /その日を過ぎました/);
  // 今年の日付が発表されたら、そちらを答えにする
  const told = P.seasonOf(Object.assign({}, VARIES, { note: VARIES.note + "。2026〜27年は 11/11〜6/12 10時" }), day(2026, 12, 27));
  assert.strictEqual(P.headline(told).main, "開通の予定は 2027年6月12日（土）10時");
});

test("冬が変わったら、去年の発表を今年の発表として出さない", () => {
  const next = P.seasonOf(FIXED, day(2027, 10, 1));
  assert.deepStrictEqual([next.status, next.season, next.closeFixed, next.openFixed], ["open", "2027〜28年", false, false]);
  assert.strictEqual(P.headline(next).main, "例年 11月11日ごろから閉鎖");
  const winter = P.seasonOf(FIXED, day(2028, 1, 10));
  assert.strictEqual(P.headline(winter).main, "開通は例年 4月21日ごろ");
});

test("1月に閉まる道も前の年からの冬として数える", () => {
  const before = P.seasonOf(JANUARY, day(2026, 12, 27));
  assert.deepStrictEqual([before.status, before.season, before.closeFixed, before.days], ["soon", "2026〜27年", true, 8]);
  assert.strictEqual(P.headline(before).main, "2027年1月4日（月）14時から閉鎖の予定");
  const during = P.seasonOf(JANUARY, day(2027, 2, 1));
  assert.deepStrictEqual([during.status, during.season, during.openFixed, during.days], ["closed", "2026〜27年", true, 46]);
});

test("閉鎖の最後の日・開通の日・その後60日・次の冬の境目", () => {
  const st = (y, m, d) => P.seasonOf(FIXED, day(y, m, d)).status;
  assert.strictEqual(P.seasonOf(FIXED, day(2027, 4, 20)).days, 1);
  assert.deepStrictEqual([st(2027, 4, 20), st(2027, 4, 21), st(2027, 6, 20), st(2027, 6, 21)], ["closed", "opened", "opened", "open"]);
  assert.deepStrictEqual([st(2027, 10, 11), st(2027, 10, 12), st(2027, 11, 10), st(2027, 11, 11)], ["open", "soon", "soon", "closed"]);
  const opened = P.seasonOf(FIXED, day(2027, 5, 1));
  assert.strictEqual(P.headline(opened).main, "開通の予定日は 2027年4月21日（水）10時");
  assert.match(P.headline(opened).sub, /道路管理者の発表で確かめて/, "開いたと言い切っている");
  assert.strictEqual(P.titleOf({ name: "道" }, opened), "道の冬季閉鎖と開通日 2027年は4月21日の予定");
});

test("日付は日本時間で数える（関数は世界時で動く）", () => {
  assert.deepStrictEqual(P.japanToday(at("2027-04-20T15:00:00Z")), day(2027, 4, 21), "日本の 0:00 で日が変わっていない");
  assert.deepStrictEqual(P.japanToday(at("2027-04-20T14:59:59Z")), day(2027, 4, 20));
  const html = P.respond("gunma-shiga", [FIXED], [], at("2027-04-20T16:00:00Z")).html;
  assert.match(html, /開通のころ/);
});

test("県境の道は1ページにまとめ、反対側の住所から移す。無い道は 404・住所が空なら一覧へ", () => {
  const list = [USUAL, Object.assign({}, USUAL, { id: "winter-iwate-aspite", prefecture: "岩手県" }), FIXED];
  assert.deepStrictEqual(W.roads(list).map((x) => [x.slug, x.prefectures.join("・")]), [["akita-aspite", "秋田県・岩手県"], ["gunma-shiga", "群馬県"]]);
  assert.deepStrictEqual(P.respond("iwate-aspite", list, []), { status: 301, location: "/winter/akita-aspite" });
  const page = P.respond("akita-aspite", list, [], at("2026-12-27T03:00:00Z"));
  assert.strictEqual(page.status, 200);
  assert.match(page.html, /秋田県・岩手県/);
  assert.strictEqual(page.html.split("2025〜26年は 11/4 17時").length - 1, 1, "同じメモを2回出している");
  const none = P.respond("nope", list, []);
  assert.strictEqual(none.status, 404);
  assert.match(none.html, /<meta name="robots" content="noindex"/);
  assert.deepStrictEqual(P.respond("", list, []), { status: 302, location: "/winter-closures.html" });
});

test("検索に要る印がそろい、一覧とほかの道へつながる", () => {
  const html = P.respond("gunma-shiga", [FIXED, JANUARY, USUAL], [], at("2026-12-27T03:00:00Z")).html;
  assert.match(html, /<title>志賀草津道路の冬季閉鎖はいつまで？ 4月21日に開通予定（2026〜27年） \| ツーリングスポットシェア<\/title>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/touringspotshare\.com\/winter\/gunma-shiga"/);
  assert.match(html, /<meta name="description" content="志賀草津道路（群馬県）の冬季閉鎖。開通の予定は 2027年4月21日（水）10時。/);
  assert.match(html, /<h1 class="ts-header__title">志賀草津道路の冬季閉鎖<\/h1>/);
  assert.match(html, /href="\/winter-closures\.html"/);
  assert.match(html, /href="\/winter\/gunma-numata" data-track="winter_road"/, "同じ県のほかの道へつながっていない");
  assert.doesNotMatch(html, /\/winter\/akita-aspite/, "別の県の道を同じ県として出している");
  const ld = JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/)[1]);
  assert.strictEqual(ld.itemListElement[2].item, "https://touringspotshare.com/winter/gunma-shiga");
  assert.match(html, /data-app-cta="/);
  assert.match(html, /<span class="wr-date">開通の予定は<\/span> <span class="wr-date">2027年4月21日（水）10時<\/span>/, "見出しがことばの途中で折れる");
  assert.doesNotMatch(html, /undefined|null|NaN|Invalid/);
});

test("メモの住所だけを押せるようにし、危ない文字はそのまま出さない", () => {
  assert.strictEqual(P.linkify("（群馬県 https://www.pref.gunma.jp/06/h2810053.html）。次"),
    '（群馬県 <a href="https://www.pref.gunma.jp/06/h2810053.html" target="_blank" rel="noopener">発表のページ</a>）。次');
  const bad = closure("gunma-bad", '<img src=x onerror="a">', "11-11", "04-20", '<script>alert(1)</script> https://a.jp/"onclick="x');
  const html = P.respond("gunma-bad", [bad], [], at("2026-12-27T03:00:00Z")).html;
  assert.doesNotMatch(html, /<img src=x|<script>alert|"onclick="/);
  assert.doesNotMatch(html.match(/ld\+json">(.*?)<\/script>/)[1], /</);
});

test("月だけの登録でも出せる（日付を作らない）", () => {
  const months = closure("gunma-m", "月だけの道", null, null, "", { activeMonths: [12, 1, 2, 3] });
  const html = P.respond("gunma-m", [months], [], at("2026-12-27T03:00:00Z")).html;
  assert.match(html, /閉鎖は12・1・2・3月/);
  assert.doesNotMatch(html, /undefined|NaN|月NaN|閉まる区間と出どころ/);
});

test("区間で開く日が違う道は、いちばん遅い開通日を答えにする", () => {
  const a = closure("gunma-a", "分かれた道", "11-05", "04-15", "2026〜27年は 11/5〜4/16");
  const b = closure("gunma-b", "分かれた道", "11-05", "05-20", "2026〜27年は 11/5〜5/21");
  const road = W.roads([a, b])[0];
  assert.strictEqual(road.restrictions.length, 2);
  assert.strictEqual(P.headline(P.mainSeason(road, day(2026, 12, 27))).main, "開通の予定は 2027年5月21日（金）");
  // 片方が開いても、もう片方が閉まっているうちは閉鎖中
  assert.strictEqual(P.mainSeason(road, day(2027, 5, 1)).status, "closed");
});

test("近くの道: 閉鎖の道そのものは出さず、閉鎖のある道には印を付け、通れるとは言わない", () => {
  const { decodePolyline } = require("../shared/roads-lib.js");
  const enc = (pts) => { let la = 0, ln = 0, o = ""; const e = (v) => { v = v < 0 ? ~(v << 1) : v << 1; let s = ""; while (v >= 32) { s += String.fromCharCode((32 | (v & 31)) + 63); v >>= 5; } return s + String.fromCharCode(v + 63); };
    for (const [a, b] of pts) { const x = Math.round(a * 1e5), y = Math.round(b * 1e5); o += e(x - la) + e(y - ln); la = x; ln = y; } return o; };
  const own = enc([[36.6, 138.5], [36.62, 138.52], [36.64, 138.54]]), other = enc([[36.7, 138.6], [36.72, 138.62]]);
  const free = enc([[36.5, 138.4], [36.52, 138.42]]), far = enc([[35.0, 135.0], [35.02, 135.02]]);
  assert.strictEqual(decodePolyline(own).length, 3);
  const seg = (n, name, polyline, score) => { const [a] = decodePolyline(polyline).slice(-1); return { id: "群馬県:" + n, name, ref: String(n), highway: "secondary", lengthKm: 5, curviness: 400, score, polyline,
    start: [decodePolyline(polyline)[0].lat, decodePolyline(polyline)[0].lng], end: [a.lat, a.lng], tags: ["scenic"], lanes: { one: 0, each: 5, multi: 0 } }; };
  const list = [Object.assign({}, FIXED, { polyline: own }), closure("gunma-other", "となりの閉まる道", "12-01", "03-31", "", { polyline: other })];
  const html = P.respond("gunma-shiga", list, [seg(1, "閉まる道そのもの", own, 90), seg(2, "となりの道", other, 80), seg(3, "ふつうの道", free, 70), seg(4, "遠い道", far, 99)], at("2026-12-27T03:00:00Z")).html;
  const near = html.split("近くの道</h2>")[1].split("</section>")[0];
  assert.doesNotMatch(near, /閉まる道そのもの|遠い道/);
  assert.match(near, /となりの道<\/span> <a href="\/winter\/gunma-other"[^>]*>❄️ 冬季閉鎖あり/);
  assert.match(near, /ふつうの道<\/span><div/, "閉鎖の無い道に印を付けている");
  assert.match(near, /通れるかは確かめていません/);
  assert.match(html, /おすすめ道路「閉まる道そのもの」に入っています/);
  assert.doesNotMatch(P.respond("gunma-shiga", list, [], at("2026-12-27T03:00:00Z")).html, /近くの道<\/h2>|この道について/, "読めないのに空の欄を出している");
});

test("おすすめ道路を読む県は、閉鎖の場所のまわりだけ", () => {
  assert.strictEqual(P.PREFECTURES.length, 47);
  const names = P.prefecturesFor("gunma-shiga", [Object.assign({}, FIXED, { polyline: "_mdaF_|fjY_ibE?" })]);
  assert.ok(names.length > 0 && names.length < 12, names.join());
  assert.deepStrictEqual(P.prefecturesFor("nope", [FIXED]), []);
});

test("サイトの一覧に道のページを1本ずつ載せる", () => {
  const list = [FIXED, USUAL, Object.assign({}, USUAL, { id: "winter-iwate-aspite", prefecture: "岩手県" })];
  assert.deepStrictEqual(P.sitemapEntries(list), [
    { loc: "https://touringspotshare.com/winter/akita-aspite", lastmod: "2026-10-25" },
    { loc: "https://touringspotshare.com/winter/gunma-shiga", lastmod: "2026-10-25" }]);
  assert.strictEqual(P.sitemapEntries([Object.assign({}, FIXED, { checkedAt: "" })])[0].lastmod, null);
});

test("関数・住所の振り分け・サイトの一覧をつないである", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8");
  const page = src.slice(src.indexOf("exports.winterClosurePage"), src.indexOf("exports.processReferralReward"));
  assert.match(page, /res\.status\(503\)/, "一時の不調を 404 で返すと検索から消える");
  assert.match(src, /winterPages\.sitemapEntries\(winter\)/);
  const rewrites = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "firebase.json"), "utf8")).hosting.rewrites;
  assert.deepStrictEqual(rewrites.find((r) => r.source === "/winter/**"), { source: "/winter/**", function: "winterClosurePage" });
});
