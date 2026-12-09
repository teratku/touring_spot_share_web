"use strict";
const test = require("node:test");
const assert = require("node:assert");
const ts = require("../lib/tollSaver");
const tollFee = require("../lib/tollFee");

/**
 * いいとこ取り（高速と下道を混ぜて料金を少なくする）の検査（Valhalla 不要）。
 * 利用者の要望（2026-12-06）「高速道路と有料道路と一般のいいとこ取りでルート生成できるようにしたい（料金を少なくしたい）」。
 * 設計書 app repo docs/toll-route-plan.md 7章・15章。
 */

const PENALTY = 300; // tollSaver.js の REENTRY_PENALTY_SECONDS

/** 総当たり: 入口と出口の組を順に選ぶすべての案の最小の費用 */
function brute({ events, lam, local, fee }) {
  const perSec = lam / 3600;
  let best = local("O", "D") != null ? local("O", "D") * perSec : Infinity;
  const go = (cost, lastExit) => {
    // ここから D へ
    if (lastExit != null) {
      const x = local(lastExit, "D");
      if (x != null) best = Math.min(best, cost + x * perSec);
    }
    for (let k = 0; k < events.length; k++) {
      if (events[k].kind !== "entry") continue;
      if (lastExit != null && events[k].s <= events[lastExit].s) continue;
      const toK = lastExit == null ? local("O", k) : local(lastExit, k);
      if (toK == null) continue;
      const c1 = cost + (toK + (lastExit == null ? 0 : PENALTY)) * perSec;
      for (let j = k + 1; j < events.length; j++) {
        if (events[j].kind !== "exit" || events[j].s < events[k].s + 0.5) continue;
        go(c1 + (events[j].t - events[k].t) * perSec + fee(k, j), j);
      }
    }
  };
  go(0, null);
  return best;
}

/** 作り物の道: 10km おきに入口と出口。高速 90km/h・下道 40km/h。料金は (150 + 20×km)×1.1 を走行ごと */
function world(n = 6, seed = 1) {
  let r = seed;
  const rand = () => { r = (r * 16807) % 2147483647; return r / 2147483647; };
  const events = [];
  for (let i = 0; i < n; i++) {
    const s = i * 10 + rand() * 2;
    events.push({ kind: "entry", s, t: (s / 90) * 3600 });
    events.push({ kind: "exit", s: s + 0.2, t: ((s + 0.2) / 90) * 3600 });
  }
  const slow = events.map(() => 0.8 + rand() * 0.6); // 下道の遅さ（区間ごとにばらつく）
  const pos = (k) => (k === "O" ? -2 : k === "D" ? n * 10 + 2 : events[k].s);
  const local = (a, b) => {
    const d = Math.abs(pos(b) - pos(a));
    const f = a === "O" || b === "D" ? 1 : (slow[a] + slow[b]) / 2;
    return (d / 40) * 3600 * f;
  };
  const fee = (k, j) => Math.round(((150 + 20 * (events[j].s - events[k].s)) * 1.1) / 10) * 10;
  return { events, local, fee };
}

test("動的計画法の答えは総当たりと同じ（作り物の道・時間の値段 3 通り・6 か所）", () => {
  for (const seed of [1, 7, 42, 99, 123]) {
    const w = world(6, seed);
    for (const lam of [300, 1000, 2000, 3000, 8000]) {
      const dp = ts.solve({ ...w, lam });
      assert.ok(Math.abs(dp.cost - brute({ ...w, lam })) < 1e-6, `seed ${seed} λ ${lam}: ${dp.cost} ≠ ${brute({ ...w, lam })}`);
    }
  }
});

test("時間の値段が高いと高速を通しで・安いと下道だけ", () => {
  const w = world(6, 3);
  const hi = ts.solve({ ...w, lam: 20000 });
  assert.strictEqual(hi.legs.length, 1, "高速を1回で通さなかった");
  assert.strictEqual(w.events[hi.legs[0][0]].kind, "entry");
  const lo = ts.solve({ ...w, lam: 100 });
  assert.deepStrictEqual(lo.legs, [], "時間の値段が安いのに高速を使った");
});

