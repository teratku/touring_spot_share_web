"use strict";
/**
 * navReadings.js — ナビの音声の「読み替えの表」（開発者が足す・アプリへ配る）。
 *
 * 利用者の報告（2026-12-07）「ナビの音声案内で地名や道路名、交差点名などが言い間違いが発生する」→
 * 判断「B 読み替えの表をサーバから配る」（版を出さずに交差点名などを直せる）。設計書 app repo `docs/nav-spoken-reading-plan.md`。
 *
 * 流れ: 管理ツール `/readings`（`public/nav-readings.html`）で足す → 手元の `data/nav-readings.json` →
 *   「配信」で Firestore `nav_readings/current`（{ words, count, updatedAt }）→ アプリが起動時と、裏から戻ったとき（6時間ごと）に読む（`NavReadingStore`）。
 * ⚠️ アプリは この表 ＞ 経路の OSM の読み（`spokenReadings.js`）＞ アプリに入っている表（`NavSpokenReading.builtIn`）の順に優先する。
 *    OSM の読みが間違っているときも、ここに足せば直る
 * ⚠️ 読みは平仮名にそろえる（片仮名は平仮名へ・空白は取る）。仮名だけの語は足さない（読み違えない）
 */
const fs = require("fs");
const path = require("path");

const FILE = path.join(__dirname, "..", "data", "nav-readings.json");
/** Firestore の置き場（アプリが読む・規則は読むだけ） */
const COLLECTION = "nav_readings";
const DOC = "current";
/** 語の上限（Firestore の文書は 1MB まで・アプリは毎回の読み上げで全部を見る） */
const MAX_WORDS = 3000;

const KANA_ONLY = /^[ぁ-ゖァ-ヺー・]+$/;
const READING_OK = /^[ぁ-ゖー・0-9０-９]+$/;

function hira(s) {
  const t = String(s || "").replace(/[\s　]+/g, "");
  return [...t].map((c) => (c >= "ァ" && c <= "ヶ" ? String.fromCharCode(c.charCodeAt(0) - 0x60) : c)).join("");
}

/**
 * 表を確かめてそろえる。おかしな行は捨てて理由を返す
 * @returns {{ words: Object<string,string>, errors: string[] }}
 */
function normalize(words) {
  const out = {};
  const errors = [];
  for (const [rawWord, rawReading] of Object.entries(words || {})) {
    const word = String(rawWord || "").trim();
    const reading = hira(rawReading);
    if (!word) { errors.push("語が空の行を捨てました"); continue; }
    if (KANA_ONLY.test(word)) { errors.push(`「${word}」は仮名だけなので要りません`); continue; }
    if (!reading || !READING_OK.test(reading)) { errors.push(`「${word}」の読み「${rawReading}」が仮名ではありません`); continue; }
    out[word] = reading;
  }
  const keys = Object.keys(out).sort((a, b) => a.localeCompare(b, "ja"));
  if (keys.length > MAX_WORDS) errors.push(`${MAX_WORDS} 語を超えた分は捨てました`);
  const sorted = {};
  for (const k of keys.slice(0, MAX_WORDS)) sorted[k] = out[k];
  return { words: sorted, errors };
}

function read(file = FILE) {
  try {
    const json = JSON.parse(fs.readFileSync(file, "utf8"));
    return { words: normalize(json.words).words, updatedAt: json.updatedAt || null };
  } catch (_) {
    return { words: {}, updatedAt: null };
  }
}

function write(words, file = FILE, now = new Date()) {
  const { words: clean, errors } = normalize(words);
  const body = { words: clean, updatedAt: now.toISOString() };
  fs.writeFileSync(file, JSON.stringify(body, null, 2) + "\n");
  return { ...body, errors };
}

/** 文に表を当てる（長い語から・アプリの `NavSpokenReading.apply` と同じ） */
function apply(text, words) {
  const keys = Object.keys(words || {}).filter((w) => w && String(text).includes(w))
    .sort((a, b) => (b.length - a.length) || (a < b ? -1 : a > b ? 1 : 0));
  let out = String(text);
  for (const w of keys) if (out.includes(w)) out = out.split(w).join(words[w]);
  return out;
}

/** Firestore に書く中身 */
function toDoc(words, now = new Date()) {
  const { words: clean } = normalize(words);
  return { words: clean, count: Object.keys(clean).length, updatedAt: now.toISOString() };
}

module.exports = { FILE, COLLECTION, DOC, MAX_WORDS, hira, normalize, read, write, apply, toDoc };
