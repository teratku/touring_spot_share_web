"use strict";
/**
 * 「道の環境」の見せ方（public/road-env.js）と、調整ツールの画面の配線。node --test test/roadEnvUi.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const ui = require("../public/road-env");
const { photosAlong } = require("../lib/roadEnv");
const html = fs.readFileSync(path.join(__dirname, "..", "public", "road-builder.html"), "utf8");

const v = (o = {}) => ({ width: 7.5, konz: 0.14, vol24: 1159, signals: 0.1, heavy: 16.2, ...o });
const detail = {
  totalMeters: 2000,
  curve: [{ from: 0, to: 500, value: 100 }, { from: 500, to: 1000, value: 800 }, { from: 1000, to: 1500, value: 50 }, { from: 1500, to: 2000, value: 0 }],
  runs: [{ from: 0, to: 1000, kind: "section", values: v() }, { from: 1000, to: 1500, kind: "route", values: v({ width: 5 }) },
         { from: 1500, to: 2000, kind: "none", values: null }],
};
const summary = { basis: "section", totalKm: 2, sectionKm: 1, routeKm: 0.5, width: 6.67, minWidth: 5, narrowKm: 0, konz: 0.14, vol24: 1159,
                  heavy: 16, signals: 0.1, peak: 38.8, day: 42.8, limit: 40, curviness: 579 };

test("棒: 段の数だけ色が付き、元の数字を添える", () => {
  const h = ui.bars({ summary, levels: { width: { level: 4, topPercent: 30 }, empty: { level: 5, topPercent: 3 }, flow: null, curve: { level: 1, topPercent: 95 } } });
  assert.match(h, /車道 6\.7m（いちばん狭い所 5m）/);
  assert.match(h, /1日 1,159台・混雑度 0\.14/);
  assert.match(h, /579度\/km/);
  assert.equal((h.match(/#0b8ba5/g) || []).length, 4 + 5 + 0 + 1);
});

test("数字が無ければ「データなし」と書き、段を付けない", () => {
  const h = ui.bars({ summary: { ...summary, width: null, konz: null, vol24: null, signals: null }, levels: { width: null, empty: null, flow: null, curve: null } });
  assert.equal((h.match(/データなし/g) || []).length, 3);
  assert.ok(!h.includes("#0b8ba5"));
  assert.ok(!/NaN|undefined|null/.test(h));
});

test("ほとんどが路線の平均なら、棒を薄くして断る（曲がりは道の形なのでそのまま）", () => {
  const lv = { level: 2, topPercent: 70 }, levels = { width: lv, empty: lv, flow: lv, curve: lv };
  const h = ui.bars({ summary: { ...summary, basis: "route", sectionKm: 2.1, routeKm: 16.5 }, levels });
  assert.equal((h.match(/#a9dbe5/g) || []).length, 6);
  assert.equal((h.match(/#0b8ba5/g) || []).length, 2);
  assert.match(h, /ほとんどが路線の平均/);
  assert.ok(!/路線の平均/.test(ui.bars({ summary, levels })));
  assert.equal(ui.measured({ summary: { basis: "route" } }), false);
  assert.equal(ui.measured({ summary: { basis: "none" } }), false);
  assert.equal(ui.measured({ summary }), true);
  assert.equal(ui.measured(null), false);
});

test("信号の無い道と、少ない道を書き分ける", () => {
  assert.deepEqual([0, 0.03, 0.1, 1.52].map(ui.signalText), ["信号なし", "信号ほぼなし", "信号 0.1/km", "信号 1.5/km"]);
  assert.match(ui.bars({ summary, levels: { width: null, empty: null, curve: null, flow: { level: 5, topPercent: 1, best: true } } }), /最上位/);
});

test("足りない長さを必ず書く", () => {
  assert.equal(ui.coverage(summary), "位置まで合った数字 1.0km・路線の平均 0.5km・データなし 0.5km");
  assert.equal(ui.coverage({ totalKm: 2, sectionKm: 2, routeKm: 0 }), "位置まで合った数字 2.0km");
});

test("グラフ: 路線の平均は薄い色・データなしは斜線", () => {
  const svg = ui.chart(detail, { width: 300, photos: [{ at: 1000, name: '<img src=x onerror="1">' }] });
  assert.equal((svg.match(/#a9dbe5/g) || []).length, 2, "幅と台数の枠に1つずつ");
  assert.equal((svg.match(/url\(#envNone\)/g) || []).length, 2);
  assert.ok(!/NaN|undefined|Infinity/.test(svg));
  assert.ok(!svg.includes("<img"), "投稿の名前はそのまま入れない");
});

test("グラフ: 長い道でも棒の幅が負にならない", () => {
  const n = 300, curve = Array.from({ length: n }, (_, i) => ({ from: i * 500, to: (i + 1) * 500, value: 100 }));
  const svg = ui.chart({ totalMeters: n * 500, curve, runs: [{ from: 0, to: n * 500, kind: "none", values: null }] }, { width: 294 });
  assert.ok(![...svg.matchAll(/width="(-?[\d.]+)"/g)].some((m) => Number(m[1]) <= 0));
});

test("なぞった所の数字", () => {
  assert.equal(ui.readout(detail, 600), "0.6km・曲がり 800度/km・幅 7.5m・1日 1,159台・混雑度 0.14・信号 0.1/km");
  assert.match(ui.readout(detail, 1200), /幅 5m（路線の平均）/);
  assert.match(ui.readout(detail, 2000), /データなし/);
  assert.equal(ui.metersAt(30, 30, 200, 2000), 0);
  assert.equal(ui.metersAt(500, 30, 200, 2000), 2000);
});

test("線の上の位置と向き", () => {
  const p = ui.pointAt([{ lat: 35, lng: 139 }, { lat: 35, lng: 139.01 }, { lat: 35.01, lng: 139.01 }], 455);
  assert.ok(Math.abs(p.at.lng - 139.005) < 1e-4);
  assert.ok(Math.abs(p.heading - 90) < 0.1);
  assert.ok(Math.abs(ui.pointAt([{ lat: 35, lng: 139 }, { lat: 35.01, lng: 139 }], 1e6).at.lat - 35.01) < 1e-9);
});

test("写真: 500m 以内の写真つきの投稿だけを、道に沿った順に", () => {
  const line = [[139, 35], [139.05, 35]];
  const spot = (lng, lat, o = {}) => ({ name: "x", lat, lng, imageURL: "https://example.test/a.jpg", ...o });
  const got = photosAlong(line, [spot(139.04, 35.001), spot(139.01, 35.002), spot(139.02, 35.01), spot(139.03, 35, { imageURL: null })]);
  assert.equal(got.length, 2);
  assert.ok(got[0].at < got[1].at);
  assert.ok(got[0].distance > 200 && got[0].distance < 240);
});

test("画面: 部品を読み込み、出典と「平日の調べ」を出している", () => {
  // ⚠️ 出典は公共データ利用規約（PDL1.0）が求めている。消すと規約違反になる
  assert.match(html, /<script src="\/road-env\.js"><\/script>/);
  assert.match(html, /出典：\$\{escapeHtml\(state\.env\.source\)\}/);
  assert.match(html, /2021年秋の平日の調べ/);
});

test("画面のコードが構文として通る", () => {
  for (const m of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)) assert.doesNotThrow(() => new vm.Script(m[1]));
});

test("配信のファイルに環境の数字を入れていない（調整ツールだけのもの）", () => {
  // ⚠️ 2026-12-25 から、車線の札（`lib/roadLanes.js`）のために生成でもセンサスの並びを引く。配ってよいのは車線の長さだけ。
  //    幅・混雑度・台数・信号などはアプリに出さない（利用者の判断 2026-12-24「1:調整ツールまで」）
  const build = fs.readFileSync(path.join(__dirname, "..", "buildRoadRecommend.js"), "utf8");
  assert.deepStrictEqual([...new Set(build.match(/roadEnv\.\w+/g))].sort(), ["roadEnv.RoadEnvStore", "roadEnv.trace"]);
  const dir = path.join(__dirname, "..", "data", "road-recommend");
  const keys = new Set(), laneKeys = new Set();
  for (const f of fs.readdirSync(dir).filter((name) => /^[a-z]+\.json$/.test(name))) {
    for (const s of JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")).segments) {
      Object.keys(s).forEach((k) => keys.add(k));
      Object.keys(s.lanes || {}).forEach((k) => laneKeys.add(k));
    }
  }
  for (const k of ["env", "width", "minWidth", "konz", "vol24", "heavy", "signals", "peak", "day", "limit", "flags", "basis"]) {
    assert.ok(!keys.has(k), `環境の数字 ${k} を配っている`);
  }
  assert.deepStrictEqual([...laneKeys].sort(), ["each", "multi", "one", "oneway"]);
});
