"use strict";
/**
 * roadLanes.js — おすすめ道路の車線（1車線・片側1車線・片側2車線以上を通る長さ）。
 *
 * 利用者の要望（2026-12-25）「おすすめ道路の札に車線についても表示したい」。
 *
 * 材料（上から順に、分かったものを使う）:
 *   1. OSM の車線数（`data/road-lanes.csv`・`buildRoadLanes.py`）。道ごとに細かく付いている
 *   2. センサスの狭い区間（`data/census-ways.json` の4つ目。`lib/roadNarrow.js` と同じ道）→ 1車線
 *      ⚠️ 3 より先に見ること。3 だけだと「狭い区間 1.9km」の札の道が片側1車線になる（芦北坂本線）
 *   3. センサスの車線数（`data/census-env`・`lib/roadEnv.js`）。**位置まで合っている区間だけ**使う（路線の平均は使わない）
 *   ⚠️ **OSM を先に見る。** センサスは区間の代表の断面1か所なので、区間の中で狭くなる道を「2車線」と言う
 *      （ヤビツ峠の道 秦野清川線は OSM で 5.1km が1車線、センサスは全部2車線）
 *   ⚠️ **ただし OSM の「1車線」とセンサスの「2車線以上」が食い違う所は、台数と幅で決める**（`settle`）。
 *      「片側1車線」のつもりで lanes=1 と書かれた道がある（国道20号の大垂水峠・1日5,860台が「1車線」だった）。
 *      実測（2026-12-25）: センサスが2車線の道のうち OSM が1車線と言う割合は、1日300台未満 36%・1,000〜2,000台 14%・
 *      2,000〜4,000台 9%・4,000台以上 4%。幅 5.5〜6m では 15〜19%、6.5m 以上は 6%。
 *      → 多い・広い側に残る 4〜6% が書き間違いの割合で、少ない・狭い側の多くは本当に狭い
 *   ⚠️ **出典の表示が要る**（OSM: ODbL・センサス: 公共データ利用規約 PDL1.0）。アプリの説明に出す
 *
 * 実測（2026-12-25・配信中の 5,238本 49,900km）: 分かる長さは OSM だけで 48%、センサスを足して 91%。
 *   片側1車線だけの道が約半分、ほぼ1車線の道が2割。片側2車線以上は 50本ほど
 *
 * 数え方: 道の線を `STEP_METERS` ごとに区切り、近く（`NEAR_METERS` 以内・向きの差 `ANGLE_DEG` 以内）の道を1本選ぶ。
 *   同じ名前か路線番号の道を優先する（交わる道・側道の車線数を付けない）
 */
const fs = require("fs");
const path = require("path");

const DATA_FILE = path.join(__dirname, "..", "data", "road-lanes.csv");
/** 道を引き当てる格子（度）。0.003度 ≒ 330m */
const CELL = 0.003;
/** 道の線をこの長さごとに見る（m） */
const STEP_METERS = 25;
/** 同じ道とみなす近さ（m）。配信の線は間引いてあるので、有料の判定（15m）より少し広い */
const NEAR_METERS = 18;
/** 向きの差の上限（度） */
const ANGLE_DEG = 35;
/** 名前か路線番号が同じ道は、この分だけ近いことにする（m） */
const SAME_ROAD_BONUS = 12;
/** 上下線が分かれた道の、反対の車線を探す広さ（m） */
const MATE_METERS = 45;
/** 向きの決まった道のうち、反対の車線が並んでいる割合がこれ未満なら、本当の一方通行（いろは坂）とみなす */
const MATE_RATIO = 0.5;
/** 分かった長さのうち、向きの決まった道がこの割合以上なら、道全体を一方通行かどうか見る */
const ONEWAY_RATIO = 0.8;
/** 分かった長さがこれより短ければ付けない（m） */
const MIN_KNOWN_METERS = 100;
/** OSM が1車線・センサスが2車線以上のとき、1日の台数がこれ未満なら OSM を信じる（ヤビツ峠 1,549台） */
const ONE_LANE_MAX_PER_DAY = 2000;
/** 同じく、これ以上ならセンサスを信じる。間は分からないままにする */
const TWO_LANE_MIN_PER_DAY = 4000;
/** 同じく、車道の幅がこれ以上ならセンサスを信じる（m） */
const TWO_LANE_MIN_WIDTH = 6.5;
const R = 6371000;

/**
 * OSM の札 → 車線の種類。分からなければ null
 *   "one"   … 上下で1車線（すれ違いに気をつける道。1.5車線も）
 *   "each"  … 片側1車線（3車線は登坂車線つきとみて片側1車線）
 *   "multi" … 片側2車線以上
 *   "ow1"・"ow2" … 向きの決まった道の 1車線・2車線以上（上下線が分かれた道か、一方通行）
 */
