"use strict";
/**
 * roadEnv.js — おすすめ道路の「道の環境」（広さ・空き具合・流れ・曲がり）を数字にする。**調整ツールだけが使う。**
 *
 * 利用者の要望（2026-12-23）「おすすめ道路でその道の環境（車幅、荒さ、走りやすさ、混み具合など）を数値化して…
 * 開発者が道をおすすめ道路に選定するときに指標として使いたい」。
 * 設計書は app repo `docs/road-environment-plan.md`（2026-12-24 の判断: 作るのは調整ツールまで・荒さは走った人の感想から）。
 *
 * 材料: `data/census-env/<県番号>.json`（`buildRoadEnv.py`。道路交通センサスの区間の数字を線つきにしたもの）。
 *   ⚠️ **2021年秋の平日の調べ。** 休日の観光地の混み方は分からない。画面では「平日」と書く
 *   ⚠️ **出典の表示が要る**（公共データ利用規約 PDL1.0）。`SOURCE` を画面に出す
 *
 * 測り方: 道の線を `STEP_METERS` ごとに区切り、中点の近く（`NEAR_METERS` 以内・向きの差 `ANGLE_DEG` 以内）で
 *   いちばん近い区間の数字を当てる。路線番号が同じ区間を優先する（並んで走る別の道の数字を付けない）。
 *   3段階を分けて返す（**混ぜないこと**。どれも画面で区別して見せる）:
 *     "section" … 位置まで合っている区間の数字
 *     "route"   … 位置は合わなかったが、同じ路線番号の区間の平均（「この路線のどこか」までしか分からない）
 *     "none"    … データなし（市道など）。⚠️ 0 や真ん中の値で埋めない
 */
const fs = require("fs");
const path = require("path");
const { decode, profile } = require("./polyline");

const DATA_DIR = path.join(__dirname, "..", "data", "census-env");
const LEVELS_FILE = path.join(__dirname, "..", "data", "road-env-levels.json");
const SOURCE = "令和3年度全国道路・街路交通情勢調査（国土交通省）を加工して作成";

/** 区間の線を引き当てる格子（度）。0.003度 ≒ 330m */
const CELL = 0.003;
/** 道の線をこの長さごとに見る（m） */
const STEP_METERS = 25;
/** 区間の線とみなす近さ（m）。上下線が分かれた道の反対側も拾えるように、有料の判定（15m）より広い */
const NEAR_METERS = 30;
/** 向きの差の上限（度）。交差する道を拾わない */
const ANGLE_DEG = 35;
/** 路線番号が同じ区間は、この分だけ近いことにする（m） */
const SAME_ROUTE_BONUS = 20;
/** これより短い切れ目は、両側が同じ区間なら埋める（m）。交差点・橋の形の違い */
const FILL_GAP_METERS = 250;
/** 番号の違う路線の数字は、これより短く重なっただけなら使わない（交差する道・立体交差の数字が細く混ざる。魚沼スカイライン×県道82号） */
const CROSS_METERS = 150;
/** 曲がり具合のグラフの刻み（m） */
const CURVE_BIN_METERS = 500;
/** 細い道とみなす車道の幅（m）。センサスの「1車線道路」の定義（車道幅員 5.5m 未満） */
const NARROW_WIDTH = 5.5;
const R = 6371000;

/** 道の種類 → 路線の平均を探す道路種別（3 国道・4 主要地方道・6 一般都道府県道）。前から順に見る */
const TYPES_BY_HIGHWAY = { trunk: [3], primary: [4, 3], secondary: [6, 4], tertiary: [6, 4] };

