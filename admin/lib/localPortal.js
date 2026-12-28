"use strict";
/**
 * localPortal.js — 管理ツールの入口（/）・数字（/stats）・文書（/docs）・データの扱い（/data）の窓口。
 *
 * ⚠️ 利用者の要望（2026-12-26）: 手元だけで動くサイトに、文書・データの扱い・手元のツールをまとめる。
 * ⚠️ 127.0.0.1 の管理ツール専用。文書には方針や数字の報告が入っているので、公開サイト（public/）へ移さないこと
 * ⚠️ どれも読むだけ（ファイルにも本番にも書かない）。本番のデータも読まない
 */
const localDocs = require("./localDocs");
const markdown = require("./markdown");
const localTools = require("./localTools");
const accessRules = require("./accessRules");
const dataHandling = require("./dataHandling");
const localStats = require("./localStats");
const roadStats = require("./roadStats");

/** 手元のブラウザからだけ答える（127.0.0.1 を別の名前で開かせるページに、文書を読ませない） */
const isLocalHost = (host) => /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(String(host || ""));

/** ほかの画面の見出しに付ける「入口へ戻る」。⚠️ 見出しの色はページごとに違うので、色は受け継ぐ */
const HOME_LINK = '<a href="/" title="手元のツールの入口へ" style="color:inherit;text-decoration:none;font-size:13px;white-space:nowrap;border:1px solid currentColor;border-radius:8px;padding:4px 10px;opacity:.9">← 入口</a>';
const NO_HOME_LINK = new Set(["home.html", "stats.html", "docs.html", "data.html"]);
function withHomeLink(html, file) {
  return NO_HOME_LINK.has(file) ? html : html.replace(/<header(?:\s[^>]*)?>/, (m) => `${m}${HOME_LINK}`);
}

/** 画面に渡す文書（中身とファイルの場所は付けない） */
const listed = (d, dates) => ({ id: d.id, title: d.title, group: d.group, root: d.root, path: d.path, kind: d.kind,
                                updatedAt: (dates.get(d.root) || new Map()).get(d.path) || d.updatedAt, chars: d.chars });

/** repo ごとの、最後にコミットした日時（1分だけ覚える。git を毎回呼ばない） */
let datesCache = null;
function allDates() {
  if (!datesCache || Date.now() - datesCache.at > 60_000) {
    datesCache = { at: Date.now(), value: Promise.all([localDocs.commitDates(localDocs.APP), localDocs.commitDates(localDocs.WEB)])
      .then(([app, web]) => new Map([["app", app], ["web", web]])) };
  }
  return datesCache.value;
}

const docHref = (id, hash) => `/docs?d=${encodeURIComponent(id)}${hash || ""}`;

/** 文書を画面に出す形にする */
function renderDoc(doc, docs) {
  if (doc.kind === "pdf") return { html: "", toc: [], file: `/api/local/doc-file?id=${encodeURIComponent(doc.id)}` };
  const link = (href, isImage) => {
    const hash = !isImage && href.includes("#") ? "#" + markdown.slug(decodeURIComponentSafe(href.split("#")[1])) : "";
    const to = localDocs.resolveLink(doc, href, docs);
    if (!to) return null;
    if (to.doc) return isImage ? null : docHref(to.doc.id, hash);
    return `/api/local/doc-file?id=${encodeURIComponent(doc.id)}&path=${encodeURIComponent(to.asset)}`;
  };
  const codeLink = (text) => { const to = localDocs.resolveMention(doc, text, docs); return to ? docHref(to.id) : null; };
  return markdown.render(doc.text, { link, codeLink });
}
function decodeURIComponentSafe(s) { try { return decodeURIComponent(s); } catch (e) { return s; } }

/**
 * 窓口と画面を付ける。@param sendHtml server.js の HTML を返す関数
 */