function laneKind({ lanes, forward, backward, oneway }) {
  const n = parseFloat(lanes);
  if (!(n > 0)) return null;
  if (oneway) return n >= 2 ? "ow2" : "ow1";
  const side = Math.min(parseInt(forward, 10), parseInt(backward, 10));
  if (side >= 1) return side >= 2 ? "multi" : "each";
  if (n < 2) return "one";
  return n >= 4 ? "multi" : "each";
}

/** センサスの車線数（上下の合計）→ 車線の種類 */
function censusKind(lanes) {
  if (lanes == null || !(lanes > 0)) return null;
  if (lanes < 2) return "one";
  return lanes >= 4 ? "multi" : "each";
}

/**
 * OSM が「1車線」・センサスが「2車線以上」と食い違う所の答え。決められなければ null（分からない）
 * @param values センサスの区間の数字（`roadEnv` の形。width m・vol24 台/日）
 */
function settle(values) {
  if (values.width != null && values.width >= TWO_LANE_MIN_WIDTH) return censusKind(values.lanes);
  if (values.vol24 == null || values.vol24 < ONE_LANE_MAX_PER_DAY) return "one";
  return values.vol24 >= TWO_LANE_MIN_PER_DAY ? censusKind(values.lanes) : null;
}

/** `data/road-lanes.csv` → 道の id（文字列）→ 車線の種類。無ければ空 */
function loadLanes(file = DATA_FILE) {
  const out = new Map();
  if (!fs.existsSync(file)) return out;
  // ⚠️ 5列とも数字と「2;3」のような形だけ（名前は入れていない）ので、引用符を考えずに分けてよい
  for (const line of fs.readFileSync(file, "utf8").split("\n").slice(1)) {
    const [id, lanes, forward, backward, oneway] = line.split(",");
    const kind = id ? laneKind({ lanes, forward, backward, oneway: oneway === "1" }) : null;
    if (kind) out.set(id, kind);
  }
  return out;
}

const refsOf = (ref) => String(ref || "").split(";").map((s) => s.trim()).filter(Boolean);
const sameRoad = (road, way) => (!!road.name && road.name === way.name) || refsOf(road.ref).some((r) => way.refs.includes(r));

/**
 * 県の断片から引き当ての格子を作る。
 * @param fragments [{ osmId, name, ref, points: [[経度, 緯度]…] }]（`buildRoadRecommend.js` の断片）
 * @param lanes `loadLanes()` の結果
 * @param narrowIds 狭い区間の道の id（`roadNarrow.narrowWayIds`）
 * @returns 格子。⚠️ 車線の分からない道も入れる（隣の道の車線数を代わりに付けないため）
 */
function buildLaneIndex(fragments, lanes, narrowIds) {
  const grid = new Map(), ways = [];
  for (const f of fragments || []) {
    if (!f || !f.points || f.points.length < 2) continue;
    const id = String(f.osmId), way = ways.length;
    const narrow = !!narrowIds && narrowIds.has(id);
    ways.push({
      name: f.name || "", refs: refsOf(f.ref), kind: (lanes && lanes.get(id)) || (narrow ? "one" : null),
      // センサスの狭い区間の道か（この道ではセンサスも1車線と言っているので、食い違いとみなさない）
      narrow,
    });
    for (let i = 1; i < f.points.length; i++) {
      const a = f.points[i - 1], b = f.points[i];
      const la0 = Math.floor(Math.min(a[1], b[1]) / CELL), la1 = Math.floor(Math.max(a[1], b[1]) / CELL);
      const ln0 = Math.floor(Math.min(a[0], b[0]) / CELL), ln1 = Math.floor(Math.max(a[0], b[0]) / CELL);
      for (let la = la0; la <= la1; la++) for (let ln = ln0; ln <= ln1; ln++) {
        const k = la * 1e6 + ln, list = grid.get(k);
        if (list) list.push([a, b, way]); else grid.set(k, [[a, b, way]]);
      }
    }
  }
  return { grid, ways };
}

/**
 * 点と向きに合う道。`mate` は、選んだ道に並ぶ反対の車線（同じ名前か番号の、向きの決まった別の道）があるか
 * @returns {{ way, mate }|null}
 */