/** 目印の境目（開発者の一覧に出す）。⚠️ 変えたら設計書の 4章も直す */
const FLAGS = {
  narrow: { mark: "狭", label: "狭い所がある", why: (s) => `車道 5.5m 未満が ${s.narrowKm.toFixed(1)}km` },
  busy: { mark: "混", label: "混む", why: (s) => `混雑度 ${s.konz.toFixed(2)}・1日 ${Math.round(s.vol24).toLocaleString("ja-JP")}台（平日）` },
  trucks: { mark: "大", label: "大型車が多い", why: (s) => `大型車 ${Math.round(s.heavy)}%・1日 ${Math.round(s.vol24 * s.heavy / 100).toLocaleString("ja-JP")}台ほど` },
  signals: { mark: "信", label: "信号が多い", why: (s) => `信号 ${s.signals.toFixed(1)}か所/km` },
};
const BUSY_KONZ = 1.0;
/** 混雑度は道の容量との比なので、細い道は1日1,000台でも 1 を超える（新潟の県道546号・幅2.7m で 1.47）。台数でも見る */
const BUSY_PER_DAY = 3000;
const TRUCK_PERCENT = 20;
/** 割合だけだと、1日300台の山道でも「大型車が多い」になる。台数でも見る */
const TRUCK_PER_DAY = 1000;
const MANY_SIGNALS = 1.5;
const NARROW_MIN_KM = 0.3;
/** 数字のある長さがこの割合に満たない道は「データなし」にする（芦ノ湖スカイラインは 9.1km のうち 0.15km だけ、交わる道の数字が付く） */
const MIN_COVERAGE = 0.3;

const value = (v, scale = 1) => (v == null || v < 0 ? null : v / scale);

/** 区間1つの配列 → 名前つき（`buildRoadEnv.py` の `FIELDS` の順） */
function sectionValues(s) {
  return {
    type: s[0], route: String(s[1]), width: value(s[3], 10), lanes: value(s[4]), konz: value(s[5], 100),
    vol24: value(s[6]), heavy: value(s[7], 10), signals: value(s[8], 10), peak: value(s[9], 10), day: value(s[10], 10),
    limit: value(s[11]), roadside: value(s[12]),
  };
}

/** 路線の平均（`routes[…].values`。FIELDS の 3つ目から線の前まで） */
function routeValues(type, route, values) {
  return sectionValues([type, route, ...values]);
}

/** 1県ぶんの引き当ての用意 */
function buildIndex(doc) {
  const sections = [], grid = new Map();
  let west = 180, south = 90, east = -180, north = -90;
  for (const s of doc.sections || []) {
    const pts = decode(s[s.length - 1] || "");
    if (pts.length < 2) continue;
    const id = sections.length;
    sections.push(sectionValues(s));
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      west = Math.min(west, a[0], b[0]); east = Math.max(east, a[0], b[0]);
      south = Math.min(south, a[1], b[1]); north = Math.max(north, a[1], b[1]);
      const la0 = Math.floor(Math.min(a[1], b[1]) / CELL), la1 = Math.floor(Math.max(a[1], b[1]) / CELL);
      const ln0 = Math.floor(Math.min(a[0], b[0]) / CELL), ln1 = Math.floor(Math.max(a[0], b[0]) / CELL);
      for (let la = la0; la <= la1; la++) for (let ln = ln0; ln <= ln1; ln++) {
        const k = la * 1e6 + ln;
        const list = grid.get(k);
        if (list) list.push([a, b, id]); else grid.set(k, [[a, b, id]]);
      }
    }
  }
  const routes = new Map(), routeNames = new Map();
  for (const [key, r] of Object.entries(doc.routes || {})) {
    const [type, route] = key.split(":");
    const v = { ...routeValues(Number(type), route, r.values), name: r.name || "" };
    routes.set(key, v);
    if (r.name) routeNames.set(r.name, v);
  }
  return { pref: doc.pref, prefecture: doc.prefecture, sections, grid, routes, routeNames, bbox: [west, south, east, north] };
}

/**
 * 全県の用意。⚠️ 1県ずつ、要るときに読む（全国で9万区間・はじめに全部読むと遅い）。
 * 県境をまたぐ道のため、線の範囲に重なる県をすべて見る。
 */
class RoadEnvStore {
  constructor(dir = DATA_DIR) {
    this.dir = dir;
    this.cache = new Map();
    this.boxes = null;
  }

