/**
 * corridorAlternates.js
 *
 * **道筋の違う候補**を探す（Google マップの「別のルート」のように、別の幹線を通る案）。
 *
 * ⚠️ 利用者の要望（2026-09-28）:「ルート生成で google map みたいなルートも生成できるといいな。
 *    現状254号線以降は全く違いがない」。赤城大沼→新座で、Valhalla の代替（251cc以上）は2本とも
 *    国道254号・川越を通り、本命との重なり50〜64%。Google は国道17号・上尾を通る案（+8%）を出す。
 * ⚠️ 利用者の判断: 候補画面の「別の道筋を探す」を押したときだけ探す（最初の表示は今の速さのまま）。
 *
 * 【作り方（実測で決めた）】
 *   本命の中ほど〜後半（50・65・80%）から左右に10・15km 離した点を、国道・主要地方道（primary〜trunk）に
 *   乗せ、通るだけの点にして引く。時間が本命の1.25倍以内・Uターンが本命より多くない・本命から離れて続けて
 *   走る区間が本命の2割以上のものから、**離れて走る区間がゴール寄りまで続くもの**を先に最大2本
 *   （互いに6割以上重なるものは1本に）。
 * ⚠️ **重なりの割合（経路全体）で選ばないこと。** 前半だけ違って後半で本命に戻る案が「別の道筋」に
 *    見えてしまう。赤城大沼→新座で、35%地点からずらした案は重なり34〜47% でも本命の79%地点（川越・254号）
 *    から先が同じだった＝利用者の不満そのもの。17号・上尾の案（65%地点から東へ）は49〜94% を別の道で走る。
 * ⚠️ 前半の違いは Valhalla の代替で既に出る（赤城大沼→新座の代替2など）。ずらすのは中ほど〜後半
 * ⚠️ **塞いで引き直す案は駄目だった。** 本命の中ほどを塞ぐと脇を小さく回り込むだけで（重なり49〜75%）、
 *    塞ぐ範囲を広げると `exclude_polygons` の周の上限（10km）に当たって引けない。
 * ⚠️ 立ち寄り先があるときは使わない（区間ごとに道筋を変えることになり、組み合わせが増える）。
 */
"use strict";

const { distanceToLine, indexLine, distanceToIndexed } = require("./restrictionOverlap");

/** 本命のどこから横へずらすか（道のりの割合） */
const FRACTIONS = [0.5, 0.65, 0.8];
/** 横へずらす距離（km） */
const OFFSETS_KM = [10, 15];
/** 本命の何倍までの時間なら候補にするか */
const MAX_TIME_RATIO = 1.25;
/** 本命から離れて続けて走る区間が、本命の道のりのこれ未満なら「同じ道筋」 */
const MIN_AWAY_SHARE = 0.2;
/** 候補どうしがこれ以上重なるなら1本にまとめる */
const MAX_MUTUAL_OVERLAP = 0.6;
/** 返す本数 */
const MAX_RESULTS = 2;
/**
 * **押すたびに別の道を探す回**（利用者の報告・判断 2026-11-24「三本道がでたが、毎回同じ道が表示される」→「別の道をもっと見る」）。
 * ⚠️ 同じずらし方では同じ道しか出ない（Valhalla は混み具合を持たず、同じ条件なら同じ経路）。
 *    回を重ねるほど横へ遠く・本命の前寄りまでずらし、時間の上限も少し緩める。
 *    もう出ている道（`shown`）と6割以上重なるものは出さない
 * ⚠️ 0回目は今までと同じ（FRACTIONS・OFFSETS_KM・MAX_TIME_RATIO）
 */
const ROUNDS = [
  { fractions: FRACTIONS, offsetsKm: OFFSETS_KM, maxTimeRatio: MAX_TIME_RATIO },
  { fractions: [0.35, 0.5, 0.65], offsetsKm: [20, 28], maxTimeRatio: 1.35 },
  { fractions: [0.25, 0.5, 0.75], offsetsKm: [35, 45], maxTimeRatio: 1.5 },
];
/**
 * ずらした点のまわりで**来た道を引き返す**長さが、これを超える案は出さない（m）。
 *
 * ⚠️ 実機で報告（2026-11-25「八景島シーパラダイス側にいってから向かうというよくわからないルート」・
 *    戸田→自宅（新座）・大きいバイク・有料/高速/フェリーを避ける）: 横へずらした点が東京湾の上に落ち、
 *    幹線に乗せたら八景島の島の中の道になった。通るだけの点はその場で折り返せないので、
 *    帰帆橋から島へ渡って南の端で回り、同じ道を戻った（往復約2.7km・東京湾岸道路経由の案）。
 *    行き止まりへ入って戻る案は「別の道筋」ではない
 * ⚠️ 実測（書き出した候補31本・点を道のりの30〜95% に1%おきに置いて測る）: 八景島の案 1,089m
 *    （点が島の奥寄りでも 581m）、ほかは峠道のつづら折りで最大 217m（箱根）・176m（ヤビツ峠）。
 *    間を取って500m
 */