test("降りて乗り直すと固定額がもう一度かかるので、得が小さければ通しで走る", () => {
  // 入口0 → 出口1(10km) → 入口2 → 出口3(20km)。下道で 1→2 は高速と同じ速さでも、固定額と手間で通しが勝つ
  const events = [
    { kind: "entry", s: 0, t: 0 }, { kind: "exit", s: 10, t: 400 },
    { kind: "entry", s: 10.1, t: 404 }, { kind: "exit", s: 20, t: 800 },
  ];
  const local = (a, b) => (a === "O" && b === 0 ? 60 : a === 3 && b === "D" ? 60 : a === 1 && b === 2 ? 10 : a === "O" && b === "D" ? 5000 : null);
  const fee = (k, j) => Math.round(((150 + 20 * (events[j].s - events[k].s)) * 1.1) / 10) * 10;
  const r = ts.solve({ events, lam: 2000, local, fee });
  assert.deepStrictEqual(r.legs, [[0, 3]]);
});

test("有料の辺の並びを点の番号で切り取る（km は重なった距離の割合・切った端の入口出口の座標は消す）", () => {
  const points = [[139, 35], [139.01, 35], [139.02, 35], [139.03, 35], [139.04, 35]];
  const cum = ts.cumKm(points);
  const c = [{ w: "a", km: 3.6, b: 0, e: 4, p: [35, 139], q: [35, 139.04] }, { brk: true }];
  const s = ts.sliceCompact(c, 1, 3, cum);
  assert.strictEqual(s.length, 1, "尻の切れ目を残した");
  assert.ok(Math.abs(s[0].km - 1.8) < 0.01, `km ${s[0].km}`);
  assert.deepStrictEqual([s[0].b, s[0].e, s[0].p, s[0].q], [1, 3, null, null]);
  // 切らない側の座標は残す
  assert.deepStrictEqual(ts.sliceCompact(c, 0, 2, cum)[0].p, [35, 139]);
});

test("点ごとの累積時間は指示の時間を距離で按分する", () => {
  const points = [[139, 35], [139.01, 35], [139.02, 35], [139.03, 35]];
  const secs = ts.cumSeconds(points, [{ beginIndex: 0, endIndex: 2, durationSeconds: 100 }, { beginIndex: 2, endIndex: 3, durationSeconds: 50 }]);
  assert.deepStrictEqual(secs.map(Math.round), [0, 50, 100, 150]);
});

test("経路の上の出口・入口は同じ向きで通るものだけ・R が乗った所と降りた所も入れる・スマートIC は ETC が無ければ外す", () => {
  // 東へ進む線。有料は点 2〜8
  const points = Array.from({ length: 11 }, (_, i) => [139 + i * 0.002, 35.005]);
  const compact = [{ w: "x", km: 1.1, b: 2, e: 8 }];
  const rec = (kind, lon, brg, name, smart = false) => ({ kind, lat: 35.005, lon, brg, local: [35.006, lon], name, smart });
  const grid = new Map([["3500:13900", [
    rec("exit", 139.008, 90, "東行きの出口"),
    rec("exit", 139.008, 270, "西行きの出口"),
    rec("entry", 139.006, 92, "スマート", true),
    rec("exit", 139.000, 90, "有料の外"),
  ]]]);
  const ev = ts.eventsOnRoute(points, compact, { grid }, {});
  assert.deepStrictEqual(ev.map((e) => [e.kind, e.at, e.name || "", !!e.own]), [
    ["entry", 2, "スマート", true],
    ["entry", 3, "スマート", false],
    ["exit", 4, "東行きの出口", false],
    ["exit", 8, "東行きの出口", true],
  ]);
  const noEtc = ts.eventsOnRoute(points, compact, { grid }, { etc: false });
  assert.ok(!noEtc.some((e) => e.smart), "ETC が無いのにスマートIC を使った");
});