function mountLocalPortal(app, sendHtml) {
  app.get("/", (_req, res) => sendHtml(res, "home.html"));
  app.get("/stats", (_req, res) => sendHtml(res, "stats.html"));
  app.get("/docs", (_req, res) => sendHtml(res, "docs.html"));
  app.get("/data", (_req, res) => sendHtml(res, "data.html"));

  app.use("/api/local", (req, res, next) => (isLocalHost(req.headers.host) ? next() : res.status(403).json({ error: "手元からだけ開けます" })));

  app.get("/api/local/home", async (_req, res) => {
    const [status, dates] = await Promise.all([localTools.serverStatus(), allDates()]);
    const docs = localDocs.listDocs().map((d) => listed(d, dates));
    res.json({
      sections: localTools.SECTIONS, commands: localTools.COMMANDS,
      servers: localTools.SERVERS.map((s) => ({ ...s, up: s.id in status ? status[s.id] : null })),
      docs: { count: docs.length, start: docs.filter((d) => d.group === "start").sort((a, b) => (b.id === localDocs.FIRST_DOC) - (a.id === localDocs.FIRST_DOC)), recent: [...docs].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 6) },
      data: { count: dataHandling.ROWS.length, fix: dataHandling.NOTES.filter((n) => n.level === "fix").length,
              flows: dataHandling.FLOWS.map(({ id, title, place }) => ({ id, title, place })) },
    });
  });

  app.get("/api/local/docs", async (_req, res) => {
    const dates = await allDates();
    res.json({ docs: localDocs.listDocs().map((d) => listed(d, dates)), branch: localDocs.branchName(), roots: localDocs.ROOT_LABELS, first: localDocs.FIRST_DOC,
               groups: localDocs.GROUP_ORDER.map((key) => localDocs.GROUPS.find((g) => g.key === key)).map(({ key, label }) => ({ key, label })) });
  });

  app.get("/api/local/doc", async (req, res) => {
    const docs = localDocs.listDocs();
    const doc = docs.find((d) => d.id === String(req.query.id || "").normalize("NFC"));
    if (!doc) return res.status(404).json({ error: "その文書は見つかりません" });
    res.json({ ...listed(doc, await allDates()), ...renderDoc(doc, docs) });
  });

  app.get("/api/local/doc-search", (req, res) => {
    const found = localDocs.searchDocs(req.query.q, localDocs.listDocs());
    res.json({ results: found.slice(0, 50).map(({ doc, lines }) => ({ id: doc.id, title: doc.title, lines })), total: found.length });
  });

  /** 文書の中の画像と、PDF の本体 */
  app.get("/api/local/doc-file", (req, res) => {
    const doc = localDocs.findDoc(req.query.id);
    const file = doc && (req.query.path ? localDocs.assetFile(doc, req.query.path) : doc.kind === "pdf" ? doc.file : null);
    if (!file) return res.status(404).json({ error: "そのファイルは開けません" });
    // ⚠️ SVG の中の動きを止める（画像として見せるだけ）
    if (/\.svg$/i.test(file)) res.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; img-src data:");
    res.sendFile(file, { dotfiles: "allow" });
  });

  /** 週の数字（毎週の報告と同じ計算）と、書いてある精査 */
  app.get("/api/local/stats", async (_req, res) => {
    try { res.json({ ...(await localStats.series()), reports: localStats.reports() }); }
    catch (e) { res.status(500).json({ error: e.message, reports: localStats.reports() }); }
  });

  app.get("/api/local/stats/reports", (_req, res) => res.json(localStats.reports()));

  app.get("/api/local/stats/notes", (req, res) => {
    const docs = localDocs.listDocs();
    const doc = docs.find((d) => d.id === localStats.reportId(req.query.week));
    const parts = doc && localStats.notesOf(doc.text);
    if (!parts) return res.status(404).json({ error: "この週の精査はまだ書かれていません" });
    const html = (text) => (text ? renderDoc({ ...doc, text }, docs).html : "");
    res.json({ id: doc.id, title: doc.title, points: html(parts.points), rest: html(parts.rest) });
  });

  /** 季節のグラフ（weekly.py が書いた1枚の HTML） */
  app.get("/api/local/stats/season", (req, res) => {
    const file = localStats.seasonFile(req.query.week);
    return file ? res.sendFile(file, { dotfiles: "allow" }) : res.status(404).send("この週のグラフはありません");
  });

  app.get("/api/local/road-stats", async (_req, res) => {
    try { res.json(await roadStats.load()); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.get("/api/local/data", (_req, res) => {
    const rules = accessRules.loadRules();
    res.json({ checkedAt: dataHandling.CHECKED_AT, flows: dataHandling.FLOWS, notes: dataHandling.NOTES, areas: dataHandling.AREAS,
               levels: accessRules.LEVEL_LABELS, rows: dataHandling.withAccess(rules, accessRules), gaps: dataHandling.gaps(rules) });
  });
}

module.exports = { mountLocalPortal, withHomeLink, isLocalHost, renderDoc, HOME_LINK };
