"use strict";
/** 「数字」のページ（/stats）。毎週の報告と同じ数になること・鍵のあるフォルダのほかのファイルを出さないことを主に見る */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const express = require("express");
const { APP } = require("../lib/localDocs");
const stats = require("../lib/localStats");
const roads = require("../lib/roadStats");
const { mountLocalPortal } = require("../lib/localPortal");

const hasApp = fs.existsSync(path.join(APP, "promo/out/stats/youtube.json"));

function fakeApp(t, files) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "stats-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(base, rel)), { recursive: true }); fs.writeFileSync(path.join(base, rel), text); }
  return base;
}

test("精査を、要点と残りに分ける", () => {
  const text = "# 週\n\n## YouTube\n\n表\n\n## 精査\n\n（12-24 に書いた）\n\n**今週の要点**\n- 一つ目\n- 二つ目\n\n**季節との比べ**\n- 残り\n\n## 次の章\n\n別";
  assert.deepEqual(stats.notesOf(text), { points: "- 一つ目\n- 二つ目", rest: "（12-24 に書いた）\n\n**季節との比べ**\n- 残り" });
  assert.deepEqual(stats.notesOf("## 精査\n\n**今週の要点**\n- 最後まで要点"), { points: "- 最後まで要点", rest: "" });
  assert.deepEqual(stats.notesOf("## 精査\n\n見出しの無い精査"), { points: "見出しの無い精査", rest: "" });
  assert.equal(stats.notesOf("## 精査\n\n"), null, "まだ書いていない");
  assert.equal(stats.notesOf("# 週\n\n数字だけ"), null);
});

test("報告の一覧は、週の報告・季節のグラフ・ほかの調べに分ける（鍵は出ない）", (t) => {
  const r = "promo/out/stats/reports/";
  const base = fakeApp(t, { [r + "2026-12-07.md"]: "a", [r + "2026-12-14.md"]: "a", [r + "2026-12-14-season.html"]: "g", [r + "2026-12-26-調べ.md"]: "a", [r + "token.json"]: "{}", "promo/out/stats/token_ga4.json": "{}" });
  const list = stats.reports(base);
  assert.deepEqual(list.weeks, [{ week: "2026-12-14", id: "app/promo/out/stats/reports/2026-12-14.md", season: true }, { week: "2026-12-07", id: "app/promo/out/stats/reports/2026-12-07.md", season: false }]);
  assert.deepEqual(list.others.map((o) => o.title), ["2026-12-26-調べ"]);
  assert.deepEqual(stats.reports(path.join(base, "none")), { weeks: [], others: [] }, "フォルダが無くても落ちない");
});

test("季節のグラフは、週の日付のものだけ開ける", (t) => {
  const base = fakeApp(t, { "promo/out/stats/reports/2026-12-14-season.html": "g", "promo/out/stats/token_ga4.json": "{}", "promo/out/stats/x-season.html": "x" });
  assert.equal(stats.seasonFile("2026-12-14", base), path.join(base, "promo/out/stats/reports/2026-12-14-season.html"));
  for (const w of ["2026-12-07", "../x", "../token_ga4.json", "", undefined, ["2026-12-14", "a"], "2026-12-14\n"]) assert.equal(stats.seasonFile(w, base), null, String(w));
  assert.equal(stats.reportId("../../token"), null);
});

test("週の数字: 計算の道具が無い・動かないときは、理由を言って、失敗を覚えない", async (t) => {
  await assert.rejects(stats.series(fakeApp(t, {})), /weekly\.py がありません/);
  const base = fakeApp(t, { "tools/stats/weekly.py": "" });
  await assert.rejects(stats.series(base, (_c, _a, _o, done) => done(new Error("x"))), /動きませんでした/);
  await assert.rejects(stats.series(base, (_c, _a, _o, done) => done(null, "使い方")), /読めませんでした/);
  let calls = 0;
  const ok = (cmd, args, _o, done) => { calls++; assert.deepEqual([cmd, args.at(-1)], ["python3", "series"]); done(null, '{"metrics":[]}'); };
  assert.deepEqual(await stats.series(base, ok), { metrics: [] });
  await stats.series(base, ok);
  assert.equal(calls, 1, "元が変わらなければ覚えておく");
  fs.mkdirSync(path.join(base, "promo/out/stats"), { recursive: true });
  fs.writeFileSync(path.join(base, "promo/out/stats/ga4.json"), "{}");
  await stats.series(base, ok);
  assert.equal(calls, 2, "取り直したら読み直す");
});