  codes() {
    if (!fs.existsSync(this.dir)) return [];
    return fs.readdirSync(this.dir).map((f) => (f.match(/^(\d\d)\.json$/) || [])[1]).filter(Boolean).sort();
  }

  /** 県ごとの線の範囲。`index.json`（`buildRoadEnv.py`）があれば、県のファイルを開かずに分かる */
  bbox(code) {
    if (this.boxes === null) {
      try { this.boxes = JSON.parse(fs.readFileSync(path.join(this.dir, "index.json"), "utf8")).bbox || {}; }
      catch { this.boxes = {}; }
    }
    return this.boxes[code] || this.index(code).bbox;
  }

  index(code) {
    if (!this.cache.has(code)) {
      this.cache.set(code, buildIndex(JSON.parse(fs.readFileSync(path.join(this.dir, `${code}.json`), "utf8"))));
    }
    return this.cache.get(code);
  }

  /** 道の線の範囲に重なる県（`prefer` の県を先頭に） */
  indexesFor(points, prefer = null) {
    let w = 180, s = 90, e = -180, n = -90;
    for (const [x, y] of points) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
    const out = [];
    for (const code of this.codes()) {
      const bbox = this.bbox(code);
      if (bbox[0] <= e && bbox[2] >= w && bbox[1] <= n && bbox[3] >= s) out.push(this.index(code));
    }
    return out.sort((a, b) => (b.prefecture === prefer) - (a.prefecture === prefer));
  }
}

/** 路線番号の一覧（"137;139" → ["137","139"]） */
const refsOf = (ref) => String(ref || "").split(";").map((x) => x.trim()).filter(Boolean);

