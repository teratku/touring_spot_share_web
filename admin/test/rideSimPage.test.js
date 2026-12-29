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

// 速さのつなぎ方と速度計
const drawn = vm.createContext({ Math }); vm.runInContext(`${pick("function eased", "/** 速度計")} ${pick("function pace", "const PACE")} this.eased = eased; this.pace = pace;`, drawn);
/** 北へ走る並び。1秒ごとに進む m */
const going = (...meters) => { let y = 0; return [0, ...meters].map((m, i) => [i, 35 + (y += m) / 111320, 139, Math.round((meters[i] ?? m) * 3.6)]); };

test("1秒ごとの位置のあいだを、速さが滑らかに変わるようにつなぐ", () => {
  const T = going(14, 12, 9, 6, 5, 7, 10, 0, 0, 3, 8), at = (t) => { const i = Math.min(Math.floor(t), T.length - 2); return (T[i][1] + (T[i + 1][1] - T[i][1]) * drawn.eased(T, i, t - i) - 35) * 111320; };
  const speed = (t) => (at(t + 0.01) - at(t - 0.01)) / 0.02;
  for (let i = 0; i < T.length - 1; i++) {
    assert.ok(Math.abs(drawn.eased(T, i, 0)) < 1e-9 && Math.abs(drawn.eased(T, i, 1) - 1) < 1e-9, "1秒ごとの位置からずれた");
    for (let f = 0; f < 1; f += 0.05) assert.ok(at(i + f + 0.05) >= at(i + f) - 1e-6, `${i}秒: 後ろへ戻った`);
  }
  // 減速しているあいだ、秒の変わり目で速さが跳ばない（まっすぐ割ると 14→12→9→6 と段になる）
  for (const t of [1, 2, 3, 4, 5]) assert.ok(Math.abs(speed(t + 0.02) - speed(t - 0.02)) < 0.8, `${t}秒で速さが跳んだ`);
  assert.ok(speed(1.1) > speed(1.9) && speed(2.1) > speed(2.9), "減速に見えない");
  assert.equal(drawn.eased([[0, 35, 139, 0]], 0, 0.3), 0.3);
});

test("速度計は、減速・加速・停車を見分ける", () => {
  const T = [50, 44, 43, 43, 48, 0, 0].map((kmh, i) => [i, 35, 139, kmh]), of = (i, f = 0) => { const p = drawn.pace(T, i, f); return [p.kmh, p.state]; };
  assert.deepEqual([of(0), of(0, 0.5), of(1), of(2), of(3), of(5), of(6)], [[50, "slow"], [47, "slow"], [44, ""], [43, ""], [43, "fast"], [0, "stop"], [0, "stop"]]);
});

test("長く描き替えが無くても、まとめて進みすぎない・終わりで止まる", () => {
  const p = player(5);
  assert.equal(p.step(9000, 1000), 1); assert.equal(p.step(9000, 1000), 2); assert.equal(p.stopped, true); assert.equal(p.painted.at(-1), 102);
});

test("声の設定を、アプリの設定の鍵で渡す", () => {
  const box = vm.createContext({}); vm.runInContext(`${pick("const settings = ", "function request()")} this.settings = settings;`, box);
  const of = (...a) => ({ ...box.settings(...a) });
  assert.deepEqual(of("once", 0), {}); assert.deepEqual(of("once", 2000), { navLongStretchMeters: 2000 });
  assert.deepEqual(of("countdown", 5000), { navDistanceCountStyle: "countdown", navLongStretchMeters: 5000 }); assert.deepEqual(of("off", 0), { navCountsBeforeTurn: false });
  assert.match(pick("function request()", "async function ask"), /settings\(\$\("count"\)\.value, \+\$\("longStretch"\)\.value\)/);
});

test("「あと◯キロ」の間隔は、アプリの設定で選べるものと同じ", (t) => {
  const app = path.join(require("../lib/rideSim").APP, "touringSpotShare/saveRoute/nav/NavAnnouncementSettings.swift");
  if (!fs.existsSync(app)) return t.skip("アプリのフォルダが無い");
  const swift = fs.readFileSync(app, "utf8"), choices = swift.match(/longStretchChoices: \[Int\] = \[([^\]]+)\]/)[1].split(",").map((n) => +n.replace(/[_\s]/g, ""));
  const options = [...pick('<select id="longStretch">', "</select>").matchAll(/value="(\d+)">([^<]+)/g)].map((m) => [+m[1], m[2]]);
  assert.deepEqual(options.map(([v]) => v), choices);
  for (const [v, name] of options.slice(1)) assert.equal(name, `${v / 1000}キロごと`);
  // 先頭が、アプリの初めの設定
  assert.equal(+swift.match(/var longStretchMeters: Int = (\d+)/)[1], options[0][0]); assert.match(swift, /longStretchKey = "navLongStretchMeters"/);
});