test("週の数字は、書いてある報告の表と同じ", { skip: !hasApp }, async (t) => {
  const d = await stats.series(), week = d.week;
  const file = path.join(APP, `promo/out/stats/reports/${week}.md`);
  if (!fs.existsSync(file)) return t.diagnostic(`${week} の報告がまだ無い`);
  const text = fs.readFileSync(file, "utf8");
  // 報告を書いたあとに数字を取り直していると、比べられない
  const madeAt = Date.parse((text.match(/作った日時 (\S+?)・/) || [])[1]);
  if (d.sources.some((s) => Date.parse(s.fetchedAt) > madeAt)) return t.diagnostic("報告のあとに取り直している");
  const section = (title) => text.split(/^## /m).find((s) => s.startsWith(title)) || "";
  const rows = (s) => s.split("\n").map((l) => l.match(/^\| ([^|]+) \| \*\*([^*]+)\*\* \|/)).filter(Boolean).map((m) => [m[1], m[2]]);
  const NAMES = { "**日本で、1秒以上見た人**": "seen", "使った人": "users", "新しい人": "new", "再生": "views", "視聴時間（分）": "minutes" };
  let checked = 0;
  for (const [title, group] of [["App Store（", "store"], ["アプリ（iOS）", "app"], ["Web", "web"], ["YouTube", "youtube"]]) {
    let last = null;
    for (const [label, text2] of rows(section(title))) {
      const jp = label === "　うち日本", list = d.metrics.filter((m) => m.group === group);
      const m = jp ? last : list.find((x) => x.label === label || (NAMES[label] && x.key === NAMES[label]));
      last = m;
      if (!m) continue;
      const v = (jp ? m.jp : m.values)[week] ?? 0;
      assert.equal(Number(text2.replace(/,/g, "")), m.digits ? v : Math.round(v), `${title} ${label}`);
      checked++;
    }
  }
  t.diagnostic(`比べた数 ${checked}`);
  assert.ok(checked >= 20, `比べた数 ${checked}`);
});

const seg = (o) => ({ id: "a:0", name: "道", ref: "1", lengthKm: 10, score: 50, curviness: 300, ...o });
const env = (o, level = 5) => ({ summary: { basis: "section", width: 6, vol24: 100, signals: 0, flags: [], ...o }, levels: { empty: { level }, flow: { level: 5 }, curve: { level: 5 } } });

test("おすすめ道路の集計: 中央値・割合の元・位置まで合った道だけ", async () => {
  const docs = [{ prefecture: "甲県", romaji: "kou", builtAt: "2026-12-01", segments: [
    seg({ id: "a:0", lanes: { one: 0.3, each: 5, multi: 0 } }), seg({ id: "a:1", curviness: 500, score: 90, lanes: { one: 0.2, each: 5, multi: 0 } }), seg({ id: "a:2", curviness: 100, score: 70 })] },
  { prefecture: "乙県", romaji: "otsu", builtAt: "2026-12-02", segments: [] }];
  const envs = { "a:0": env({ vol24: 5000, flags: ["busy"] }, 1), "a:1": env({}), "a:2": env({ basis: "route", vol24: 99999, width: 1, flags: ["busy"] }) };
  const r = await roads.build(docs, (s) => envs[s.id]);
  assert.deepEqual([r.total.count, r.total.km, r.total.curviness, r.total.score], [3, 30, 300, 70]);
  assert.deepEqual([r.total.known, r.total.busy, r.total.vol24, r.total.width], [2, 1, 2550, 6], "路線の平均しか無い道は入れない");
  assert.deepEqual([r.total.laneKnown, r.total.oneLane], [2, 1], "0.3km から「1車線の区間がある」");
  assert.deepEqual(r.best, { count: 1, roads: [{ id: "a:1", prefecture: "甲県", romaji: "kou", name: "道", ref: "1", km: 10, score: 90, curviness: 500, vol24: 100, width: 6, signals: 0 }] });
  assert.deepEqual([r.prefectures[1].count, r.prefectures[1].curviness, r.builtAt], [0, null, "2026-12-02"], "道の無い県でも落ちない");
});

test("分かれ方: 境目の値は上の階級に入り、データの無い道は数えない", () => {
  const h = roads.histogram({ id: "width", edges: [0, 4, 5.5], label: "幅" }, [3.9, 4, 5.4, 5.5, 20, null, undefined].map((width) => ({ width })));
  assert.deepEqual([h.counts, h.total], [[1, 2, 2], 5]);
  assert.equal(roads.median([]), null);
  assert.equal(roads.median([3, null, 1, 2, 4]), 2.5);
});

test("1車線の長さの境目は、公開サイトの車線の札と同じ", () => {
  const lib = fs.readFileSync(path.join(__dirname, "../../public/roads-lib.js"), "utf8");
  assert.equal(Number(lib.match(/oneKm: ([\d.]+)/)[1]), roads.ONE_LANE_KM);
});

test("窓口: 数字・精査・季節のグラフ。外の名前で開くと断る", async (t) => {
  const app = express();
  mountLocalPortal(app, (res, file) => res.send(file));
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal(await (await fetch(`${base}/stats`)).text(), "stats.html");
  for (const p of ["notes?week=../../token", "notes?week=2020-01-06", "season?week=../token_ga4.json", "season"]) assert.equal((await fetch(`${base}/api/local/stats/${p}`)).status, 404, p);
  const status = await new Promise((resolve) => require("http").get(`${base}/api/local/stats`, { headers: { Host: "evil.example" } }, (r) => { r.resume(); resolve(r.statusCode); }));
  assert.equal(status, 403);
  if (!hasApp) return;
  const d = await (await fetch(`${base}/api/local/stats`)).json();
  assert.ok(d.metrics.length > 20 && d.reports.weeks.length > 0);
  assert.equal(/token|private_key|client_secret|refresh/i.test(JSON.stringify(d)), false, "鍵らしいものが混ざらない");
  const n = await (await fetch(`${base}/api/local/stats/notes?week=${d.reports.weeks.at(-1).week}`)).json();
  assert.match(n.points, /<li>/);
});
