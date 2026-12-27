"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

/**
 * Web の操作の記録（public/analytics.js・利用者の要望 2026-12-27「webもアクセスが多くなってきたのでユーザーの動きなど記録して
 * 今後に向けた解析ができるようにしたい」）
 */
const ROOT = path.join(__dirname, "..", "..");
const SRC = fs.readFileSync(path.join(ROOT, "public/analytics.js"), "utf8");
const A = require("../../public/analytics.js");
const CATALOG = require("../lib/webActions.json");
const REGISTERED = ["placement", "choice", "result", "source"];   // GA4 に登録済みの項目

/** 要素のまね。parents は外側の要素 */
function node(tag, attrs = {}, parents = []) {
  const el = {
    tagName: tag, value: attrs.value, src: attrs.src, getAttribute: (k) => (k in attrs ? attrs[k] : null),
    matches: (sel) => (sel === "[data-track]" ? "data-track" in attrs : false),
    closest(sel) {
      if (sel === "[data-track]") return [el, ...parents].find((n) => n.getAttribute("data-track") != null) || null;
      if (sel.includes("#sm-panel")) return tag === "A" && attrs.menu ? el : null;
      return null;
    },
  };
  return el;
}

/** ブラウザのまねの中で analytics.js を動かす。ready を呼ぶと Firebase が来る */
function boot({ url = "https://touringspotshare.com/", referrer = "", session = {}, local = {}, carry = false } = {}) {
  const u = new URL(url), listeners = {}, winListeners = {}, sent = [], state = {}, timers = [];
  const store = (o) => ({ getItem: (k) => (k in o ? o[k] : null), setItem: (k, v) => { o[k] = String(v); }, removeItem: (k) => { delete o[k]; } });
  let now = 0;
  const on = (map) => (type, f) => { (map[type] = map[type] || []).push(f); };
  const off = (map) => (type, f) => { map[type] = (map[type] || []).filter((x) => x !== f); };
  const document = { referrer, documentElement: { getAttribute: (k) => (carry && k === "data-analytics" ? "carry" : null) }, addEventListener: on(listeners), removeEventListener: off(listeners) };
  const window = { addEventListener: on(winListeners) };
  const box = { window, document, location: { hostname: u.hostname, href: u.href, search: u.search, pathname: u.pathname }, URL, URLSearchParams,
    console: { error() {} }, sessionStorage: store(session), localStorage: store(local), Date: { now: () => now },
    setTimeout: (f, ms) => { const t = { f, at: now + ms }; timers.push(t); return t; }, clearTimeout: (t) => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); } };
  vm.createContext(box);
  vm.runInContext(SRC, box);
  const tick = (ms) => {
    const end = now + ms;
    for (;;) {
      const next = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      timers.splice(timers.indexOf(next), 1); now = next.at; next.f();
    }
    now = end;
  };
  return {
    T: window.TSSAnalytics, sent, session, window, tick,
    started: () => state.started, state,
    ready() {
      box.firebase = { apps: [1], analytics() { state.started = true; state.layerAtStart = (window.dataLayer || []).map((a) => Array.from(a)); return { logEvent: (n, p) => sent.push([n, JSON.parse(JSON.stringify(p))]) }; } };
      tick(200);
    },
    fire: (type, target, more = {}) => (listeners[type] || []).slice().forEach((f) => f({ type, target, isTrusted: true, ...more })),
    fail: (type, e) => (winListeners[type] || []).slice().forEach((f) => f(e)),
    names: () => sent.map(([n, p]) => (p.placement ? n + ":" + p.placement : n)),
  };
}

test("準備ができる前の操作も捨てずに、準備ができたら順に送る", () => {
  const b = boot();
  b.T.logEvent("view_spot", { item_id: "S1" });
  b.T.action("map_marker");
  assert.strictEqual(b.sent.length, 0);
  b.ready();
  assert.deepStrictEqual(b.names(), ["view_spot", "web_action:map_marker"]);
  assert.strictEqual(b.T.isReady(), true);
});

