"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { buildCandidates, chainSections, roadName, endLabel } = require("../buildCensusWinterCandidates");

/**
 * 道路交通センサスの冬期通行不可を、調整ツールの規制の候補にする（設計書 app repo docs/census-narrow-winter-plan.md 3章）。
 * 利用者の判断（2026-12-07）「2で」＝いまの冬季閉鎖の登録と照合して、抜けている道を探す。
 */

/** 東へまっすぐ進む線（点の間隔 100m・n 点・始まりの経度 lon0）。[経度, 緯度] */
const 線 = (n, lon0 = 138, lat = 36) =>
  Array.from({ length: n }, (_, i) => [lon0 + (i * 100) / (111320 * Math.cos(lat * Math.PI / 180)), lat]);
const 区間 = (id, line, extra = {}) => ({
  id, type: "3", route: "152", name: "一般国道１５２号", code: "5", label: "冬期通行不可",
  frm: "", frmNote: "", to: "", toNote: "", city: "", meters: line ? (line.length - 1) * 100 : 3000,
  status: line ? "両端が目印" : "目印の間に入らない", line, ...extra,
});

test("名前は全角をそろえて「国道152号」。主要地方道は路線名のまま", () => {
  assert.strictEqual(roadName({ name: "一般国道１５２号" }), "国道152号");
  assert.strictEqual(roadName({ name: "川上佐久線" }), "川上佐久線");
  assert.strictEqual(endLabel("一般国道２５６号", ""), "国道256号");
  assert.strictEqual(endLabel("中央自動車道", "諏訪南IC"), "中央自動車道（諏訪南IC）");
  assert.strictEqual(endLabel("", ""), "");
});

test("同じ路線で端がつながる区間は1本にまとめる（逆向きの線もつなぐ）・離れていれば分ける", () => {
  const a = 線(11);                            // 0〜1000m
  const b = 線(11, a[10][0]).reverse();        // 1000〜2000m（逆向き）
  const c = 線(6, a[10][0] + 0.05);            // 離れた所
  const chains = chainSections([区間("20300001520", a), 区間("20300001530", b), 区間("20300001540", c)]);
  assert.strictEqual(chains.length, 2);
  assert.strictEqual(chains[0].sections.length, 2);
  assert.strictEqual(chains[0].points.length, 21, "逆向きの線を向きを直してつないでいない");
  assert.ok(chains[0].points[20][0] > chains[0].points[0][0], "つないだ線が東へ進んでいない");
  assert.strictEqual(chains[1].sections.length, 1);
});

test("1区間目の向きが逆でも、2区間目とつなぐ", () => {
  const a = 線(11).reverse();                  // 1000〜0m（逆向き）
  const b = 線(11, 線(11)[10][0]);             // 1000〜2000m
  const chains = chainSections([区間("20300001520", a), 区間("20300001530", b)]);
  assert.strictEqual(chains.length, 1);
  assert.strictEqual(chains[0].points.length, 21);
});

test("登録済みの冬季閉鎖が候補の半分以上に重なれば「登録済み」、一部なら残りを足すか確かめると書く", () => {
  const line = 線(31);                                     // 3km
  const regFull = { id: "w1", name: "地蔵峠", kind: "winterClosure", points: 線(31) };
  const regPart = { id: "w2", name: "麦草峠", kind: "winterClosure", points: 線(8) };   // 0.7km
  const full = buildCandidates("長野県", "nagano", [区間("20300001520", line)], { registered: [regFull] });
  assert.strictEqual(full.candidates[0].alreadyRegistered, true);
  assert.strictEqual(full.candidates[0].registeredName, "地蔵峠");
  const part = buildCandidates("長野県", "nagano", [区間("20300001520", line)], { registered: [regPart] });
  const c = part.candidates[0];
  assert.strictEqual(c.alreadyRegistered, false);
  assert.ok(c.reason.includes("一部が登録済みの「麦草峠」"), c.reason);
  assert.ok(c.reason.includes("ゲートの位置に詰める"), "区間全体に付く注意が無い");
  assert.strictEqual(c.kind, "winterClosure");
  assert.strictEqual(c.activePeriod, null, "センサスに無い日付を入れた");
  assert.strictEqual(c.confidence, "センサス");
  assert.strictEqual(c.id, "censusw-nagano-20300001520");
  assert.strictEqual(c.sourceRoad, "国道152号");
});

test("未登録の長いものを先に並べる", () => {
  const short = 線(6, 139), long = 線(31, 139.5), reg = 線(11, 140);
  const { candidates } = buildCandidates("長野県", "nagano", [
    区間("20300001520", short, { route: "1" }),
    区間("20300001530", long, { route: "2" }),
    区間("20300001540", reg, { route: "3" }),
  ], { registered: [{ id: "w", name: "済", kind: "winterClosure", points: reg }] });
  assert.deepStrictEqual(candidates.map((c) => c.alreadyRegistered), [false, false, true]);
  assert.ok(candidates[0].lengthMeters > candidates[1].lengthMeters);
});

test("道筋が当たらなかった区間は候補にせず、名前だけ残す。当たったのに形の無い短い切れ端は数えない", () => {
  const { candidates, unmatched } = buildCandidates("長野県", "nagano", [
    区間("20300001520", null, { frm: "赤石岳公園線", meters: 12400 }),
    区間("20300001530", [], { status: "距離で置いた区切りを含む", meters: 100 }),
    区間("20300001540", 線(2), { meters: 100 }),   // 100m の線（200m 未満は候補にしない）
  ]);
  assert.strictEqual(candidates.length, 0);
  assert.deepStrictEqual(unmatched.map((u) => [u.road, u.from, u.meters]), [["国道152号", "赤石岳公園線", 12400]]);
});
