"use strict";
/** 管理ツールの入口（/）・文書（/docs）。読んでよい場所の外を開かせないことを主に見る */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const express = require("express");
const docsLib = require("../lib/localDocs");
const tools = require("../lib/localTools");
const { mountLocalPortal, withHomeLink } = require("../lib/localPortal");

const ADMIN = path.join(__dirname, "..");

/** 仮の repo（文書・画像・鍵・外へのリンク） */
function fakeRepo(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "docs-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(base, rel)), { recursive: true }); fs.writeFileSync(path.join(base, rel), text); };
  put("docs/a.md", "# 渋滞の**調べ**\n\n[次](b.md#x) ![絵](img/p.png) ![外](../secret/k.png)\n\nVALHALLA を使う");
  put("docs/b.md", "題の無い文書\n\n渋滞は混雑のこと");
  put("docs/img/p.png", "png");
  put("docs/keys.json", "{}");
  put("secret/k.png", "png");
  put("secret/token.md", "# 鍵");
  fs.symlinkSync(path.join(base, "secret/token.md"), path.join(base, "docs/link.md"));
  return { base, sources: [{ root: "app", base, dir: "docs", match: /\.(md|pdf)$/ }] };
}

test("一覧に出るのは、決めた場所の文書だけ（鍵・外へのリンクは出ない）", (t) => {
  const { sources } = fakeRepo(t);
  const docs = docsLib.listDocs(sources);
  assert.deepEqual(docs.map((d) => [d.id, d.title]).sort(), [["app/docs/a.md", "渋滞の調べ"], ["app/docs/b.md", "b"]]);
});

test("ID で外へ出られない", (t) => {
  const { sources } = fakeRepo(t);
  for (const id of ["app/docs/../secret/token.md", "app/secret/token.md", "app/docs/keys.json", "/etc/hosts", "", undefined]) {
    assert.equal(docsLib.findDoc(id, sources), null, String(id));
  }
  assert.equal(docsLib.findDoc("app/docs/a.md", sources).title, "渋滞の調べ");
});

test("画像は、文書と同じフォルダの下だけ", (t) => {
  const { base, sources } = fakeRepo(t);
  const doc = docsLib.findDoc("app/docs/a.md", sources);
  assert.equal(docsLib.assetFile(doc, "docs/img/p.png"), path.join(base, "docs/img/p.png"));
  for (const rel of ["secret/k.png", "docs/../secret/k.png", "docs/keys.json", "docs/none.png", "/etc/hosts.png", ""]) {
    assert.equal(docsLib.assetFile(doc, rel), null, rel);
  }
});

test("文書どうしのリンクと、コードで書いた名前", (t) => {
  const { sources } = fakeRepo(t);
  const docs = docsLib.listDocs(sources), a = docs.find((d) => d.path === "docs/a.md");
  assert.equal(docsLib.resolveLink(a, "b.md#x", docs).doc.path, "docs/b.md");
  assert.equal(docsLib.resolveLink(a, "docs/b.md", docs).doc.path, "docs/b.md");
  assert.equal(docsLib.resolveLink(a, "../secret/token.md", docs), null);
  assert.equal(docsLib.resolveLink(a, "https://example.com/b.md", docs), null);
  assert.equal(docsLib.resolveMention(a, "docs/b.md", docs).path, "docs/b.md");
  assert.equal(docsLib.resolveMention(a, "b.md", docs).path, "docs/b.md");
  assert.equal(docsLib.resolveMention(a, "docs/a.md", docs), null, "自分自身へは飛ばない");
  assert.equal(docsLib.resolveMention(a, "docs/none.md", docs), null);
});

test("文の中を探す（全部の言葉を含むもの・大文字小文字と全角半角を分けない・題が先）", (t) => {
  const { sources } = fakeRepo(t);
  const docs = docsLib.listDocs(sources);
  const names = (q) => docsLib.searchDocs(q, docs).map((r) => r.doc.path);
  assert.deepEqual(names("渋滞"), ["docs/a.md", "docs/b.md"]);
  assert.deepEqual(names("渋滞　ｖａｌｈａｌｌａ"), ["docs/a.md"]);
  assert.deepEqual(docsLib.searchDocs("渋滞", docs).map((r) => r.lines), [[], ["渋滞は混雑のこと"]], "題と同じ行は見せない");
  assert.deepEqual(names("無い言葉"), []);
  assert.deepEqual(names("  "), []);
});

