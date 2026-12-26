"use strict";
/**
 * お試しの指定（lib/testTier.js・画面 public/user-lookup.html）。
 * ⚠️ 利用者の要望（2026-12-26）: 強制で上位にしている人にも、無料の使い心地を試してもらう。
 * ⚠️ 本番に書く口なので、書く欄が testTier だけであること・打ち間違いで書かないことを見張る
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const T = require("../lib/testTier");
const { INTERNAL_USER_IDS, FORCED_PRODUCT_ID } = require("../../service/lib/webAccess");

const DELETE = Symbol("delete"), NOW = Symbol("now");
const FieldValue = { delete: () => DELETE, serverTimestamp: () => NOW };
const [internal] = [...INTERNAL_USER_IDS];
const PAID = "PaidPersonPaidPersonPaidPers", FREE = "FreePersonFreePersonFreePers";

function fakeDb(seed) {
  const store = JSON.parse(JSON.stringify(seed)); const writes = [];
  const snap = (c, id) => ({ id, exists: !!(store[c] && store[c][id]), data: () => store[c] && store[c][id] });
  return { store, writes, collection: (c) => ({
    doc: (id) => ({ get: async () => snap(c, id), set: async (v, opt) => {
      writes.push({ c, id, v, opt });
      const d = (store[c] = store[c] || {})[id] = { ...(opt && opt.merge ? store[c][id] : {}) };
      for (const [k, x] of Object.entries(v)) { if (x === DELETE) delete d[k]; else d[k] = x === NOW ? "いま" : x; }
    } }),
    where: (f, op, vals) => ({ get: async () => { assert.deepStrictEqual([c, f, op], ["subscriptions", "testTier", "in"]);
      return { docs: Object.keys(store[c] || {}).filter((id) => vals.includes(store[c][id][f])).map((id) => snap(c, id)) }; } }),
  }) };
}
const seed = () => ({
  userInfo: { [internal]: { userName: "名簿の人" }, [PAID]: { userName: "払った人" }, [FREE]: { userName: "無料の人" } },
  subscriptions: { [internal]: { tier: "pro", isSubscribed: true, productID: FORCED_PRODUCT_ID }, [PAID]: { tier: "plus", isSubscribed: true, productID: "biketeilen_plus_monthly" } },
});

test("名簿の人を無料にし、指定なしに戻すと Pro に戻る。書くのは指定の欄だけ", async () => {
  const db = fakeDb(seed());
  const before = T.describe(internal, db.store.userInfo[internal], db.store.subscriptions[internal]);
  assert.deepStrictEqual([before.effective, before.paid, before.testTier, before.internal], ["pro", "free", null, true]);
  const off = await T.setTestTier(db, FieldValue, internal, "free");
  assert.deepStrictEqual([off.effective, off.testTier], ["free", "free"]);
  const back = await T.setTestTier(db, FieldValue, internal, null);
  assert.deepStrictEqual([back.effective, back.testTier], ["pro", null]);
  assert.strictEqual(db.writes.length, 2);
  for (const w of db.writes) {
    assert.strictEqual(w.c, "subscriptions"); assert.deepStrictEqual(w.opt, { merge: true }, "ほかの欄を消す書き方");
    assert.deepStrictEqual(Object.keys(w.v).sort(), ["testTier", "testTierUpdatedAt"], "加入そのものに触れた");
  }
  assert.deepStrictEqual(db.store.subscriptions[internal], seed().subscriptions[internal], "元の記録が変わった");
});

test("本当に加入している人は、無料にしても下がらない。記録の無い人にも指定できる", async () => {
  const db = fakeDb(seed());
  assert.deepStrictEqual((({ effective, paid, testTier }) => ({ effective, paid, testTier }))(await T.setTestTier(db, FieldValue, PAID, "free")), { effective: "plus", paid: "plus", testTier: "free" });
  assert.strictEqual((await T.setTestTier(db, FieldValue, FREE, "pro")).effective, "pro");
});

test("打ち間違い・知らない人・知らない指定では書かない", async () => {
  const db = fakeDb(seed());
  for (const [uid, tier, status] of [["a/b/c/d/e/f/g", "free", 400], ["", "free", 400], ["NobodyNobodyNobodyNobodyNobo", "free", 404], [FREE, "gold", 400], [FREE, undefined, 400]]) {
    await assert.rejects(T.setTestTier(db, FieldValue, uid, tier), (e) => e.status === status, `${uid} ${tier}`);
  }
  assert.strictEqual(db.writes.length, 0);
});

test("一覧は、名簿の人と指定のある人だけ。指定のある人が先", async () => {
  const db = fakeDb(seed());
  await T.setTestTier(db, FieldValue, FREE, "plus");
  const items = await T.listTestTiers(db);
  assert.strictEqual(items[0].uid, FREE);
  assert.deepStrictEqual(items.map((x) => x.uid).sort(), [FREE, ...INTERNAL_USER_IDS].sort());
  assert.ok(!items.some((x) => x.uid === PAID));
});

test("窓口と画面: 書くのは PUT だけ・押す前に確かめる・名簿を写していない", () => {
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  assert.ok(server.includes('app.put("/api/test-tiers/:uid"') && server.includes('app.get("/api/test-tiers"'));
  assert.ok(!/app\.(post|delete)\("\/api\/test-tiers/.test(server));
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "user-lookup.html"), "utf8");
  assert.ok(html.indexOf("if (!confirm(") > 0 && html.indexOf("if (!confirm(") < html.indexOf("method: 'PUT'"), "確かめずに本番へ書く");
  for (const uid of INTERNAL_USER_IDS) {
    for (const f of ["lib/testTier.js", "public/user-lookup.html"]) assert.ok(!fs.readFileSync(path.join(__dirname, "..", f), "utf8").includes(uid), f + " に名簿を写した");
  }
});