test("経由地は線の上の順に、前の経由地より先のいちばん近い点", () => {
  const points = [[139, 35], [139.01, 35], [139.02, 35], [139.01, 35.0001], [139.03, 35]];
  // 2つ目の経由地は 1 番の点にも近いが、前の経由地（2 番）より先の 3 番
  assert.deepStrictEqual(ts.viaIndices(points, [[139.02, 35], [139.01, 35]]), [2, 3]);
});

test("料金の円: ETC が無ければ現金・料金不明の道は km あたりの見込みを足す", () => {
  const fee = { total: { etc: 1000, cash: 1200 }, unknown: [{ km: 10 }] };
  assert.strictEqual(ts.yenOf(fee, true), 1300);
  assert.strictEqual(ts.yenOf(fee, false), 1500);
  assert.strictEqual(ts.yenOf(null, true), 0);
});

test("出口・入口の表が読めて、中央道の八王子と松本がある", () => {
  const r = ts.loadRamps();
  assert.ok(r, "toll-ramps.json が読めない");
  const all = [...r.grid.values()].flat();
  assert.ok(all.length > 5000, `出口・入口が少ない: ${all.length}`);
  for (const n of ["八王子", "松本", "御殿場"]) {
    assert.ok(all.some((x) => x.name === n && x.kind === "exit"), `${n} の出口が無い`);
    assert.ok(all.some((x) => x.name === n && x.kind === "entry"), `${n} の入口が無い`);
  }
  assert.ok(tollFee.load(), "料金の表が読めない");
});

test("案には、アプリが行き先の並びを組み直す材料（入口・出口・元の経由地の順と区間ごとの条件）が付く", async () => {
  // 東へまっすぐの線（点 0〜20・約 0.91km おき）。有料は点 2〜18。経由地は点 10。
  // 点 6 に出口・点 12 に入口がある。料金は 30 円/km（固定額なし）・高速 90km/h・下道 20km/h
  const lonOf = (i) => Math.round((139 + i * 0.01) * 1e6) / 1e6;
  const points = Array.from({ length: 21 }, (_, i) => [lonOf(i), 35.005]);
  const cum = ts.cumKm(points);
  const R = {
    points, durationSeconds: 1000, tollFee: { total: { etc: 440, cash: 440 }, unknown: [] },
    steps: [{ beginIndex: 0, endIndex: 20, durationSeconds: (cum[20] / 90) * 3600 }],
    tollCompact: [{ w: "x", km: cum[18] - cum[2], b: 2, e: 18 }],
  };
  const grid = new Map();
  const put = (rec) => {
    const k = `${Math.floor(rec.lat / 0.01)}:${Math.floor(rec.lon / 0.01)}`;
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(rec);
  };
  put({ kind: "exit", lat: 35.005, lon: lonOf(6), brg: 90, local: [35.006, lonOf(6)], name: "六番", smart: false });
  put({ kind: "entry", lat: 35.005, lon: lonOf(12), brg: 90, local: [35.006, lonOf(12)], name: "十二番", smart: false });
  const km = (a, b) => {
    const r = Math.PI / 180, x = (b[1] - a[1]) * r * Math.cos(((a[0] + b[0]) / 2) * r), y = (b[0] - a[0]) * r;
    return Math.sqrt(x * x + y * y) * 6371;
  };
  const calls = [];
  const deps = {
    ramps: { grid },
    feeData: {},
    feeOf: (compact) => ({ total: { etc: Math.round(compact.reduce((s, x) => s + (x.km || 0), 0) * 30), cash: 0 }, unknown: [] }),
    // 下道の表: 一直線を 20km/h（[緯度, 経度] の並び）
    matrix: async (src, dst) => src.map((a) => dst.map((b) => ({ sec: (km(a, b) / 20) * 3600, km: km(a, b) }))),
    route: async (from, to, o) => {
      calls.push(o);
      if (o.avoidTolls) {
        return { points, steps: [{ beginIndex: 0, endIndex: 20, durationSeconds: (cum[20] / 20) * 3600 }], durationSeconds: (cum[20] / 20) * 3600 };
      }
      return { points, steps: [], durationSeconds: 1500, tollFee: { total: { etc: 270, cash: 270 }, unknown: [] } };
    },
  };
  const out = await ts.suggest(points[0], points[20], { vias: [points[10]] }, R, deps);
  assert.strictEqual(out.length, 1, `案の数 ${out.length}`);
  const plan = out[0].plan;
  assert.deepStrictEqual(plan.stops.map((x) => x.kind), ["entry", "exit", "via", "entry", "exit"]);
  assert.deepStrictEqual([plan.stops[1].name, plan.stops[2].via, plan.stops[3].name], ["六番", 0, "十二番"]);
  assert.strictEqual(plan.legConditions.length, plan.stops.length + 1);
  assert.deepStrictEqual(plan.legConditions.map((c) => (c.avoidTolls ? "下" : "高")), ["下", "高", "下", "下", "高", "下"]);
  // 元の経由地はそのままの座標
  assert.deepStrictEqual([plan.stops[2].lon, plan.stops[2].lat], points[10]);
  // 出口の点は出口の先の一般道の点（[経度, 緯度]）
  assert.deepStrictEqual([plan.stops[1].lon, plan.stops[1].lat], [lonOf(6), 35.006]);
  // 引き直しは組み直した経由地と条件で
  const last = calls[calls.length - 1];
  assert.strictEqual(last.vias.length, 5);
  assert.strictEqual(last.legConditions.length, 6);
});

