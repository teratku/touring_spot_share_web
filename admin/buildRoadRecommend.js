#!/usr/bin/env node
/**
 * buildRoadRecommend.js
 *
 * 道路グリッドCSVから「走って楽しい区間」を全国分まとめて作るバッチ。
 * 生成物は admin/data/road-recommend/<romaji>.json に出す。
 *
 * ⚠️ このスクリプトが「正」。アプリ側にも曲率計算が残っているが、
 *    そちらは配信が取れなかったときのフォールバック専用。
 *    2か所で同じ式を維持すると必ずずれるので、重みや閾値を変えるときはここだけを直す。
 *
 * 使い方:
 *   node buildRoadRecommend.js --audit                  # 元データの健全性を確認（まずこれ）
 *   node buildRoadRecommend.js --audit --limit 200      # 一部だけ見る（速い）
 *
 * 既定の入力は ~/Downloads/python（prefecture / city を持つ方）。
 * --input で別ディレクトリも指定できる。
 */
"use strict";

const fs = require("fs");
const crypto = require("crypto");
const os = require("os");
const path = require("path");
const { parseWkt, polylineLength, distanceMeters, listGridFiles, readGridFile } = require("./lib/roadCsv");
const { PrefectureLocator } = require("./lib/prefectureLocator");
const { stitch } = require("./lib/roadStitcher");
const { extract, score } = require("./lib/funSegments");
const { simplify, encode, decode: decodePolyline } = require("./lib/polyline");
const { applyOverrides, deliveredTop } = require("./lib/roadOverrides");
const { loadTollIndex, applyToll } = require("./lib/roadToll");
const { narrowWayIds, buildNarrowIndex, applyNarrow } = require("./lib/roadNarrow");
const { loadLanes, buildLaneIndex, applyLanes, lanesSignature } = require("./lib/roadLanes");
const roadEnv = require("./lib/roadEnv");
const censusTraffic = require("./lib/censusTraffic");
const { blockedSegments } = require("./lib/restrictionOverlap");
const { loadSurfaces, measureUnpaved, key: surfaceKey } = require("./lib/roadSurface");
const {
  loadSpots, buildIndex, countNearbySpots, sceneryBonus,
} = require("./lib/scenerySpots");

// ---- 引数 ----
const args = process.argv.slice(2);
function argVal(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const AUDIT = args.includes("--audit");
const BUILD = args.includes("--build");
const ONLY_PREFECTURE = argVal("--prefecture", null);
const TOP = Number(argVal("--top", "150"));

const { ROMAJI } = require("./lib/prefectureRomaji");
const romaji = (pref) => ROMAJI[pref] || pref;

/**
 * 世代の管理。
 *
 * ⚠️ generation を固定にしてはいけない。アプリは索引の generation が手元と違うときだけ
 *    落とし直す（RoadRecommendStore.needsDownload）。固定のままだと調整を反映して
 *    再配信しても、すでに落としたユーザーには永遠に届かない。
 *
 * ⚠️ かといって毎回上げてもいけない。47県ぶん上げるとユーザー全員が 3.6MB を
 *    落とし直す。中身が変わったときだけ上げる。
 *
 * 中身のハッシュを控えておき、変わったときだけ +1 する。
 */
const GENERATION_FILE = path.join(__dirname, "data", "road-generation.json");

function readGenerations() {
  if (!fs.existsSync(GENERATION_FILE)) return {};
  try { return JSON.parse(fs.readFileSync(GENERATION_FILE, "utf8")); }
  catch { return {}; }
}

function writeGenerations(all) {
  fs.mkdirSync(path.dirname(GENERATION_FILE), { recursive: true });
  fs.writeFileSync(GENERATION_FILE, JSON.stringify(all, null, 1) + "\n");
}

/** 配信する中身のハッシュ。並び順・点数・説明・ポリラインが変われば変わる */
function contentHash(segments) {
  const payload = segments.map((s) =>
    [s.name, s.title || "", s.note || "", (s.tags || []).join("|"), s.score, s.polyline]
      // ⚠️ **有料の道だけ足す。** 全部の区間に足すと、有料の道が無い県まで指紋が変わり、
      //    配信し直すまでアプリが「新しい版」を落とし直し続ける（`road_recommend/<県>` の contentHash）
      .concat(s.toll ? [`toll:${s.toll}:${s.tollKm ?? ""}`] : [])
      // ⚠️ 狭い区間（`lib/roadNarrow.js`）も**ある道だけ**足す（有料と同じ理由）
      .concat(s.narrowKm ? [`narrow:${s.narrowKm}`] : [])
      // 車線（`lib/roadLanes.js`）も分かった道だけ足す
      .concat(s.lanes ? [lanesSignature(s.lanes)] : [])
      .join("\u0001")
  ).join("\u0002");
  return crypto.createHash("sha1").update(payload).digest("hex").slice(0, 12);
}

/** 開発者の調整を読む。無ければ空 */
function readOverrides(prefecture) {
  const file = path.join(__dirname, "data", "road-overrides", `${romaji(prefecture)}.json`);
  if (!fs.existsSync(file)) return { overrides: {}, added: {} };
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    // ⚠️ `added`（手で足した道）も一緒に返すこと。落とすと、画面で足して保存した道が
    //    生成に乗らず「配信ボタンを押したのに出てこない」ことになる
    return { overrides: raw.overrides || {}, added: raw.added || {} };
  } catch (e) {
    console.error(`⚠️ 調整ファイルを読めない: ${file}（${e.message}）`);
    return { overrides: {}, added: {} };
  }
}

