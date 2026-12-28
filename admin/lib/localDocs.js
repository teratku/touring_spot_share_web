"use strict";
/**
 * localDocs.js — 手元の文書（アプリと Web の2つの repo の .md など）を集めて、管理ツールの /docs に出す。
 *
 * ⚠️ 利用者の要望（2026-12-26）:「ローカルのみで動かすwebサイトにdocumentや各データの扱いなどまとめるようにしたい」。
 * ⚠️ **ファイルをその場で読む（写さない）。** 写すと、直した文書と画面の文がずれる。
 * ⚠️ **読んでよい場所は SOURCES に書いたところだけ。** promo/out には鍵（x-api/keys.json・stats/token_ga4.json など）が
 *    入っているので、フォルダごと足さないこと。画面から来た ID は、集めた一覧にあるものだけを開く
 *    （パスを組み立てて開かない＝「../」で外へ出られない）
 * ⚠️ 127.0.0.1 の管理ツール専用。public/ に置かないこと（配信すると、方針や数字の報告が公開される）
 */
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");

const WEB = path.join(__dirname, "..", "..");
const APP = process.env.APP_REPO || path.join(WEB, "..", "Xcode", "biketeilen_iOS_clean");
const VIDEO = path.join(WEB, "..", "動画編集");

/** 読んでよい場所。`dir` の中の `match` に合う名前だけ（`deep` のときは下のフォルダも） */
const SOURCES = [
  { root: "app", base: APP, dir: "docs", match: /\.(md|pdf)$/ },
  { root: "app", base: APP, dir: "", match: /^[A-Z_]+\.md$/ },
  { root: "app", base: APP, dir: "touringSpotShare", match: /^[A-Z_]+\.md$/ },
  { root: "app", base: APP, dir: "tools/promo", match: /\.md$/, deep: true },
  { root: "app", base: APP, dir: "promo/out/stats", match: /^season-notes\.md$/ },
  { root: "app", base: APP, dir: "promo/out/stats/reports", match: /\.md$/ },
  { root: "web", base: WEB, dir: "", match: /^[A-Z_]+\.md$/ },
  { root: "web", base: WEB, dir: "admin", match: /^README\.md$/ },
  { root: "web", base: WEB, dir: "assets-src", match: /^README\.md$/ },
  { root: "web", base: WEB, dir: "functions/shared", match: /^README\.md$/ },
  { root: "web", base: WEB, dir: "fastlane/metadata", match: /^README\.md$/ },
  { root: "video", base: VIDEO, dir: "", match: /^編集仕様\.md$/ },
];

const ROOT_LABELS = { app: "アプリの repo", web: "Web の repo", video: "動画編集フォルダ" };

