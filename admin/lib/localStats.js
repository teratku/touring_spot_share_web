"use strict";
/**
 * localStats.js — 「数字」のページ（/stats）に出す、毎週の数字と精査。
 *
 * ⚠️ 利用者の要望（2026-12-26）「数値解析した結果なども表示できるようにしたい」。
 * ⚠️ **ここで数え直さないこと。** 計算はアプリの repo の `tools/stats/weekly.py series`（毎週の報告と同じ関数）にさせる。
 *    ここで書くと、報告とページで数字が食い違う
 * ⚠️ `promo/out/stats` には鍵（token_ga4.json・asc/）が入っている。ファイル名を受け取って開く口を作らないこと。
 *    開くのは、週の日付から作った名前（`reports/<週>-season.html`）だけ
 */
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { APP } = require("./localDocs");

const SCRIPT = "tools/stats/weekly.py";
const STATS = "promo/out/stats";
const INPUTS = ["youtube.json", "ga4.json", "accounts.json", "asc.json", "ranks.json"];
const isWeek = (w) => /^\d{4}-\d{2}-\d{2}$/.test(String(w || ""));

const mtime = (file) => { try { return fs.statSync(file).mtimeMs; } catch (e) { return 0; } };

let cache = null;
/** 週ごとの数字。元のファイルが変わるまで覚えておく（日付が変わったら数え直す＝終わった週が増える） */
function series(base = APP, run = execFile) {
  const script = path.join(base, SCRIPT);
  const key = [base, new Date().toDateString(), mtime(script), ...INPUTS.map((n) => mtime(path.join(base, STATS, n)))].join("|");
  if (cache && cache.key === key) return cache.value;
  const value = new Promise((resolve, reject) => {
    if (!fs.existsSync(script)) return reject(new Error("アプリのフォルダに tools/stats/weekly.py がありません"));
    run("python3", ["-B", script, "series"], { cwd: base, maxBuffer: 32 * 1024 * 1024, timeout: 30_000 }, (err, out) => {
      if (err) return reject(new Error("weekly.py series が動きませんでした（アプリの repo が古いブランチだと、まだ series がありません）"));
      try { resolve(JSON.parse(out)); } catch (e) { reject(new Error("weekly.py series の返事を読めませんでした")); }
    });
  });
  cache = { key, value };
  value.catch(() => { if (cache && cache.value === value) cache = null; });   // 失敗は覚えない
  return value;
}

const reportsDir = (base) => path.join(base, STATS, "reports");
const reportId = (week) => (isWeek(week) ? `app/${STATS}/reports/${week}.md` : null);

/** 書いてある報告（週ごと）と、別に書いた詳しい調べ */
function reports(base = APP) {
  let names = [];
  try { names = fs.readdirSync(reportsDir(base)).map((n) => [n, n.normalize("NFC")]); } catch (e) { return { weeks: [], others: [] }; }
  const seasons = new Set(names.map(([, n]) => (n.match(/^(\d{4}-\d{2}-\d{2})-season\.html$/) || [])[1]).filter(Boolean));
  const weeks = names.map(([, n]) => (n.match(/^(\d{4}-\d{2}-\d{2})\.md$/) || [])[1]).filter(Boolean).sort().reverse()
    .map((week) => ({ week, id: reportId(week), season: seasons.has(week) }));
  const others = names.map(([, n]) => n).filter((n) => /\.md$/.test(n) && !/^\d{4}-\d{2}-\d{2}\.md$/.test(n)).sort().reverse()
    .map((n) => ({ id: `app/${STATS}/reports/${n}`, title: n.replace(/\.md$/, "") }));
  return { weeks, others };
}

/** 報告の「## 精査」を、要点と残りに分ける。無い・空なら null */
function notesOf(text) {
  const at = String(text || "").search(/^## 精査[^\n]*$/m);
  if (at < 0) return null;
  const body = text.slice(at).replace(/^[^\n]*\n/, "").split(/^## /m)[0].trim();
  if (!body) return null;
  const m = body.match(/^\*\*今週の要点\*\*[^\n]*\n([\s\S]*?)(?=^\*\*[^\n]+\*\*|(?![\s\S]))/m);
  if (!m) return { points: body, rest: "" };
  return { points: m[1].trim(), rest: (body.slice(0, m.index) + body.slice(m.index + m[0].length)).trim() };
}

function seasonFile(week, base = APP) {
  const file = isWeek(week) ? path.join(reportsDir(base), `${week}-season.html`) : null;
  try { return file && fs.lstatSync(file).isFile() ? file : null; } catch (e) { return null; }
}

module.exports = { series, reports, reportId, notesOf, seasonFile };