/**
 * 答え合わせ用の「正解リスト」。ツーリングで名の知れた道。
 * 上位に来ていなければ、重みか区間の切り出しが間違っている。
 *
 * ⚠️ OSM に載っている名前で書くこと。通称は入っていないことが多い。
 *    「椿ライン」「ヤビツ峠」「麦草峠」「金精道路」「霧降高原道路」はいずれも
 *    名前として存在しなかった（椿ラインは正式名の「湯河原箱根線」で9位に入っている）。
 *    通称で書くと、抜き出せているのに「❌ 抜き出せていない」と出て判断を誤る。
 */
const KNOWN = {
  栃木県: ["いろは坂", "もみじライン", "塩原矢板線", "鹿沼足尾線"],
  群馬県: ["草津", "志賀", "赤城", "榛名", "妙義"],
  長野県: ["ビーナス", "美ヶ原", "白樺"],
  神奈川県: ["湯河原箱根線", "芦ノ湖"],
  静岡県: ["西伊豆", "富士山スカイライン"],
  大分県: ["別府", "阿蘇"],
};
/**
 * 既定の入力は全国をカバーしている方。
 *
 * ⚠️ ~/Downloads/python は列が豊富（prefecture / city / road_category を持つ）が、
 *    緯度 24.0〜36.0度ぶんしか無い。北海道・東北・栃木・群馬・新潟・富山・石川が
 *    丸ごと欠けている（12県）。おすすめ道路の主役級が抜けるので使えない。
 *    grid_csvs_japan_empty は列が osm_id,name,highway,ref,geometry の5つだけだが
 *    緯度 24.0〜45.5度で全国そろっている。県は座標から自前で当てる。
 */
const DEFAULT_INPUT = path.join(os.homedir(), "Documents", "grid_csvs_japan_empty");
const INPUT_DIR = path.resolve(argVal("--input", DEFAULT_INPUT));
const LIMIT = Number(argVal("--limit", "0")) || 0;

/**
 * 走って楽しい道の候補にする道種。
 *
 * ⚠️ trunk を外してはいけない。このデータでは国道の峠道が trunk になっており、
 *    第一いろは坂・第二いろは坂も trunk だった。除外していたせいで、
 *    栃木でいちばん有名な道が候補にすら上がっていなかった。
 *    交通量が多い幹線が混ざるぶんは CLASS_RANK（trunk=0.5）で下げる。
 *
 * motorway は高速・自動車専用なので入れない。
 */
const TARGET_HIGHWAYS = new Set(["primary", "secondary", "tertiary", "trunk"]);

const PREFECTURES = [
  "北海道", "青森県", "岩手県", "宮城県", "秋田県", "山形県", "福島県",
  "茨城県", "栃木県", "群馬県", "埼玉県", "千葉県", "東京都", "神奈川県",
  "新潟県", "富山県", "石川県", "福井県", "山梨県", "長野県", "岐阜県", "静岡県", "愛知県",
  "三重県", "滋賀県", "京都府", "大阪府", "兵庫県", "奈良県", "和歌山県",
  "鳥取県", "島根県", "岡山県", "広島県", "山口県",
  "徳島県", "香川県", "愛媛県", "高知県",
  "福岡県", "佐賀県", "長崎県", "熊本県", "大分県", "宮崎県", "鹿児島県", "沖縄県",
];

/**
 * CSV の prefecture 値を正式名に直す。
 *
 * ⚠️ CSV は「鹿児島」のように接尾辞（都/道/府/県）を落とした表記で入っている。
 *    そのまま47県表と突き合わせると全県が「欠けている」と出る。
 */
const PREFECTURE_BY_SHORT = (() => {
  const map = new Map();
  for (const full of PREFECTURES) {
    map.set(full, full);
    // 北海道は「北海」にしない
    if (full !== "北海道") map.set(full.replace(/[都府県]$/, ""), full);
  }
  return map;
})();

