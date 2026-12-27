"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

/**
 * 検索エンジンに渡すページの一覧（functions/index.js の sitemapXml）に、公開ページが抜けていないか。
 * ⚠️ 2026-12-27 まで、冬季閉鎖・おすすめ道路・道の駅・操作ガイドが入っていなかった（Google から来た人は半年で9人）
 */
const ROOT = path.join(__dirname, "..", "..");
const PUB = path.join(ROOT, "public");
/** 載せないページと理由 */
const LEAVE_OUT = {
  "404.html": "見つからないとき用", "detail.html": "スポットは /s/ の住所で載せる", "route-detail.html": "共有ルートは /r/ の住所で載せる",
  "user.html": "人のページ", "login.html": "ログイン", "my-routes.html": "本人だけ", "touring-plan.html": "本人だけ",
  "ogp.html": "画像づくり用", "spot-pickup.html": "投稿づくり用", "google69dded44919ee384.html": "所有の確認用",
  "blog/blog-detail.html": "記事ごとに載せる", "blog/blog-editor.html": "書く人用", "dashboard/dashboard.html": "本人だけ",
};

function listed() {
  const src = fs.readFileSync(path.join(ROOT, "functions", "index.js"), "utf8");
  const body = src.match(/const STATIC_SITEMAP_URLS = (\[[\s\S]*?\n\]);/)[1];
  return new Function("return " + body)().map((u) => u.loc);
}

test("公開ページはどれも、サイトの一覧に載せるか、載せない理由がある", () => {
  const urls = new Set(listed());
  const pages = fs.readdirSync(PUB, { recursive: true }).map(String).filter((f) => f.endsWith(".html") && !f.startsWith("dev/") && !f.startsWith("vendor/"));
  const missing = [];
  for (const f of pages) {
    const url = "https://touringspotshare.com/" + f.replace(/(^|\/)index\.html$/, "$1");
    const noindex = /<meta name="robots"[^>]*noindex/.test(fs.readFileSync(path.join(PUB, f), "utf8"));
    if (urls.has(url)) { assert.ok(!noindex, `${f} は検索に出さない印があるのに載せている`); continue; }
    if (!noindex && !LEAVE_OUT[f]) missing.push(f);
  }
  assert.deepStrictEqual(missing, [], "functions/index.js の STATIC_SITEMAP_URLS に足すか、LEAVE_OUT に理由を書く");
});

test("載せた住所はどれも本当にあり、重なっていない", () => {
  const urls = listed();
  assert.strictEqual(new Set(urls).size, urls.length);
  for (const u of urls) {
    const p = u.replace("https://touringspotshare.com/", "");
    assert.ok(fs.existsSync(path.join(PUB, p === "" || p.endsWith("/") ? p + "index.html" : p)), u);
  }
});