test("乗り降りの点のそば（2km 以内）の U ターンだけを拾う", () => {
  const points = [[139.0, 35.0], [139.005, 35.0], [139.05, 35.0]];
  const r = { points, steps: [{ maneuver: "uturnRight", beginIndex: 1 }, { maneuver: "turnLeft", beginIndex: 2 }] };
  // 点 1 から 0.1km の入口 → 拾う。4km 離れた出口 → 拾わない
  assert.deepStrictEqual(ts.uturnsNearStops(r, [[139.006, 35.0], [139.05, 35.0]]), [ts.localKey([35.0, 139.006])]);
  assert.deepStrictEqual(ts.uturnsNearStops({ points, steps: [{ maneuver: "turnLeft", beginIndex: 1 }] }, [[139.006, 35.0]]), []);
  // ⚠️ 2026-12-09 実機で報告（船子北谷）: 入口の点から 1.18km の U ターンを 1km では拾えなかった
  const far = [[139.0, 35.0], [139.0, 35.0106], [139.0, 35.03]];
  const r2 = { points: far, steps: [{ maneuver: "uturnLeft", beginIndex: 0 }] };
  assert.deepStrictEqual(ts.uturnsNearStops(r2, [[139.0, 35.0106]]), [ts.localKey([35.0106, 139.0])], "1.18km 先の入口を拾わない");
  assert.deepStrictEqual(ts.uturnsNearStops(r2, [[139.0, 35.03]]), [], "3.3km 先の入口まで拾う");
  assert.strictEqual(ts.UTURN_NEAR_KM, 2.0);
});