function nearestWay(index, mid, angle, road) {
  const kx = Math.cos((mid[1] * Math.PI) / 180) * R * Math.PI / 180, ky = R * Math.PI / 180;
  const la = Math.floor(mid[1] / CELL), ln = Math.floor(mid[0] / CELL);
  const near = new Map();   // 道 → 近さ
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
    for (const [a, b, id] of index.grid.get((la + i) * 1e6 + ln + j) || []) {
      const ax = (a[0] - mid[0]) * kx, ay = (a[1] - mid[1]) * ky, dx = (b[0] - a[0]) * kx, dy = (b[1] - a[1]) * ky;
      const l2 = dx * dx + dy * dy;
      if (l2 === 0) continue;
      const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2));
      const d = Math.hypot(ax + t * dx, ay + t * dy);
      if (d > MATE_METERS || d >= (near.get(id) ?? Infinity)) continue;
      let diff = Math.abs(angle - Math.atan2(dy, dx)) % Math.PI;
      diff = Math.min(diff, Math.PI - diff);
      if (diff <= (ANGLE_DEG * Math.PI) / 180) near.set(id, d);
    }
  }
  let best = null, bestScore = Infinity;
  for (const [id, d] of near) {
    if (d > NEAR_METERS) continue;
    const score = d - (sameRoad(road, index.ways[id]) ? SAME_ROAD_BONUS : 0);
    if (score < bestScore) { bestScore = score; best = id; }
  }
  if (best == null) return null;
  const way = index.ways[best];
  let mate = false;
  if (way.kind === "ow1" || way.kind === "ow2") {
    for (const [id, d] of near) {
      const other = index.ways[id];
      // 同じ車線の続き（切れ目の先の道）を反対の車線と数えない: 横に 5m 以上離れているものだけ
      if (id !== best && Math.abs(d - near.get(best)) >= 5 && (other.kind === "ow1" || other.kind === "ow2")
          && (other.name === way.name || other.refs.some((r) => way.refs.includes(r)))) { mate = true; break; }
    }
  }
  return { way, mate };
}

/**
 * 道の線の車線ごとの長さ。
 * @param points [[経度, 緯度], …]
 * @param road { name, ref }
 * @param runs センサスの並び（`roadEnv.trace` の結果）。無ければ使わない
 * @returns {{ totalMeters, one, each, multi, ow1, ow2, mate }}（m）
 */
function measureLanes(points, index, road = {}, runs = null) {
  const sum = { one: 0, each: 0, multi: 0, ow1: 0, ow2: 0 };
  let total = 0, mate = 0, r = 0;
  const ky = R * Math.PI / 180;
  for (let i = 1; i < (points || []).length; i++) {
    const p = points[i - 1], q = points[i];
    const kx = Math.cos((((p[1] + q[1]) / 2) * Math.PI) / 180) * ky;
    const dx = (q[0] - p[0]) * kx, dy = (q[1] - p[1]) * ky, length = Math.hypot(dx, dy);
    if (!(length > 0)) continue;
    const n = Math.max(1, Math.round(length / STEP_METERS)), step = length / n, angle = Math.atan2(dy, dx);
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n;
      const hit = nearestWay(index, [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t], angle, road);
      let kind = hit && hit.way.kind;
      if (runs && (!kind || (kind === "one" && !hit.way.narrow))) {
        while (r < runs.length - 1 && total + step / 2 > runs[r].to) r++;
        const run = runs[r], census = run && run.kind === "section" && run.values ? censusKind(run.values.lanes) : null;
        if (!kind) kind = census;
        else if (census && census !== "one") kind = settle(run.values);
      }
      if (kind) sum[kind] += step;
      if (hit && hit.mate) mate += step;
      total += step;
    }
  }
  return { totalMeters: total, ...sum, mate };
}

/**
 * 測った長さ → 配信する形 `{ one, each, multi, oneway? }`（km）。分かった長さが短すぎれば null。
 * 残り（道の長さ − 3つの合計）が「分からない」。⚠️ 分からない長さを、どれかに足さないこと
 */
function lanesOf(m) {
  const known = m.one + m.each + m.multi + m.ow1 + m.ow2;
  if (known < MIN_KNOWN_METERS) return null;
  const km = (v) => Number((v / 1000).toFixed(2));
  const directed = m.ow1 + m.ow2;
  const oneway = directed >= known * ONEWAY_RATIO && m.mate < directed * MATE_RATIO;
  return { one: km(m.one), each: km(m.each + m.ow1), multi: km(m.multi + m.ow2), ...(oneway ? { oneway: true } : {}) };
}

/**
 * 区間に車線を付ける（`lanes`）。
 * @param segments 調整を当てたあとの区間
 * @param decode 線を戻す関数
 * @param traceCensus (points, segment) → センサスの並び。無ければ OSM だけで測る
 */
function applyLanes(segments, index, decode, traceCensus = null) {
  if (!index) return segments;
  return segments.map((segment) => {
    const { lanes, ...rest } = segment;   // 前の値は捨てて測り直す
    const points = decode(rest.polyline || "");
    if (points.length < 2) return rest;
    const found = lanesOf(measureLanes(points, index, rest, traceCensus ? traceCensus(points, rest) : null));
    return found ? { ...rest, lanes: found } : rest;
  });
}

/** 中身の指紋に足す文字（`buildRoadRecommend.js` の `contentHash`） */
const lanesSignature = (l) => `lanes:${l.one}:${l.each}:${l.multi}${l.oneway ? ":oneway" : ""}`;

module.exports = {
  laneKind, censusKind, settle, loadLanes, buildLaneIndex, measureLanes, lanesOf, applyLanes, lanesSignature,
  DATA_FILE, STEP_METERS, NEAR_METERS, MATE_METERS,
};