test("鍵の入った promo/out からは、報告と季節の控えだけを読む", () => {
  const promo = docsLib.SOURCES.filter((s) => s.dir.startsWith("promo"));
  assert.deepEqual(promo.map((s) => s.dir), ["promo/out/stats", "promo/out/stats/reports"]);
  assert.equal(promo.some((s) => s.deep), false);
  assert.equal(["season-notes.md", "token_ga4.json", "ranks.json", "keys.md"].filter((n) => promo[0].match.test(n)).join(), "season-notes.md");
  for (const s of docsLib.SOURCES) for (const n of ["token.json", "keys.json", "AuthKey_X.p8", "serviceAccount.json", ".env"]) assert.equal(s.match.test(n), false, `${s.dir} ${n}`);
});

test("手元の文書が読めて、分類から漏れていない", (t) => {
  const docs = docsLib.listDocs();
  assert.ok(docs.some((d) => d.id === "web/admin/README.md"));
  assert.deepEqual([...docsLib.GROUP_ORDER].sort(), docsLib.GROUPS.map((g) => g.key).sort());
  if (!fs.existsSync(docsLib.APP)) return t.diagnostic("アプリの repo が無い");
  assert.ok(docs.some((d) => d.id === "app/docs/strategy-meeting-2026-12-04.md"));
});

test("更新履歴とコツが先頭の分類にあり、文書のページは更新履歴から始まる", () => {
  const docs = docsLib.listDocs();
  assert.equal(docsLib.GROUP_ORDER[0], "start");
  assert.deepEqual(docs.filter((d) => d.group === "start").map((d) => d.id).sort(), ["web/TIPS.md", "web/UPDATE_HISTORY.md"]);
  assert.ok(docs.some((d) => d.id === docsLib.FIRST_DOC));
});

test("更新履歴の版の一覧に、リリースノートのある版が全部ある", (t) => {
  // ⚠️ 落ちたら: アプリの docs/release-notes-*.md を足したのに、UPDATE_HISTORY.md の「アプリの版の一覧」に書いていない
  const docs = docsLib.listDocs();
  const notes = docs.filter((d) => d.root === "app" && /^docs\/release-notes-[\d.]+\.md$/.test(d.path));
  if (!notes.length) return t.diagnostic("アプリの repo が無い");
  const table = docs.find((d) => d.id === "web/UPDATE_HISTORY.md").text.split("## アプリの版の一覧")[1];
  for (const d of notes) {
    const version = /release-notes-([\d.]+)\.md$/.exec(d.path)[1];
    assert.ok(table.includes(`| ${version} |`) && table.includes(`\`${d.path}\``), version);
  }
});