test("乗り降りの点から離れていても、本命より U ターンが多い案は出さない（設計書 17.2）", async () => {
  // 東へまっすぐの線（点 0〜20・点の間は約2.7km）。有料は点 2〜18。経由地は点 10。出口 六番（点 6）・入口 十二番（点 12）
  // ⚠️ 点の間を広く取る（R そのものの乗り降り＝点 2・18 も乗り降りの点。2km 以内だと「そばの U ターン」になる）
  const lonOf = (i) => Math.round((139 + i * 0.03) * 1e6) / 1e6;
  const points = Array.from({ length: 21 }, (_, i) => [lonOf(i), 35.005]);
  const cum = ts.cumKm(points);
  const make = (mainUturns, planUturnAt) => {
    const grid = new Map();
    const put = (rec) => {
      const k = `${Math.floor(rec.lat / 0.01)}:${Math.floor(rec.lon / 0.01)}`;
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(rec);
    };
    put({ kind: "exit", lat: 35.005, lon: lonOf(6), brg: 90, local: [35.006, lonOf(6)], name: "六番", smart: false });
    put({ kind: "entry", lat: 35.005, lon: lonOf(12), brg: 90, local: [35.006, lonOf(12)], name: "十二番", smart: false });
    const km = (a, b) => {
      const r = Math.PI / 180, x = (b[1] - a[1]) * r * Math.cos(((a[0] + b[0]) / 2) * r), y = (b[0] - a[0]) * r;
      return Math.sqrt(x * x + y * y) * 6371;
    };
    const R = {
      points, durationSeconds: 1000, tollFee: { total: { etc: 440, cash: 440 }, unknown: [] },
      steps: [{ beginIndex: 0, endIndex: 20, durationSeconds: (cum[20] / 90) * 3600 },
              ...Array.from({ length: mainUturns }, () => ({ maneuver: "uturnRight", beginIndex: 15 }))],
      tollCompact: [{ w: "x", km: cum[18] - cum[2], b: 2, e: 18 }],
    };
    let n = 0;
    const deps = {
      ramps: { grid }, feeData: {}, lambdas: [2000],
      feeOf: (compact) => ({ total: { etc: Math.round(compact.reduce((s, x) => s + (x.km || 0), 0) * 30), cash: 0 }, unknown: [] }),
      matrix: async (src, dst) => src.map((a) => dst.map((b) => ({ sec: (km(a, b) / 20) * 3600, km: km(a, b) }))),
      route: async (from, to, o) => {
        if (o.avoidTolls) {
          return { points, steps: [{ beginIndex: 0, endIndex: 20, durationSeconds: (cum[20] / 20) * 3600 }], durationSeconds: (cum[20] / 20) * 3600 };
        }
        n += 1;
        // U ターンは点 15。どの乗り降りの点（点 2・6・12・18）からも 8km 以上離れている
        return {
          points, durationSeconds: 1500, tollFee: { total: { etc: 270 + n, cash: 0 }, unknown: [] },
          steps: planUturnAt === null ? [] : [{ maneuver: "uturnRight", beginIndex: planUturnAt }],
        };
      },
    };
    return { R, deps };
  };
  const run = async (mainUturns, planUturnAt) => {
    const { R, deps } = make(mainUturns, planUturnAt);
    return ts.suggest(points[0], points[20], { vias: [points[10]] }, R, deps);
  };
  assert.ok((await run(0, null)).length >= 1, "材料が悪い: U ターンが無くても案が出ない");
  assert.strictEqual((await run(0, 15)).length, 0, "本命に無い U ターンをする案を出している");
  // 本命も同じだけ U ターンするなら出す（案のせいではない）
  assert.ok((await run(1, 15)).length >= 1, "本命と同じ U ターンで案を落としている");
});

