"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { publishDueBlogs } = require("../blogSchedule");

/**
 * ブログの予約投稿（blogSchedule.js・2026-11-28）。
 * 時刻が来た予約だけを公開にし、createdAt を公開の日時にそろえる。
 */

const ts = (d) => ({ toDate: () => d });
const SERVER = { server: true };
const FieldValue = { serverTimestamp: () => SERVER };

/** status で引くと docs を返し、update を記録する偽の Firestore */
function fakeDb(posts) {
  const updates = {};
  return {
    updates,
    collection(name) {
      assert.strictEqual(name, "blog_posts");
      return {
        where(field, op, value) {
          assert.deepStrictEqual([field, op], ["status", "=="]);
          const docs = Object.entries(posts).filter(([, d]) => d.status === value).map(([id, d]) => ({
            id, data: () => d, ref: { update: async (u) => { updates[id] = u; } },
          }));
          return { get: async () => ({ size: docs.length, docs }) };
        },
      };
    },
  };
}

test("時刻が来た予約だけを公開にし、createdAt を publishAt にする", async () => {
  const now = new Date("2026-11-29T09:05:00Z");
  const due = new Date("2026-11-29T09:05:00Z");
  const later = new Date("2026-11-29T09:15:00Z");
  const db = fakeDb({
    a: { status: "scheduled", publishAt: ts(due) },
    b: { status: "scheduled", publishAt: ts(later) },
    c: { status: "draft", publishAt: ts(due) },
    d: { status: "scheduled" },   // 日時の無い予約は出さない
  });
  const r = await publishDueBlogs(db, FieldValue, now);
  assert.deepStrictEqual(r.published, ["a"], "まだ来ていない・下書き・日時が無いものまで公開にした");
  assert.strictEqual(r.scheduled, 3);
  assert.strictEqual(db.updates.a.status, "published");
  assert.strictEqual(db.updates.a.createdAt.toDate(), due, "一覧の並びが予約を入れた日のままになる");
  assert.strictEqual(db.updates.a.updatedAt, SERVER);
});

test("予約が無ければ何も書かない", async () => {
  const db = fakeDb({ x: { status: "published" } });
  const r = await publishDueBlogs(db, FieldValue, new Date());
  assert.deepStrictEqual(r.published, []);
  assert.deepStrictEqual(db.updates, {});
});