test("更新履歴とコツに書いた文書の名前は、全部開ける", (t) => {
  if (!fs.existsSync(docsLib.APP)) return t.diagnostic("アプリの repo が無い");
  const docs = docsLib.listDocs();
  // まだ取り込んでいないブランチの文書は、開いているブランチによって無いことがある
  const other = new Set(["docs/reroute-without-uturn.md", "docs/usual-way.md"]);
  for (const id of ["web/UPDATE_HISTORY.md", "web/TIPS.md"]) {
    const doc = docs.find((d) => d.id === id);
    const names = [...doc.text.matchAll(/`([^`\s*]+\.md)`/g)].map((m) => m[1]).filter((n) => !other.has(n));
    assert.ok(names.length > 0, id);
    for (const name of names) assert.ok(docsLib.resolveMention(doc, name, docs), `${id}: ${name}`);
  }
});

test("管理ツールの画面は、すべて入口に並んでいる（隠すものは理由を書く）", () => {
  // ⚠️ 落ちたら: admin/public に画面を足したのに lib/localTools.js に書いていない
  const pages = fs.readdirSync(path.join(ADMIN, "public")).filter((f) => f.endsWith(".html")).sort();
  const listed = tools.allTools().map((x) => x.file).filter(Boolean);
  assert.deepEqual([...listed, ...Object.keys(tools.HIDDEN_FILES)].sort(), pages);
  const src = fs.readFileSync(path.join(ADMIN, "server.js"), "utf8");
  for (const x of tools.allTools()) {
    assert.ok(["none", "button"].includes(x.writes), x.name);
    if (x.file) assert.ok(x.href === `/${x.file}` || src.includes(`app.get("${x.href}", (_req, res) => sendHtml(res, "${x.file}"))`), x.href);
    else assert.ok(fs.existsSync(path.join(ADMIN, "../public", x.href.endsWith("/") ? `${x.href}index.html` : x.href)), x.href);
  }
});

test("手順の文書がある", (t) => {
  const ids = [...tools.SERVERS, ...tools.COMMANDS].map((x) => x.doc).filter(Boolean);
  const have = new Set(docsLib.listDocs().map((d) => d.id));
  if (!fs.existsSync(docsLib.APP)) return t.diagnostic("アプリの repo が無い");
  for (const id of ids) assert.ok(have.has(id), id);
});

test("動いているかは、返事の有無で決める", async () => {
  const status = await tools.serverStatus(async (url) => { if (url.includes("8002")) throw new Error("止まっている"); return {}; });
  assert.deepEqual(status, { valhalla: false, firestore: true });
});

test("ほかの画面の見出しに「入口」を付ける（入口・数字・文書・データの扱いには付けない）", () => {
  assert.match(withHomeLink("<body><header>\n<h1>x</h1></header>", "feedback.html"), /<header><a href="\/"[^>]*>← 入口<\/a>\n<h1>/);
  assert.match(withHomeLink('<header class="a">x</header><header>y</header>', "roads.html"), /^<header class="a"><a [^>]*>← 入口<\/a>x<\/header><header>y/);
  for (const f of ["home.html", "stats.html", "docs.html", "data.html"]) assert.equal(withHomeLink("<header>x</header>", f), "<header>x</header>", f);
  assert.equal(withHomeLink("<p>見出し無し</p>", "streetview.html"), "<p>見出し無し</p>");
});

test("窓口: 入口・文書・データの扱いが返り、外の名前で開くと断る", async (t) => {
  const app = express();
  mountLocalPortal(app, (res, file) => res.send(file));
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = async (p) => { const r = await fetch(base + p); return { status: r.status, body: r.headers.get("content-type").includes("json") ? await r.json() : await r.text() }; };

  assert.equal((await get("/")).body, "home.html");
  assert.equal((await get("/docs")).body, "docs.html");
  assert.equal((await get("/data")).body, "data.html");

  const list = (await get("/api/local/docs")).body;
  assert.ok(list.docs.length > 0);
  assert.equal(list.first, "web/UPDATE_HISTORY.md");
  assert.equal(list.groups[0].label, "更新履歴とコツ");
  assert.equal("text" in list.docs[0] || "file" in list.docs[0], false, "一覧に中身とファイルの場所を付けない");
  const doc = (await get(`/api/local/doc?id=${encodeURIComponent("web/admin/README.md")}`)).body;
  assert.match(doc.html, /<h1 /);
  assert.equal((await get(`/api/local/doc?id=${encodeURIComponent("web/admin/../admin/README.md")}`)).status, 404);
  assert.equal((await get(`/api/local/doc-file?id=${encodeURIComponent("web/admin/README.md")}&path=${encodeURIComponent("admin/package.json")}`)).status, 404);
  assert.equal((await get(`/api/local/doc-file?id=${encodeURIComponent("web/admin/README.md")}`)).status, 404, ".md はそのまま渡さない");
  assert.ok((await get(`/api/local/doc-search?q=${encodeURIComponent("おすすめ道路")}`)).body.total > 0);

  const data = (await get("/api/local/data")).body;
  assert.deepEqual(data.gaps, { missing: [], unknown: [] });
  assert.equal(data.rows.find((r) => r.id === "web-route").places[0].read, "self");
  const home = (await get("/api/local/home")).body;
  assert.equal(home.data.flows.length, 3);
  assert.deepEqual(home.docs.start.map((d) => d.title), ["更新履歴", "コツ集"], "更新履歴が先");

  // 127.0.0.1 を別の名前で開かせたとき
  const other = await new Promise((resolve, reject) => http.get(`${base}/api/local/docs`, { headers: { Host: "evil.example" } }, (r) => { r.resume(); resolve(r.statusCode); }).on("error", reject));
  assert.equal(other, 403);
});
