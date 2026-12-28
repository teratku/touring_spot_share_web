"use strict";
const test = require("node:test"), assert = require("node:assert");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), { execFileSync } = require("node:child_process");
const express = require("express");
const { mountRideSim, build, roadsIn, okPoint, writesPhone, APP } = require("../lib/rideSim");

const VALHALLA = process.env.VALHALLA_URL || "http://127.0.0.1:8002";
const ALL = { south: 24, north: 46, west: 122, east: 146 };

test("点の形", () => {
  assert.ok(okPoint({ lat: 35, lng: 139 }));
  for (const p of [null, { lat: 35 }, { lat: "35", lng: 139 }, { lat: 139, lng: 35 }]) assert.ok(!okPoint(p), JSON.stringify(p));
});

test("仮の端末に書くのは、残す・消す頼みだけ", () => {
  assert.ok(!writesPhone({ phone: true })); assert.ok(!writesPhone({ keep: 1 })); assert.ok(!writesPhone({ phone: true, keep: 0 }));
  for (const more of [{ keep: 1 }, { keepNav: true }, { onlyPhone: true }]) assert.ok(writesPhone({ phone: true, ...more }));
});

test("おすすめ道路は箱に掛かるものだけ。ファイルが変わったら読み直す", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ride-roads-")), file = path.join(dir, "tokyo.json");
  const seg = (id, start, end) => ({ id, start, end });
  fs.writeFileSync(file, JSON.stringify({ segments: [seg("中", [35.7, 139.7], [36.5, 139.7]), seg("外", [36.5, 139.7], [36.6, 139.7])] }));
  fs.writeFileSync(path.join(dir, "tokyo.bak.json"), JSON.stringify({ segments: [seg("控え", [35.7, 139.7], [35.7, 139.7])] }));
  const box = { south: 35, north: 36, west: 139, east: 140 };
  assert.deepEqual(roadsIn(box, dir).map((s) => s.id), ["中"]);
  fs.writeFileSync(file, JSON.stringify({ segments: [seg("新", [35.1, 139.1], [35.2, 139.2])] })); fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
  assert.deepEqual(roadsIn(box, dir).map((s) => s.id), ["新"]);
  fs.rmSync(dir, { recursive: true });
  assert.ok(roadsIn(ALL).length > 1000);
});

// 実際に組んで走らせる。⚠️ 要るもの（アプリの tools/navsim・swiftc・手元の経路エンジン）が無い所では飛ばす
const canRide = (async () => {
  if (!fs.existsSync(path.join(APP, "tools", "navsim", "build.py"))) return "アプリの tools/navsim がありません";
  try { execFileSync("swiftc", ["--version"], { stdio: "ignore" }); } catch { return "swiftc がありません"; }
  try { if (!(await fetch(VALHALLA + "/status")).ok) return "経路エンジンが動いていません"; } catch { return "経路エンジンが動いていません"; }
  return null;
})();

