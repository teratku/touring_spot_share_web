"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { diffMonths } = require("../lib/jarticDiff");

const LINE = [[139.10, 35.20], [139.11, 35.20]];
/** 緯度を m メートルぶん北へずらす */
const shift = (points, m) => points.map(([x, y]) => [x, y + m / 111000]);
const make = (over = {}) => ({
  id: "jartic-23202608000001", kind: "noMotorcycle", name: "道", prefecture: "愛知県", points: LINE,
  activeMonths: null, activeDays: null, includesHoliday: false, activeHours: null,
  minCc: 0, maxCc: 50,
  jartic: { kindName: "通禁", vehicles: ["原付"], decidedAt: "1997/03/14" },
  ...over,
});
const month = (...list) => new Map([["愛知県", list]]);
const counts = (d) => [d.gone.length, d.added.length, d.changed.length];

test("ID の年月と連番が変わっただけなら増減に数えない", () => {
  const d = diffMonths(month(make()), month(make({ id: "jartic-23202610000777" })));
  assert.deepStrictEqual(counts(d), [0, 0, 0]);
});

test("決定日に時刻が付いただけなら増減に数えない", () => {
  const d = diffMonths(month(make()), month(make({
    jartic: { kindName: "通禁", vehicles: ["原付"], decidedAt: "1997/03/14 0:00:00" },
  })));
  assert.deepStrictEqual(counts(d), [0, 0, 0]);
});

test("前の控えが除外を引いていなくても、変わったに出さない", () => {
  const note = "二輪の自動車・一般原動機付自転車通行止め / 除外車両1：[その他：250cc以下]";
  const d = diffMonths(month(make({ note, minCc: 0, maxCc: 99999 })),
    month(make({ note, minCc: 251, maxCc: 99999 })));
  assert.deepStrictEqual(counts(d), [0, 0, 0]);
});

test("座標がわずかにずれただけなら増減に数えない", () => {
  const d = diffMonths(month(make()), month(make({ id: "x", points: shift(LINE, 40) })));
  assert.deepStrictEqual(counts(d), [0, 0, 0]);
});

test("離れた場所の同じ条件は、別の規制として消えた・増えたに出す", () => {
  const d = diffMonths(month(make()), month(make({ id: "x", points: shift(LINE, 500) })));
  assert.deepStrictEqual(counts(d), [1, 1, 0]);
});

test("同じ内容が2件あって1件だけ消えたら、1件消えたと数える", () => {
  const d = diffMonths(month(make(), make({ id: "b" })), month(make({ id: "c" })));
  assert.deepStrictEqual(counts(d), [1, 0, 0]);
});

test("同じ場所で時間が変わったら、変わったに出す", () => {
  const d = diffMonths(month(make()),
    month(make({ id: "x", activeHours: { from: "07:00", to: "09:00" } })));
  assert.deepStrictEqual(counts(d), [0, 0, 1]);
});

test("同じ ID で区間が短くなったら、変わったに出す", () => {
  const d = diffMonths(month(make()), month(make({ points: [LINE[0], [139.105, 35.20]] })));
  assert.deepStrictEqual(counts(d), [0, 0, 1]);
});

test("取得に失敗した県は、全部消えたと数えずに名前を返す", () => {
  const d = diffMonths(month(make()), new Map());
  assert.deepStrictEqual(counts(d), [0, 0, 0]);
  assert.deepStrictEqual(d.skipped, ["愛知県"]);
});

test("実データ 2026-08 → 2026-10: 消えた6・増えた2・変わった1", (t) => {
  const HISTORY = path.join(__dirname, "..", "data", "restriction-jartic", "history");
  const read = (m) => new Map(fs.readdirSync(path.join(HISTORY, m)).filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(fs.readFileSync(path.join(HISTORY, m, f), "utf8")))
    .map((b) => [b.prefecture, b.candidates]));
  if (!["2026-08", "2026-10"].every((m) => fs.existsSync(path.join(HISTORY, m)))) {
    return t.skip("控えが無い環境");
  }
  const d = diffMonths(read("2026-08"), read("2026-10"));
  assert.deepStrictEqual(counts(d), [6, 2, 1]);
  const by = (list) => list.map((c) => c.prefecture).sort();
  assert.deepStrictEqual(by(d.gone), ["千葉県", "埼玉県", "埼玉県", "埼玉県", "埼玉県", "富山県"].sort());
  assert.deepStrictEqual(by(d.added), ["千葉県", "千葉県"]);
  assert.strictEqual(d.changed[0].before.prefecture, "福岡県");
});
