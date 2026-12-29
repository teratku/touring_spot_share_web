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
  await t.test("「あと◯キロ」を選んだ間隔で言う。ほかの声は変わらない", async () => {
    // 小田原 → 芦ノ湖。国道1号を長く走る
    const far = { start: { lat: 35.2564, lng: 139.1553 }, stops: [{ lat: 35.1927, lng: 139.0246, name: "元箱根" }], displacement: "large", departAt: "2026-12-28T01:00:00Z" };
    const km = (v) => +(/あと(\d+)キロです$/.exec(v.text) || [])[1] || 0, rest = (o) => o.voices.filter((v) => !km(v)).map((v) => v.text);
    const [none, two] = await Promise.all([0, 2000].map((m) => post("run", { ...far, settings: m ? { navLongStretchMeters: m } : {} })));
    assert.ok(none.report.summary.arrived && two.report.summary.arrived); assert.deepEqual(none.voices.filter(km), []);
    const said = two.voices.filter(km);
    assert.ok(said.length >= 2, JSON.stringify(two.voices.map((v) => v.text))); assert.ok(said.every((v) => km(v) % 2 === 0));
    // 言った所で、次の曲がりまでの残りがその距離になっている
    for (const v of said) { const left = two.ticks.filter((k) => k[0] <= v.askedAt).at(-1)[7]; assert.ok(Math.abs(left - km(v) * 1000) < 60, `${v.text}: 残り${left}m`); }
    assert.deepEqual(rest(two), rest(none));
  });
  await t.test("曲がり角の手前で減速し、曲がったあと加速する。止まる所の手前でもブレーキを掛ける", async () => {
    const o = await post("run", Q), T = o.ticks, kmh = (i) => T[Math.max(0, Math.min(T.length - 1, i))][3];
    const slow = o.report.turns.filter((x) => x.verdict === "ok").map((x) => T.findIndex((k) => k[0] >= x.t)).filter((i) => i > 8 && i < T.length - 8)
      .map((i) => { const at = [-2, -1, 0, 1, 2].map((d) => i + d).reduce((a, b) => (kmh(b) < kmh(a) ? b : a)); return [kmh(at - 5), kmh(at), kmh(at + 5)]; });
    assert.ok(slow.length >= 3, `曲がり角が少ない: ${slow.length}`);
    // 5秒前の道がもともと遅い所（短い区間）もあるので、はっきり落ちた角がいくつもあることを見る
    assert.ok(slow.every(([, at]) => at <= 35), JSON.stringify(slow));
    assert.ok(slow.filter(([before, at, after]) => before >= at + 10 && after >= at + 10).length >= 2, JSON.stringify(slow));
    // 案内どおりに走るあいだ、急ブレーキ・急加速が無い（1秒に時速9km まで）
    const end = T.findIndex((k) => k[0] >= o.arrived) - 1;
    for (let i = 1; i < end; i++) assert.ok(kmh(i) - kmh(i - 1) <= 9 && kmh(i - 1) - kmh(i) <= 9, `${T[i][0]}秒: ${kmh(i - 1)}→${kmh(i)}km/h`);
    // 「止まる」: その前から落ち、止まっているあいだは0、そのあと走り出す
    const L = o.routes[0].line, p = L[Math.floor(L.length * 0.55)], s = (await post("run", { ...Q, events: [{ kind: "stop", lat: p[0], lng: p[1], seconds: 30 }] })).ticks.map((k) => k[3]);
    const zero = s.indexOf(0), run = s.slice(zero).findIndex((v) => v > 0);
    assert.ok(zero > 0 && run >= 24 && run <= 31, `止まっていたのは${run}秒`);
    assert.ok(s[zero - 6] > s[zero - 4] && s[zero - 4] > s[zero - 2] && s[zero - 1] <= 20, JSON.stringify(s.slice(zero - 8, zero + 1)));
  });
  await t.test("同じ頼みは同じ結果になる", async () => {
    const [a, b] = await Promise.all([post("run", Q), post("run", Q)]);
    assert.ok(a.voices.length > 5); assert.deepEqual(a.voices, b.voices); assert.deepEqual(a.ticks, b.ticks);
  });
  await t.test("曲がり損ねると外れて、引き直す", async () => {
    const o = await post("sweep", Q), did = o.rows.filter((r) => r.happened);
    assert.ok(did.length >= 2); assert.ok(did.every((r) => r.reroutes >= 1 && r.blind > 0 && r.blind < 60), JSON.stringify(did));
  });
  await t.test("引き直した直後の声を、途中で切らない", async () => {
    // ⚠️ 前は「新しいルートで案内します。50メートル先、富坂下交差点を〜」を言い終わる前に角に着くか、「まもなく〜」に切られていた
    const calm = await post("run", Q);
    const rides = await Promise.all([Q, { ...Q, stops: [{ lat: 35.6586, lng: 139.7454, name: "東京タワー" }] }].flatMap((q) => [0, 1, 2, 3, 4, 5].map(async (i) => {
      const plain = q === Q ? calm : await post("run", q), turn = plain.report.turns[i];
      return turn ? post("run", { ...q, events: [{ kind: "miss", lat: turn.lat, lng: turn.lng }], endAfterEvents: 60 }) : { voices: [] };
    })));
    const said = rides.flatMap((o) => o.voices).filter((v) => v.text.startsWith("新しいルートで案内します"));
    assert.ok(said.length >= 6, `引き直しが少ない: ${said.length}`); assert.ok(said.every((v) => v.seconds > 0));
    assert.deepEqual(said.filter((v) => v.cut).map((v) => v.text), []);
  });
  await t.test("圏外・弱い電波では一度だけ知らせ、電波が戻ったら引き直す", async () => {
    const calm = await post("run", Q), turn = calm.report.turns[1], [lat, lng] = calm.routes[0].line[1];
    const miss = { kind: "miss", lat: turn.lat, lng: turn.lng, meters: 5000 };
    const lost = (kind, seconds) => post("run", { ...Q, events: [{ kind, lat, lng, seconds }, miss], endAfterEvents: 20 });
    const [never, off, weak] = await Promise.all([lost("offline", 600), lost("offline", 150), lost("weak", 150)]);
    assert.ok(never.notes.some((n) => n.kind === "stray")); assert.equal(never.report.summary.reroutes, 0);
    const count = (o, w) => o.voices.filter((v) => v.text.includes(w)).length;
    for (const o of [never, off, weak]) {
      // ⚠️ 答えが無いのは道のせいではない。「通れない道」と言って止めない（2026-12-28 に見つけた）
      assert.deepEqual([count(o, "再検索します"), count(o, "通信できないので"), count(o, "通れない道")], [1, 1, 0], JSON.stringify(o.voices.map((v) => v.text)));
    }
    // 返事が来ないと分かったら、頼み方を変えて続けて待たない（1回分の20秒で知らせる）
    const asked = weak.notes.find((n) => n.text === "引き直しを始めた").t, told = weak.voices.find((v) => v.text.includes("通信できないので")).t;
    assert.ok(told - asked < 22, `知らせるまで${told - asked}秒`);
    for (const [o, wait] of [[off, 5], [weak, 35]]) {
      const back = o.notes.find((n) => n.text === "電波が戻った").t, first = o.routes[1];
      assert.ok(first && first.t >= back && first.t - back <= wait, `戻って${first && first.t - back}秒`);
    }
    // 通らない場所に置いた出来事は、起きなかったと分かる
    const far = await post("run", { ...Q, events: [{ kind: "stop", lat: 35.6, lng: 139.6 }] });
    assert.ok(far.notes.some((n) => /起きなかった/.test(n.text)));
  });
  await t.test("圏外で「とばす」「立ち寄る」を押しても、電波が戻ったら経路に入る", async () => {
    const chichibu = { ...Q, start: { lat: 35.9987, lng: 139.0853 }, stops: [{ lat: 36.0063, lng: 139.0862, name: "道の駅ちちぶ" }, { lat: 36.0951, lng: 139.1106, name: "長瀞駅" }] };
    const [L, to] = [(await post("run", chichibu)).routes[0].line, { lat: 36.02674, lng: 139.08933 }];
    const dot = (i) => ({ lat: L[i][0], lng: L[i][1] }), before = Math.floor(L.length * 0.06), after = Math.floor(L.length * 0.16);   // 道の駅の手前・先
    const near = (route, p) => Math.min(...route.line.map(([lat, lng]) => Math.hypot((lat - p.lat) * 111000, (lng - p.lng) * 90000)));
    const press = (kind, at, lost = "offline", seconds = 45) => post("run", { ...chichibu, events: [{ kind: lost, ...dot(at - 12), seconds }, { kind, ...dot(at), to }], endAfterEvents: 60 });
    const [skip, add, late, came] = await Promise.all([press("skip", before), press("add", before), press("add", after), press("skip", before, "weak", 90)]);
    for (const o of [skip, add, late]) {
      const time = (w) => o.notes.find((n) => n.text.includes(w))?.t;
      assert.ok(time("を押した") < time("電波が戻った"), "電波が戻ってから押している（材料が悪い）");
      assert.ok(o.routes[1]?.t >= time("電波が戻った") && o.routes[1].t - time("電波が戻った") <= 5, JSON.stringify(o.notes.map((n) => [n.t, n.text])));
      assert.equal(o.voices.filter((v) => v.text.includes("通信できないので")).length, 1);
    }
    // とばした所は同じ道沿いなので、近さでは見分けられない。区間の終わり（着く所）の数で見る
    const ends = (r) => r.steps.filter((s) => s.legEnd).length;
    assert.deepEqual([skip, add, late].map((o) => o.routes.slice(0, 2).map(ends)), [[2, 1], [2, 3], [2, 2]]);
    // とばすつもりの所に着いて「次へ」を押したら、もう頼むことは無い（頼むと、要らない引き直しで案内が替わる）
    assert.ok(came.notes.some((n) => n.text.includes("「次へ」を押した")), "着いていない（材料が悪い）");
    assert.equal(came.notes.filter((n) => n.text === "引き直しを始めた").length, 1);
    for (const o of [add, late]) assert.ok(near(o.routes[0], to) > near(o.routes[1], to) + 100, `足した所まで${near(o.routes[0], to)}→${near(o.routes[1], to)}m`);
  });
  await t.test("街なかの速さで引き返しても、すぐ気づく。行って戻る道では言わない", async () => {
    const L = (await post("run", Q)).routes[0].line, p = L[Math.floor(L.length * 0.4)];
    const o = await post("run", { ...Q, events: [{ kind: "back", lat: p[0], lng: p[1], meters: 3000 }], endAfterEvents: 20 });
    const from = o.notes.find((n) => n.text === "逆向きに走り出した").t, told = o.voices.find((v) => v.text.includes("進む向きが逆です"));
    const fast = Math.max(...o.ticks.filter(([t]) => t >= from && t <= from + 10).map((k) => k[3]));
    assert.ok(fast < 54, `材料が悪い（時速${fast}km）`);   // 前は時速54km より遅いと気づかなかった（2026-12-28）
    assert.ok(told && told.t - from <= 15, `気づくまで${told && told.t - from}秒`);
    // 城ヶ島まで行って、同じ道を戻る。位置が15m ずれていても言わない
    const cape = await post("run", { ...Q, start: { lat: 35.1777, lng: 139.6329 }, stops: [{ lat: 35.1336, lng: 139.6190, name: "城ヶ島" }, { lat: 35.1777, lng: 139.6329, name: "三崎口" }], gpsNoise: 15 });
    assert.ok(cape.report.summary.arrived); assert.equal(cape.voices.filter((v) => v.text.includes("進む向きが逆です")).length, 0);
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