/** 分類（上から見て最初に合ったもの）。⚠️ どれにも合わない新しい文書は「そのほか」に出る（黙って消えない） */
const GROUPS = [
  { key: "start", label: "更新履歴とコツ", match: /^(UPDATE_HISTORY|TIPS)\.md$/ },
  { key: "release", label: "リリースノート", match: /release-notes-/ },
  { key: "stats", label: "毎週の数字の報告", match: /promo\/out\/stats\// },
  { key: "mascot", label: "マスコット", match: /mascot/ },
  { key: "promo", label: "宣伝・ストア・動画", match: /tools\/promo\/|PROMOTION|ASO_APP_STORE|assets-src|fastlane|編集仕様/ },
  { key: "policy", label: "方針・考え方", match: /strategy-|jobs-to-be-done|first-use|competitor|PERSONA|todo-|アイデアメモ|APP_FEATURES|WEB_APP_SPEC/ },
  { key: "roads", label: "おすすめ道路", match: /fun-road|road-environment|road-feedback|census-|elevation-/ },
  { key: "route", label: "ルート生成・ナビ", match: /route|ROUTE|nav-|NAV_|highway|lane-|sapa|smart-ic|toll|valhalla|voicevox|ROUTING|SNAP_TO|record-and/ },
  { key: "spots", label: "スポット・投稿・ラリー", match: /spot|STAMP_RALLY|PLAN_/ },
  { key: "ride", label: "記録・振り返り・お知らせ", match: /ride-finish|weekend-nudge|year-recap/ },
  { key: "tools", label: "管理ツール・データの作り方", match: /README|japan-prefectures|GLOBAL_OSM/ },
  { key: "other", label: "そのほか", match: /./ },
];
/** 画面に並べる順 */
const GROUP_ORDER = ["start", "policy", "route", "roads", "spots", "ride", "tools", "promo", "mascot", "release", "stats", "other"];

/** 文書のページを開いたとき、最初に見せる文書 */
const FIRST_DOC = "web/UPDATE_HISTORY.md";

function groupOf(relPath) {
  return GROUPS.find((g) => g.match.test(relPath)).key;
}

/** 題（最初の「# 」の行。無ければファイル名） */
function titleOf(text, relPath) {
  const m = /^#\s+(.+?)\s*#*\s*$/m.exec(text || "");
  return m ? m[1].replace(/[*`]/g, "") : path.basename(relPath).replace(/\.(md|pdf)$/, "");
}

function filesIn(source) {
  const start = path.join(source.base, source.dir);
  const out = [];
  const walk = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; } // 無いフォルダは飛ばす
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;
      const full = path.join(dir, e.name);
      // ⚠️ シンボリックリンクは追わない（isFile / isDirectory はどちらも false）
      if (e.isDirectory() && source.deep) walk(full);
      else if (e.isFile() && source.match.test(e.name)) out.push(full);
    }
  };
  walk(start);
  return out;
}

/** 文書の一覧。ID は「app/docs/….md」の形 */
function listDocs(sources = SOURCES) {
  const seen = new Set();
  const docs = [];
  for (const source of sources) {
    for (const file of filesIn(source)) {
      const rel = path.relative(source.base, file).split(path.sep).join("/").normalize("NFC");
      const id = `${source.root}/${rel}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const stat = fs.statSync(file);
      const isPdf = /\.pdf$/.test(file);
      const text = isPdf ? "" : fs.readFileSync(file, "utf8");
      docs.push({ id, root: source.root, path: rel, file, base: source.base, kind: isPdf ? "pdf" : "md",
                  title: titleOf(text, rel), group: groupOf(rel), updatedAt: stat.mtimeMs, chars: text.length, text });
    }
  }
  return docs;
}

/** ID の文書（一覧に無ければ null）。⚠️ ID からパスを組み立てない */
function findDoc(id, sources = SOURCES) {
  const wanted = String(id || "").normalize("NFC");
  return listDocs(sources).find((d) => d.id === wanted) || null;
}

/** 文書の中の相対リンクが指すもの。{ doc } / { asset } / null（外・一覧に無い） */
function resolveLink(doc, href, docs) {
  const clean = decodeSafe(String(href).split("#")[0].split("?")[0]);
  if (!clean || /^[a-z][a-z0-9+.-]*:/i.test(clean) || clean.startsWith("/")) return null;
  const rel = path.posix.normalize(path.posix.join(path.posix.dirname(doc.path), clean)).normalize("NFC");
  // 文書の場所からの書き方と、repo の根からの書き方（docs/….md）の両方がある
  for (const candidate of [rel, path.posix.normalize(clean).normalize("NFC")]) {
    const found = docs.find((d) => d.root === doc.root && d.path === candidate);
    if (found) return { doc: found };
  }
  if (/\.(png|jpe?g|webp|gif|svg)$/i.test(rel) && !rel.startsWith("..")) return { asset: rel };
  return null;
}

/**
 * コードの形で書いた文書の名前（`docs/….md`・`touring_spot_share_web/PERSONA.md`・`admin/README.md`）が指す文書。無ければ null。
 * ⚠️ 名前だけ（`README.md`）は、同じ名前の文書が1つのときだけ
 */
function resolveMention(doc, text, docs) {
  if (!/^[^\s`]+\.(md|pdf)$/.test(text)) return null;
  const name = text.normalize("NFC").replace(/^(\.\/|~\/Documents\/)/, "");
  const web = /^touring_spot_share_web\/(.+)$/.exec(name), app = /^(?:Xcode\/)?biketeilen_iOS_clean\/(.+)$/.exec(name);
  const tries = web ? [["web", web[1]]] : app ? [["app", app[1]]] : [[doc.root, name], ["app", name], ["web", name]];
  for (const [root, rel] of tries) {
    const found = docs.find((d) => d.root === root && d.path === rel);
    if (found) return found === doc ? null : found;
  }
  const same = docs.filter((d) => d.path.split("/").pop() === name);
  return same.length === 1 && same[0] !== doc ? same[0] : null;
}

/**
 * 文書の中の画像の場所。⚠️ 文書と同じフォルダの下にある画像だけ（repo のどこでも開けるようにはしない）
 */
function assetFile(doc, rel) {
  const target = path.resolve(doc.base, String(rel || ""));
  const folder = path.dirname(doc.file);
  if (!/\.(png|jpe?g|webp|gif|svg)$/i.test(target)) return null;
  if (!target.startsWith(folder + path.sep)) return null;
  try { return fs.lstatSync(target).isFile() ? target : null; } catch (e) { return null; }
}

function decodeSafe(s) { try { return decodeURIComponent(s); } catch (e) { return s; } }

/** 文の中を探す。全部の言葉（空白区切り）を含む文書だけ。当たった行を3つまで付ける */
function searchDocs(query, docs) {
  const words = String(query || "").normalize("NFKC").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const flat = (s) => s.normalize("NFKC").toLowerCase();
  return docs.map((d) => {
    const title = flat(d.title), body = flat(d.text);
    if (!words.every((w) => title.includes(w) || body.includes(w))) return null;
    // ⚠️ 見せる行からは Markdown の印を落とす。題と同じ行は繰り返さない
    const lines = d.text.split("\n").filter((l) => words.some((w) => flat(l).includes(w)))
      .map((l) => l.replace(/^[\s#>|-]+/, "").replace(/[*`]/g, "").replace(/\s*\|\s*/g, "　").trim().slice(0, 140))
      .filter((l) => l && l !== d.title).slice(0, 3);
    const count = words.reduce((n, w) => n + body.split(w).length - 1, 0);
    return { doc: d, lines, score: (words.every((w) => title.includes(w)) ? 1000 : 0) + Math.min(count, 999) };
  }).filter(Boolean).sort((a, b) => b.score - a.score || b.doc.updatedAt - a.doc.updatedAt);
}