function normalizePrefecture(raw) {
  if (!raw) return null;
  return PREFECTURE_BY_SHORT.get(raw.trim()) || null;
}

// ---- 監査 ----

async function audit() {
  if (!fs.existsSync(INPUT_DIR)) {
    console.error(`入力ディレクトリが無い: ${INPUT_DIR}`);
    process.exit(1);
  }
  let files = listGridFiles(INPUT_DIR);
  if (LIMIT) files = files.slice(0, LIMIT);
  if (files.length === 0) {
    console.error(`roads_grid_*.csv が見つからない: ${INPUT_DIR}`);
    process.exit(1);
  }

  const locator = new PrefectureLocator();
  console.log(`入力: ${INPUT_DIR}`);
  console.log(`ファイル: ${files.length}件${LIMIT ? `（--limit ${LIMIT} で制限中）` : ""}`);
  console.log(`県境ポリゴン: ${locator.prefectureCount}県 / ${locator.shapes.length}枚\n`);

  const byPref = new Map();       // 県 → { files:Set, roads, targetRoads, meters }
  const highwayCount = new Map();  // highway → 件数
  const categoryCount = new Map(); // road_category → 件数
  const missing = { name: 0, prefecture: 0, geometry: 0, city: 0 };
  const unknownPref = new Map();   // 47県表に無い prefecture 値
  let totalRows = 0;
  let headerSeen = null;
  const started = Date.now();

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const base = path.basename(file);
    const header = await readGridFile(file, ({ get }) => {
      totalRows++;
      const highway = get("highway");
      const category = get("road_category");
      const name = get("name");
      const rawPref = get("prefecture");
      const city = get("city");
      const wkt = get("geometry");

      highwayCount.set(highway || "(空)", (highwayCount.get(highway || "(空)") || 0) + 1);
      categoryCount.set(category || "(空)", (categoryCount.get(category || "(空)") || 0) + 1);

      if (!name) missing.name++;
      if (!city) missing.city++;

      const points = parseWkt(wkt);
      if (!points) { missing.geometry++; return; }

      // CSV に prefecture があればそれを使い、無ければ座標から当てる
      let pref = normalizePrefecture(rawPref);
      if (!pref) {
        if (rawPref) unknownPref.set(rawPref, (unknownPref.get(rawPref) || 0) + 1);
        pref = locator.locatePolyline(points);
      }
      if (!pref) { missing.prefecture++; return; }
      let entry = byPref.get(pref);
      if (!entry) {
        entry = { files: new Set(), roads: 0, targetRoads: 0, meters: 0, targetMeters: 0 };
        byPref.set(pref, entry);
      }
      entry.files.add(base);
      entry.roads++;
      const meters = polylineLength(points);
      entry.meters += meters;
      if (TARGET_HIGHWAYS.has(highway)) {
        entry.targetRoads++;
        entry.targetMeters += meters;
      }
    });
    if (!headerSeen) headerSeen = header;
    if ((i + 1) % 250 === 0) {
      process.stderr.write(`  ${i + 1}/${files.length} ファイル…\r`);
    }
  }
  process.stderr.write("".padEnd(40) + "\r");

  console.log(`列: ${headerSeen.join(", ")}`);
  console.log(`行数: ${totalRows.toLocaleString()}  （${((Date.now() - started) / 1000).toFixed(1)}秒）\n`);

  // --- 県ごとのカバレッジ ---
  console.log("── 都道府県ごとのカバレッジ ──");
  console.log("県         グリッド    道路数   総延長km   対象道路   対象延長km");
  const found = [];
  const absent = [];
  for (const pref of PREFECTURES) {
    const e = byPref.get(pref);
    if (!e) { absent.push(pref); continue; }
    found.push(pref);
    console.log(
      pref.padEnd(9) +
      String(e.files.size).padStart(7) +
      String(e.roads).padStart(10) +
      (e.meters / 1000).toFixed(0).padStart(11) +
      String(e.targetRoads).padStart(11) +
      (e.targetMeters / 1000).toFixed(0).padStart(12)
    );
  }
  console.log(`\n収録: ${found.length}/47 県`);
  if (absent.length) {
    console.log(`⚠️ データが無い県 (${absent.length}): ${absent.join("、")}`);
  }
  if (unknownPref.size) {
    const list = [...unknownPref.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
    console.log(`⚠️ 47県に当てられなかった prefecture 値 (${unknownPref.size}種): ` +
                list.map(([k, v]) => `${k}(${v})`).join("、"));
  }

  // --- highway の分布 ---
  console.log("\n── highway の分布 ──");
  const highways = [...highwayCount.entries()].sort((a, b) => b[1] - a[1]);
  for (const [key, count] of highways.slice(0, 20)) {
    const mark = TARGET_HIGHWAYS.has(key) ? " ← 対象" : "";
    console.log(`  ${key.padEnd(20)} ${String(count).padStart(9)}  ${(count / totalRows * 100).toFixed(1)}%${mark}`);
  }
  if (highways.length > 20) console.log(`  …他 ${highways.length - 20} 種類`);

  // --- road_category の実値（設計書で未確認だった項目）---
  console.log("\n── road_category の実値 ──");
  const categories = [...categoryCount.entries()].sort((a, b) => b[1] - a[1]);
  for (const [key, count] of categories.slice(0, 15)) {
    console.log(`  ${key.padEnd(20)} ${String(count).padStart(9)}  ${(count / totalRows * 100).toFixed(1)}%`);
  }

  // --- 欠損 ---
  console.log("\n── 欠損率 ──");
  for (const [key, count] of Object.entries(missing)) {
    console.log(`  ${key.padEnd(12)} ${String(count).padStart(9)}  ${(count / totalRows * 100).toFixed(1)}%`);
  }

  console.log("\n── 県の判定内訳 ──");
  const st = locator.stats;
  const totalLocate = st.hits + st.cacheHits + st.nearby + st.boxed + st.misses;
  if (totalLocate > 0) {
    console.log(`  ポリゴン内     ${String(st.hits + st.cacheHits).padStart(9)}  ${((st.hits + st.cacheHits) / totalLocate * 100).toFixed(1)}%`);
    console.log(`  近傍で補完     ${String(st.nearby).padStart(9)}  ${(st.nearby / totalLocate * 100).toFixed(1)}%  ← 海沿い`);
    console.log(`  矩形で補完     ${String(st.boxed).padStart(9)}  ${(st.boxed / totalLocate * 100).toFixed(1)}%  ← 離島`);
    console.log(`  当てられず     ${String(st.misses).padStart(9)}  ${(st.misses / totalLocate * 100).toFixed(1)}%`);
  }

  console.log("\n判定:");
  if (absent.length === 0) {
    console.log("  ✅ 47県すべてにデータがある。このまま区間切り出しへ進める");
  } else {
    console.log(`  ❌ ${absent.length}県が欠けている: ${absent.join("、")}`);
  }
}

