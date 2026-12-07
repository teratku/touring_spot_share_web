#!/usr/bin/env node
/**
 * buildCensusWinterCandidates.js
 *
 * 道路交通センサス（令和3年度）で**冬期通行不可**の区間（異常気象時等通行規制区分 5〜8）を、調整ツールの規制の候補にする。
 * 出力は admin/data/restriction-census-winter/<romaji>.json（調整ツールの規制タブに 📊 で並ぶ）。
 *
 * ⚠️ 利用者の判断（2026-12-07）「2で」＝冬期通行不可を、いまの冬季閉鎖の登録と照合して、抜けている道を探す
 *    （設計書 app repo `docs/census-narrow-winter-plan.md` 3章）。
 * ⚠️ **そのまま配信しない。** 候補まで。センサスに日付は無い（「冬は通れない」だけ）。毎年の閉鎖日・開通日は
 *    道路管理者の発表で確かめて、調整ツールで日付を入れてから登録する（OSM の候補 `fetchOsmSeasonalClosures.js` と同じ扱い）。
 * ⚠️ 当てているのは一般国道と主要地方道だけ（`buildCensusTraffic.py`）。一般県道の冬季閉鎖は入らない。
 * ⚠️ **出典の表示が要る**（公共データ利用規約 PDL1.0）。候補の `attribution` に入れる。
 * ⚠️ 照合の相手は**手元の** data/road-restrictions。開発用 Web（/dev/winter-closures.html）で本番に足した道は、
 *    先に `node importRestrictions.js --all --pull` で取り込まないと「未登録」に見える。
 *
 * 材料: `buildCensusTraffic.py` が作業場に書く `census-winter-NN.json`（区間ごとの道筋の点・名前・区分）。
 *
 * 使い方:
 *   node buildCensusWinterCandidates.js                 全国（作業場にある県すべて）
 *   node buildCensusWinterCandidates.js --prefecture 長野県
 *   node buildCensusWinterCandidates.js --work <作業場>  既定 ~/Documents/OSM道路データ更新/census-work
 */
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const { ROMAJI } = require("./lib/prefectureRomaji");
const { polylineLength } = require("./lib/roadCsv");
const { simplify, encode, decode } = require("./lib/polyline");
const { overlapRatio } = require("./lib/restrictionOverlap");

const SOURCE = "令和3年度全国道路・街路交通情勢調査（国土交通省）を加工して作成";
const OUT_DIR = path.join(__dirname, "data", "restriction-census-winter");
/** 線の間引き（m・OSM の候補と同じ） */
const TOLERANCE = 15;
/** 同じ路線の区間の端がこれ以内なら1本につなぐ（m） */
const JOIN_METERS = 100;
/** 候補の線のこの割合以上が登録済みの冬季閉鎖・通行止めに重なれば「登録済み」 */
const REGISTERED_RATIO = 0.5;
/** これ以上重なれば「一部が登録済み」と書く */
const PARTIAL_RATIO = 0.1;
/** 重なりとみなす近さ（m）。登録の線は人が引いたもので、センサスの道筋と少しずれる */
const NEAR_METERS = 40;
/** これより短い候補は出さない（m）。区間延長 0km の切れ端（境の行き来）だけのもの */
const MIN_METERS = 200;