test("乗り降りの点のそばで U ターンする案は出さず、その点を外して解き直す（実機で報告 2026-12-06・海老名IC）", async () => {
  // ⚠️ 海老名IC の入口の点（交差点）へ、来た向きからはランプへ曲がれず、通り過ぎて脇道で U ターンして戻っていた
  // 東へまっすぐの線（点 0〜20）。有料は点 2〜18。経由地は点 10。出口が点 6、入口が点 12（上の検査と同じ形）。
  // 最初の案が使う表の IC（λ2000 では入口 十二番）のそばで U ターンさせる → その点を外して解き直す
  const lonOf = (i) => Math.round((139 + i * 0.01) * 1e6) / 1e6;
  const points = Array.from({ length: 21 }, (_, i) => [lonOf(i), 35.005]);
  const cum = ts.cumKm(points);
  const R = {
    points, durationSeconds: 1000, tollFee: { total: { etc: 440, cash: 440 }, unknown: [] },
    steps: [{ beginIndex: 0, endIndex: 20, durationSeconds: (cum[20] / 90) * 3600 }],
    tollCompact: [{ w: "x", km: cum[18] - cum[2], b: 2, e: 18 }],
  };
  const grid = new Map();
  const put = (rec) => {
    const k = `${Math.floor(rec.lat / 0.01)}:${Math.floor(rec.lon / 0.01)}`;
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(rec);
  };
  put({ kind: "exit", lat: 35.005, lon: lonOf(6), brg: 90, local: [35.006, lonOf(6)], name: "六番", smart: false });
  put({ kind: "entry", lat: 35.005, lon: lonOf(12), brg: 90, local: [35.006, lonOf(12)], name: "十二番", smart: false });
  const km = (a, b) => {
    const r = Math.PI / 180, x = (b[1] - a[1]) * r * Math.cos(((a[0] + b[0]) / 2) * r), y = (b[0] - a[0]) * r;
    return Math.sqrt(x * x + y * y) * 6371;
  };
  const planCalls = [];
  let first = null;
  const deps = {
    ramps: { grid },
    feeData: {},
    lambdas: [2000],
    feeOf: (compact) => ({ total: { etc: Math.round(compact.reduce((s, x) => s + (x.km || 0), 0) * 30), cash: 0 }, unknown: [] }),
    matrix: async (src, dst) => src.map((a) => dst.map((b) => ({ sec: (km(a, b) / 20) * 3600, km: km(a, b) }))),
    route: async (from, to, o) => {
      if (o.avoidTolls) {
        return { points, steps: [{ beginIndex: 0, endIndex: 20, durationSeconds: (cum[20] / 20) * 3600 }], durationSeconds: (cum[20] / 20) * 3600 };
      }
      planCalls.push(o.vias);
      // 最初の案が使う表の IC（一般道の点は緯度 35.006）のそばで U ターンする（その IC を使う案はいつも）
      if (!first) first = o.vias.find((v) => v[1] === 35.006) || null;
      const uturn = !!first && o.vias.some((v) => v[0] === first[0] && v[1] === first[1]);
      const at = uturn ? points.findIndex((p) => p[0] === first[0]) : 0;
      return {
        points, durationSeconds: 1500, tollFee: { total: { etc: 270 + planCalls.length, cash: 0 }, unknown: [] },
        steps: uturn ? [{ maneuver: "uturnRight", beginIndex: at }] : [],
      };
    },
  };
  // 経由地は点 10（上の検査と同じ形: 出口で降りて経由地へ寄り、入口から乗り直す）
  const out = await ts.suggest(points[0], points[20], { vias: [points[10]] }, R, deps);
  assert.ok(planCalls.length >= 2, `解き直していない（案を引いた回数 ${planCalls.length}）`);
  assert.ok(out.length >= 1, "解き直した案が無い");
  assert.ok(first, "材料が悪い: 表の IC を使う案が無い");
  for (const o of out) {
    const used = o.plan.stops.filter((x) => x.kind !== "via").map((x) => [x.lon, x.lat]);
    assert.ok(!used.some((e) => e[0] === first[0] && e[1] === first[1]), "U ターンした IC を使った案を出している");
  }
  // 外したのは U ターンのそば（1km 以内）の点だけ。離れた出口 六番 は使える
  assert.ok(out.some((o) => o.plan.stops.some((x) => x.name === "六番")), "U ターンと関係ない IC まで外した");
});