// ---- 生成 ----

/**
 * 区間ポリラインの間引き。
 *
 * ⚠️ 粗くしすぎると峠の形が消える。100m で間引いたら1区間あたり平均11点まで落ち、
 *    復号した線の長さが実際より最大 38.6% 短くなった（＝カーブを直線で突っ切る）。
 *    地図に描くと道から外れて見える。
 *    実測（栃木県・150区間）:
 *      100m → 平均11点 / 長さ誤差 38.6% / 59KB
 *       50m → 平均19点 / 長さ誤差 18.2% / 63KB
 *       20m → 平均35点 / 長さ誤差  5.6% / 71KB
 *       10m → 平均52点 / 長さ誤差  5%未満 / 80KB   ← これを使う
 *    1県 80KB なら全国で 3.5MB 程度。上限（300KB/県）には十分収まる。
 */
const OUTPUT_TOLERANCE_METERS = 10;


/**
 * 二輪が通れない規制と重なるおすすめ道路の番号。
 *
 * ⚠️ 規制データが無い県では何も落とさない（`data/road-restrictions/<romaji>.json`）。
 *    規制を登録していない県のおすすめが黙って減る、ということは起きない。
 *
 * ⚠️ 判定そのものは `lib/restrictionOverlap.js` の `blockedSegments` に置いてある。
 *    ここに書いていたときは区間の形を `seg.points` で渡しており、区間が持っているのは
 *    `polyline` なので**一度も働いていなかった**（エラーは出ず「0本除外」と出るだけ）。
 *    テストできる場所に移し、`test/roadRecommendBlocked.test.js` で押さえている。
 */
function blockedByRestrictions(pref, segments) {
  const file = path.join(__dirname, "data", "road-restrictions", `${romaji(pref)}.json`);
  if (!fs.existsSync(file)) return new Set();
  let saved;
  try { saved = JSON.parse(fs.readFileSync(file, "utf8")).restrictions || []; }
  catch { return new Set(); }

  const found = blockedSegments(saved, segments);
  for (const [index, hits] of found) {
    console.log(`     ・${segments[index].name} … ${hits.map((h) => `${h.name}(${Math.round(h.ratio * 100)}%)`).join(" / ")}`);
  }
  return new Set(found.keys());
}