const R = 6371000;
function meters(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b[1] - a[1]) / 2) ** 2
    + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(rad(b[0] - a[0]) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** 全角の数字などをそろえ、「一般国道152号」→「国道152号」。主要地方道は路線名のまま（「川上佐久線」） */
function roadName(section) {
  const name = String(section.name || "").normalize("NFKC").replace(/\s+/g, "");
  return name.replace(/^一般国道/, "国道");
}

/** 区間の端の名前（「伊那市・大鹿村境」「一般国道152号（○○IC）」） */
function endLabel(name, note) {
  const n = String(name || "").normalize("NFKC").replace(/^一般国道/, "国道").trim();
  const m = String(note || "").normalize("NFKC").trim();
  return m ? (n ? `${n}（${m}）` : m) : n;
}

/**
 * 同じ路線で端がつながる区間を1本にまとめる（区間番号の順）。
 * ⚠️ 線の向きはそろっているとは限らない（道筋を探した向き）。つなぐ端に合わせて向きを返す
 * @param sections 道筋の当たった区間（`line` は [[経度, 緯度]…]）
 * @returns [{ sections, points }]
 */
function chainSections(sections) {
  const byRoute = new Map();
  for (const s of sections) {
    const key = `${s.type}:${s.route}`;
    if (!byRoute.has(key)) byRoute.set(key, []);
    byRoute.get(key).push(s);
  }
  const chains = [];
  for (const list of byRoute.values()) {
    list.sort((a, b) => String(a.id).localeCompare(String(b.id)));
    let cur = null;
    for (const s of list) {
      const line = s.line;
      if (cur) {
        const tail = cur.points[cur.points.length - 1];
        const head = cur.points[0];
        const ends = [
          { d: meters(tail, line[0]), add: line, flipCur: false },
          { d: meters(tail, line[line.length - 1]), add: [...line].reverse(), flipCur: false },
          // ⚠️ 1区間目の向きが逆のこともある（2区間目を足すときだけ見る）
          ...(cur.sections.length === 1 ? [
            { d: meters(head, line[0]), add: line, flipCur: true },
            { d: meters(head, line[line.length - 1]), add: [...line].reverse(), flipCur: true },
          ] : []),
        ].sort((a, b) => a.d - b.d);
        const best = ends[0];
        if (best.d <= JOIN_METERS) {
          if (best.flipCur) cur.points.reverse();
          cur.points.push(...best.add.slice(1));
          cur.sections.push(s);
          continue;
        }
        chains.push(cur);
      }
      cur = { sections: [s], points: [...line] };
    }
    if (cur) chains.push(cur);
  }
  return chains;
}

/** 手元の登録済みの冬季閉鎖・通行止め（`data/road-restrictions/<romaji>.json`） */
function registeredOf(romaji) {
  const file = path.join(__dirname, "data", "road-restrictions", `${romaji}.json`);
  if (!fs.existsSync(file)) return [];
  let saved;
  try { saved = JSON.parse(fs.readFileSync(file, "utf8")).restrictions || []; }
  catch { return []; }
  return saved.filter((r) => r.kind === "winterClosure" || r.kind === "closed")
    .map((r) => ({ id: r.id, name: r.name, kind: r.kind, points: decode(r.polyline || "") }))
    .filter((r) => r.points.length >= 2);
}

/** OSM から拾った冬季閉鎖の候補（`data/restriction-osm-season/<romaji>.json`） */
function osmSeasonOf(romaji) {
  const file = path.join(__dirname, "data", "restriction-osm-season", `${romaji}.json`);
  if (!fs.existsSync(file)) return [];
  try {
    return (JSON.parse(fs.readFileSync(file, "utf8")).candidates || [])
      .map((c) => ({ id: c.id, name: c.sourceRoad, points: decode(c.polyline || "") }))
      .filter((c) => c.points.length >= 2);
  } catch { return []; }
}

/**
 * 候補の線のうち、相手の線（どれか）に重なる割合のいちばん大きいもの。
 * ⚠️ 向きは「候補のうち何割が登録に入っているか」。登録が候補の一部だけなら割合は小さい（＝残りが未登録）
 */
function bestCover(points, others) {
  let best = null;
  for (const o of others) {
    const ratio = overlapRatio(points, o.points, NEAR_METERS);
    if (ratio > 0 && (!best || ratio > best.ratio)) best = { ...o, ratio: Math.round(ratio * 100) / 100 };
  }
  return best;
}

/** 1県ぶんの候補 */
function buildCandidates(prefecture, romaji, sections, { registered = [], osmSeason = [] } = {}) {
  const matched = sections.filter((s) => Array.isArray(s.line) && s.line.length >= 2);
  // ⚠️ 当たった区間でも、区間延長 0〜100m の切れ端は点が足りず形が無いことがある（境の行き来）。それは数えない
  const UNMATCHED = new Set(["目印の間に入らない", "目印の間の距離が合わない"]);
  const unmatched = sections.filter((s) => !(Array.isArray(s.line) && s.line.length >= 2)
    && (UNMATCHED.has(s.status) || (s.meters || 0) >= MIN_METERS));
  const candidates = [];
  for (const chain of chainSections(matched)) {
    const points = chain.points;
    const length = Math.round(polylineLength(points));
    if (length < MIN_METERS) continue;
    const first = chain.sections[0];
    const last = chain.sections[chain.sections.length - 1];
    const name = roadName(first);
    const from = endLabel(first.frm, first.frmNote);
    const to = endLabel(last.to, last.toNote);
    const labels = [...new Set(chain.sections.map((s) => s.label))];
    const censusMeters = chain.sections.reduce((m, s) => m + (s.meters || 0), 0);
    const reg = bestCover(points, registered);
    const osm = bestCover(points, osmSeason);
    const already = !!(reg && reg.ratio >= REGISTERED_RATIO);
    const reasons = [
      `道路交通センサス（令和3年度）で「${labels.join("・")}」の区間`
        + `（${chain.sections.length}区間・区間延長 ${(censusMeters / 1000).toFixed(1)}km）`,
      "期間はセンサスに無い。道路管理者の発表で日付を入れてから登録すること",
      // ⚠️ センサスは区間ごとの区分。区間の一部（峠のゲートの間）だけが閉まる道でも区間全体に付く
      //    （実測・長野の国道299号: 区間 29.3km のうち、登録済みの麦草峠は 25%）
      "閉まるのは区間の一部のことがある。始点・終点をゲートの位置に詰めること",
    ];
    if (already) reasons.push(`登録済みの「${reg.name}」と重なっている（${Math.round(reg.ratio * 100)}%・二重登録に注意）`);
    else if (reg && reg.ratio >= PARTIAL_RATIO) reasons.push(`一部が登録済みの「${reg.name}」と重なっている（${Math.round(reg.ratio * 100)}%）。残りを足すか確かめること`);
    if (osm && osm.ratio >= PARTIAL_RATIO) reasons.push(`OSM の候補「${osm.name}」と同じ道（${Math.round(osm.ratio * 100)}%）`);
    if (chain.sections.some((s) => s.status === "距離で置いた区切りを含む")) {
      reasons.push("区間の端の一部は距離で置いた。始点・終点を地図で確かめること");
    }
    const polyline = encode(simplify(points, TOLERANCE));
    candidates.push({
      // ⚠️ 作り直しても変わらない id（最初の区間番号）。OSM の候補（osmw-）とは頭を変える
      id: `censusw-${romaji}-${first.id}`,
      prefecture, city: "",
      sourceRoad: name,
      matchedName: name,
      from, to,
      target: `異常気象時等通行規制区分 ${[...new Set(chain.sections.map((s) => s.code))].join("・")}（${labels.join("・")}）`,
      targetLabel: "二輪すべて",
      confidence: "センサス",
      reason: reasons.join(" / "),
      chainPolyline: polyline,
      polyline,
      lengthMeters: length,
      geocode: null,
      kind: "winterClosure",
      minCc: null, maxCc: null,
      activePeriod: null,
      activeMonths: null,
      activeDays: null, includesHoliday: false, activeHours: null,
      fragmentCount: chain.sections.length,
      censusSections: chain.sections.map((s) => s.id),
      alreadyRegistered: already,
      registeredRatio: reg ? reg.ratio : 0,
      registeredName: reg ? reg.name : null,
      osmSeasonName: osm && osm.ratio >= PARTIAL_RATIO ? osm.name : null,
    });
  }
  // 未登録の長いものを先に（調整ツールで上から片付けられるように）
  candidates.sort((a, b) => (a.alreadyRegistered - b.alreadyRegistered) || (b.lengthMeters - a.lengthMeters));
  return {
    candidates,
    // ⚠️ 道筋が当たらなかった区間は形が無いので候補にできない。名前だけ残す（調整ツールで手で足す）
    unmatched: unmatched.map((s) => ({
      id: s.id, road: roadName(s), from: endLabel(s.frm, s.frmNote), to: endLabel(s.to, s.toNote),
      meters: s.meters, label: s.label, status: s.status,
    })),
  };
}

function main() {
  const args = process.argv.slice(2);
  const argVal = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
  const work = argVal("--work") || path.join(os.homedir(), "Documents", "OSM道路データ更新", "census-work");
  const only = argVal("--prefecture");
  const files = fs.readdirSync(work).filter((f) => /^census-winter-\d\d\.json$/.test(f)).sort();
  if (!files.length) {
    console.error(`${work} に census-winter-NN.json がありません。先に buildCensusTraffic.py を走らせてください`);
    process.exit(1);
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const totals = { candidates: 0, registered: 0, newMeters: 0, unmatched: 0 };
  for (const f of files) {
    const doc = JSON.parse(fs.readFileSync(path.join(work, f), "utf8"));
    const prefecture = doc.prefecture;
    if (only && prefecture !== only) continue;
    const romaji = ROMAJI[prefecture];
    if (!romaji) continue;
    const { candidates, unmatched } = buildCandidates(prefecture, romaji, doc.sections || [], {
      registered: registeredOf(romaji), osmSeason: osmSeasonOf(romaji),
    });
    const file = path.join(OUT_DIR, `${romaji}.json`);
    if (!candidates.length && !unmatched.length) {
      if (fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify({ prefecture, romaji, builtAt: new Date().toISOString(), count: 0, source: "census", attribution: `出典：${SOURCE}`, candidates: [], unmatched: [] }, null, 1) + "\n");
      continue;
    }
    fs.writeFileSync(file, JSON.stringify({
      prefecture, romaji,
      builtAt: new Date().toISOString(),
      count: candidates.length,
      source: "census",
      sourceUrl: "https://www.mlit.go.jp/road/census/r3/",
      attribution: `出典：${SOURCE}`,
      osm: doc.osm || "",
      candidates,
      unmatched,
    }, null, 1) + "\n");
    const fresh = candidates.filter((c) => !c.alreadyRegistered);
    const freshKm = fresh.reduce((m, c) => m + c.lengthMeters, 0) / 1000;
    totals.candidates += candidates.length;
    totals.registered += candidates.length - fresh.length;
    totals.newMeters += freshKm * 1000;
    totals.unmatched += unmatched.length;
    console.log(`  ${prefecture.padEnd(5)} 候補 ${String(candidates.length).padStart(3)}本（未登録 ${fresh.length}本・${freshKm.toFixed(1)}km）`
      + `${unmatched.length ? `・道筋が当たらない ${unmatched.length}区間` : ""}　`
      + fresh.slice(0, 3).map((c) => `${c.sourceRoad}（${(c.lengthMeters / 1000).toFixed(1)}km）`).join("・"));
  }
  console.log(`\n候補 ${totals.candidates}本（登録済みと重なる ${totals.registered}本・未登録 ${(totals.newMeters / 1000).toFixed(1)}km）`
    + `・道筋が当たらない ${totals.unmatched}区間`);
  console.log("⚠️ これは候補です。調整ツールの規制タブで日付を入れてから登録してください。");
}

module.exports = { buildCandidates, chainSections, roadName, endLabel, bestCover };

if (require.main === module) main();
