"use strict";
/**
 * spokenReadings.js — 経路の名前（道路名・交差点名・方面・地名・IC 名）に、OSM の読み仮名を添える。
 *
 * 利用者の報告（2026-12-07）「ナビの音声案内で地名や道路名、交差点名などが言い間違いが発生する」
 * （iOS の声が「圏央道」を「けんひしみち」と読んだ）→ 判断「A OSM の読み仮名を送る」。
 * 設計書 app repo `docs/nav-spoken-reading-plan.md`。
 *
 * 材料: `data/spoken-readings.json`（`buildSpokenReadings.py`・OSM を焼き直したら作り直す）。
 *   全国で読み仮名が付いているのは 地名 59%・道路 17%・交差点 8%（2026-12-07）。無い名前は添えない。
 * ⚠️ **場所で読みが違う名前**（神戸＝こうべ・かんべ・ごうど）は、指示の始まりの点のセル（0.5°）で引く。
 *    同じセルに無ければ隣の8セルを見て、読みが1つに決まるときだけ使う
 * ⚠️ アプリは読み上げる文だけ仮名にする（画面は漢字のまま・`NavSpokenReading`）。ここは名前と読みを渡すだけ
 */
const fs = require("fs");
const path = require("path");

const FILE = path.join(__dirname, "..", "data", "spoken-readings.json");
/** 1つの経路で添える上限（応答を膨らませない） */
const MAX_PER_ROUTE = 400;
/** IC・JCT などの終わり。アプリは「〇〇JCT」を「〇〇ジャンクション」と言い換えるので、前の部分でも引く */
const FACILITY_SUFFIX = /(スマートIC|SIC|IC|JCT|SA|PA|TB|出入口|出口|入口|インターチェンジ|ジャンクション)$/;

let cached;

function load(file = FILE) {
  if (file === FILE && cached !== undefined) return cached;
  let table = null;
  try {
    const json = JSON.parse(fs.readFileSync(file, "utf8"));
    if (json && json.names && json.cellDegrees > 0) table = json;
  } catch (_) {
    table = null;   // 無ければ黙って添えない（古い箱でも経路は返す）
  }
  if (file === FILE) cached = table;
  return table;
}

/**
 * 名前に見合う長さの読みか。OSM には略称の名前に正式名の読みが付いていることがある
 * （「圏央道」に「しゅとけんちゅうおうれんらくじどうしゃどう」・2026-12-07）。1字あたり4音＋2を超えたら使わない。
 * 括弧や区切りのある名前（「南丹PA(上り)」「甲州街道(本宿交番前)」）も使わない（読みが名前の一部にしか付いていない）。
 * 名前の数字を読んでいない読みも使わない（`readsDigits`）。
 * ⚠️ `buildSpokenReadings.py` の `plausible` と同じ（材料を作り直す前の表もここで落とす）
 */
const SEPARATORS = /[()（）[\]［］;；/／,，、「」<>]/;
function plausible(name, reading) {
  if (SEPARATORS.test(name)) return false;
  const n = [...name].length, r = [...String(reading || "")].length;
  return r > 0 && r <= 4 * n + 2 && readsDigits(name, reading);
}

/**
 * 数字の読み方。桁の読み（じゅう・ひゃく・せん）は 0 と 1 にも入れる（「10」「100」）。
 * ⚠️ 促音・連濁も入れる（「いっせん」「さんびゃく」「ろっぴゃく」「はっぴゃく」）
 */
const DIGIT_KANA = {
  0: ["れい", "ぜろ", "まる", "じゅう", "じゅっ", "じっ", "ひゃく", "びゃく", "ぴゃく", "せん", "ぜん", "とお"],
  1: ["いち", "いっ", "ひと", "じゅう", "じゅっ", "じっ", "ひゃく", "せん", "とお"],
  2: ["に", "ふた", "ふつ", "はた"],
  3: ["さん", "ざん", "み"],
  4: ["よん", "よっ", "よ", "し"],
  5: ["ご", "いつ"],
  6: ["ろく", "ろっ", "む"],
  7: ["なな", "しち", "なの"],
  8: ["はち", "はっ", "ぱち", "や", "よう"],
  9: ["きゅう", "く", "ここの"],
};

