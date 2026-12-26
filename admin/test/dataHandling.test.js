"use strict";
/** データの扱いの表（/data）が、規則とコードから離れていないか */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const access = require("../lib/accessRules");
const { ROWS, FLOWS, NOTES, AREAS, withAccess, gaps } = require("../lib/dataHandling");
const { APP, WEB } = require("../lib/localDocs");

const rules = access.loadRules();

test("規則にある置き場は、すべて表に載っている（規則に無いものは載っていない）", () => {
  // ⚠️ 落ちたら: 新しい置き場を足したのに lib/dataHandling.js に書いていない。プライバシーポリシーも確かめること
  assert.deepEqual(gaps(rules), { missing: [], unknown: [] });
});

test("規則を読めている（よく知っている置き場の、読める人・書ける人）", () => {
  const of = (kind, name) => access.levels(rules[kind].get(name));
  assert.deepEqual(of("firestore", "route_backups"), { read: "self", write: "self" });
  assert.deepEqual(of("firestore", "shared_routes"), { read: "anyone", write: "signedIn" });
  assert.deepEqual(of("firestore", "road_completion"), { read: "anyone", write: "self" });
  assert.deepEqual(of("firestore", "referralRewardEvents"), { read: "server", write: "server" });
  assert.deepEqual(of("firestore", "user_feedback"), { read: "dev", write: "signedIn" });
  assert.deepEqual(of("storage", "route_backups"), { read: "self", write: "self" });
  assert.deepEqual(of("storage", "Json"), { read: "anyone", write: "server" });
});

test("規則の読み取り: 入れ子・コメント・本人が消すだけの許し", () => {
  const text = `service cloud.firestore { match /databases/{database}/documents {
    function isOwner(uid) { return request.auth.uid == uid; }
    // match /old/{id} { allow read: if true; }
    match /a/{uid} { allow read: if true; allow write: if isOwner(uid);
      match /b/{id} { allow read, delete: if isOwner(uid); allow create, update: if false; } }
    match /{path=**}/c/{id} { allow read: if request.auth.uid == resource.data.userID; }
  } }`;
  const map = access.byName(text, access.FIRESTORE_PREFIX);
  assert.deepEqual([...map.keys()], ["a", "c"]);
  assert.deepEqual(map.get("a").map((e) => e.path), ["/a/{uid}", "/a/{uid}/b/{id}"]);
  assert.deepEqual(access.levels(map.get("a").slice(1)), { read: "self", write: "server" });
  assert.deepEqual(access.levels(map.get("c")), { read: "self", write: "server" });
});

test("行の ID は重ならず、流れ・注意・分類から指す先がある", () => {
  const ids = ROWS.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const x of [...FLOWS, ...NOTES]) for (const id of x.rows) assert.ok(ids.includes(id), `${x.id} → ${id}`);
  for (const r of ROWS) {
    assert.ok(AREAS.some((a) => a.key === r.area), r.id);
    for (const key of ["name", "what", "when", "ends", "policy"]) assert.ok(r[key], `${r.id} の ${key}`);
    assert.ok(r.places.length && r.code.length, r.id);
  }
});

test("Firestore と Storage の行には、規則から読める人が付く（端末の行には付かない）", () => {
  for (const r of withAccess(rules, access)) for (const p of r.places) {
    assert.equal(Boolean(p.read && p.conditions.length), ["firestore", "storage"].includes(p.kind), `${r.id} ${p.path}`);
  }
});

test("コードの場所が実際にある", (t) => {
  // アプリの repo は隣にあるときだけ見る
  const bases = { app: APP, web: WEB };
  if (!fs.existsSync(APP)) { t.diagnostic("アプリの repo が無いので Web の分だけ"); delete bases.app; }
  for (const x of [...ROWS, ...NOTES]) for (const c of x.code) {
    const [root, rel] = [c.slice(0, c.indexOf(":")), c.slice(c.indexOf(":") + 1).replace(/（.*$/, "")];
    assert.ok(["app", "web"].includes(root), c);
    if (bases[root]) assert.ok(fs.existsSync(path.join(bases[root], rel)), `${x.id}: ${c}`);
  }
});

test("メールアドレスや利用者の ID を書いていない", () => {
  const text = fs.readFileSync(path.join(__dirname, "../lib/dataHandling.js"), "utf8");
  assert.equal(/[\w.+-]+@[\w-]+\.\w+/.test(text), false);
  assert.equal(/\b[A-Za-z0-9]{28}\b/.test(text.replace(/[\w/.]*\.(swift|js|html)/g, "")), false);
});
