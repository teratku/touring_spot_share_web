"use strict";
const test = require("node:test"), assert = require("node:assert");
const { strayLine, meters, turn, length, pointAt, startHeadings, endHeading, ahead } = require("../lib/rideStray");

const P = [35.7, 139.75];
/** 頼まれたとおり、まっすぐな道を引く（1点50mおき） */
const straight = async (from, heading, to) => {
  const n = Math.max(1, Math.round(meters(from, to) / 50));
  const line = Array.from({ length: n + 1 }, (_, i) => [from[0] + (to[0] - from[0]) * i / n, from[1] + (to[1] - from[1]) * i / n]);
  return { line, seconds: length(line) / 10 };
};

test("向きの差は -180〜180 で、北をまたいでも合う", () => {
  assert.equal(turn(350, 10), 20); assert.equal(turn(10, 350), -20); assert.equal(turn(0, 270), -90);
});

test("線の途中の点と、始まり・終わりの向き", () => {
  const line = [P, ahead(P, 0, 100), ahead(ahead(P, 0, 100), 90, 100)];
  assert.ok(Math.abs(meters(P, pointAt(line, 60)) - 60) < 0.5);
  assert.ok(meters(ahead(line[1], 90, 50), pointAt(line, 150)) < 0.5);
  assert.ok(startHeadings(line).every((h) => Math.abs(turn(0, h)) < 1));
  assert.ok(Math.abs(turn(90, endHeading(line))) < 1);
});

test("そのまままっすぐ、頼んだ長さまで走る道をつなぐ", async () => {
  const r = await strayLine({ lat: P[0], lng: P[1], heading: 90, meters: 1500 }, straight);
  assert.ok(length(r.line) >= 1500 && length(r.line) < 2600);
  assert.ok(Math.abs(turn(90, startHeadings(r.line)[0])) < 2);
  assert.ok(Math.abs(r.speed - 10) < 0.5);
  // つなぎ目で同じ点が2つ並ばない
  assert.ok(r.line.slice(1).every((p, i) => meters(p, r.line[i]) > 1));
});

test("道が曲がっていたら、次はその向きの先へ走る", async () => {
  // 引くたびに、終わりの60mが30度右へ曲がる道
  const seen = [];
  const r = await strayLine({ lat: P[0], lng: P[1], heading: 0, meters: 2000 }, async (from, h, to) => {
    seen.push(Math.round(h)); const m = meters(from, to), a = ahead(from, h, m - 60);
    return { line: [from, a, ahead(a, h + 30, 60)], seconds: 60 };
  });
  assert.deepEqual(seen, [0, 30, 60]); assert.ok(length(r.line) > 2000);
});

test("遠回りになる長さはやめて、短い長さで引く", async () => {
  const asked = [];
  const r = await strayLine({ lat: P[0], lng: P[1], heading: 0, meters: 200 }, async (from, h, to) => {
    const m = meters(from, to); asked.push(Math.round(m / 10) * 10);
    const s = await straight(from, h, to);
    return m > 300 ? { line: [from, ahead(from, 0, 60), ahead(from, 90, m), to], seconds: 60 } : s;
  });
  assert.deepEqual(asked.slice(0, 4), [900, 600, 400, 250]);
  assert.ok(length(r.line) >= 200);
});

test("出だしが違う向きの道・狙いに着かない道は使わない（無ければ null）", async () => {
  const q = { lat: P[0], lng: P[1], heading: 0, meters: 500 };
  // 右へ出てから戻る道（長さは近い）
  assert.equal(await strayLine(q, async (from, _h, to) => { const m = meters(from, to), a = ahead(from, 90, m * 0.7); return { line: [from, a, ahead(a, 0, m * 0.3)], seconds: 10 }; }), null);
  // 手前で止まる道
  assert.equal(await strayLine(q, async (from, _h, to) => ({ line: [from, ahead(from, 0, meters(from, to) * 0.4)], seconds: 10 })), null);
  // 隣の道に寄った
  assert.equal(await strayLine(q, async (from, h, to) => straight(ahead(from, 90, 40), h, ahead(to, 90, 40))), null);
  assert.equal(await strayLine(q, async () => null), null);
});

test("行き先があればそこへ向かう。向きを付けて引けなければ、向きなしで引く", async () => {
  const to = ahead(P, 200, 700), seen = [];
  const r = await strayLine({ lat: P[0], lng: P[1], heading: 0, to: { lat: to[0], lng: to[1] } }, async (from, h, t) => { seen.push(h); return h == null ? straight(from, h, t) : null; });
  assert.deepEqual(seen, [0, null]);
  assert.ok(meters(r.line[r.line.length - 1], to) < 1);
});