/**
 * 名前の数字（全角も）を、読みがどれも読んでいるか。読みに同じ数字がそのまま入っていてもよい（「にししんじゅく1ちょうめ」）。
 * OSM には番号の名前に別の名前の読みが付いていることがある（「環状4号」に「はらじゅくむつうらせん」・
 * 「国道107号」に「くちないばいぱす」・「国道247号」に「こくどうひゃくごじゅうごう」。全国で39件・2026-12-08）。
 * ⚠️ 漢数字は見ない（「九段下＝くだんした」「八王子＝はちおうじ」のように地名の読みが決まっていない）
 */
function readsDigits(name, reading) {
  const digits = new Set(String(name).normalize("NFKC").match(/[0-9]/g) || []);
  const r = String(reading || "").normalize("NFKC");
  return [...digits].every((d) => r.includes(d) || DIGIT_KANA[d].some((k) => r.includes(k)));
}

/** その場所での読み。分からなければ null */
function readingAt(table, name, lat, lon) {
  const v = table && table.names[name];
  if (!v) return null;
  if (typeof v === "string") return plausible(name, v) ? v : null;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const deg = table.cellDegrees;
  const r = Math.floor(lat / deg), c = Math.floor(lon / deg);
  const byCell = new Map(v);
  const here = byCell.get(`${r},${c}`);
  if (here) return plausible(name, here) ? here : null;
  const near = new Set();
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      const x = byCell.get(`${r + dr},${c + dc}`);
      if (x) near.add(x);
    }
  }
  const one = near.size === 1 ? [...near][0] : null;
  return one && plausible(name, one) ? one : null;
}

/** 指示が言うかもしれない名前（日本語のものだけ） */
function namesOfStep(step) {
  const list = [step.roadName, step.spokenRoad, ...(step.roadNames || []), step.intersectionName,
    ...(step.towardNames || []), ...(step.towardPlaces || []), ...(step.exitNames || []), ...(step.branchNames || []),
    // 直進のまま道の名前が変わる所（「この先、直進で富士川街道に入ります」）
    ...(step.roadChanges || []).flatMap((c) => [c.roadName, c.spokenRoad, ...(c.roadNames || [])])];
  const out = [];
  for (const n of list) {
    if (typeof n !== "string") continue;
    const name = n.trim();
    if (name.length < 2 || !/[㐀-鿿々]/.test(name)) continue;
    out.push(name);
    const base = name.replace(FACILITY_SUFFIX, "").trim();
    if (base !== name && base.length >= 2) out.push(base);
  }
  return out;
}

/**
 * 経路の名前の読み（{ 名前: 読み }・読みの分かった名前だけ）。材料が無ければ {}
 * @param steps 経路の指示（`beginIndex` と名前の欄を持つ）
 * @param points 経路の線（[経度, 緯度]）
 */
function readingsForRoute(steps, points, table = load()) {
  const out = {};
  if (!table || !Array.isArray(steps)) return out;
  let count = 0;
  for (const step of steps) {
    const p = (points || [])[step.beginIndex] || (points || [])[0];
    const [lon, lat] = Array.isArray(p) ? p : [NaN, NaN];
    for (const name of namesOfStep(step)) {
      if (name in out) continue;
      const reading = readingAt(table, name, lat, lon);
      if (!reading) continue;
      out[name] = reading;
      if (++count >= MAX_PER_ROUTE) return out;
    }
  }
  return out;
}

module.exports = { FILE, MAX_PER_ROUTE, load, plausible, readingAt, namesOfStep, readingsForRoute };