async function build() {
  const locator = new PrefectureLocator();
  let files = listGridFiles(INPUT_DIR);
  if (LIMIT) files = files.slice(0, LIMIT);

  console.log(`入力: ${INPUT_DIR}（${files.length}ファイル）`);
  if (ONLY_PREFECTURE) console.log(`対象: ${ONLY_PREFECTURE} のみ`);
  // ⚠️ **有料の道のデータが無ければ判定しない**（有料の印が付かないだけ。人が決めた値は付く）。
  //    黙らないこと: 付かないまま配信すると、アプリの「有料」とルート生成の基準が効かない
  const tollIndex = loadTollIndex();
  if (!tollIndex) {
    console.log("⚠️ 有料の道のデータ（data/toll-ways.json）がありません。有料の判定をしません。"
      + "作り方は buildTollWays.js の先頭に書いてあります");
  }
  // ⚠️ **狭い区間**（車道 5.5m 未満の国道・主要地方道。道路交通センサス・`lib/roadNarrow.js`）。
  //    材料が無ければ付かないだけ（黙らない: 付かないまま配信すると、アプリの「狭い区間」の札が出ない）
  const narrowIds = narrowWayIds(censusTraffic.load());
  console.log(narrowIds.size
    ? `狭い区間の道 ${narrowIds.size.toLocaleString()}本を読みました（道路交通センサス）`
    : "⚠️ data/census-ways.json に狭い区間の道がありません。狭い区間の札は付きません（buildCensusTraffic.py で作れます）");

  // ⚠️ **車線**（1車線・片側1車線・片側2車線以上。OSM の車線数 → 無い所は道路交通センサス。`lib/roadLanes.js`）。
  //    材料が無ければ付かないだけ（黙らない: 付かないまま配信すると、アプリの車線の札が消える）
  const laneTags = loadLanes();
  const censusEnv = new roadEnv.RoadEnvStore();
  const hasCensusEnv = censusEnv.codes().length > 0;
  console.log(laneTags.size
    ? `車線数のある道 ${laneTags.size.toLocaleString()}本を読みました（OSM）`
    : "⚠️ data/road-lanes.csv がありません。車線の札は付きません（buildRoadLanes.py で作れます）");
  if (laneTags.size && !hasCensusEnv) {
    console.log("⚠️ data/census-env がありません。車線は OSM だけで測ります（半分ほどの道で分からなくなります。buildRoadEnv.py で作れます）");
  }
  /** 道の線に沿ったセンサスの並び（車線の、OSM に無い所を埋める） */
  const traceCensus = (points, segment, prefecture) => roadEnv.trace(points, censusEnv.indexesFor(points, prefecture),
    { name: segment.name, ref: segment.ref, highway: segment.highway, prefecture });

  // 県ごとに断片を集める。全国を一度に持つとメモリが厳しいので、
  // 対象県が指定されていればそれ以外は捨てる
  const fragmentsByPref = new Map();
  // ⚠️ **舗装の状態はグリッドCSVに入っていない。** 未舗装の道の id を別ファイルに
  //    持たせてある（lib/roadSurface.js 参照）。無ければ砂利の印が付かないだけで、
  //    生成は止めない
  const surfaces = loadSurfaces();
  //: 未舗装の道の点。区間のどこが砂利かを測るのに使う（点の座標 → 舗装の状態）
  const pointSurface = new Map();
  console.log(surfaces.size
    ? `舗装の状態 ${surfaces.size.toLocaleString()}本ぶんを読みました`
    : "⚠️ data/road-surface.csv が無いので砂利道の印は付きません"
      + "（~/Documents/OSM道路データ更新/extract_surface.py で作れます）");

  let read = 0;
  const started = Date.now();
  for (const file of files) {
    await readGridFile(file, ({ get }) => {
      const highway = get("highway");
      if (!TARGET_HIGHWAYS.has(highway)) return;
      const name = get("name");
      if (!name) return;
      const points = parseWkt(get("geometry"));
      if (!points) return;
      const pref = normalizePrefecture(get("prefecture")) || locator.locatePolyline(points);
      if (!pref) return;
      if (ONLY_PREFECTURE && pref !== ONLY_PREFECTURE) return;
      let list = fragmentsByPref.get(pref);
      if (!list) { list = []; fragmentsByPref.set(pref, list); }
      const osmId = get("osm_id");
      const surface = surfaces.get(osmId);
      if (surface) for (const p of points) pointSurface.set(surfaceKey(p), surface);
      list.push({ prefecture: pref, name, ref: get("ref"), highway, osmId, points });
    });
    if (++read % 500 === 0) process.stderr.write(`  読み込み ${read}/${files.length}\r`);
  }
  process.stderr.write("".padEnd(40) + "\r");
  console.log(`読み込み完了（${((Date.now() - started) / 1000).toFixed(1)}秒）\n`);

  const outDir = path.join(__dirname, "data", "road-recommend");
  fs.mkdirSync(outDir, { recursive: true });
  const tuningDir = path.join(__dirname, "data", "road-tuning");
  fs.mkdirSync(tuningDir, { recursive: true });

  // 景色の加点に使う投稿スポット。
  // ⚠️ 無ければ加点なしで進む。スポットが取れないだけで生成を止めない
  //    （data/spots.json は node fetchSpots.js で作る）。
  const spots = loadSpots();
  const spotIndex = buildIndex(spots);
  console.log(spots.length
    ? `投稿スポット ${spots.length}件を景色の加点に使います`
    : "⚠️ data/spots.json が無いので景色の加点はしません（node fetchSpots.js で作れます）");

  const summary = [];
  for (const [pref, fragments] of [...fragmentsByPref.entries()].sort()) {
    const chains = stitch(fragments);
    const segments = [];
    for (const chain of chains) {
      for (const seg of extract(chain.points)) {
        const { score: value, signals } = score(seg, chain.highway);
        const thinned = simplify(seg.points, OUTPUT_TOLERANCE_METERS);
        // 景色の加点。曲率では拾えない「眺めの良さ」を投稿スポットの密度で補う。
        // ⚠️ 加点のみ。0件を減点に使わない（lib/scenerySpots.js の冒頭を参照）
        const spotCount = countNearbySpots(seg.points, spotIndex);
        const bonus = sceneryBonus(spotCount);
        segments.push({
          name: chain.name,
          ref: chain.ref,
          highway: chain.highway,
          lengthKm: Number((seg.lengthMeters / 1000).toFixed(2)),
          curviness: Number(seg.curviness.toFixed(1)),
          flow: Number(seg.flow.toFixed(1)),
          turnCount: seg.turnCount,
          score: Number((value + bonus).toFixed(1)),
          /** 加点前のスコア。景色が効いたのか曲率で勝ったのかを後から見分けるため */
          baseScore: Number(value.toFixed(1)),
          /** 近くにある投稿スポットの数（0なら「まだ誰も投稿していない」だけかもしれない） */
          spotCount,
          signals,
          polyline: encode(thinned),
          pointCount: thinned.length,
          start: [Number(seg.points[0][1].toFixed(6)), Number(seg.points[0][0].toFixed(6))],
          end: [Number(seg.points[seg.points.length - 1][1].toFixed(6)),
                Number(seg.points[seg.points.length - 1][0].toFixed(6))],
          // ⚠️ **簡略化する前の点で測ること。** thinned は点を間引いてあるので、
          //    舗装路の区間まで砂利に数えてしまう
          unpaved: measureUnpaved(seg.points, pointSurface, distanceMeters) || undefined,
        });
      }
    }
    // 開発者の調整（非表示・押し上げ・表示名・ひとこと）を当ててから並べる。
    // 調整は別ファイルに置いてあるので、再生成しても消えない。
    const overrides = readOverrides(pref);
    // ⚠️ 非表示の道も印を付けて残す（上位の枠に数えて、下の順位を繰り上げないため。`deliveredTop`）
    const adjusted = applyOverrides(segments, overrides.overrides, overrides.added, { keepHidden: true });

    // ⚠️ **二輪が通れない道はおすすめから外す。** 生成もアプリも規制を見ていなかったため、
    //    二輪通行禁止の道がおすすめとして配信され、ルート生成が自分で選ぶことがあり得た。
    //    走れない道へ案内することになるので、配信する前に落とす。
    // ⚠️ 落とすのは「通れない」規制だけ。二人乗り禁止・冬季閉鎖は、条件次第で走れるので残す
    //    （アプリ側が乗り方と時期を見て警告する）。
    const blocked = blockedByRestrictions(pref, adjusted.segments);
    if (blocked.size) {
      console.log(`  🚫 ${pref}: 二輪が通れない規制と重なる ${blocked.size}本をおすすめから外しました`);
      adjusted.segments = adjusted.segments.filter((_, i) => !blocked.has(i));
    }
    // ⚠️ **有料かどうかは調整を当てたあとの線で測る。** 手で形を直した道・手で足した道も同じ物差しで
    //    （利用者の要望 2026-10-11: 道ごとに有料かどうかを記載。`lib/roadToll.js`）
    adjusted.segments = applyToll(adjusted.segments, tollIndex);
    // 狭い区間も調整を当てたあとの線で測る（設計書 app repo docs/census-narrow-winter-plan.md 4.2）
    adjusted.segments = applyNarrow(adjusted.segments, buildNarrowIndex(fragments, narrowIds), decodePolyline);
    // 車線も同じ線で測る（利用者の要望 2026-12-25。`lib/roadLanes.js`）
    if (laneTags.size) {
      adjusted.segments = applyLanes(adjusted.segments, buildLaneIndex(fragments, laneTags, narrowIds), decodePolyline,
        hasCensusEnv ? (points, segment) => traceCensus(points, segment, pref) : null);
    }
    if (adjusted.unmatched.length) {
      console.log(`  ⚠️ ${pref}: 当たらなかった調整が ${adjusted.unmatched.length}件` +
                  `（${adjusted.unmatched.slice(0, 3).join(" / ")}${adjusted.unmatched.length > 3 ? " …" : ""}）`);
    }
    if (adjusted.added.length) {
      console.log(`  ＋ ${pref}: 手で足した道を ${adjusted.added.length}本 混ぜました` +
                  `（${adjusted.added.slice(0, 3).join(" / ")}${adjusted.added.length > 3 ? " …" : ""}）`);
    }
    // ⚠️ 足せなかったものは黙って捨てない。「保存したのに出てこない」の原因になる
    if (adjusted.addSkipped.length) {
      console.log(`  ⚠️ ${pref}: 足せなかった道が ${adjusted.addSkipped.length}件` +
                  `（同じ道が生成側にある／線が壊れている: ${adjusted.addSkipped.slice(0, 3).join(" / ")}）`);
    }
    // ⚠️ **IDは触らない。** 出荷済みアプリが `山梨県:0` を `:` で割って県名を取り出している
    //    （RoadRecommendStore.swift:60-65、road-builder.html:307）。
    //    形を変えると表示が壊れるので、地域は**別の項目**として足す。
    //    こうすると新しい地域は `region: "tw-taipei"` を足すだけで済み、
    //    IDの中身が何であってもよくなる
    // ⚠️ **非表示にした道も150本の枠に数える**（繰り上げない。利用者の判断 2026-10-12。`deliveredTop`）
    const delivered = deliveredTop(adjusted.segments, TOP);
    const top = delivered.list.map((s, i) => ({
      // 番号は並び順。同じ線の2本目を外した所だけ1つ飛ぶ（`deliveredTop` の numbers）
      id: `${pref}:${delivered.numbers[i]}`,
      //: 不透明な小文字ローマ字。海外もこの形（tw-taipei / de-bayern）
      region: romaji(pref),
      //: 表示用。アプリは訳さずそのまま出す
      regionName: pref,
      ...s,
    }));
    summary.push({ pref, chains: chains.length, segments: segments.length, kept: top.length,
                   list: top, all: delivered.visible, hidden: delivered.hiddenCount });
  }

  // 重み調整の画面用。配信はしない（ポリラインを含まないので軽い）。
  // これがあると、重みを変えたときの順位変化をブラウザ側で即座に出せる
  // （毎回この生成を回すと22秒かかる）。
  for (const row of summary) {
    fs.writeFileSync(path.join(tuningDir, `${romaji(row.pref)}.json`), JSON.stringify({
      prefecture: row.pref, romaji: romaji(row.pref), builtAt: new Date().toISOString(),
      segments: row.all.map((s) => ({
        name: s.name, highway: s.highway, lengthKm: s.lengthKm,
        curviness: s.curviness, flow: s.flow, turnCount: s.turnCount,
        score: s.score, start: s.start,
      })),
    }) + "\n");
  }

  // 生成物を書き出す（配信はこのあと別スクリプトで行う）
  const generations = readGenerations();
  for (const row of summary) {
    const file = path.join(outDir, `${romaji(row.pref)}.json`);
    const r = romaji(row.pref);
    const hash = contentHash(row.list);
    const previous = generations[r] || { generation: 0, hash: null };
    if (previous.hash !== hash) {
      generations[r] = { generation: previous.generation + 1, hash, updatedAt: new Date().toISOString() };
      row.bumped = previous.generation > 0;
    } else {
      generations[r] = previous;
    }
    fs.writeFileSync(file, JSON.stringify({
      prefecture: row.pref, romaji: r, generation: generations[r].generation,
      contentHash: hash,
      // ⚠️ どの調整で作ったかの指紋。調整を保存したあと再生成していない県を、画面の「配信待ち」で見分ける（`lib/roadPending.js`）
      overridesHash: require("./lib/roadPending").overridesSignatureOfFile(
        path.join(__dirname, "data", "road-overrides", `${r}.json`)),
      builtAt: new Date().toISOString(),
      weights: require("./lib/funSegments").WEIGHTS,
      count: row.list.length,
      segments: row.list.map(({ signals, ...rest }) => rest),
      // 何件を手で外したか（運用の記録）
      hiddenCount: row.hidden,
    }, null, 1) + "\n");
  }
  writeGenerations(generations);
  const bumped = summary.filter((r) => r.bumped);
  if (bumped.length) {
    console.log(`\n世代が上がった県（配信するとユーザーが落とし直す）: ` +
                bumped.map((r) => `${r.pref}→v${generations[romaji(r.pref)].generation}`).join("、"));
  }

  console.log("県          断片→連結    区間数   採用   非表示   最高点   出力KB");
  for (const row of summary) {
    const json = JSON.stringify({ prefecture: row.pref, count: row.list.length, segments: row.list });
    console.log(
      row.pref.padEnd(10) + String(row.chains).padStart(9) +
      String(row.segments).padStart(9) + String(row.kept).padStart(7) +
      String(row.hidden).padStart(8) +
      (row.list[0]?.score ?? 0).toFixed(1).padStart(9) +
      (json.length / 1024).toFixed(0).padStart(9)
    );
  }

  // 信号の分布。正規化の基準値がここと合っていないと点数が振り切れて順位がつかない
  console.log("\n── 抜き出した区間の分布（正規化の基準を決めるのに使う）──");
  const all = summary.flatMap((r) => r.all);
  const pct = (values, p) => values.length ? values[Math.min(values.length - 1, Math.floor(values.length * p))] : 0;
  for (const key of ["curviness", "flow", "lengthKm", "score"]) {
    const values = all.map((s) => s[key]).sort((a, b) => a - b);
    console.log(`  ${key.padEnd(10)} 中央 ${pct(values, 0.5).toFixed(1).padStart(7)}` +
                `  75% ${pct(values, 0.75).toFixed(1).padStart(7)}` +
                `  90% ${pct(values, 0.90).toFixed(1).padStart(7)}` +
                `  99% ${pct(values, 0.99).toFixed(1).padStart(7)}` +
                `  最大 ${pct(values, 1).toFixed(1).padStart(7)}`);
  }
  const { NORMALIZERS } = require("./lib/funSegments");
  for (const [key, base] of Object.entries(NORMALIZERS)) {
    const field = key === "length" ? "lengthKm" : key;
    const scale = key === "length" ? 1000 : 1;
    const values = all.map((s) => s[field] * scale).sort((a, b) => a - b);
    const saturated = values.filter((v) => v >= base).length;
    console.log(`  基準 ${key.padEnd(9)} ${String(base).padStart(6)} → 振り切れ ${(saturated / values.length * 100).toFixed(1)}%`);
  }

  // 既知の道での答え合わせ
  console.log("\n── 既知の道の順位 ──");
  for (const row of summary) {
    if (!KNOWN[row.pref]) continue;
    const list = row.all;
    for (const known of KNOWN[row.pref]) {
      const hits = list.map((s, i) => ({ ...s, rank: i + 1 }))
                       .filter((s) => s.name.includes(known));
      if (hits.length === 0) { console.log(`  ❌ ${row.pref} ${known}: 抜き出せていない`); continue; }
      const best = hits[0];
      const mark = best.rank <= 30 ? "✅" : best.rank <= TOP ? "△" : "❌";
      console.log(`  ${mark} ${row.pref.padEnd(8)}${known.padEnd(12)} ${String(best.rank).padStart(4)}位 / ${list.length}中` +
                  `  点数${best.score.toFixed(1)} ${best.lengthKm.toFixed(1)}km 曲率${best.curviness.toFixed(0)}`);
    }
  }

  // 上位を目視できるように出す（多すぎるので指定県か既知リストのある県だけ）
  for (const row of summary) {
    if (!ONLY_PREFECTURE && !KNOWN[row.pref]) continue;
    console.log(`\n── ${row.pref} の上位20 ──`);
    console.log("  点数  長さ   曲率  flow  道路名");
    for (const s of row.list.slice(0, 20)) {
      console.log(`  ${s.score.toFixed(1).padStart(4)} ${s.lengthKm.toFixed(1).padStart(5)}km ` +
                  `${s.curviness.toFixed(0).padStart(5)} ${s.flow.toFixed(1).padStart(5)}  ${s.name}`);
    }
  }
}

// ---- 入口 ----
(async () => {
  if (AUDIT) { await audit(); return; }
  if (BUILD) { await build(); return; }
  console.log("使い方:");
  console.log("  node buildRoadRecommend.js --audit                      元データの確認");
  console.log("  node buildRoadRecommend.js --build --prefecture 群馬県   1県だけ生成して確認");
})().catch((e) => { console.error(e); process.exit(1); });
