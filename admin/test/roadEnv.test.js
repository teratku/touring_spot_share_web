"use strict";
/**
 * 「道の環境」（lib/roadEnv.js）のテスト。node --test test/roadEnv.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const env = require("../lib/roadEnv");
const { encode } = require("../lib/polyline");

// 緯度35度。東へ 0.01度 ≒ 911m
const line = (x0, x1, lat = 35, step = 0.001) => {
  const out = [], n = Math.round(Math.abs(x1 - x0) / step);
  for (let i = 0; i <= n; i++) out.push([x0 + (x1 - x0) * i / n, lat]);
  return out;
};
// type, route, 長さ, 幅×10, 車線, 混雑度×100, 24h台数, 大型%×10, 信号×10, 朝夕×10, 昼間×10, 制限, 沿道, 線
const section = (o, pts) => [o.type || 4, o.route || "75", 1000, o.width ?? 75, 2, o.konz ?? 14, o.vol ?? 1159,
  o.heavy ?? 162, o.signals ?? 1, 388, 428, 40, 5, encode(pts)];
const doc = (sections, routes = {}, prefecture = "神奈川県") => ({ pref: "14", prefecture, sections, routes });
const roadOf = (pts, o = {}) => ({ name: "県道75号", ref: "75", highway: "primary", polyline: encode(pts), curviness: 100, ...o });
const measure = (road, d, detail = true) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "env-"));
  fs.writeFileSync(path.join(dir, "14.json"), JSON.stringify(d));
  try { return env.measureRoad(road, new env.RoadEnvStore(dir), null, { detail }); }
  finally { fs.rmSync(dir, { recursive: true }); }
};

test("線に重なる区間の数字を、長さの重みで平均する", () => {
  const m = measure(roadOf(line(139, 139.04)), doc([
    section({ width: 60, konz: 20 }, line(139, 139.03)), section({ width: 100, konz: 100 }, line(139.03, 139.04))]));
  assert.ok(Math.abs(m.summary.width - 7) < 0.05, `${m.summary.width}`);
  assert.ok(Math.abs(m.summary.konz - 0.4) < 0.02);
  assert.equal(m.summary.minWidth, 6);
  assert.equal(m.runs.length, 2);
  assert.ok(m.runs.every((r) => r.kind === "section"));
});

test("交差する道・離れて並ぶ道の数字は拾わない", () => {
  const cross = [[139.02, 34.99], [139.02, 35.01]];
  const m = measure(roadOf(line(139, 139.04)), doc([
    section({ route: "1" }, cross), section({ route: "2" }, line(139, 139.04, 35.0005))]));   // 約55m 北
  assert.equal(m.summary.sectionKm, 0);
  assert.equal(m.summary.width, null);
  assert.deepEqual(m.runs.map((r) => r.kind), ["none"]);
});

test("番号の違う路線に少しだけ重なっても使わない。長く重なれば使う", () => {
  const short = measure(roadOf(line(139, 139.04)), doc([
    section({}, line(139, 139.02)), section({}, line(139.021, 139.04)), section({ route: "82", vol: 9000 }, line(139.02, 139.021))]));  // 91m
  assert.ok(short.runs.every((r) => !r.values || r.values.route === "75"));
  const long = measure(roadOf(line(139, 139.04)), doc([
    section({}, line(139, 139.02)), section({ route: "82", vol: 9000 }, line(139.02, 139.04))]));
  assert.deepEqual(long.runs.map((r) => r.values.route), ["75", "82"]);
});

test("並んで走る道があっても、同じ路線番号の区間を選ぶ", () => {
  const m = measure(roadOf(line(139, 139.04)), doc([
    section({ route: "1", width: 140 }, line(139, 139.04)),                 // 真上
    section({ route: "75", width: 65 }, line(139, 139.04, 35.00013))]));    // 約14m 北
  assert.equal(m.summary.width, 6.5);
});

test("向きが逆の線でも同じ区間とみなす", () => {
  const m = measure(roadOf(line(139.04, 139)), doc([section({}, line(139, 139.04))]));
  assert.ok(m.summary.sectionKm > 3.6);
});

test("位置の合わない所は「路線の平均」と分けて返す", () => {
  const d = doc([section({}, line(139, 139.02))],
    { "4:75": { name: "湯河原箱根仙石原線", km: 3, values: [3000, 55, 2, 50, 3000, 100, 3, 300, 350, 40, 5] } });
  const m = measure(roadOf(line(139, 139.04)), d);
  assert.deepEqual(m.runs.map((r) => r.kind), ["section", "route"]);
  assert.ok(m.summary.routeKm > 1.7 && m.summary.routeKm < 1.95);
  assert.equal(m.summary.minWidth, 7.5, "いちばん狭い所は、位置の合った区間だけで言う");
});

test("番号の種別が違えば路線の平均を使わない", () => {
  const d = doc([section({}, line(139, 139.04, 35.05)), section({}, line(139, 139.04, 34.95))], { "3:75": { name: "国道", km: 3, values: [3000, 55, 2, 50, 3000, 100, 3, 300, 350, 40, 5] } });
  assert.deepEqual(measure(roadOf(line(139, 139.02), { highway: "secondary", prefecture: "神奈川県" }), d).runs.map((r) => r.kind), ["none"]);
});

test("県道の番号は県ごと。隣の県の同じ番号の平均は使わない（国道は使う）", () => {
  const around = [section({}, line(139, 139.04, 35.05)), section({}, line(139, 139.04, 34.95))];
  const values = [3000, 55, 2, 50, 3000, 100, 3, 300, 350, 40, 5];
  const d = doc(around, { "4:75": { name: "別の道", km: 3, values }, "3:20": { name: "一般国道20号", km: 3, values } });
  const kind = (o) => measure(roadOf(line(139, 139.02), { prefecture: "山梨県", ...o }), d).summary.basis;
  assert.equal(kind({}), "none");
  assert.equal(kind({ prefecture: "神奈川県" }), "route");
  assert.equal(kind({ ref: "20", highway: "trunk" }), "route");
});

test("データが無ければ 0 や真ん中の値にしない", () => {
  const m = measure(roadOf(line(139, 139.02), { ref: "", name: "名も無い道" }), doc([]));
  for (const k of ["width", "konz", "vol24", "heavy", "signals"]) assert.equal(m.summary[k], null, k);
  assert.deepEqual(m.flags, []);
  assert.deepEqual(env.levelsOf(m.summary, env.buildLevels([{ width: 6, konz: 0.5, signals: 0, curviness: 100 }])).width, null);
});

test("値なし（-1）は平均に入れない", () => {
  const m = measure(roadOf(line(139, 139.04)), doc([
    section({ konz: -1 }, line(139, 139.02)), section({ konz: 80 }, line(139.02, 139.04))]));
  assert.equal(m.summary.konz, 0.8);
});

test("短い切れ目は両側が同じ区間のときだけ埋める", () => {
  const s = section({}, line(139, 139.04));
  const pts = line(139, 139.04);
  // 途中だけ約55m 横にずれた道。1点（切れ目 約100m）なら埋め、4点（約450m）なら埋めない
  const shifted = (to) => pts.map(([x, y]) => (x > 139.0195 && x < to ? [x, y + 0.0005] : [x, y]));
  assert.deepEqual(measure(roadOf(shifted(139.0205)), doc([s])).runs.map((r) => r.kind), ["section"]);
  assert.deepEqual(measure(roadOf(shifted(139.0235)), doc([s])).runs.map((r) => r.kind), ["section", "none", "section"]);
});

test("目印: 狭い・混む・大型車・信号", () => {
  const flags = (o) => measure(roadOf(line(139, 139.04)), doc([section(o, line(139, 139.04))])).flags.map((f) => f.id);
  assert.deepEqual(flags({}), []);
  assert.deepEqual(flags({ width: 40 }), ["narrow"]);
  assert.deepEqual(flags({ konz: 120, vol: 9000 }), ["busy"]);
  assert.deepEqual(flags({ konz: 147, vol: 1028 }), [], "細い道は少ない台数でも混雑度が1を超える");
  assert.deepEqual(flags({ heavy: 300, vol: 300 }), [], "割合が高くても、台数が少なければ付けない");
  assert.deepEqual(flags({ heavy: 300, vol: 8000 }), ["trucks"]);
  assert.deepEqual(flags({ signals: 20 }), ["signals"]);
});

test("段: 下から20%ずつ。空き具合と流れは小さいほど上", () => {
  const list = Array.from({ length: 100 }, (_, i) => ({ width: 4 + i * 0.1, vol24: i * 100, signals: i / 20, curviness: i * 10 }));
  const lv = env.buildLevels(list);
  const at = (i) => env.levelsOf(list[i], lv);
  assert.equal(at(99).width.level, 5);
  assert.equal(at(0).width.level, 1);
  assert.equal(at(0).empty.level, 5);
  assert.equal(at(99).flow.level, 1);
  assert.equal(at(99).curve.level, 5);
  assert.ok(at(99).width.topPercent <= 2);
});

test("段: 同じ値が多いときは真ん中の順位にする（全部が1か5に寄らない）", () => {
  const list = [...Array(60).fill({ signals: 0 }), ...Array.from({ length: 40 }, (_, i) => ({ signals: 0.1 + i / 10 }))];
  const lv = env.buildLevels(list);
  assert.equal(env.levelsOf({ signals: 2 }, lv).flow.level, 2);
  assert.deepEqual(env.levelsOf({ signals: 0 }, lv).flow, { level: 5, topPercent: 1, best: true }, "信号の無い道は最上段");
  const wide = env.buildLevels([...Array(60).fill({ width: 6 }), ...Array.from({ length: 40 }, (_, i) => ({ width: 6.5 + i / 10 }))]);
  assert.equal(env.levelsOf({ width: 6 }, wide).width.level, 2);
});

test("数字のある長さが3割に満たなければ、この道の数字にしない", () => {
  const m = measure(roadOf(line(139, 139.04), { ref: "D11" }), doc([section({ route: "1", signals: 30 }, line(139, 139.003))]));
  assert.equal(m.summary.basis, "none");
  assert.equal(m.summary.width, null);
  assert.deepEqual(m.flags, []);
  assert.ok(m.runs.some((r) => r.kind === "section"), "グラフには、数字のある所を残す");
});

test("路線の平均が主の道には、混む・大型車・信号の印を付けない", () => {
  const m = measure(roadOf(line(139, 139.04), { ref: "120", highway: "trunk", prefecture: "神奈川県" }),
    doc([section({}, line(139, 139.04, 35.05)), section({}, line(139, 139.04, 34.95))], { "3:120": { name: "一般国道120号", km: 90, values: [1000, 70, 2, 105, 9952, 300, 30, 400, 400, 40, 5] } }));
  assert.equal(m.summary.basis, "route");
  assert.deepEqual(m.flags, []);
});

test("曲がり具合は500mごと。短い半端で跳ね上がらない", () => {
  const zigzag = [];
  for (let i = 0; i <= 22; i++) zigzag.push([139 + i * 0.001, 35 + (i % 2) * 0.0005]);
  const bins = env.curveBins(zigzag);
  assert.ok(bins.every((b) => b.to - b.from >= 250));
  assert.ok(bins.every((b) => b.value > 0 && b.value < 3000));
  assert.equal(bins[0].from, 0);
});

test("曲がり具合は、渡された生成の値を使う（間引いた線からだと小さく出る）。渡されないときだけ線から測る", () => {
  const html = fs.readFileSync(path.join(__dirname, "../public/road-builder.html"), "utf8");
  const server = fs.readFileSync(path.join(__dirname, "../server.js"), "utf8");
  assert.match(html, /const envRequest = [\s\S]{0,260}curviness: metricsOf\(seg\)\.curviness/, "選んだ道の環境に、一覧と同じ曲がり具合を渡す");
  assert.match(server, /curviness: Number\.isFinite\(it\.curviness\) \? it\.curviness : null/);
  const bend = [...line(139, 139.01), [139.01, 35.01]], d = doc([section({}, line(139, 139.01))]);
  assert.equal(measure(roadOf(bend, { curviness: 731 }), d).summary.curviness, 731);
  const own = measure(roadOf(bend, { curviness: null }), d).summary.curviness;
  assert.ok(own > 0 && own < 731, String(own));
});

test("県境をまたぐ道は、両方の県の数字を使う", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "env-"));
  fs.writeFileSync(path.join(dir, "14.json"), JSON.stringify(doc([section({ width: 60 }, line(139, 139.02))])));
  fs.writeFileSync(path.join(dir, "22.json"), JSON.stringify({ ...doc([section({ width: 80 }, line(139.02, 139.04))], {}, "静岡県"), pref: "22" }));
  const m = env.measureRoad(roadOf(line(139, 139.04), { prefecture: "静岡県" }), new env.RoadEnvStore(dir), null);
  fs.rmSync(dir, { recursive: true });
  assert.ok(m.summary.sectionKm > 3.6);
  assert.ok(Math.abs(m.summary.width - 7) < 0.05);
});