/** 点と向きに合う区間。無ければ null */
function nearest(indexes, mid, angle, refs) {
  const kx = Math.cos((mid[1] * Math.PI) / 180) * R * Math.PI / 180, ky = R * Math.PI / 180;
  const mx = mid[0] * kx, my = mid[1] * ky;
  const la = Math.floor(mid[1] / CELL), ln = Math.floor(mid[0] / CELL);
  let best = null, bestScore = Infinity;
  for (const ix of indexes) {
    for (let dla = -1; dla <= 1; dla++) for (let dln = -1; dln <= 1; dln++) {
      for (const [a, b, id] of ix.grid.get((la + dla) * 1e6 + ln + dln) || []) {
        const ax = a[0] * kx, ay = a[1] * ky, dx = b[0] * kx - ax, dy = b[1] * ky - ay, l2 = dx * dx + dy * dy;
        if (l2 === 0) continue;
        const t = Math.max(0, Math.min(1, ((mx - ax) * dx + (my - ay) * dy) / l2));
        const d = Math.hypot(mx - (ax + t * dx), my - (ay + t * dy));
        if (d > NEAR_METERS) continue;
        const score = d - (refs.includes(ix.sections[id].route) ? SAME_ROUTE_BONUS : 0);
        if (score >= bestScore) continue;
        let diff = Math.abs(((angle - Math.atan2(dy, dx) + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI);
        diff = Math.min(diff, Math.PI - diff);
        if (diff > (ANGLE_DEG * Math.PI) / 180) continue;
        best = ix.sections[id];
        bestScore = score;
      }
    }
  }
  return best;
}

/** 路線の平均。番号で探し、番号の無い道は名前で探す */
function routeAverage(indexes, road, refs) {
  const types = TYPES_BY_HIGHWAY[road.highway] || [6, 4];
  for (const ix of indexes) {
    // ⚠️ 県道の番号は県ごと。隣の県の同じ番号は別の道なので、国道（3）だけ隣の県からも引く
    const own = !road.prefecture || ix.prefecture === road.prefecture;
    for (const t of types) for (const r of refs) if ((own || t === 3) && ix.routes.has(`${t}:${r}`)) return ix.routes.get(`${t}:${r}`);
    if (!own) continue;
    if (!refs.length && road.name && ix.routeNames.has(road.name)) return ix.routeNames.get(road.name);
  }
  return null;
}

/**
 * 道に沿った並び。`[{ from, to, kind: "section"|"route"|"none", values }]`（from・to は始点からの m）
 * @param points [[経度, 緯度], …]
 * @param road { name, ref, highway, prefecture }
 */
function trace(points, indexes, road = {}) {
  const refs = refsOf(road.ref);
  const ky = R * Math.PI / 180;
  const runs = [];
  let along = 0;
  const push = (length, values) => {
    const last = runs[runs.length - 1];
    if (last && last.values === values) last.to += length;
    else runs.push({ from: along, to: along + length, values });
    along += length;
  };
  for (let i = 1; i < points.length; i++) {
    const p = points[i - 1], q = points[i];
    const kx = Math.cos((((p[1] + q[1]) / 2) * Math.PI) / 180) * ky;
    const dx = (q[0] - p[0]) * kx, dy = (q[1] - p[1]) * ky, length = Math.hypot(dx, dy);
    if (!(length > 0)) continue;
    const n = Math.max(1, Math.round(length / STEP_METERS)), angle = Math.atan2(dy, dx);
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n;
      push(length / n, nearest(indexes, [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t], angle, refs));
    }
  }
  for (const r of runs) {
    if (r.values && r.to - r.from < CROSS_METERS && !refs.includes(String(r.values.route))) r.values = null;
  }
  // 交差点などの短い切れ目を埋める（両側が同じ区間のときだけ）
  for (let i = 1; i < runs.length - 1; i++) {
    const r = runs[i];
    if (!r.values && r.to - r.from <= FILL_GAP_METERS && runs[i - 1].values && runs[i - 1].values === runs[i + 1].values) {
      r.values = runs[i - 1].values;
    }
  }
  const average = routeAverage(indexes, road, refs);
  const out = [];
  for (const r of runs) {
    const kind = r.values ? "section" : average ? "route" : "none";
    const values = r.values || average;
    const last = out[out.length - 1];
    if (last && last.values === values && last.kind === kind) last.to = r.to;
    else out.push({ from: r.from, to: r.to, kind, values: values || null });
  }
  return out;
}

/** 500m ごとの曲がり具合（度/km）。配信の「曲率」と同じ数え方（`polyline.profile`） */
function curveBins(points) {
  const p = profile(points);
  if (!(p.totalMeters > 0)) return [];
  // ⚠️ 最後の半端が短いと、ヘアピン1つで何千度にもなる。250m 未満の半端は前の刻みに足す
  const n = Math.max(1, Math.round(p.totalMeters / CURVE_BIN_METERS));
  const sum = new Array(n).fill(0);
  p.turns.forEach((t, i) => { sum[Math.min(n - 1, Math.floor(p.cumulative[i] / CURVE_BIN_METERS))] += t; });
  return sum.map((t, i) => {
    const to = i === n - 1 ? p.totalMeters : (i + 1) * CURVE_BIN_METERS;
    const from = i * CURVE_BIN_METERS;
    return { from, to, value: Math.round(t / ((to - from) / 1000)) };
  });
}

/** 長さの重みつき平均。値の無い所は除く。1つも無ければ null */
function average(runs, key) {
  let sum = 0, len = 0;
  for (const r of runs) {
    const v = r.values && r.values[key];
    if (v == null) continue;
    sum += v * (r.to - r.from); len += r.to - r.from;
  }
  return len > 0 ? sum / len : null;
}

/** 道1本の要約 */
function summarize(runs, curviness = null) {
  const km = (list) => list.reduce((a, r) => a + r.to - r.from, 0) / 1000;
  const total = km(runs);
  const sectionKm = km(runs.filter((r) => r.kind === "section")), routeKm = km(runs.filter((r) => r.kind === "route"));
  // この道の数字と言えるか: section=位置まで合った数字が主・route=ほとんどが路線の平均・none=足りない
  const basis = !(sectionKm + routeKm >= total * MIN_COVERAGE) || total <= 0 ? "none" : sectionKm >= routeKm ? "section" : "route";
  const known = basis === "none" ? [] : runs.filter((r) => r.values);
  const narrow = runs.filter((r) => r.kind === "section" && r.values.width != null && r.values.width < NARROW_WIDTH);
  const widths = runs.filter((r) => r.kind === "section" && r.values.width != null).map((r) => r.values.width);
  const s = {
    totalKm: total, sectionKm, routeKm, basis,
    width: average(known, "width"), minWidth: widths.length ? Math.min(...widths) : null, narrowKm: km(narrow),
    konz: average(known, "konz"), vol24: average(known, "vol24"), heavy: average(known, "heavy"),
    signals: average(known, "signals"), peak: average(known, "peak"), day: average(known, "day"),
    limit: average(known, "limit"), curviness,
  };
  s.flags = flagsOf(s);
  return s;
}

/** 目印。⚠️ 数字の無い項目では付けない */
function flagsOf(s) {
  const out = [];
  if (s.narrowKm >= NARROW_MIN_KM) out.push("narrow");
  // ⚠️ ここから下は平均で決める。路線の平均が主の道には付けない（第二いろは坂は、街なかを含む国道120号の平均で「混む」になった）
  if (s.basis !== "section") return out;
  if (s.konz != null && s.vol24 != null && s.konz >= BUSY_KONZ && s.vol24 >= BUSY_PER_DAY) out.push("busy");
  if (s.heavy != null && s.vol24 != null && s.heavy >= TRUCK_PERCENT && s.vol24 * s.heavy / 100 >= TRUCK_PER_DAY) out.push("trucks");
  if (s.signals != null && s.signals >= MANY_SIGNALS) out.push("signals");
  return out;
}

/** 4つの項目。`better` は段が上がる向き（広い・空いている・信号が少ない・曲がりが多い） */
const ITEMS = {
  width: { label: "広さ", key: "width", better: 1 },
  // ⚠️ 混雑度ではなく1日の台数で決める（混雑度は細い道ほど大きく出て、すれ違う車の少なさと合わない）
  empty: { label: "空き具合（平日）", key: "vol24", better: -1 },
  flow: { label: "流れ", key: "signals", better: -1 },
  curve: { label: "曲がり", key: "curviness", better: 1 },
};

/**
 * 全国のおすすめ道路の分布から、段の境目（下から20%ずつ）と順位の物差しを作る。
 * @param summaries `summarize` の結果の一覧
 */
function buildLevels(summaries) {
  const out = {};
  for (const [id, item] of Object.entries(ITEMS)) {
    const values = summaries.map((s) => s[item.key]).filter((v) => v != null).map((v) => v * item.better).sort((a, b) => a - b);
    if (!values.length) continue;
    // 0〜100% の101点。⚠️ 生の値を全部持たない（画面で「上から何%」を出すには足りる）
    out[id] = { count: values.length, percentiles: Array.from({ length: 101 }, (_, i) =>
      Number(values[Math.min(values.length - 1, Math.round((i / 100) * (values.length - 1)))].toFixed(3))) };
  }
  return out;
}

/** 道1本の、4つの項目の段（1〜5）と「全国で上から何%」。数字が無ければ null */
function levelsOf(summary, levels) {
  const out = {};
  for (const [id, item] of Object.entries(ITEMS)) {
    const v = summary[item.key], scale = levels && levels[id];
    if (v == null || !scale) { out[id] = null; continue; }
    const x = v * item.better, p = scale.percentiles;
    // ⚠️ 同じ値が多い項目（信号 0・幅 6.0m）は、同じ値の真ん中の順位にする。端で決めると段が片寄る
    let below = 0, upto = 0;
    for (const q of p) { if (q < x - 1e-6) below++; if (q <= x + 1e-6) upto++; }
    // いちばん良い値と同じなら最上段（信号の無い道は全体の4割あり、真ん中の順位だと最上段に届かない）
    if (x >= p[p.length - 1] - 1e-6) { out[id] = { level: 5, topPercent: 1, best: true }; continue; }
    const rank = Math.max(0, Math.min(100, (below + upto) / 2 / p.length * 100));
    out[id] = { level: Math.min(5, Math.floor(rank / 20) + 1), topPercent: Math.max(1, Math.round(100 - rank)) };
  }
  return out;
}

function loadLevels(file = LEVELS_FILE) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")).levels || null; } catch { return null; }
}