test("アプリの案内のコードを実際に走らせる", async (t) => {
  const why = await canRide; if (why) return t.skip(why);
  await build();
  // ⚠️ 利用者が作った仮の端末の記録に触らない
  const phoneDir = fs.mkdtempSync(path.join(os.tmpdir(), "ride-phone-")); process.env.NAVSIM_PHONE = path.join(phoneDir, "phone");
  const app = express(); app.use(express.json({ limit: "5mb" }));
  const server = app.listen(0, "127.0.0.1"); await new Promise((r) => server.once("listening", r));
  const port = server.address().port;
  mountRideSim(app, { restrictionsFor: () => [], valhalla: VALHALLA, port });
  const post = async (name, body) => { const r = await fetch(`http://127.0.0.1:${port}/api/ride-sim/${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
  const Q = { start: { lat: 35.6946, lng: 139.7709 }, stops: [{ lat: 35.7076, lng: 139.7601, name: "本郷三丁目" }], displacement: "large", departAt: "2026-12-28T01:00:00Z" };
  t.after(() => { server.close(); delete process.env.NAVSIM_PHONE; fs.rmSync(phoneDir, { recursive: true, force: true }); });

  await t.test("案内どおりに着く。声はアプリの文", async () => {
    const o = await post("run", Q);
    assert.equal(o.error, undefined); assert.ok(o.report.summary.arrived); assert.equal(o.report.summary.reroutes, 0);
    assert.ok(o.report.summary.turns >= 3); assert.equal(o.report.summary.noVoice, 0);
    assert.ok(o.voices.some((v) => /まもなく.+です/.test(v.text)));
  });
  await t.test("同じ頼みは同じ結果になる", async () => {
    const [a, b] = await Promise.all([post("run", Q), post("run", Q)]);
    assert.ok(a.voices.length > 5); assert.deepEqual(a.voices, b.voices); assert.deepEqual(a.ticks, b.ticks);
  });
  await t.test("曲がり損ねると外れて、引き直す", async () => {
    const o = await post("sweep", Q), did = o.rows.filter((r) => r.happened);
    assert.ok(did.length >= 2); assert.ok(did.every((r) => r.reroutes >= 1 && r.blind > 0 && r.blind < 60), JSON.stringify(did));
  });
  await t.test("圏外では引き直せない", async () => {
    const calm = await post("run", Q), turn = calm.report.turns[1], [lat, lng] = calm.routes[0].line[1];
    const o = await post("run", { ...Q, events: [{ kind: "offline", lat, lng, seconds: 600 }, { kind: "miss", lat: turn.lat, lng: turn.lng }] });
    const said = o.notes.map((n) => n.text);
    assert.ok(o.notes.some((n) => n.kind === "stray")); assert.equal(o.report.summary.reroutes, 0);
    assert.ok(said.includes("圏外になった（600秒）") && said.includes("引き直しを始めた"), JSON.stringify(said));
    // 通らない場所に置いた出来事は、起きなかったと分かる
    const far = await post("run", { ...Q, events: [{ kind: "stop", lat: 35.6, lng: 139.6 }] });
    assert.ok(far.notes.some((n) => /起きなかった/.test(n.text)));
  });
  await t.test("記録を残すと印が付き、消すと、その記録の印がすぐ消える", async () => {
    // 試しただけの走りは残らない
    assert.ok((await post("run", { ...Q, phone: true })).phone.marks.length > 50);
    assert.deepEqual([(await post("phone", {})).marks.length, (await post("phone", {})).records.length], [0, 0]);
    const kept = (await post("run", { ...Q, phone: true, keep: 1, title: "試し" })).phone;
    assert.deepEqual(kept.records.map((r) => r.title), ["試し"]); assert.ok(kept.marks.length > 50);
    const name = kept.records[0].name;
    assert.equal((await post("phone", { hidden: [name] })).marks.length, 0);
    assert.equal((await post("phone", {})).marks.length, kept.marks.length);
    assert.deepEqual([(await post("phone", { remove: [name] })).marks.length, (await post("phone", {})).records.length], [0, 0]);
    // 記録せずナビだけで走った印は、記録を消しても残る
    assert.ok((await post("run", { ...Q, phone: true, keepNav: true })).phone.marks.length > 50);
    assert.equal((await post("phone", { remove: ["*"] })).marks.length, 0);
  });
  await t.test("別の道を2回走った記録があると、いつもの道を通る", async () => {
    const G = { ...Q, start: { lat: 35.6556, lng: 139.3389 }, stops: [{ lat: 35.6330, lng: 139.2436 }], phone: true };
    const other = { ...G, stops: [{ lat: 35.6447, lng: 139.3210, stop: false }, ...G.stops], stopSeconds: 0 };
    assert.deepEqual((await post("run", { ...other, keep: 1 })).usual, []);
    assert.deepEqual((await post("run", G)).usual, []);
    await post("run", { ...other, keep: 1 });
    const o = await post("run", G);
    assert.equal(o.warning, undefined, "アプリの手順が変わりました。tools/navsim/Runner.swift の写しを見直してください");
    assert.match(o.usual[0], /出発地の近くは、いつもの道を通ります/); assert.ok(o.withoutUsual.meters < o.routes[0].meters);
    const names = (await post("phone", {})).records.map((r) => r.name);
    await post("phone", { remove: [names[0]] });
    assert.deepEqual((await post("run", G)).usual, []);
  });
  await t.test("足りない頼みは断る", async () => {
    assert.equal((await post("run", { start: Q.start, stops: [] })).status, 400);
    assert.equal((await post("sweep", { stops: Q.stops })).status, 400);
  });
});
