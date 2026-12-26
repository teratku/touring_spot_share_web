"use strict";
/**
 * accessRules.js — firestore.rules・storage.rules を読み、「誰が読めるか・書けるか」を取り出す（/data だけが使う）。
 *
 * ⚠️ 画面の「読める人・書ける人」は手で書かず、ここで規則から作る（規則を変えたのに表が古いまま、を防ぐ）。
 * ⚠️ 本物の判定ではない（見出し用）。条件の全文は `condition` をそのまま画面に出す
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");

/** 行コメントを落とす（規則の文字列に // は出てこない） */
const withoutComments = (text) => text.split("\n").map((l) => l.replace(/\/\/.*$/, "")).join("\n");

/** match の入れ子をほどき、[{ path, allows: [{ ops, condition }] }] にする */
function parseRules(text) {
  const src = withoutComments(text);
  const out = [];
  const stack = [];
  const token = /match\s+(\/\S+)\s*\{|allow\s+([a-z,\s]+?)\s*(?::\s*if\s+([^;]+))?;|[{}]/g;
  let m;
  while ((m = token.exec(src))) {
    if (m[1]) {
      const parent = [...stack].reverse().find(Boolean);
      const entry = { path: (parent ? parent.path : "") + m[1], allows: [] };
      out.push(entry);
      stack.push(entry);
    } else if (m[2]) {
      const entry = [...stack].reverse().find(Boolean);
      if (entry) entry.allows.push({ ops: m[2].split(",").map((s) => s.trim()).filter(Boolean), condition: (m[3] || "true").replace(/\s+/g, " ").trim() });
    } else if (m[0] === "{") stack.push(null);
    else stack.pop();
  }
  return out.filter((e) => e.allows.length);
}

/** 条件の強さ（ゆるい順） */
const LEVELS = ["anyone", "signedIn", "self", "dev", "server"];
const LEVEL_LABELS = { anyone: "誰でも（ログインしていなくても）", signedIn: "ログインした人なら誰でも", self: "本人だけ", dev: "開発者だけ", server: "サーバと管理ツールだけ" };

function levelOf(condition) {
  if (condition === "false") return "server";
  if (/isOwner\(|request\.auth\.uid/.test(condition)) return "self";
  if (/isDev\(\)/.test(condition)) return "dev";
  if (/signedIn\(\)/.test(condition)) return "signedIn";
  return "anyone";
}

const READ = new Set(["read", "get", "list"]);

/** 1つの置き場の、いちばんゆるい読み・書き。{ read, write } */
function levels(entries) {
  let read = "server", write = "server";
  for (const e of entries) for (const a of e.allows) {
    const level = levelOf(a.condition);
    if (a.ops.some((o) => READ.has(o)) && LEVELS.indexOf(level) < LEVELS.indexOf(read)) read = level;
    // ⚠️ 消すだけの許し（本人の後片付け）は「書ける」に数えない
    if (a.ops.some((o) => !READ.has(o) && o !== "delete") && LEVELS.indexOf(level) < LEVELS.indexOf(write)) write = level;
  }
  return { read, write };
}

/** 規則のいちばん上の名前（users/{uid}/… → users）。⚠️ どこにでも効く決まり（{path=**}/yaehCount）は配下の名前で数える */
function topName(rulePath, prefix) {
  const rest = rulePath.slice(prefix.length).split("/").filter(Boolean);
  return rest.find((s) => !s.startsWith("{")) || null;
}

const FIRESTORE_PREFIX = "/databases/{database}/documents";
const STORAGE_PREFIX = "/b/{bucket}/o";

/** 置き場の名前 → 規則（Firestore） */
function byName(text, prefix) {
  const map = new Map();
  for (const e of parseRules(text)) {
    if (!e.path.startsWith(prefix)) continue;
    const name = topName(e.path, prefix);
    if (!name) continue;
    if (!map.has(name)) map.set(name, []);
    map.get(name).push({ path: e.path.slice(prefix.length), allows: e.allows });
  }
  return map;
}

/** いまの規則（ファイルをその場で読む） */
function loadRules(root = ROOT) {
  return { firestore: byName(fs.readFileSync(path.join(root, "firestore.rules"), "utf8"), FIRESTORE_PREFIX),
           storage: byName(fs.readFileSync(path.join(root, "storage.rules"), "utf8"), STORAGE_PREFIX) };
}

module.exports = { parseRules, levelOf, levels, byName, loadRules, LEVELS, LEVEL_LABELS, FIRESTORE_PREFIX, STORAGE_PREFIX };
