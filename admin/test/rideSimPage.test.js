"use strict";
/** 走行シミュレーターの画面（public/ride-sim.html）の再生。画面の中の関数を抜き出して動かす */
const test = require("node:test"), assert = require("node:assert"), vm = require("node:vm"), fs = require("node:fs"), path = require("node:path");
const HTML = fs.readFileSync(path.join(__dirname, "../public/ride-sim.html"), "utf8");
const pick = (from, to) => { const a = HTML.indexOf(from), b = HTML.indexOf(to, a); assert.ok(a > 0 && b > a, `画面の中に無い: ${from}`); return HTML.slice(a, b); };

function player(rate = 2) {
  const box = vm.createContext({ $: () => ({ value: String(rate), checked: false }), window: {}, stop() { box.stopped = true; }, paintNow() { box.painted.push(box.now()); }, requestAnimationFrame() { box.asked += 1; }, painted: [], asked: 0, stopped: false });
  vm.runInContext(`const state = { t: 0, playing: true, spoken: 0, out: { ticks: [[100], [101], [102]], voices: [] } };
    ${pick("const nowT = ", "function paintNow")} ${pick("let last = 0;", '$("play").onclick')}
    this.now = nowT; this.step = (at, from) => { last = from; frame(at); return state.t; };`, box);
  return box;
}

test("押した時刻より前の描き替えが来ても、頭より前へ戻らない", () => {
  // ⚠️ 頭から再生したときに位置がマイナスになり、「undefined の 0 番」を読んで止まっていた（利用者の報告 2026-12-28）
  const p = player();
  assert.equal(p.step(970, 1000), 0); assert.deepEqual([p.asked, p.stopped], [1, false], "再生が続いていない");
  assert.equal(p.step(1100, 1000), 0.2); assert.equal(p.painted.at(-1), 100.2);
});

test("長く描き替えが無くても、まとめて進みすぎない・終わりで止まる", () => {
  const p = player(5);
  assert.equal(p.step(9000, 1000), 1); assert.equal(p.step(9000, 1000), 2); assert.equal(p.stopped, true); assert.equal(p.painted.at(-1), 102);
});