/** 投稿の写真を「この道の写真」とみなす近さ（m） */
const PHOTO_METERS = 500;

/**
 * 道の近くの投稿（写真のあるもの）を、道に沿った順に並べる。
 * @param spots [{ name, lat, lng, imageURL }]
 * @returns [{ name, imageURL, at（始点からの m）, distance（道からの m） }]
 */
function photosAlong(points, spots, maxMeters = PHOTO_METERS) {
  if (!points || points.length < 2) return [];
  const ky = R * Math.PI / 180, pad = maxMeters / ky * 1.5;
  let w = 180, s = 90, e = -180, n = -90;
  for (const [x, y] of points) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
  const out = [];
  for (const spot of spots || []) {
    if (!spot.imageURL || spot.lng < w - pad || spot.lng > e + pad || spot.lat < s - pad || spot.lat > n + pad) continue;
    const kx = Math.cos((spot.lat * Math.PI) / 180) * ky, mx = spot.lng * kx, my = spot.lat * ky;
    let along = 0, best = Infinity, at = 0;
    for (let i = 1; i < points.length; i++) {
      const ax = points[i - 1][0] * kx, ay = points[i - 1][1] * ky;
      const dx = points[i][0] * kx - ax, dy = points[i][1] * ky - ay, l2 = dx * dx + dy * dy, len = Math.sqrt(l2);
      const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((mx - ax) * dx + (my - ay) * dy) / l2));
      const d = Math.hypot(mx - (ax + t * dx), my - (ay + t * dy));
      if (d < best) { best = d; at = along + t * len; }
      along += len;
    }
    if (best <= maxMeters) out.push({ name: spot.name || "", imageURL: spot.imageURL, at: Math.round(at), distance: Math.round(best) });
  }
  return out.sort((a, b) => a.at - b.at);
}