test("手元のサーバ・開発者のブラウザでは何も送らない", () => {
  for (const o of [{ url: "http://127.0.0.1:4317/" }, { url: "http://localhost/" }, { url: "https://touringspotshare.com/?noanalytics=1" }, { local: { "tss.noAnalytics": "1" } }]) {
    const b = boot(o);
    b.T.action("map_marker"); b.T.problem("map_init"); b.T.logEvent("view_spot", {});
    b.ready();
    b.fire("pointerdown", node("DIV")); b.fire("click", node("BUTTON", { "data-track": "map_view" }));
    assert.strictEqual(b.sent.length, 0, JSON.stringify(o));
    assert.ok(!b.started(), "計測を始めた: " + JSON.stringify(o));
  }
});

test("Firebase が来なければあきらめる（広告ブロッカー）", () => {
  const b = boot();
  b.T.action("map_marker");
  b.tick(31_000);
  b.ready();
  b.T.action("map_view");
  assert.strictEqual(b.sent.length, 0);
});

test("同じ操作は1画面で1回だけ・選んだものや結果が違えば別・送り続けない", () => {
  const b = boot(); b.ready();
  b.T.action("map_region", { choice: "kanto" }); b.T.action("map_region", { choice: "kanto" }); b.T.action("map_region", { choice: "kansai" });
  b.T.action("plan_add", { choice: "road", result: "failed" }); b.T.action("plan_add", { choice: "road", result: "ok" });
  assert.strictEqual(b.sent.length, 4);
  assert.deepStrictEqual(b.sent[0], ["web_action", { placement: "map_region", choice: "kanto" }]);
  assert.deepStrictEqual(b.sent[3], ["web_action", { placement: "plan_add", choice: "road", result: "ok" }]);
  for (let i = 0; i < 100; i++) b.T.action("map_region", { choice: "k" + i });
  assert.strictEqual(b.sent.length, 40, "上限が効いていない");
});

test("打っている途中の検索は、落ち着いてから最後の1回だけ", () => {
  const b = boot(); b.ready();
  b.T.actionLater("map_search", { result: "none" }); b.tick(1000);
  b.T.actionLater("map_search", { result: "hit" }); b.tick(1500);
  assert.strictEqual(b.sent.length, 0);
  b.tick(1000);
  assert.deepStrictEqual(b.sent, [["web_action", { placement: "map_search", result: "hit" }]]);
});

test("ログイン画面の出来事は控えて、次のページで1回だけ送る（安全の設定で計測を読めないため）", () => {
  const session = {}, login = boot({ session, carry: true, url: "https://touringspotshare.com/login.html" });
  login.ready();
  login.T.logEvent("login", { method: "password" }); login.T.action("login_open");
  assert.ok(!login.started() && login.sent.length === 0, "ログイン画面で計測を始めた");
  const next = boot({ session }); next.T.action("map_marker"); next.ready();
  assert.deepStrictEqual(next.names(), ["login", "web_action:login_open", "web_action:map_marker"]);
  const again = boot({ session }); again.ready();
  assert.strictEqual(again.sent.length, 0, "2回送った");
  session["tss.carry"] = JSON.stringify([{ name: "login", params: {}, at: -31 * 60 * 1000 }]);
  const late = boot({ session }); late.ready();
  assert.strictEqual(late.sent.length, 0, "古い控えを送った");
  const dev = boot({ session: {}, carry: true, url: "http://localhost/login.html" }); dev.T.logEvent("login", {});
  assert.ok(!dev.session["tss.carry"], "開発分を控えた");
  // 設定で計測を読めないページには必ず付いている
  const strict = JSON.parse(read("firebase.json")).hosting.headers.filter((h) => h.headers.some((x) => x.key === "Content-Security-Policy")).map((h) => h.source);
  assert.deepStrictEqual(strict, ["/login.html"]);
  for (const f of strict) assert.match(read("public" + f), /<html[^>]* data-analytics="carry"/, f);
});

test("人が触った印は、本物の操作だけ・その訪問で1回・画面が流れただけでは付けない", () => {
  const session = {}, b = boot({ session }); b.ready();
  b.fire("scroll", node("DIV")); b.fire("pointerdown", node("DIV"), { isTrusted: false });
  assert.strictEqual(b.sent.length, 0, "自動の巡回を人と数えた");
  b.fire("wheel", node("DIV")); b.fire("pointerdown", node("DIV")); b.fire("keydown", node("DIV"));
  assert.deepStrictEqual(b.names(), ["web_first_action"]);
  const next = boot({ session }); next.ready(); next.fire("pointerdown", node("DIV"));
  assert.strictEqual(next.sent.length, 0, "次の画面でもう一度数えた");
});

