"use strict";
/**
 * **条件で外した「別の道」のぶんを補う**（利用者の報告 2026-11-23「新しくなったルート生成で生成してみた 二つしかでてこない」）。
 *
 * ⚠️ Valhalla の代替は2本まで（valhalla.json の `service_limits.max_alternates: 2`。3以上を頼んでも2本）。
 *    有料・高速を避ける設定で、そのうち1本が箱根ターンパイク・箱根伊豆連絡線（高速 1.6km）を通って外され、
 *    候補が2本になっていた（新座→パラグライダー駐車場: 211.5km・272.6km）。
 * ⚠️ **外した代替が通った高速・有料の真ん中を通らない点（`avoidPoints`）にして頼み直す。**
 *    塞いだ先でまた別の高速に乗ることがあるので、2回まで（新座→河津は2回目で 221.5km が出た）。
 * ⚠️ **本命は差し替えない。** 塞いだ点が本命の道にかかると本命が変わるので、本命は最初のまま、
 *    頼み直しで出た経路（本命も代替も）を**候補として**だけ使う。本命・ほかの候補と 95% 重なれば同じ案。
 * ⚠️ 経由地つきで頼み直しても Valhalla は代替を返さない。経由地の無い区間で使う
 *    （経路全体: `service/lib/buildRoute.js`・立ち寄り先で区切った区間: `segmentedRoute.withLegAlternates`）
 * ⚠️ 何も外していなければ引き直さない（いつもの速さのまま）
 */
const { overlapRatio, indexLine } = require("./corridorAlternates");

/** 外した代替を補うために引き直す回数の上限（1回で Valhalla を1本引くのと同じ手間） */
const REFILL_ROUNDS = 2;
/** 補った候補が本命・ほかの候補とこれ以上重なっていれば同じ案とみなす（`segmentedRoute.LEG_SAME_OVERLAP` と同じ） */
const REFILL_SAME_OVERLAP = 0.95;

/** 外した代替が通った、避けたい種類（高速・有料）の区間の真ん中の点 */
function blockPointsOf(alt, opts) {
  const out = [];
  for (const s of (alt && alt.steps) || []) {
    const hit = (opts.avoidHighways && s.roadKind === "expressway") || (opts.avoidTolls && s.roadKind === "toll");
    const p = hit && alt.points && alt.points[Math.floor((s.beginIndex + s.endIndex) / 2)];
    if (p) out.push(p);
  }
  return out;
}

/**
 * @param main 本命（差し替えない）
 * @param kept 条件に合って残した代替
 * @param dropped 条件で外した代替
 * @param keeps `(r) => bool` 条件に合うか（本命と比べる）
 * @param draw `(from, to, opts) => 経路` 引き直す関数
 * @param want 代替の本数（2まで）
 * @returns 補った代替（`kept` は含まない）
 */
async function refillAlternates({ from, to, opts, main, kept, dropped, keeps, draw, want }) {
  const limit = Math.min(Number(want) || 0, 2);
  if (!dropped.length || kept.length >= limit || (opts.vias || []).length) return [];
  const avoid = Array.isArray(opts.avoidPoints) ? opts.avoidPoints.slice() : [];
  const out = [];
  // ⚠️ **比べる相手の線は格子にして測る**（総当たりだと 200km どうしで1回1秒前後。`overlapRatio`）
  const indexes = new Map();
  const indexOf = (r) => { if (!indexes.has(r)) indexes.set(r, indexLine(r.points)); return indexes.get(r); };
  const same = (r, k) => k && k.points && overlapRatio(r.points, k.points, indexOf(k)) >= REFILL_SAME_OVERLAP;
  const isNew = (r) => r && r.points && ![main, ...kept, ...out].some((k) => same(r, k));
  let bad = dropped;
  for (let round = 0; round < REFILL_ROUNDS && kept.length + out.length < limit; round++) {
    const before = avoid.length;
    for (const alt of bad) {
      for (const p of blockPointsOf(alt, opts)) {
        if (!avoid.some((q) => q[0] === p[0] && q[1] === p[1])) avoid.push(p);
      }
    }
    if (avoid.length === before) break;
    const again = await draw(from, to, { ...opts, avoidPoints: avoid.slice() });
    if (!again || again.error) break;
    bad = [];
    for (const r of [again, ...(again.alternates || [])]) {
      if (!keeps(r)) { bad.push(r); continue; }
      if (kept.length + out.length < limit && isNew(r)) out.push({ ...r, alternates: [] });
    }
  }
  return out;
}

module.exports = { refillAlternates, blockPointsOf, REFILL_ROUNDS, REFILL_SAME_OVERLAP };
