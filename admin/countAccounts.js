#!/usr/bin/env node
/**
 * admin/countAccounts.js
 *
 * Firebase の認証の一覧を読んで、アカウントの「数」だけを JSON で標準出力に出す（本番は読むだけ）。
 * 毎週の数字（アプリの repo の tools/stats/weekly.py fetch）が呼ぶ。
 *
 * ⚠️ 利用者 2026-12-12「アカウントの数を取る」。文書「最初の体験の調査と対策」（12/4）の
 *    「アカウントの数を数えるときは匿名を除く」に合わせる
 * ⚠️ 出すのは数だけ。uid・メール・名前は出さない・どこにも書かない
 * ⚠️ 匿名（ログインしていない人が経路サーバに頼むときだけ作る routeGuest）は分けて数える。
 *    見分け方は functions/guestCleanup.js の isGuestAccount と同じものを使う（片方だけ変えない）
 * ⚠️ 開発者のアカウントは --exclude-uids-from でアプリの InternalUsers.swift を渡して外す。
 *    一覧はここに写さない（読むたびにファイルから取る）
 * ⚠️ 退会した人は一覧に残らないので、過去の週の「作った人」は今も残っている人だけになる
 *
 * 使い方: node admin/countAccounts.js [--exclude-uids-from <InternalUsers.swift>]
 */
"use strict";

const fs = require("fs");
const path = require("path");
const admin = require("firebase-admin");
const { isGuestAccount, lastUsedMs } = require("../functions/guestCleanup.js");

const PROJECT_ID = "biketeilen";
const DAY_MS = 24 * 60 * 60 * 1000;
const JST_MS = 9 * 60 * 60 * 1000;

function arg(name) { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; }

/** InternalUsers.swift の userIDs の中の文字列だけを拾う */
function readExcludedUids(file) {
  if (!file) return new Set();
  const src = fs.readFileSync(file, "utf8");
  const block = src.split("userIDs")[1] || "";
  const body = block.slice(block.indexOf("["), block.indexOf("]") + 1);
  return new Set([...body.matchAll(/"([A-Za-z0-9]{20,})"/g)].map((m) => m[1]));
}

/** ログインの方法（いくつも付いていれば Apple → Google → メールの順で1つ） */
function kindOf(user) {
  const ids = (user.providerData || []).map((p) => p.providerId);
  if (ids.includes("apple.com")) return "apple";
  if (ids.includes("google.com")) return "google";
  if (ids.includes("password")) return "password";
  return "other";
}

/** 日本時間の日付（YYYY-MM-DD）と、その週の月曜 */
function jstDay(ms) { return new Date(ms + JST_MS).toISOString().slice(0, 10); }
function mondayOf(day) {
  const d = new Date(day + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

function summarize(users, excluded, nowMs) {
  const blank = () => ({ apple: 0, google: 0, password: 0, other: 0, guest: 0 });
  const out = {
    excludedDevelopers: 0,
    weeks: {}, months: {},
    now: { ...blank(), accounts: 0 },
    usedWithin: { 7: { accounts: 0, guest: 0 }, 30: { accounts: 0, guest: 0 } },
  };
  for (const u of users) {
    if (excluded.has(u.uid)) { out.excludedDevelopers += 1; continue; }
    const kind = isGuestAccount(u) ? "guest" : kindOf(u);
    out.now[kind] += 1;
    if (kind !== "guest") out.now.accounts += 1;
    const created = Date.parse((u.metadata || {}).creationTime || "");
    if (Number.isFinite(created)) {
      const day = jstDay(created);
      (out.weeks[mondayOf(day)] ||= blank())[kind] += 1;
      (out.months[day.slice(0, 7)] ||= blank())[kind] += 1;
    }
    const used = lastUsedMs(u);
    for (const days of [7, 30]) {
      if (Number.isFinite(used) && nowMs - used <= days * DAY_MS) out.usedWithin[days][kind === "guest" ? "guest" : "accounts"] += 1;
    }
  }
  return out;
}

async function listAll(auth) {
  const users = [];
  let pageToken;
  do {
    const page = await auth.listUsers(1000, pageToken);
    users.push(...page.users);
    pageToken = page.pageToken;
  } while (pageToken);
  return users;
}

async function main() {
  const keyPath = path.join(__dirname, "serviceAccount.json");
  admin.initializeApp({ projectId: PROJECT_ID,
    credential: fs.existsSync(keyPath) ? admin.credential.cert(require(keyPath)) : admin.credential.applicationDefault() });
  const excluded = readExcludedUids(arg("--exclude-uids-from"));
  const users = await listAll(admin.auth());
  const nowMs = Date.now();
  process.stdout.write(JSON.stringify({ fetchedAt: new Date(nowMs).toISOString(), ...summarize(users, excluded, nowMs) }) + "\n");
}

if (require.main === module) {
  main().catch((e) => { console.error(e.message || e); process.exit(1); });
}

module.exports = { readExcludedUids, kindOf, mondayOf, jstDay, summarize };
