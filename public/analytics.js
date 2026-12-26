/*
 * analytics.js — 公開Web用：GA4(Firebase Analytics)計測の共通ユーティリティ。
 *
 * 前提: ページで Firebase（compat, firebase-analytics-compat.js 込み）を初期化済みであること。
 *
 * 使い方:
 *   <script src="/analytics.js?v=3" defer></script>   ← Firebase各scriptの後、末尾に配置（⚠️ JS は1年キャッシュ。変えたら全ページの ?v= を上げる）
 *   TSSAnalytics.logEvent('view_spot', { item_id: spotId });
 *   TSSAnalytics.action('map_marker');                         操作（web_action）
 *   TSSAnalytics.action('route_make', { result: 'ok' });       操作の結果
 *   TSSAnalytics.problem('map_init');                          つまずき（web_error）
 *   <button data-track="roads_filter" data-track-choice="touge">   ← 押したら操作として送る（入力欄・選ぶ欄は変えたとき）
 *
 * 操作の記録（利用者の要望 2026-12-27「webもアクセスが多くなってきたのでユーザーの動きなど記録して今後に向けた解析ができるようにしたい」）
 *   ・web_first_action  人が初めて押した・打った・回した（その訪問で1回）。⚠️ **自動の巡回と人を分ける印。**
 *                       12/17 に住所を変えてから海外の自動の巡回が日本の人より多く、見たページの数だけでは分からない
 *   ・web_action        placement＝どの操作か・choice＝選んだもの・result＝結果。名前の一覧は admin/lib/webActions.json（報告の言葉も）
 *   ・web_error         placement＝種類（script・load・promise・ページで決めた名前）・source＝場所（ファイル:行）
 *   ⚠️ **同じ操作は1画面で1回だけ送る。** 「その操作をした画面の数」になり、連打で割合が崩れない
 *   ⚠️ **打った文字・場所（緯度経度・住所）・名前・メール・エラーの文は送らない**（プライバシーポリシー 1(6)・5）
 *   ⚠️ ログイン画面は安全のための設定（firebase.json の Content-Security-Policy）で計測のプログラムを読めない。
 *      <html data-analytics="carry"> を付けたページは、出来事をタブの中に控えて、次に開いたページで送る（設定はゆるめない）
 *   ⚠️ 項目の名前（placement・choice・result・source）は GA4 に登録済みのものだけ。増やすと登録するまで読めない
 *
 * subscription.js とは異なり、読込時に即座に firebase.analytics() を初期化する（＝自動計測の
 * page_view/session_start/first_visit をこの1回のみ発火させる）。ページ側から
 * logEvent('page_view', ...) を手動で呼ばないこと（二重計上になる）。
 *
 * 広告ブロッカー等で analytics-compat.js が読み込まれない場合、logEvent は黙って何もしない
 * （ページの動作を壊さない）。
 */
