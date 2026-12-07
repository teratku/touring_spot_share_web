"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const nav = require("../lib/navReadings");

/**
 * ナビの音声の読み替えの表（開発者が足す・アプリへ配る・設計書 app repo docs/nav-spoken-reading-plan.md）。
 * 利用者の報告（2026-12-07）「ナビの音声案内で地名や道路名、交差点名などが言い間違いが発生する」→ 判断「B 読み替えの表をサーバから配る」。
 */

test("読みは平仮名にそろえ、おかしな行は理由を付けて捨てる", () => {
  const { words, errors } = nav.normalize({
    " 神鍋高原 ": "カンナベ こうげん",
    "えびな": "えびな",          // 仮名だけ → 要らない
    "圏央道": "kenoudou",        // 仮名でない
    "": "から",
  });
  assert.deepStrictEqual(words, { "神鍋高原": "かんなべこうげん" });
  assert.strictEqual(errors.length, 3);
  assert.ok(errors.some((e) => e.includes("仮名だけ")));
  assert.ok(errors.some((e) => e.includes("仮名ではありません")));
});

test("文に当てるのは長い語から（アプリの NavSpokenReading.apply と同じ）", () => {
  const words = { "東名": "とうめい", "東名阪": "とうめいはん", "神戸": "かんべ" };
  assert.strictEqual(nav.apply("東名阪方面、東名です", words), "とうめいはん方面、とうめいです");
  assert.strictEqual(nav.apply("信号を右です", words), "信号を右です");
});

test("手元に保存して読み戻せる・配信の中身は語の数と時刻つき", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "navreadings-")), "nav-readings.json");
  const now = new Date("2026-12-07T12:00:00Z");
  const saved = nav.write({ "圏央道": "ケンオウドウ" }, file, now);
  assert.deepStrictEqual(saved.words, { "圏央道": "けんおうどう" });
  assert.deepStrictEqual(nav.read(file), { words: { "圏央道": "けんおうどう" }, updatedAt: "2026-12-07T12:00:00.000Z" });
  assert.deepStrictEqual(nav.read(path.join(path.dirname(file), "無い.json")), { words: {}, updatedAt: null });
  assert.deepStrictEqual(nav.toDoc({ "圏央道": "けんおうどう" }, now),
    { words: { "圏央道": "けんおうどう" }, count: 1, updatedAt: "2026-12-07T12:00:00.000Z" });
  assert.strictEqual(nav.COLLECTION, "nav_readings");
  assert.strictEqual(nav.DOC, "current");
});

test("管理ツールの画面と窓口・Firestore の規則（誰でも読める・書けるのは管理ツールだけ）", () => {
  const root = path.join(__dirname, "..", "..");
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  assert.ok(server.includes('app.get("/readings", (_req, res) => sendHtml(res, "nav-readings.html"));'));
  assert.ok(server.includes('execFile("say", ["-v", "Kyoko", spoken]'), "シェルを通さずに読ませていない");
  const rules = fs.readFileSync(path.join(root, "firestore.rules"), "utf8");
  assert.ok(rules.includes("match /nav_readings/{id}          { allow read: if true; allow write: if false; }"), "規則が無い（アプリが読めない）");
});
