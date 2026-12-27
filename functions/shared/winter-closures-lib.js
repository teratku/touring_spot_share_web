/*
 * winter-closures-lib.js — 冬季閉鎖の一覧（winter-closures.html・dev/winter-closures.html）の計算。
 *
 * 利用者の要望（2026-10-25）:「webにも表示できるようにしたい」「開発用webでも追加できるようにしたい」。
 * 写した元: アプリの WinterClosureList（閉鎖中／まもなく／通れる・日数・開通日）と RoadRestriction.ActivePeriod、
 *           調整ツールの admin/lib/restrictionTime.js（normalizePeriod・monthsOfPeriod・describePeriod）。
 * ⚠️ **アプリ・調整ツールの決まりを変えたら、ここも直すこと。** service/test/winterClosuresLib.test.js がアプリと同じ例で見ている
 * 配信データは Firestore の road_restrictions/<romaji>（アプリと同じ・誰でも読める）。冬季閉鎖は kind "winterClosure"
 * ブラウザでは window.TSSWinter、テスト（node）では module.exports
 */
(function (root) {
  "use strict";

  /** 県名 → 配信のドキュメント名（admin/lib/prefectureRomaji.js と同じ綴り） */
  var ROMAJI = {
    北海道: "hokkaido", 青森県: "aomori", 岩手県: "iwate", 宮城県: "miyagi", 秋田県: "akita",
    山形県: "yamagata", 福島県: "fukushima", 茨城県: "ibaraki", 栃木県: "tochigi", 群馬県: "gunma",
    埼玉県: "saitama", 千葉県: "chiba", 東京都: "tokyo", 神奈川県: "kanagawa", 新潟県: "niigata",
    富山県: "toyama", 石川県: "ishikawa", 福井県: "fukui", 山梨県: "yamanashi", 長野県: "nagano",
    岐阜県: "gifu", 静岡県: "shizuoka", 愛知県: "aichi", 三重県: "mie", 滋賀県: "shiga",
    京都府: "kyoto", 大阪府: "osaka", 兵庫県: "hyogo", 奈良県: "nara", 和歌山県: "wakayama",
    鳥取県: "tottori", 島根県: "shimane", 岡山県: "okayama", 広島県: "hiroshima", 山口県: "yamaguchi",
    徳島県: "tokushima", 香川県: "kagawa", 愛媛県: "ehime", 高知県: "kochi", 福岡県: "fukuoka",
    佐賀県: "saga", 長崎県: "nagasaki", 熊本県: "kumamoto", 大分県: "oita", 宮崎県: "miyazaki",
    鹿児島県: "kagoshima", 沖縄県: "okinawa",
  };

  /** 「まもなく」に入れる日数（WinterClosureList.soonDays） */
  var SOON_DAYS = 30;
  var STATUS = { closed: 0, soon: 1, open: 2 };
  var LAST_DAY = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

  // ---- 期間（restrictionTime.js と同じ） ----

  /** "11-15"・"11/15" → 1115。読めなければ null */
  function parseMonthDay(text) {
    if (typeof text !== "string") return null;
    var m = text.trim().match(/^(\d{1,2})[-/](\d{1,2})$/);
    if (!m) return null;
    var month = Number(m[1]), day = Number(m[2]);
    if (!(month >= 1 && month <= 12)) return null;
    if (!(day >= 1 && day <= LAST_DAY[month - 1])) return null;
    return month * 100 + day;
  }
  function formatMonthDay(v) {
    return String(Math.floor(v / 100)).padStart(2, "0") + "-" + String(v % 100).padStart(2, "0");
  }
  /** 保存できる形 { from: "11-15", to: "04-24" }。片方だけ・読めないものは null */
  function normalizePeriod(period) {
    if (!period) return null;
    var from = parseMonthDay(period.from), to = parseMonthDay(period.to);
    if (from === null || to === null) return null;
    return { from: formatMonthDay(from), to: formatMonthDay(to) };
  }
  /** 期間がかかる月（古いアプリ向けの activeMonths） */
  function monthsOfPeriod(period) {
    var p = normalizePeriod(period);
    if (!p) return null;
    var from = parseMonthDay(p.from), to = parseMonthDay(p.to);
    var first = Math.floor(from / 100), last = Math.floor(to / 100), months = [];
    if (first === last && from > to) {
      for (var i = 0; i < 12; i++) months.push(((first - 1 + i) % 12) + 1);
      return months;
    }
    for (var m = first; ; m = (m % 12) + 1) { months.push(m); if (m === last) break; }
    return months;
  }
  /** 「11/15〜4/24」 */
  function describePeriod(period) {
    var p = normalizePeriod(period);
    if (!p) return "";
    var t = function (v) { return Math.floor(v / 100) + "/" + (v % 100); };
    return t(parseMonthDay(p.from)) + "〜" + t(parseMonthDay(p.to));
  }
  /** 入力欄の形（"11/15"） */
  function periodText(value) {
    var v = parseMonthDay(value || "");
    return v === null ? "" : Math.floor(v / 100) + "/" + (v % 100);
  }
  function periodContains(period, monthDay) {
    var p = normalizePeriod(period);
    if (!p) return true;
    var from = parseMonthDay(p.from), to = parseMonthDay(p.to);
    return from <= to ? (monthDay >= from && monthDay <= to) : (monthDay >= from || monthDay <= to);
  }

  // ---- 一覧（WinterClosureList と同じ） ----

  function startOfDay(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
  function daysBetween(a, b) { return Math.round((startOfDay(b) - startOfDay(a)) / 86400000); }
  /** その月日が今日以降で次に来る日（今日なら今日） */
  function nextDate(monthDay, today) {
    var start = startOfDay(today);
    for (var y = today.getFullYear(); y <= today.getFullYear() + 1; y++) {
      var d = new Date(y, Math.floor(monthDay / 100) - 1, monthDay % 100);
      if (d >= start) return d;
    }
    return start;
  }
  /** 月の指定（期間が無い古い登録）でいま閉まっているか */
  function closedByMonths(r, today) {
    var months = Array.isArray(r.activeMonths) ? r.activeMonths : [];
    return !months.length || months.indexOf(today.getMonth() + 1) >= 0;
  }
  /** 「11/15〜4/24」か「12・1・2・3月」 */
  function scheduleOf(r) {
    var period = describePeriod(r.activePeriod);
    if (period) return period;
    var months = Array.isArray(r.activeMonths) ? r.activeMonths : [];
    return months.length && months.length < 12 ? months.join("・") + "月" : "";
  }

  // ---- 発表で確かめた日付か（アプリの WinterClosureCertainty と同じ・利用者の判断 2026-12-27） ----

  /** その開通日の前にいちばん近い閉鎖日（from は 1115 の形） */
  function closeBefore(from, open) {
    for (var y = open.getFullYear(); y >= open.getFullYear() - 1; y--) {
      var d = new Date(y, Math.floor(from / 100) - 1, from % 100);
      if (d < open) return d;
    }
    return null;
  }
  /** メモに出てくるその日（"4/21"）。"14/21" や "4/210" には当てない */
  function mentions(note, d) {
    return new RegExp("(^|[^0-9/])" + (d.getMonth() + 1) + "/" + d.getDate() + "(?![0-9])").test(note);
  }
  /**
   * その冬の閉鎖日と開通日が、発表で確かめた日付か（false は前の年の日付なので「例年◯日ごろ」と出す）。
   * ⚠️ 登録は毎年同じ月日で持っているので、日付だけでは今年の発表か分からない。**メモの書き方で決める**:
   *    「2026〜27年は 11/11 13時〜4/21 10時」のように、その冬の年と日付が両方あり「未発表」が無いときだけ発表済み
   * ⚠️ 閉鎖日と開通日は別々に見る（磐梯山ゴールドラインは閉鎖日だけ発表済み）
   * varies: 開通日が年でかなり違い「例年◯日ごろ」と言えない道（前の年に開いた日として出す）
   */
  function certaintyOf(noteText, close, open) {
    var note = String(noteText || "");
    // 冬の呼び名は閉まる日で決める（1月に閉まる道も、その前の年からの冬）
    var y = close.getMonth() >= 6 ? close.getFullYear() : close.getFullYear() - 1;
    var season = y + "〜" + String((y + 1) % 100).padStart(2, "0") + "年";
    var announced = note.indexOf(season) >= 0 && note.indexOf("未発表") < 0;
    var vague = /(解除|開通)[^・。（）]*(頃|ごろ)/.test(note);
    var openFixed = announced && !vague && mentions(note, open);
    return {
      season: season, closeFixed: announced && mentions(note, close), openFixed: openFixed,
      // ⚠️ 今年の日付が発表で確かめられたら、そちらを答えにする
      varies: !openFixed && note.indexOf("開通日は年でかなり違う") >= 0 &&
              note.indexOf((open.getFullYear() - 1) + "年は") >= 0 && mentions(note, open),
    };
  }

  function entryOf(r, today) {
    // fixed: days で数えている日（閉鎖中なら開通日、ほかは閉鎖日）が発表で確かめた日付か
    // lastYear: 開通日が年でかなり違う道の、その日に開いた年
    var base = { name: r.name, prefecture: r.prefecture || "", schedule: scheduleOf(r), note: r.note || "",
                 checkedAt: r.checkedAt || "", id: r.id, days: null, reopens: null, closes: null, fixed: false, lastYear: null };
    var p = normalizePeriod(r.activePeriod);
    if (!p) {
      base.status = closedByMonths(r, today) ? "closed" : "open";
      return base;
    }
    var start = parseMonthDay(p.from), end = parseMonthDay(p.to);
    var monthDay = (today.getMonth() + 1) * 100 + today.getDate();
    if (periodContains(p, monthDay)) {
      // 開通は終わりの翌日
      var last = nextDate(end, today);
      var reopen = new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1);
      base.status = "closed";
      base.days = daysBetween(today, reopen);
      base.reopens = (reopen.getMonth() + 1) + "/" + reopen.getDate();
      var c = certaintyOf(r.note, closeBefore(start, reopen), reopen);
      base.fixed = c.openFixed;
      if (c.varies) base.lastYear = reopen.getFullYear() - 1;
      return base;
    }
    var close = nextDate(start, today), end2 = nextDate(end, close);
    var days = daysBetween(today, close);
    base.status = days <= SOON_DAYS ? "soon" : "open";
    base.days = days;
    base.closes = (close.getMonth() + 1) + "/" + close.getDate();
    base.fixed = certaintyOf(r.note, close, new Date(end2.getFullYear(), end2.getMonth(), end2.getDate() + 1)).closeFixed;
    return base;
  }

  /**
   * 冬季閉鎖の行。閉鎖中 → まもなく → 通れる、同じ並びの中は日数の近い順（日数の無いものは後ろ）→ 名前。
   * ⚠️ 同じ道が区間ごとに登録されていても、県・名前・期間が同じなら1行（アプリと同じ）
   */
  function entries(restrictions, today) {
    today = today || new Date();
    var seen = {}, out = [];
    (restrictions || []).forEach(function (r) {
      if (!r || r.kind !== "winterClosure") return;
      var e = entryOf(r, today);
      var key = e.prefecture + "|" + e.name + "|" + e.schedule;
      if (seen[key]) return;
      seen[key] = true;
      out.push(e);
    });
    return out.sort(function (a, b) {
      if (a.status !== b.status) return STATUS[a.status] - STATUS[b.status];
      if (a.days !== null && b.days !== null && a.days !== b.days) return a.days - b.days;
      if (a.days !== null && b.days === null) return -1;
      if (a.days === null && b.days !== null) return 1;
      return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    });
  }

  /**
   * 右に出す文言。発表で確かめた日付だけ「4/25 開通予定（あと1日）」「あと13日で閉鎖」と言い切る。
   * ⚠️ 確かめていない道は「例年 4/25ごろ開通」。前の年の日付に「予定」や「あと◯日」を付けない（利用者の判断 2026-12-27）
   */
  function statusText(e) {
    if (e.days === null) return "";
    if (e.status === "closed") {
      if (e.fixed) return e.reopens + " 開通予定（あと" + e.days + "日）";
      return e.lastYear ? e.lastYear + "年は " + e.reopens + " に開通" : "例年 " + e.reopens + "ごろ開通";
    }
    if (!e.fixed) return "例年 " + e.closes + "ごろ閉鎖";
    return e.days === 0 ? "今日から閉鎖" : "あと" + e.days + "日で閉鎖";
  }

  // ---- 道ごとのページ（/winter/<slug>。functions/winterPages.js が作る・利用者の判断 2026-12-27） ----

  /** 登録の id → ページの名前（"winter-gunma-shigakusatsu" → "gunma-shigakusatsu"） */
  function slugOf(id) { return String(id || "").replace(/^winter-/, ""); }

  /**
   * 道ごとにまとめる（1本＝1ページ）。
   * ⚠️ 県境をまたぐ道は県ごとに登録がある（八幡平アスピーテライン＝秋田県・岩手県）。同じ道のページが2つできると
   *    検索でどちらも弱くなるので、**名前と期間が同じなら県をまたいで1本**にする（X の「今週閉まる道」と同じ決まり）。
   *    同じ県で名前が同じなら、期間が違っても1本（区間ごとに日が違う道）
   * slug は id の並びでいちばん前のもの。slugs は同じ道のほかの id（開いたら slug へ移す）
   * @returns [{slug, slugs, name, prefectures, restrictions}]
   */
  function roads(restrictions) {
    var out = [];
    (restrictions || []).filter(function (r) { return r && r.kind === "winterClosure" && r.id && r.name; })
      .slice().sort(function (a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; })
      .forEach(function (r) {
        var pref = r.prefecture || "", schedule = scheduleOf(r);
        var same = out.filter(function (x) {
          return x.name === r.name && x.restrictions.some(function (y) {
            return (y.prefecture || "") === pref || scheduleOf(y) === schedule;
          });
        })[0];
        if (!same) { same = { slug: slugOf(r.id), slugs: [], name: r.name, prefectures: [], restrictions: [] }; out.push(same); }
        same.slugs.push(slugOf(r.id));
        if (pref && same.prefectures.indexOf(pref) < 0) same.prefectures.push(pref);
        same.restrictions.push(r);
      });
    return out;
  }

  /** 位置からいちばん当てはまる県（囲みが重なるときは小さい囲み。アプリと同じ） */
  function prefectureAt(lat, lng, prefectures) {
    var best = null, bestArea = Infinity;
    (prefectures || []).forEach(function (p) {
      var b = p.bounds;
      if (lat < b.latMin || lat > b.latMax || lng < b.lngMin || lng > b.lngMax) return;
      var area = (b.latMax - b.latMin) * (b.lngMax - b.lngMin);
      if (area < bestArea) { best = p.name; bestArea = area; }
    });
    return best;
  }

  var api = {
    ROMAJI: ROMAJI, SOON_DAYS: SOON_DAYS,
    parseMonthDay: parseMonthDay, normalizePeriod: normalizePeriod, monthsOfPeriod: monthsOfPeriod,
    describePeriod: describePeriod, periodText: periodText, periodContains: periodContains,
    entries: entries, statusText: statusText, prefectureAt: prefectureAt,
    nextDate: nextDate, scheduleOf: scheduleOf, slugOf: slugOf, roads: roads,
    closeBefore: closeBefore, certaintyOf: certaintyOf,
  };
  root.TSSWinter = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
