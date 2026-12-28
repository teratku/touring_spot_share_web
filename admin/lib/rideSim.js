"use strict";
/**
 * rideSim.js — 走行シミュレーター（/ride-sim）の窓口。手元だけ。
 *
 * 利用者の要望（2026-12-28）:「実機でテストするには時間がかかるので web でシミュレートしたい」。
 *
 * 動かすのは **アプリの案内のコードそのもの**（アプリの tools/navsim が Mac のコマンドに組む）。
 * 声の文・言う時機・引き直しの決まりを、ここや画面に写さないこと（写しは必ずずれる）。
 *   画面 → POST /api/ride-sim/run → navsim（Swift）→ POST /sim/v1/route … 本番の経路サーバと同じ関数
 *                                                  → POST /sim/stray     … 外れたあとに走る道
 *                                                  → POST /sim/roads     … おすすめ道路（手元のデータ）
 * ⚠️ 本番には何も頼まない・書かない。残るのは、仮の端末（~/Library/Caches/touringnavsim/phone）の作り物の記録だけ
 */
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const { buildRouteResponse, buildCorridorResponse } = require("../../service/lib/buildRoute");
const { buildSapaResponse } = require("../../service/lib/sapa");
const { decode } = require("./polyline");   // 5桁の読み方。Valhalla の線は6桁なので 10 で割る
const { strayLine } = require("./rideStray");
const { report, judgeMiss, sideOf } = require("./rideReport");

const WEB = path.join(__dirname, "..", "..");
const APP = process.env.APP_REPO || path.join(WEB, "..", "Xcode", "biketeilen_iOS_clean");
const ROADS_DIR = path.join(__dirname, "..", "data", "road-recommend");
/** 1回の走りを待つ上限 */
const RUN_LIMIT_MS = 5 * 60 * 1000;

function run(command, args, { input = "", timeout }) {
  return new Promise((resolve, reject) => {
    const p = spawn(command, args), out = [], err = [];
    const timer = setTimeout(() => { p.kill("SIGKILL"); reject(new Error(`${Math.round(timeout / 1000)}秒で終わりませんでした`)); }, timeout);
    p.stdout.on("data", (d) => out.push(d)); p.stderr.on("data", (d) => err.push(d));
    p.on("error", (e) => { clearTimeout(timer); reject(e); });
    p.on("close", (code) => { clearTimeout(timer); resolve({ code, out: Buffer.concat(out).toString("utf8"), err: Buffer.concat(err).toString("utf8") }); });
    p.stdin.on("error", () => {});
    p.stdin.end(input);
  });
}

/** 組む（変わっていなければすぐ終わる）。同時に2つ組まない */
let building = null;
function build() {
  if (building) return building;
  const script = path.join(APP, "tools", "navsim", "build.py");
  building = (async () => {
    if (!fs.existsSync(script)) throw new Error(`アプリの tools/navsim が見つかりません（${script}）。アプリのフォルダが「ルート生成の強化」か、それを入れた版になっているか確かめてください`);
    const r = await run("python3", ["-B", script], { timeout: RUN_LIMIT_MS });
    if (r.code !== 0) throw new Error("アプリの案内のコードを組めませんでした。\n" + (r.err.split("\n").filter((l) => /error:/.test(l)).slice(0, 8).join("\n") || r.err.slice(0, 1500)));
    return r.out.trim().split("\n").pop();
  })();
  building.finally(() => { building = null; }).catch(() => {});
  return building;
}

/** 仮の端末に書く頼みか（記録に残す・消す）。ほかの走りは写しの上で走るので、いくつ同時でもよい */
const writesPhone = (q) => !!q.phone && !!(q.onlyPhone || q.keepNav || q.keep > 0);
/** navsim に頼む。⚠️ 仮の端末に書く頼みは1つずつ順に（読むだけの頼みも、書き終わるのを待つ） */
let phoneLine = Promise.resolve();
async function ask(request, base) {
  const exe = await build();
  const go = async () => {
    const r = await run(exe, [], { input: JSON.stringify({ ...request, base }), timeout: RUN_LIMIT_MS });
    let out;
    try { out = JSON.parse(r.out); } catch (e) { throw new Error("走行シミュレーターが途中で止まりました。" + r.err.slice(0, 600)); }
    if (out.error) throw new Error(out.error);
    return out;
  };
  if (!request.phone) return go();
  if (!writesPhone(request)) return phoneLine.then(go);
  const mine = phoneLine.then(go);
  phoneLine = mine.catch(() => {});
  return mine;
}

/** 走らせる。navsim の答え（起きたこと）に、見立て（lib/rideReport.js）を足して返す */
async function ride(request, base) {
  const out = await ask(request, base);
  return { ...out, report: report(out) };
}

/** 仮の端末の中（走った記録・走った道の印・走行済みになったおすすめ道路）。remove … 消す記録（"*" は全部） */
const phone = async ({ remove, hidden }, base) => (await ask({ start: { lat: 0, lng: 0 }, stops: [], phone: true, onlyPhone: true, remove, hidden }, base)).phone;

/** 同時に走らせる数 */
const SWEEP_AT_ONCE = 4, SWEEP_MAX = 40;
/** 曲がり損ねたあと、新しい道に乗ってから見る長さ（秒） */
const SWEEP_AFTER_SECONDS = 90;

