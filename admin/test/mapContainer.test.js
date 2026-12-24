"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

/**
 * Google マップを描く枠の中には何も置かない（利用者の報告 2026-12-25「最初に案内が出てそのままマーカーを押すとリストが出ない」）。
 * マップが枠の中身を作り直して Vue の目印を消すので、中に v-if があると、それが変わった瞬間に描画が落ち、
 * ページ全体の表示が更新されなくなる。
 */
const PUBLIC_DIR = path.join(__dirname, "..", "..", "public");

/** ページの中で地図を描いている枠の id */
function mapIds(html) {
  const ids = new Set();
  // new google.maps.Map(document.getElementById("map"), …)
  for (const m of html.matchAll(/maps\.Map\(\s*document\.getElementById\(\s*["']([\w-]+)["']/g)) ids.add(m[1]);
  // const el = document.getElementById("map-main"); … new google.maps.Map(el, …)
  for (const m of html.matchAll(/maps\.Map\(\s*([A-Za-z_$][\w$]*)\s*,/g)) {
    const re = new RegExp(`\\b${m[1].replace(/\$/g, "\\$")}\\s*=\\s*document\\.getElementById\\(\\s*["']([\\w-]+)["']`, "g");
    for (const d of html.matchAll(re)) ids.add(d[1]);
  }
  return [...ids];
}

test("Google マップの枠の中に、何も置いていない（全ページ）", () => {
  let seen = 0;
  for (const f of fs.readdirSync(PUBLIC_DIR).filter((n) => n.endsWith(".html"))) {
    const html = fs.readFileSync(path.join(PUBLIC_DIR, f), "utf8");
    for (const id of mapIds(html)) {
      for (const m of html.matchAll(new RegExp(`<div[^>]*\\bid="${id}"[^>]*>([\\s\\S]{0,40})`, "g"))) {
        seen++;
        assert.ok(m[1].startsWith("</div>"), `${f} の #${id} の中に何か置いてある: ${m[1].trim()}`);
      }
    }
  }
  assert.ok(seen >= 6, `地図の枠を見つけられていない（${seen}）`);
});

test("トップの「ピンをタップして」は、ふつうの表示と分割表示の両方で、枠の外にある", () => {
  const html = fs.readFileSync(path.join(PUBLIC_DIR, "index.html"), "utf8");
  const n = [...html.matchAll(/<div id="map-main"><\/div>\s*<div class="map-hint-toast" v-if="showMapHint">/g)].length;
  assert.strictEqual(n, 2);
});