test("印の付いたボタンと欄: 押した・変えたを送る。打った文字は送らない", () => {
  const b = boot(); b.ready();
  const chip = node("BUTTON", { "data-track": "roads_filter", "data-track-choice": "touge" });
  b.fire("click", node("SPAN", {}, [chip]));
  b.fire("click", node("SELECT", { "data-track": "roads_sort", value: "near" }));   // 押しただけでは送らない
  b.fire("change", node("SELECT", { "data-track": "roads_sort", value: "near" }));
  b.fire("change", node("INPUT", { "data-track": "x_text", value: "東京都千代田区1-1" }));
  b.fire("click", node("BUTTON"));
  b.fire("click", node("A", { menu: true, href: "/user.html?id=UID" }));
  assert.deepStrictEqual(b.sent.map((e) => e[1]), [
    { placement: "roads_filter", choice: "touge" }, { placement: "roads_sort", choice: "near" }, { placement: "x_text" }, { placement: "menu", choice: "/user.html" }]);
});

test("つまずき: 自分のページの場所と失敗の呼び名だけ。よその広告・画像・文は送らない", () => {
  const b = boot(); b.ready();
  b.fail("error", { target: b.window, message: "x is undefined 東京都", filename: "https://touringspotshare.com/", lineno: 12 });
  b.fail("error", { target: b.window, message: "Script error.", filename: "https://pagead2.googlesyndication.com/a.js", lineno: 1 });
  b.fail("error", { target: b.window, message: "ResizeObserver loop limit exceeded", filename: "https://touringspotshare.com/", lineno: 1 });
  b.fail("error", { target: node("IMG", { src: "https://touringspotshare.com/a.png" }) });
  b.fail("error", { target: node("SCRIPT", { src: "https://maps.googleapis.com/maps/api/js?key=SECRET" }) });
  b.fail("unhandledrejection", { reason: { name: "AbortError" } });
  b.fail("unhandledrejection", { reason: { code: "permission-denied", message: "uid=abc" } });
  assert.deepStrictEqual(b.sent.map((e) => e[1]), [
    { placement: "script", source: "/index.html:12" }, { placement: "load", source: "maps.googleapis.com" }, { placement: "promise", source: "permission-denied" }]);
  b.T.problem("page_load", "a"); b.T.problem("map_init", "b");
  assert.strictEqual(b.sent.length, 3, "1画面の上限が効いていない");
  assert.strictEqual(A.errorName({ name: "Error: 東京都 1-1" }), "unknown");
  assert.strictEqual(A.errorName("文字だけ"), "unknown");
  assert.strictEqual(A.errorName(new TypeError("secret")), "TypeError", "エラーの文を送っている");
});

test("送る住所から利用者とプランの ID を外す（自動の page_view より前に）", () => {
  const own = "https://touringspotshare.com";
  assert.strictEqual(A.cleanUrl(`${own}/user.html?id=UID&utm_source=x`), `${own}/user.html?utm_source=x`);
  assert.strictEqual(A.cleanUrl(`${own}/plan-suggest.html?planId=P1`), `${own}/plan-suggest.html`);
  assert.strictEqual(A.cleanUrl(`${own}/detail.html?id=S1`), `${own}/detail.html?id=S1`, "スポットの ID まで外した（どのスポットか分からなくなる）");
  const b = boot({ url: `${own}/user.html?id=UID`, referrer: `${own}/user.html?id=OTHER` }); b.ready();
  assert.deepStrictEqual(JSON.parse(JSON.stringify(b.state.layerAtStart)), [["set", { page_location: `${own}/user.html`, page_referrer: `${own}/user.html` }]]);
  const plain = boot({ url: `${own}/detail.html?id=S1`, referrer: "https://t.co/x" }); plain.ready();
  assert.deepStrictEqual(plain.state.layerAtStart, [], "外すものが無いのに書き換えた");
});

// ---- ページと対応表 ----
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const pages = fs.readdirSync(path.join(ROOT, "public"), { recursive: true }).filter((f) => f.endsWith(".html")).map((f) => "public/" + f);
const used = pages.filter((f) => read(f).includes("/analytics.js"));