/**
 * すべての角で1回ずつ曲がり損ねて、引き直しがどうなるかを一覧にする。
 * ⚠️ 走りは毎回はじめから（途中から始めると、案内が「いまどこか」を取り違えて実機と違う動きになる）
 */
async function sweep({ keep, keepNav, remove, ...request }, base) {
  const calm = await ride({ ...request, events: [] }, base), first = calm.routes[0];
  const corners = first.steps.map((s, i) => ({ ...s, i })).filter((s) => s.i > 0 && sideOf(s.maneuver)).slice(0, SWEEP_MAX);
  const rows = new Array(corners.length);
  let next = 0;
  await Promise.all(Array.from({ length: SWEEP_AT_ONCE }, async () => {
    while (next < corners.length) {
      const k = next++, c = corners[k];
      const row = { step: c.i, side: sideOf(c.maneuver), crossing: c.crossing || null, road: c.road || null, lat: c.lat, lng: c.lng };
      try { rows[k] = { ...row, ...judgeMiss(await ride({ ...request, events: [{ kind: "miss", lat: c.lat, lng: c.lng }], endAfterEvents: SWEEP_AFTER_SECONDS }, base), c.i) }; }
      catch (e) { rows[k] = { ...row, happened: false, why: e.message }; }
    }
  }));
  return { base: calm.report.summary, rows };
}

/** Valhalla で1本引く（外れたあとに走る道） */
function drawer(baseUrl, displacement) {
  const small = displacement === "moped50" || displacement === "small125";
  return async (from, heading, to) => {
    const start = { lat: from[0], lon: from[1], radius: 15 };
    if (Number.isFinite(heading)) { start.heading = Math.round(heading) % 360; start.heading_tolerance = 60; }
    const body = { locations: [start, { lat: to[0], lon: to[1] }], costing: "motorcycle",
                   costing_options: { motorcycle: { use_ferry: 0, use_highways: small ? 0 : 0.5, exclude_unpaved: false } } };
    const res = await fetch(`${baseUrl}/route`, { method: "POST", body: JSON.stringify(body) }).catch(() => null);
    if (!res || !res.ok) return null;
    const leg = (await res.json()).trip.legs[0];
    return { line: decode(leg.shape).map(([lng, lat]) => [lat / 10, lng / 10]), seconds: leg.summary.time };
  };
}

/** 箱に掛かるおすすめ道路（配信する形のまま）。⚠️ 手元のデータ（配信前の直しも入る） */
const roadCache = new Map();
function roadsIn({ south, north, west, east }, dir = ROADS_DIR) {
  const segments = [];
  for (const f of fs.readdirSync(dir).filter((f) => /^[a-z]+\.json$/.test(f))) {
    const file = path.join(dir, f), at = fs.statSync(file).mtimeMs;
    if (roadCache.get(file)?.at !== at) roadCache.set(file, { at, list: JSON.parse(fs.readFileSync(file, "utf8")).segments || [] });
    for (const s of roadCache.get(file).list) {
      const inside = (p) => p && p[0] >= south && p[0] <= north && p[1] >= west && p[1] <= east;
      if (inside(s.start) || inside(s.end)) segments.push(s);
    }
  }
  return segments;
}

const isNumber = Number.isFinite;
const okPoint = (p) => p && isNumber(p.lat) && isNumber(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180;

function mountRideSim(app, { restrictionsFor, valhalla, port }) {
  // ⚠️ navsim から呼ばれる窓口。体と応答は本番の経路サーバと同じ
  app.post("/sim/v1/route", async (req, res) => { const o = await buildRouteResponse(req.body || {}, { baseUrl: valhalla, restrictionsFor }); res.status(o.status).json(o.body); });
  app.post("/sim/v1/route/corridors", async (req, res) => { const o = await buildCorridorResponse(req.body || {}, { baseUrl: valhalla, restrictionsFor }); res.status(o.status).json(o.body); });
  app.post("/sim/v1/sapa", async (req, res) => { const o = await buildSapaResponse(req.body || {}, { baseUrl: valhalla }); res.status(o.status).json(o.body); });
  app.post("/sim/stray", async (req, res) => {
    const q = req.body || {};
    if (!okPoint(q) || !isNumber(q.heading)) return res.status(400).json({ error: "lat・lng・heading が要ります" });
    const r = await strayLine({ ...q, meters: Math.min(5000, q.meters || 1500) }, drawer(valhalla, q.displacement)).catch(() => null);
    if (!r) return res.status(404).json({ error: "道がありません" });
    res.json(r);
  });
  app.post("/sim/roads", (req, res) => res.json({ segments: roadsIn(req.body || {}) }));

  for (const [name, work] of [["run", ride], ["sweep", sweep]]) {
    app.post(`/api/ride-sim/${name}`, async (req, res) => {
      const q = req.body || {};
      if (!okPoint(q.start) || !Array.isArray(q.stops) || !q.stops.length || !q.stops.every(okPoint)) return res.status(400).json({ error: "出発地（start）と行き先（stops）が要ります" });
      try { res.json(await work(q, `http://127.0.0.1:${port}/sim`)); }
      catch (e) { res.status(500).json({ error: e.message }); }
    });
  }
  app.post("/api/ride-sim/phone", async (req, res) => {
    try { res.json(await phone(req.body || {}, `http://127.0.0.1:${port}/sim`)); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
}

module.exports = { mountRideSim, build, ride, sweep, phone, writesPhone, roadsIn, drawer, okPoint, APP };
