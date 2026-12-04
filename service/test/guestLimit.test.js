"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { GuestLimiter, isGuestToken } = require("../lib/guestLimit");

/**
 * ログインしていない人（匿名ログイン）の回数の絞り（利用者の判断 2026-12-04）。
 * アプリ repo `saveRoute/nav/RouteAPIAuth.swift` と対。
 */

function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, add: (ms) => { t += ms; } };
}

test("匿名ログインのトークンだけを匿名として扱う", () => {
  assert.strictEqual(isGuestToken({ uid: "a", firebase: { sign_in_provider: "anonymous" } }), true);
  assert.strictEqual(isGuestToken({ uid: "a", firebase: { sign_in_provider: "apple.com" } }), false);
  assert.strictEqual(isGuestToken({ uid: "a", firebase: { sign_in_provider: "password" } }), false);
  assert.strictEqual(isGuestToken({ uid: "a" }), false);
  assert.strictEqual(isGuestToken(null), false);
});

test("1人1分の上限を超えたら止め、1分たてばまた通す", () => {
  const c = clock();
  const g = new GuestLimiter({ perUserPerMinute: 3, perUserPerHour: 100, allGuestsPerMinute: 100, allGuestsInFlight: 100 }, c.now);
  for (let i = 0; i < 3; i++) { const p = g.acquire("u1"); assert.ok(p.ok); p.release(); }
  const denied = g.acquire("u1");
  assert.strictEqual(denied.ok, false);
  assert.strictEqual(denied.reason, "user_minute");
  assert.ok(denied.retryAfterSec >= 1 && denied.retryAfterSec <= 60);
  // ほかの人は止めない
  assert.ok(g.acquire("u2").ok);
  c.add(61 * 1000);
  assert.ok(g.acquire("u1").ok, "1分たっても通らない");
});

test("1人1時間の上限", () => {
  const c = clock();
  const g = new GuestLimiter({ perUserPerMinute: 100, perUserPerHour: 5, allGuestsPerMinute: 100, allGuestsInFlight: 100 }, c.now);
  for (let i = 0; i < 5; i++) { const p = g.acquire("u1"); assert.ok(p.ok); p.release(); c.add(2 * 60 * 1000); }
  const denied = g.acquire("u1");
  assert.strictEqual(denied.reason, "user_hour");
  c.add(60 * 60 * 1000);
  assert.ok(g.acquire("u1").ok);
});

test("アカウントを作り直されても、匿名の全員ぶんの1分の上限で止まる", () => {
  const c = clock();
  const g = new GuestLimiter({ perUserPerMinute: 100, perUserPerHour: 100, allGuestsPerMinute: 4, allGuestsInFlight: 100 }, c.now);
  for (let i = 0; i < 4; i++) { const p = g.acquire(`new-${i}`); assert.ok(p.ok); p.release(); }
  const denied = g.acquire("new-99");
  assert.strictEqual(denied.ok, false);
  assert.strictEqual(denied.reason, "all_minute");
});

test("同時に処理する本数を超えたら止め、終われば通す。release は二度呼んでも一度だけ減らす", () => {
  const c = clock();
  const g = new GuestLimiter({ perUserPerMinute: 100, perUserPerHour: 100, allGuestsPerMinute: 100, allGuestsInFlight: 2 }, c.now);
  const a = g.acquire("u1");
  const b = g.acquire("u2");
  assert.ok(a.ok && b.ok);
  assert.strictEqual(g.acquire("u3").reason, "busy");
  a.release();
  a.release(); // finish と close の両方から呼ばれる
  assert.strictEqual(g.inFlight, 1);
  assert.ok(g.acquire("u3").ok);
  assert.strictEqual(g.acquire("u4").reason, "busy");
});

test("1時間より古い人は掃除される", () => {
  const c = clock();
  const g = new GuestLimiter({}, c.now);
  g.acquire("old").release();
  c.add(2 * 60 * 60 * 1000);
  g.acquire("new").release();
  assert.ok(!g.byUser.has("old"));
  assert.ok(g.byUser.has("new"));
});

test("サーバは匿名ログインのときだけ絞り、止めたら 429 と Retry-After を返す", () => {
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const at = server.indexOf("async function requireAuth");
  const body = server.slice(at, server.indexOf("\n}\n", at));
  assert.ok(/verifyIdToken/.test(body), "トークンを確かめていない");
  assert.ok(/isGuestToken\(req\.user\)/.test(body), "匿名かどうかを見ていない");
  assert.ok(/status\(429\)/.test(body), "止めたときに 429 を返していない");
  assert.ok(/Retry-After/.test(body), "Retry-After を付けていない");
  assert.ok(/res\.on\("finish", pass\.release\)/.test(body) && /res\.on\("close", pass\.release\)/.test(body),
    "処理が終わったときに数を戻していない");
});
