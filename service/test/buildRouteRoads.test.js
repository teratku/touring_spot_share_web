/**
 * アプリへの応答に、直進のまま道の名前が変わる所（`roadChanges`）が入ること
 * （利用者の要望 2026-12-28「直進（別の道路に変わる時）道路名もあるとユーザーの安心度が上がる」）
 * 実行: node --test test/buildRouteRoads.test.js
 */
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { buildRouteResponse } = require("../lib/buildRoute");
const BASE = process.env.VALHALLA_URL || "http://localhost:8002";
const up = async () => {
  try { return (await fetch(`${BASE}/status`, { signal: AbortSignal.timeout(2000) })).ok; } catch (e) { return false; }
};

test("名前の変わり目を応答に入れ、読み上げに要る欄だけ渡す", async (t) => {
  if (!(await up())) return t.skip(`Valhalla が居ない（${BASE}）`);
  // 町田街道 → 高尾街道（公開の駅から駅まで）
  const r = await buildRouteResponse({ from: [139.3300, 35.6050], to: [139.2700, 35.6700], vias: [], displacement: "large",
    avoidHighways: true, avoidTolls: true, alternates: 0 }, { baseUrl: BASE, restrictionsFor: async () => [] });
  assert.strictEqual(r.status, 200);
  const steps = r.body.route.steps;
  assert.ok(steps.every((s) => Array.isArray(s.roadChanges)));
  const changes = steps.flatMap((s) => s.roadChanges.map((c) => ({ ...c, of: s.distanceMeters })));
  assert.ok(changes.some((c) => c.spokenRoad === "高尾街道"), `材料が悪い: ${JSON.stringify(changes)}`);
  for (const c of changes) {
    assert.deepStrictEqual(Object.keys(c).sort(), ["meters", "of", "roadName", "spokenRoad"]);
    assert.ok(c.meters >= 200 && c.meters <= c.of - 200, JSON.stringify(c));
  }
});