/**
 * 最後にコミットした日時（パス → ミリ秒）。⚠️ ファイルの日時はブランチの切り替えで変わるので、git の日付を先に使う。
 * まだコミットしていない文書はここに出ない（ファイルの日時を使う）
 */
function commitDates(base) {
  return new Promise((resolve) => {
    execFile("git", ["-c", "core.quotepath=false", "log", "--format=%x01%ct", "--name-only", "--", "*.md", "*.pdf"],
             { cwd: base, maxBuffer: 32 * 1024 * 1024 }, (error, stdout) => {
      const dates = new Map();
      if (error) return resolve(dates);
      let at = 0;
      for (const line of stdout.split("\n")) {
        if (line.startsWith("\x01")) at = Number(line.slice(1)) * 1000;
        else if (line && !dates.has(line.normalize("NFC"))) dates.set(line.normalize("NFC"), at);
      }
      resolve(dates);
    });
  });
}

/** アプリの repo がいまどのブランチか（どの版の文書を見ているかの目印）。読めなければ空 */
function branchName(base = APP) {
  try { return fs.readFileSync(path.join(base, ".git", "HEAD"), "utf8").trim().replace(/^ref: refs\/heads\//, ""); }
  catch (e) { return ""; }
}

module.exports = { SOURCES, GROUPS, GROUP_ORDER, FIRST_DOC, ROOT_LABELS, APP, WEB, groupOf, titleOf, listDocs, findDoc, resolveLink, resolveMention,
                   assetFile, searchDocs, commitDates, branchName };