(function (root) {
  "use strict";

  var MAX_ACTIONS = 40;   // 1画面で送る操作の上限（作り違いで送り続けないように）
  var MAX_ERRORS = 3;     // 1画面で送るつまずきの上限
  var MAX_WAITING = 50;   // 準備ができるまで取っておく出来事の数
  var GIVE_UP_MS = 30000; // これだけ待って Firebase が来なければやめる（広告ブロッカーなど）
  var ACTED_KEY = "tss.acted";
  var CARRY_KEY = "tss.carry";
  var CARRY_MS = 30 * 60 * 1000;   // これより前の控えは送らない（別の訪問になっている）

  // ---- 値の整え方（ブラウザに関係ない所。admin/test/webAnalytics.test.js で確かめる） ----

  /** GA4 の値は100文字まで。改行などは空白にする */
  function short(value) {
    return String(value == null ? "" : value).replace(/\s+/g, " ").trim().slice(0, 100);
  }

  /**
   * 送る住所から、人やプランの ID を外す。
   * ⚠️ user.html の id は利用者の ID（自分のマイページなら自分の ID）。操作の記録と結び付くと「誰が」になる
   */
  function cleanUrl(href, base) {
    var url;
    try { url = new URL(href, base); } catch (e) { return href; }
    var before = url.search;
    if (/\/user(\.html)?$/.test(url.pathname)) url.searchParams.delete("id");
    url.searchParams.delete("planId");
    return url.search === before ? href : url.toString();
  }

  /** エラーの起きた場所（/index.html:123・maps.googleapis.com）。よその広告などは空＝送らない */
  function errorPlace(file, line, ownHost) {
    var url;
    try { url = new URL(file); } catch (e) { return ""; }
    if (url.hostname === ownHost) return short((url.pathname === "/" ? "/index.html" : url.pathname) + (line ? ":" + line : ""));
    return /(^|\.)(googleapis|gstatic|firebaseio|unpkg|jsdelivr)\.(com|net)$/.test(url.hostname) ? url.hostname : "";
  }

  /** 失敗の呼び名（permission-denied・TypeError）。⚠️ 文（message）は使わない。打った文字や ID が入ることがある */
  function errorName(reason) {
    var name = reason && (reason.code || reason.name);
    return typeof name === "string" && /^[A-Za-z0-9_\/-]{1,60}$/.test(name) ? name : "unknown";
  }

  var api = { short: short, cleanUrl: cleanUrl, errorPlace: errorPlace, errorName: errorName };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof document === "undefined") return;

  // ---- ここから下はブラウザだけ ----

  var instance = null;
  var stopped = false;    // 開発分・Firebase が来なかった
  var waiting = [];       // ⚠️ 準備ができる前の出来事。前は捨てていて、開いてすぐの操作が数に入らなかった

  /**
   * 開発分は計測しない（利用者の判断 2026-10-24。アプリの `AnalyticsPolicy` と同じ考え）。
   *   ・手元のサーバ（localhost・127.0.0.1・*.localhost）
   *   ・開発者のブラウザ: 一度 `?noanalytics=1` を付けて開くと、そのブラウザでは以後計測しない（`?noanalytics=0` で戻す）
   * ⚠️ `firebase.analytics()` を呼ばなければ自動の計測（page_view・first_visit など）も出ない。止めるのはここ1か所
   */
  function excluded() {
    var host = location.hostname;
    if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]" || host.endsWith(".localhost")) return true;
    try {
      var flag = new URLSearchParams(location.search).get("noanalytics");
      if (flag === "1") localStorage.setItem("tss.noAnalytics", "1");
      if (flag === "0") localStorage.removeItem("tss.noAnalytics");
      return localStorage.getItem("tss.noAnalytics") === "1";
    } catch (e) {
      return false;
    }
  }

  /** 送る住所を整える。⚠️ firebase.analytics() より前（自動の page_view に効かせるため） */
  function setCleanUrls() {
    var page = cleanUrl(location.href), from = document.referrer ? cleanUrl(document.referrer) : "";
    if (page === location.href && from === document.referrer) return;
    root.dataLayer = root.dataLayer || [];
    (function () { root.dataLayer.push(arguments); })("set", { page_location: page, page_referrer: from });
  }

  // ---- 計測のプログラムを読めないページ（ログイン）の控え ----
  var carrying = document.documentElement.getAttribute("data-analytics") === "carry";

  function readCarried() {
    try {
      var list = JSON.parse(sessionStorage.getItem(CARRY_KEY) || "[]");
      return list.filter(function (e) { return Date.now() - e.at < CARRY_MS; });
    } catch (e) { return []; }
  }
  function carry(name, params) {
    try {
      var list = readCarried();
      if (list.length < MAX_WAITING) list.push({ name: name, params: params, at: Date.now() });
      sessionStorage.setItem(CARRY_KEY, JSON.stringify(list));
    } catch (e) { /* 控えられないときは数えない */ }
  }
  /** 控えを受け取って消す（2回送らない） */
  function takeCarried() {
    var list = readCarried();
    try { sessionStorage.removeItem(CARRY_KEY); } catch (e) { return []; }
    return list.map(function (e) { return [e.name, e.params]; });
  }

  function boot() {
    if (excluded()) { stopped = true; return; }
    if (carrying) return;
    var since = Date.now();
    (function check() {
      if (typeof firebase !== "undefined" && firebase.apps && firebase.apps.length &&
          typeof firebase.analytics === "function") {
        try {
          setCleanUrls();
          instance = firebase.analytics();  // この呼び出しが自動計測のトリガー
          takeCarried().concat(waiting.splice(0)).forEach(function (e) { send(e[0], e[1]); });
        } catch (e) {
          stopped = true; waiting = [];
          console.error("[TSSAnalytics] init failed", e);
        }
      } else if (Date.now() - since > GIVE_UP_MS) {
        stopped = true; waiting = [];
      } else {
        setTimeout(check, 100);
      }
    })();
  }

  function send(name, params) {
    try {
      instance.logEvent(name, params);
    } catch (e) {
      console.error("[TSSAnalytics]", e);
    }
  }

  function logEvent(name, params) {
    if (stopped) return;
    if (carrying) return carry(name, params || {});
    if (instance) return send(name, params || {});
    if (waiting.length < MAX_WAITING) waiting.push([name, params || {}]);
  }

  function setUserId(uid) {
    if (!instance) return;
    try {
      instance.setUserId(uid || null);
    } catch (e) {
      console.error("[TSSAnalytics]", e);
    }
  }

  // ---- 操作 ----
  var sent = {}, actions = 0, errors = 0, timers = {};

  /** 操作を1つ送る。more = { choice: 選んだもの, result: 結果 }。同じものは1画面で1回だけ */
  function action(name, more) {
    if (stopped || !name) return;
    var params = { placement: short(name) };
    if (more && more.choice != null && more.choice !== "") params.choice = short(more.choice);
    if (more && more.result != null && more.result !== "") params.result = short(more.result);
    var key = JSON.stringify(params);
    if (sent[key] || actions >= MAX_ACTIONS) return;
    sent[key] = true; actions++;
    logEvent("web_action", params);
  }

  /** 打っている途中のものは、落ち着いてから最後の1回だけ送る（文字の検索。打つたびに「無かった」と数えないため） */
  function actionLater(name, more) {
    clearTimeout(timers[name]);
    timers[name] = setTimeout(function () { action(name, more); }, 2000);
  }

  /** つまずき。kind は決まった名前だけ・place はファイル名と行 */
  function problem(kind, place) {
    if (stopped || !kind || errors >= MAX_ERRORS) return;
    var params = { placement: short(kind) };
    if (place) params.source = short(place);
    var key = "error" + JSON.stringify(params);
    if (sent[key]) return;
    sent[key] = true; errors++;
    logEvent("web_error", params);
  }

  /** 人が触った（その訪問で1回）。⚠️ scroll は使わない（自動の巡回も画面を流す） */
  function firstAction(e) {
    if (!e.isTrusted) return;
    HUMAN.forEach(function (type) { document.removeEventListener(type, firstAction, true); });
    try {
      if (sessionStorage.getItem(ACTED_KEY)) return;
      sessionStorage.setItem(ACTED_KEY, "1");
    } catch (err) { /* 覚えられないときは画面ごとに1回になる */ }
    logEvent("web_first_action", {});
  }
  var HUMAN = ["pointerdown", "touchstart", "wheel", "keydown"];

  function tracked(e, wantsField) {
    var node = e.target && e.target.closest ? e.target.closest("[data-track]") : null;
    if (!node) return null;
    return /^(INPUT|SELECT|TEXTAREA)$/.test(node.tagName) === wantsField ? node : null;
  }
  function trackNode(node, choice) {
    var tag = node.getAttribute("data-track-choice");
    action(node.getAttribute("data-track"), { choice: tag != null ? tag : choice });
  }

  if (!excluded()) {
    HUMAN.forEach(function (type) { document.addEventListener(type, firstAction, { capture: true, passive: true }); });

    // ⚠️ capture で受ける（ページ側が止めた・押した瞬間に画面が変わる、でも数える）
    document.addEventListener("click", function (e) {
      var node = tracked(e, false);
      if (node) return trackNode(node);
      var item = e.target && e.target.closest ? e.target.closest("#sm-panel a[href], .menu-nav a[href]") : null;
      if (item) action("menu", { choice: item.getAttribute("href").split("?")[0] });
    }, true);
    // 入力欄・選ぶ欄。⚠️ 選ぶ欄だけ、選んだ値を送る。打った文字は送らない
    document.addEventListener("change", function (e) {
      var node = tracked(e, true);
      if (node) trackNode(node, node.tagName === "SELECT" ? node.value : undefined);
    }, true);

    root.addEventListener("error", function (e) {
      var node = e.target;
      if (node && node.tagName === "SCRIPT") {
        var where = errorPlace(node.src, 0, location.hostname);
        if (where) problem("load", where);
        return;
      }
      if (node && node !== root) return;                                  // 画像などの読み込み失敗は数えない
      if (/ResizeObserver loop/.test(e.message || "")) return;            // 害の無い知らせ
      var place = errorPlace(e.filename, e.lineno, location.hostname);
      if (place) problem("script", place);
    }, true);
    // Google マップの鍵が通らなかった（住所を変えたときなど）。この名前は Google が呼ぶ決まり
    if (!root.gm_authFailure) root.gm_authFailure = function () { problem("map_init", "auth"); };
    root.addEventListener("unhandledrejection", function (e) {
      var name = errorName(e.reason);
      if (name !== "AbortError") problem("promise", name);                // 画面を移って途中でやめただけ
    });
  }
  boot();

  api.logEvent = logEvent;
  api.setUserId = setUserId;
  api.action = action;
  api.actionLater = actionLater;
  api.problem = problem;
  api.isReady = function () { return !!instance; };
  root.TSSAnalytics = api;
})(typeof window !== "undefined" ? window : globalThis);