const MAX_SPUR_METERS = 500;
/** 「来た道の上」とみなす近さ（m）。⚠️ 上下線が分かれた道でも拾えるように重なりの判定（30m）より少し広い */
const SPUR_NEAR_METERS = 40;
/** ずらした点の前後これだけの道のりで、引き返しを測る（m） */
const SPUR_WINDOW_METERS = 5_000;
/**
 * これより道のりで前の線とだけ比べる（m）。⚠️ すぐ手前の線は近くて当たり前（曲がり角・回り込みの先端）
 */
const SPUR_GAP_METERS = 150;

/** 一度に引く本数（Valhalla を詰まらせない） */
const CONCURRENCY = 4;
/** 幹線を探す半径（m） */
const SNAP_RADIUS_METERS = 3000;
/** 線から、これ以内の点を「重なっている」とみなす（m）。離れて走る区間もこれで測る */
const OVERLAP_NEAR_METERS = 30;
/** 重なりを測るとき、点をこれだけおきに見る（m） */
const OVERLAP_STEP_METERS = 200;

const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;
const meters = (a, b) => {
  const la1 = rad(a[1]), la2 = rad(b[1]);
  const h = Math.sin((la2 - la1) / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(rad(b[0] - a[0]) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
};
function bearing(a, b) {
  const y = Math.sin(rad(b[0] - a[0])) * Math.cos(rad(b[1]));
  const x = Math.cos(rad(a[1])) * Math.sin(rad(b[1])) - Math.sin(rad(a[1])) * Math.cos(rad(b[1])) * Math.cos(rad(b[0] - a[0]));
  return (deg(Math.atan2(y, x)) + 360) % 360;
}
function pointFrom([lng, lat], degrees, m) {
  const R = 6_371_000, d = m / R, br = rad(degrees), la1 = rad(lat), lo1 = rad(lng);
  const la2 = Math.asin(Math.sin(la1) * Math.cos(d) + Math.cos(la1) * Math.sin(d) * Math.cos(br));
  const lo2 = lo1 + Math.atan2(Math.sin(br) * Math.sin(d) * Math.cos(la1), Math.cos(d) - Math.sin(la1) * Math.sin(la2));
  return [deg(lo2), deg(la2)];
}

/** 線の道のりの割合 `frac` の点と、そこでの向き（前後1km ほどで測る） */
function pointAlong(points, frac) {
  if (!points || points.length < 2) return null;
  const cum = [0];
  for (let i = 1; i < points.length; i++) cum.push(cum[i - 1] + meters(points[i - 1], points[i]));
  const target = cum[cum.length - 1] * frac;
  let i = cum.findIndex((c) => c >= target);
  if (i < 0) i = points.length - 1;
  const back = cum.findIndex((c) => c >= target - 1000);
  const ahead = cum.findIndex((c) => c >= target + 1000);
  const a = points[Math.max(0, back)], b = points[ahead < 0 ? points.length - 1 : ahead];
  return { point: points[i], bearing: bearing(a, b) };
}

/** 横へずらす点の一覧（割合 × 左右 × 距離）。`round` は `ROUNDS` の1つ（既定は0回目） */
function offsetPoints(points, round = ROUNDS[0]) {
  const out = [];
  for (const frac of round.fractions) {
    const at = pointAlong(points, frac);
    if (!at) continue;
    for (const side of [-1, 1]) {
      for (const km of round.offsetsKm) {
        out.push({ frac, side, km, point: pointFrom(at.point, at.bearing + 90 * side, km * 1000) });
      }
    }
  }
  return out;
}

/**
 * `a` の点（`OVERLAP_STEP_METERS` おき）のうち、`b` の線から `OVERLAP_NEAR_METERS` 以内にある割合
 * @param bIndex `indexLine(b)`。⚠️ **長い経路どうしは渡すこと。** 総当たりだと 200km の経路どうしで
 *        1回 1秒前後かかる（外した代替を補う `refillAlternates` で数回測って 6秒延びた）。
 *        渡さなければこれまでどおり総当たり（ほかの呼び出しの結果を変えない）
 */
function overlapRatio(a, b, bIndex = null) {
  if (!a || a.length < 2 || !b || b.length < 2) return 0;
  let walked = OVERLAP_STEP_METERS, n = 0, near = 0;
  for (let i = 0; i < a.length; i++) {
    if (i > 0) walked += meters(a[i - 1], a[i]);
    if (walked < OVERLAP_STEP_METERS && i !== a.length - 1) continue;
    walked = 0;
    n++;
    const d = bIndex ? distanceToIndexed(a[i], bIndex) : distanceToLine(a[i], b);
    if (d <= OVERLAP_NEAR_METERS) near++;
  }
  return n ? near / n : 0;
}

/**
 * `a` が `b` の線から離れて続けて走る一番長い区間。
 * @returns `{ meters, endShare }` 長さ（m）と、その区間が `a` のどこで終わるか（道のりの割合）
 */
function longestAway(a, b) {
  if (!a || a.length < 2 || !b || b.length < 2) return { meters: 0, endShare: 0 };
  const steps = [];
  let total = 0;
  for (let i = 1; i < a.length; i++) { const m = meters(a[i - 1], a[i]); steps.push(m); total += m; }
  let best = 0, run = 0, walked = 0, bestEnd = 0, walkedSinceCheck = OVERLAP_STEP_METERS, away = false;
  for (let i = 1; i < a.length; i++) {
    walked += steps[i - 1];
    walkedSinceCheck += steps[i - 1];
    // ⚠️ 点ごとに測ると長い経路で重い。`OVERLAP_STEP_METERS` おき（と最後）に測り、あいだは前の判定のまま
    if (walkedSinceCheck >= OVERLAP_STEP_METERS || i === a.length - 1) {
      walkedSinceCheck = 0;
      away = distanceToLine(a[i], b) > OVERLAP_NEAR_METERS;
    }
    if (away) {
      run += steps[i - 1];
      if (run > best) { best = run; bestEnd = walked; }
    } else run = 0;
  }
  return { meters: best, endShare: total ? bestEnd / total : 0 };
}

/** 点 `p` から線分 `a`-`b` までの距離（m。狭い範囲なので平面で測る） */
function segmentMeters(p, a, b) {
  const kx = 111_320 * Math.cos(rad(p[1])), ky = 110_540;
  const ax = (a[0] - p[0]) * kx, ay = (a[1] - p[1]) * ky;
  const bx = (b[0] - p[0]) * kx, by = (b[1] - p[1]) * ky;
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
  return Math.hypot(ax + t * dx, ay + t * dy);
}

/**
 * ずらした点 `via` のまわりで、**来た道を引き返して走る長さ**（m）。
 *
 * 点の前後 `SPUR_WINDOW_METERS` の線が、それより前に通った線（道のりで `SPUR_GAP_METERS` 以上前）
 * から `SPUR_NEAR_METERS` 以内を**続けて**走る一番長い区間。
 * 行き止まりへ入って戻ると、その道のりぶん増える。
 * ⚠️ **点より前の線とだけ比べないこと。** 点が行き止まりの入口寄りにあると、点を過ぎてから
 *    奥で回って戻る分（点より先どうしの重なり）を数え損ねる（八景島: 入口寄りの点で 127m）
 */
function spurMeters(points, via) {
  if (!Array.isArray(points) || points.length < 3 || !Array.isArray(via)) return 0;
  let v = 0, best = Infinity;
  for (let i = 0; i < points.length; i++) {
    const d = meters(points[i], via);
    if (d < best) { best = d; v = i; }
  }
  const cum = [0];
  for (let i = 1; i < points.length; i++) cum.push(cum[i - 1] + meters(points[i - 1], points[i]));
  let lo = v;
  while (lo > 0 && cum[v] - cum[lo - 1] <= SPUR_WINDOW_METERS) lo--;
  const nearEarlier = (j) => {
    for (let i = lo; i + 1 < j && cum[j] - cum[i + 1] >= SPUR_GAP_METERS; i++) {
      if (segmentMeters(points[j], points[i], points[i + 1]) <= SPUR_NEAR_METERS) return true;
    }
    return false;
  };
  // ⚠️ **続けて引き返した一番長い区間で測る（合計にしない）。** つづら折りはカーブの先どうしが
  //    40m 以内に寄るので、合計すると峠道で300m 近くになる（ヤビツ峠 267m・上野原あきる野線 183m）。
  //    続けて測れば峠道は 100m 前後、八景島は 1km 超
  let longest = 0, run = 0, prevNear = false;
  // ⚠️ **点の前からも測ること**（点より先だけにしない）。点が戻りの車線に乗ると、点の先に残る
  //    引き返しは短い（八景島: 島へ渡る橋の戻りの車線に乗った点で 246m・配信後に実機で再発 2026-11-25）。
  //    行きと戻りのどちらに乗っても、窓の中の引き返しは同じ長さで測れる
  for (let j = lo + 1; j < points.length && cum[j] - cum[v] <= SPUR_WINDOW_METERS; j++) {
    const near = nearEarlier(j);
    if (near && prevNear) { run += cum[j] - cum[j - 1]; if (run > longest) longest = run; } else run = 0;
    prevNear = near;
  }
  return longest;
}

/** 経路が通る有料の距離（有料の高速も含む。`tollUnavoidableMeters` は区間(edge)から数えたもの） */
function tollMetersOf(r) {
  const n = Number(r && r.tollUnavoidableMeters);
  if (Number.isFinite(n)) return n;
  return Number(r && r.kindMeters && r.kindMeters.toll) || 0;
}
/** 経路が通る高速の距離（有料・無料とも） */
function expresswayMetersOf(r) {
  return Number(r && r.kindMeters && r.kindMeters.expressway) || 0;
}

/**
 * 引いた候補から、返すものを選ぶ（純ロジック）。
 * @param main 本命 `{ points, durationSeconds, uTurns }`
 * @param candidates `[{ route, via }]`
 * @param shown もう出ている経路の点の列（`[[経度, 緯度], …]` の配列）。どれかと6割以上重なるものは出さない
 * @param maxTimeRatio 本命の何倍までの時間か（回ごとに `ROUNDS`）
 * @returns `[{ route, via, timeRatio, overlap, awayMeters, awayEndShare }]`
 *   （離れて走る区間がゴール寄りまで続く順・同じなら速い順・最大 MAX_RESULTS 本）
 */
function pickDistinct(main, candidates,
  { shown = [], maxTimeRatio = MAX_TIME_RATIO, avoidFerries = false, avoidTolls = false, avoidHighways = false } = {}) {
  const scored = [];
  const mainMeters = main.lengthMeters || 0;
  for (const c of candidates) {
    const r = c.route;
    if (!r || r.error || !Array.isArray(r.points) || r.points.length < 2) continue;
    const timeRatio = r.durationSeconds / main.durationSeconds;
    if (!(timeRatio <= maxTimeRatio)) continue;
    if ((r.uTurns || 0) > (main.uTurns || 0)) continue;
    // ⚠️ **フェリーを避けるなら、本命より船に乗る案は出さない**（通るだけの点を海の向こうへずらすと船で渡る。
    //    実測 2026-11-24 戸田→新座の3回目: 熱海から船 21km）
    if (avoidFerries && (Number(r.ferryMeters) || 0) > (Number(main.ferryMeters) || 0) + 100) continue;
    // ⚠️ **有料・高速を避けるなら、本命より多く通る案は出さない。** 有料を避けるのも高速を避けるのも
    //    Valhalla では重み（禁止ではない）なので、ずらした点の近くに有料・高速があると素通りする
    //    （実機で報告 2026-11-25「別のルートを生成したら有料道路を通る道が生成された」:
    //    新座→戸田峠・有料と高速を避ける。本命は有料0mなのに、別の道筋2本が
    //    小田原厚木道路 6.4km（＋高速1.6km）と箱根の有料 5.7km を通っていた）
    if (avoidTolls && tollMetersOf(r) > tollMetersOf(main) + 100) continue;
    if (avoidHighways && expresswayMetersOf(r) > expresswayMetersOf(main) + 100) continue;
    // ⚠️ **ずらした点で行き止まりへ入って引き返す案は出さない**（`MAX_SPUR_METERS`・八景島）
    if (c.via && spurMeters(r.points, c.via) > MAX_SPUR_METERS) continue;
    const away = longestAway(r.points, main.points);
    if (!(away.meters >= MIN_AWAY_SHARE * mainMeters)) continue;
    scored.push({ ...c, timeRatio, overlap: overlapRatio(r.points, main.points),
                  awayMeters: Math.round(away.meters), awayEndShare: away.endShare });
  }
  // ⚠️ ゴール寄りまで別の道を走るものを先に（0.05刻みで同じとみなし、速い方を先に）
  const band = (x) => Math.round(x.awayEndShare / 0.05);
  scored.sort((x, y) => band(y) - band(x) || x.timeRatio - y.timeRatio);
  const picked = [];
  // ⚠️ もう出ている道は格子にして測る（200km どうしの総当たりは1回1秒前後）
  const shownLines = shown.filter((s) => Array.isArray(s) && s.length >= 2).map((s) => ({ points: s, index: indexLine(s) }));
  for (const c of scored) {
    if (shownLines.some((s) => overlapRatio(c.route.points, s.points, s.index) > MAX_MUTUAL_OVERLAP)) continue;
    if (picked.some((p) => overlapRatio(c.route.points, p.route.points) > MAX_MUTUAL_OVERLAP
                         || overlapRatio(p.route.points, c.route.points) > MAX_MUTUAL_OVERLAP)) continue;
    picked.push(c);
    if (picked.length >= MAX_RESULTS) break;
  }
  return picked;
}

/** 一度に `limit` 本ずつ走らせる */
async function mapLimited(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      try { out[i] = await fn(items[i]); } catch (e) { out[i] = { error: e.message }; }
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * 道筋の違う候補を探す。
 * @param deps.routeFn  `(from, to, opts) => 経路`（`routeWithValhallaSegmented`）
 * @param deps.locateFn `(point, costing) => [経度, 緯度] | null`（幹線の上に乗せる）
 * @param opts 本命と同じ条件（`routeOptionsFromBody`）。⚠️ 立ち寄り先が無いこと
 * @param more.round 何回目か（0〜。`ROUNDS` の最後より先は最後と同じ）
 * @param more.shown もう出ている経路の点の列（`pickDistinct`）
 * @returns `{ main, alternates: [{ route, via, timeRatio, overlap }], tried }`
 */
async function corridorAlternates(from, to, opts, { routeFn, locateFn }, { round = 0, shown = [] } = {}) {
  const main = await routeFn(from, to, opts);
  if (!main || main.error || !Array.isArray(main.points) || main.points.length < 2) {
    return { main, alternates: [], tried: 0, round: null, nextRound: null };
  }
  // ⚠️ **見つかるまで次の回へ進む**（1回の押しで何も出ないと「効かない」に見える。
  //    実測 新座→赤城大沼: 0回目は Valhalla の代替と同じ道ばかりで0本・1回目で東北道まわり）
  // ⚠️ 0回目で見つかれば今までの「別の道筋を探す」と同じ結果・同じ速さ
  const first = Math.max(0, Math.floor(Number(round) || 0));
  let tried = 0;
  for (let k = first; k < ROUNDS.length; k++) {
    const r = ROUNDS[k];
    const offsets = offsetPoints(main.points, r);
    const drawn = await mapLimited(offsets, CONCURRENCY, async (o) => {
      const via = await locateFn(o.point, main.costing);
      if (!via) return null;
      // ⚠️ **通るだけの点にする**（止まる場所にしない。着いたと言わない・その場で折り返さない）
      const route = await routeFn(from, to, { ...opts, vias: [via], stopAt: [], throughStopAt: [], viaHeadings: [] });
      return { route, via, ...o };
    });
    const candidates = drawn.filter(Boolean);
    tried += candidates.length;
    const alternates = pickDistinct(main, candidates,
      { shown, maxTimeRatio: r.maxTimeRatio, avoidFerries: opts.avoidFerries === true,
        avoidTolls: opts.avoidTolls === true, avoidHighways: opts.avoidHighways === true });
    if (alternates.length || k === ROUNDS.length - 1) {
      return { main, alternates, tried, round: k, nextRound: k + 1 < ROUNDS.length ? k + 1 : null };
    }
  }
  return { main, alternates: [], tried, round: null, nextRound: null };
}

/**
 * Valhalla の `/locate` で、点の近くの国道・主要地方道（primary〜trunk）に乗せる。
 * ⚠️ その乗り手が通れる道だけ（costing を渡す）。見つからなければ null
 */
function makeLocate(baseUrl) {
  return async (point, costing) => {
    const res = await fetch(`${baseUrl}/locate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ costing, verbose: false, locations: [{ lon: point[0], lat: point[1], radius: SNAP_RADIUS_METERS,
        search_filter: { min_road_class: "primary", max_road_class: "trunk" } }] }),
    });
    const json = await res.json();
    const edge = json && json[0] && json[0].edges && json[0].edges[0];
    return edge ? [edge.correlated_lon, edge.correlated_lat] : null;
  };
}

module.exports = {
  corridorAlternates, pickDistinct, offsetPoints, pointAlong, overlapRatio, longestAway, makeLocate, indexLine, spurMeters,
  FRACTIONS, OFFSETS_KM, MAX_TIME_RATIO, ROUNDS, MIN_AWAY_SHARE, MAX_MUTUAL_OVERLAP, MAX_RESULTS, CONCURRENCY,
  SNAP_RADIUS_METERS, OVERLAP_NEAR_METERS, MAX_SPUR_METERS,
};