const round = (v, n = 2) => (v == null ? null : Number(v.toFixed(n)));

/** 道1本を測る。`detail` なら、グラフ用の並びも返す */
function measureRoad(road, store, levels, { detail = false } = {}) {
  const points = decode(road.polyline || "");
  if (points.length < 2) return null;
  const runs = trace(points, store.indexesFor(points, road.prefecture), road);
  const total = runs.length ? runs[runs.length - 1].to / 1000 : 0;
  let curviness = road.curviness;
  const curve = detail || curviness == null ? curveBins(points) : null;
  if (curviness == null) {
    const p = profile(points);
    curviness = p.totalMeters > 0 ? p.totalTurnDegrees / (p.totalMeters / 1000) : null;
  }
  const s = summarize(runs, curviness);
  const out = {
    summary: { ...Object.fromEntries(Object.entries(s).map(([k, v]) => [k, typeof v === "number" ? round(v) : v])) },
    levels: levelsOf(s, levels),
    flags: s.flags.map((f) => ({ id: f, mark: FLAGS[f].mark, label: FLAGS[f].label, why: FLAGS[f].why(s) })),
  };
  if (detail) {
    out.totalMeters = Math.round(total * 1000);
    out.curve = curve.map((b) => ({ from: Math.round(b.from), to: Math.round(b.to), value: b.value }));
    out.runs = runs.map((r) => ({ from: Math.round(r.from), to: Math.round(r.to), kind: r.kind, values: r.values }));
  }
  return out;
}

module.exports = {
  RoadEnvStore, buildIndex, trace, curveBins, summarize, flagsOf, buildLevels, levelsOf, loadLevels, measureRoad, photosAlong,
  ITEMS, FLAGS, PHOTO_METERS, SOURCE, DATA_DIR, LEVELS_FILE, NARROW_WIDTH,
};
