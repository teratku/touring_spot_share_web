"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const {
  STALE_DAYS, MAX_DELETE_PER_RUN, DELETE_ENABLED,
  isGuestAccount, lastUsedMs, pickStaleGuests, sweepGuestAccounts,
} = require("../guestCleanup");

/**
 * 経路サーバのためだけの匿名のアカウントの片付け（guestCleanup.js・2026-12-05）。
 * 最後に使ってから90日たった匿名だけを消す。ログインの方法が付いているアカウントは、どれだけ使っていなくても消さない。
 */

const NOW = Date.parse("2026-12-07T20:00:00Z");
const daysAgo = (d) => new Date(NOW - d * 24 * 60 * 60 * 1000).toUTCString();

/** 匿名（最後に使ったのが days 日前） */
const guest = (uid, days, extra = {}) => ({
  uid, providerData: [],
  metadata: { creationTime: daysAgo(days + 10), lastSignInTime: daysAgo(days + 10), lastRefreshTime: daysAgo(days) },
  ...extra,
});
/** ログインしている人（Apple・Google・メールなど） */
const member = (uid, days, providerId = "apple.com") => ({
  uid, email: `${uid}@example.com`, providerData: [{ providerId, uid }],
  metadata: { creationTime: daysAgo(days), lastSignInTime: daysAgo(days), lastRefreshTime: daysAgo(days) },
});

/** listUsers を pageSize 件ずつ返し、deleteUsers を記録する偽の Auth */
function fakeAuth(users, pageSize = 1000) {
  const deleted = [];
  return {
    deleted,
    listCalls: 0,
    async listUsers(max, pageToken) {
      this.listCalls += 1;
      assert.ok(max <= 1000);
      const start = pageToken ? Number(pageToken) : 0;
      const end = start + pageSize;
      return { users: users.slice(start, end), pageToken: end < users.length ? String(end) : undefined };
    },
    async deleteUsers(uids) {
      assert.ok(uids.length <= 1000, "deleteUsers に1000件より多く渡している");
      deleted.push([...uids]);
      return { successCount: uids.length, failureCount: 0 };
    },
  };
}

test("匿名はログインの方法が無く、メールも電話番号も無いアカウントだけ", () => {
  assert.strictEqual(isGuestAccount(guest("g", 1)), true);
  assert.strictEqual(isGuestAccount(member("m", 1)), false);
  assert.strictEqual(isGuestAccount(member("p", 1, "password")), false);
  assert.strictEqual(isGuestAccount(guest("e", 1, { email: "x@example.com" })), false, "メールがあるのに匿名と見ている");
  assert.strictEqual(isGuestAccount(guest("t", 1, { phoneNumber: "+810000000000" })), false);
  assert.strictEqual(isGuestAccount({ uid: "x" }), false, "providerData が分からないのに匿名と見ている");
});

test("最後に使った時刻はトークンの取り直し・ログイン・作った時刻のいちばん新しいもの", () => {
  const u = { metadata: { creationTime: daysAgo(200), lastSignInTime: daysAgo(200), lastRefreshTime: daysAgo(3) } };
  assert.strictEqual(lastUsedMs(u), Date.parse(daysAgo(3)), "ずっと使っている匿名を、作った日で消してしまう");
  assert.strictEqual(lastUsedMs({ metadata: { creationTime: daysAgo(5) } }), Date.parse(daysAgo(5)));
  assert.ok(Number.isNaN(lastUsedMs({ metadata: {} })));
  assert.ok(Number.isNaN(lastUsedMs({})));
});

test("90日たった匿名だけを古い順に選び、ログインしている人は何年使っていなくても選ばない", () => {
  const users = [
    guest("recent", 10),
    guest("edge", STALE_DAYS),
    guest("old", 200),
    guest("mid", 60),
    guest("unknown", 0, { metadata: {} }),
    member("sleepyMember", 900),
  ];
  const r = pickStaleGuests(users, NOW);
  assert.strictEqual(r.guests, 5);
  assert.deepStrictEqual(r.stale.map((s) => s.uid), ["old", "edge"]);
  assert.deepStrictEqual(r.buckets, { under30: 1, under90: 1, over90: 2 });
});

test("決める前は数えるだけで、消さない", async () => {
  assert.strictEqual(DELETE_ENABLED, false,
    "消すのを始めるのは利用者が数を見て決めてから（決めたらこの試験も直す）");
  const auth = fakeAuth([guest("old", 200), member("m", 900)]);
  const r = await sweepGuestAccounts(auth, { now: NOW });
  assert.deepStrictEqual(auth.deleted, [], "数えるだけのはずが消している");
  assert.strictEqual(r.dryRun, true);
  assert.strictEqual(r.stale, 1);
  assert.strictEqual(r.deleted, 0);
});

test("消すときは候補だけを消し、ログインしている人には触らない", async () => {
  const auth = fakeAuth([guest("old", 200), guest("recent", 5), member("m", 900)]);
  const r = await sweepGuestAccounts(auth, { now: NOW, deleteEnabled: true });
  assert.deepStrictEqual(auth.deleted, [["old"]]);
  assert.strictEqual(r.deleted, 1);
  assert.strictEqual(r.failed, 0);
  assert.strictEqual(r.dryRun, false);
});

test("一覧はページを全部たどる", async () => {
  const users = [];
  for (let i = 0; i < 25; i++) users.push(i % 5 === 0 ? member(`m${i}`, 900) : guest(`g${i}`, 100 + i));
  const auth = fakeAuth(users, 10);
  const r = await sweepGuestAccounts(auth, { now: NOW });
  assert.strictEqual(auth.listCalls, 3);
  assert.strictEqual(r.users, 25);
  assert.strictEqual(r.guests, 20);
  assert.strictEqual(r.stale, 20);
});

test("1回に消すのは上限まで・古い順・1000件ずつ間をあけて", async () => {
  const users = [];
  for (let i = 0; i < 2500; i++) users.push(guest(`g${i}`, 100 + (i % 300)));
  const auth = fakeAuth(users);
  const waits = [];
  const r = await sweepGuestAccounts(auth, {
    now: NOW, deleteEnabled: true, maxDelete: 2100, wait: async (ms) => { waits.push(ms); },
  });
  assert.deepStrictEqual(auth.deleted.map((c) => c.length), [1000, 1000, 100]);
  assert.strictEqual(r.deleted, 2100);
  assert.strictEqual(r.stale, 2500);
  assert.deepStrictEqual(waits, [1100, 1100], "deleteUsers を続けて呼んでいる（1秒に1回まで）");
  // 古い順（最後に使ったのが前のもの）から消す
  const first = auth.deleted[0][0];
  assert.strictEqual(users.find((u) => u.uid === first).metadata.lastRefreshTime, daysAgo(399));
  assert.strictEqual(MAX_DELETE_PER_RUN, 1000);
});

test("index.js に週1回の関数として登録している", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8");
  assert.match(src, /exports\.cleanupGuestAccounts = onSchedule\(/);
  assert.match(src, /schedule: "every monday 05:00", timeZone: "Asia\/Tokyo"/);
  assert.match(src, /sweepGuestAccounts\(admin\.auth\(\)\)/);
});