test("ページの印と対応表（admin/lib/webActions.json）が過不足なく合っている", () => {
  const actions = new Set(["menu"]), errors = new Set(["script", "load", "promise"]), choices = {};
  for (const f of used) {
    const html = read(f);
    for (const m of html.matchAll(/data-track="([^"]+)"/g)) actions.add(m[1]);
    for (const m of html.matchAll(/"data-track", "([^"]+)"/g)) actions.add(m[1]);
    for (const m of html.matchAll(/data-track="([^"]+)" data-track-choice="([^"]+)"/g)) (choices[m[1]] = choices[m[1]] || new Set()).add(m[2]);
    for (const m of html.matchAll(/TSSAnalytics\?\.action(?:Later)?\(([^;]*)\);/g)) for (const n of m[1].matchAll(/["']([a-z]+_[a-z_]+)["']/g)) actions.add(n[1]);
    for (const m of html.matchAll(/TSSAnalytics\?\.problem\(["']([a-z_]+)["']/g)) errors.add(m[1]);
  }
  assert.deepStrictEqual([...actions].sort(), Object.keys(CATALOG.actions).sort());
  assert.deepStrictEqual([...errors].sort(), Object.keys(CATALOG.errors).sort());
  for (const [name, set] of Object.entries(choices)) for (const c of set) assert.ok((CATALOG.actions[name].choices || {})[c], `${name} の ${c} の言葉が無い`);
  for (const [name, a] of Object.entries(CATALOG.actions)) assert.ok(a.label && ["find", "open", "next", "other"].includes(a.step), name);
});

test("選べるものの言葉がそろっている（ポイント・道の絞り込みと並べ替え・範囲・道の駅・プランの探し方）", () => {
  const has = (name, keys) => { assert.ok(keys.length > 1, name); assert.deepStrictEqual(keys.filter((k) => !CATALOG.actions[name].choices[k]), [], name); };
  const points = [...read("public/spot-points.js").matchAll(/\{ key: "(\w+)", label:/g)].map((m) => m[1]);
  has("map_point", points); has("spot_chip", points);
  const roads = read("public/roads.html"), R = require("../../public/roads-lib.js");
  has("roads_sort", R.SORTS.map((x) => x.key)); has("roads_radius", R.RADIUS_PRESETS.map(String));
  has("roads_filter", [...R.FILTERABLE_TAGS, ...R.KINDS.map((k) => k.key || k)]);
  has("station_filter", [...read("public/michinoeki.html").matchAll(/data-filter="(\w+)"/g)].map((m) => m[1]));
  has("plan_tab", [...read("public/touring-plan.html").match(/const addTabs = \[.*\]/)[0].matchAll(/key: '(\w+)'/g)].map((m) => m[1]));
  assert.match(roads, /if \(!R\.needsSubscription\(km, state\.unlimited\)\) \{ b\.setAttribute\("data-track", "roads_radius"\)/, "有料の範囲を「範囲を変えた」に数えている");
});

test("送る項目は GA4 に登録済みの名前だけ・打った文字や名前を渡していない", () => {
  for (const f of used) {
    for (const m of read(f).matchAll(/TSSAnalytics\?\.action(?:Later)?\((.*)\);/g)) {
      for (const k of m[1].matchAll(/[{,]\s*([a-z_]+):/gi)) assert.ok(REGISTERED.includes(k[1]), `${f}: ${k[1]}`);
      assert.doesNotMatch(m[1].replace(/firebase\.auth\(\)\.currentUser \?/g, "").replace(/this\.currentUser \?/g, ""),
        /searchQuery|\.name\b|email|uid|\.lat\b|\.lng\b|address|message/i, `${f}: ${m[0]}`);
    }
    assert.doesNotMatch(read(f), /logEvent\('view_profile', \{ item_id/, `${f}: 利用者の ID を送っている`);
  }
});

test("すべてのページとブログの雛形が同じ版を読む（JS は1年キャッシュ）", () => {
  const files = [...used, "functions/blog-detail-template.html", "functions/winterPages.js", "assets-src/guide/build.py"];
  const versions = new Set(files.flatMap((f) => [...read(f).matchAll(/\/analytics\.js\?v=(\d+)/g)].map((m) => m[1])));
  assert.deepStrictEqual([...versions], ["3"]);
  assert.ok(used.length >= 36);
});
