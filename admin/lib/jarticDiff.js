"use strict";
/**
 * JARTIC の2つの月の候補を比べて、増えた・消えた・変わった規制を出す。
 *
 * ⚠️ **ID（ユニークキー）だけで比べないこと。** 県によっては ID に対象年月が入っていて
 *    （愛知 `23`＋`202610`＋連番 など）、毎月すべての ID が変わる。連番も振り直される。
 *    実測（2026-08 → 2026-10）: ID で比べると「増えた774・消えた778」、
 *    中身で比べると「増えた2・消えた6・変わった1」。見かけの増減に
 *    本当に消えた規制が埋もれ、ログには先頭20件しか出ないので気づけない。
 *
 * 組にする順（県の中だけで比べ、1件は1回しか使わない）:
 *   1. 条件も形も同じ
 *   2. 条件が同じで、形のずれが SAME_SHAPE_METERS 以内（座標の引き直し）
 *   3. 変わった: 形がほぼ同じで条件が違う／ID が同じで場所が近い（区間の変更）
 * 残りが、増えた・消えた。
 */
const { minCcAfterExclusion } = require("./jarticRestrictions");
const { distanceToLine } = require("./restrictionOverlap");

/**
 * 形のずれがここまでなら同じ場所とみなす。
 * 実測（2026-06〜10）: 座標を引き直しただけの規制のずれは、最大48m（滋賀）・44m（大阪）。
 * ⚠️ 広げすぎると、隣の道に付いた別の規制を同じものと数え、消えたことを見逃す。
 */
const SAME_SHAPE_METERS = 80;
/** ID が同じとき、区間が変わっただけとみなす近さ */
const SAME_ID_METERS = 300;

/**
 * 決定日の、日付のところだけ。
 * ⚠️ 書き方が月で変わる（東京の28件が 2026-10 から「2023/07/01 0:00:00」になった）
 */
const dayOf = (s) => String(s || "").trim().split(/\s+/)[0] || null;

/**
 * 規制の条件。⚠️ 名前と備考は入れない（路線名の付け方は月で揺れる）
 * ⚠️ 排気量の下限は、備考の「○cc以下は除外」を引いてから比べる。2026-10 までの控えは
 *    引かずに書いてあり、そのまま比べると翌月に32件が「変わった」に出る。
 */
function conditionKey(c) {
  const j = c.jartic || {};
  return JSON.stringify([
    c.kind, c.activeMonths || null, c.activeDays || null, Boolean(c.includesHoliday),
    c.activeHours ? [c.activeHours.from, c.activeHours.to] : null,
    minCcAfterExclusion(c.minCc, c.note), c.maxCc, j.kindName || null, j.vehicles || null, dayOf(j.decidedAt),
  ]);
}

/** 2本の線の、いちばん離れた所のずれ（両側から測る） */
function shapeGap(a, b) {
  let worst = 0;
  for (const [from, to] of [[a, b], [b, a]]) {
    for (const p of from) worst = Math.max(worst, distanceToLine(p, to));
  }
  return worst;
}

/** 2本の線の、いちばん近い所の距離 */
function nearest(a, b) {
  let best = Infinity;
  for (const [from, to] of [[a, b], [b, a]]) {
    for (const p of from) best = Math.min(best, distanceToLine(p, to));
  }
  return best;
}

/** score が小さい組から順に決めて、残りから外す */
function pairUp(before, after, score) {
  const all = [];
  for (const b of before) {
    for (const a of after) {
      const s = score(b, a);
      if (s != null) all.push({ s, b, a });
    }
  }
  all.sort((x, y) => x.s - y.s);
  const used = new Set();
  const pairs = [];
  for (const { b, a } of all) {
    if (used.has(b) || used.has(a)) continue;
    used.add(b);
    used.add(a);
    pairs.push({ before: b, after: a });
  }
  return {
    pairs,
    before: before.filter((x) => !used.has(x)),
    after: after.filter((x) => !used.has(x)),
  };
}

function diffPrefecture(before, after) {
  // 1. まったく同じ。⚠️ 同じ内容が2件ある県があるので、数で消し込む
  const exact = (c) => `${conditionKey(c)}|${JSON.stringify(c.points)}`;
  const pool = new Map();
  for (const a of after) {
    const k = exact(a);
    if (!pool.has(k)) pool.set(k, []);
    pool.get(k).push(a);
  }
  const matched = new Set();
  const restBefore = before.filter((b) => {
    const hit = (pool.get(exact(b)) || []).shift();
    if (hit) matched.add(hit);
    return !hit;
  });
  const restAfter = after.filter((a) => !matched.has(a));

  // 2. 条件が同じで、形がわずかにずれただけ
  const moved = pairUp(restBefore, restAfter, (b, a) => {
    if (conditionKey(b) !== conditionKey(a)) return null;
    const gap = shapeGap(b.points, a.points);
    return gap <= SAME_SHAPE_METERS ? gap : null;
  });

  // 3. 変わった
  const changed = pairUp(moved.before, moved.after, (b, a) => {
    const gap = shapeGap(b.points, a.points);
    if (gap <= SAME_SHAPE_METERS) return gap;
    if (b.id === a.id && nearest(b.points, a.points) <= SAME_ID_METERS) return gap;
    return null;
  });

  return { gone: changed.before, added: changed.after, changed: changed.pairs };
}

/**
 * @param {Map<string, object[]>} before 県名 → 前の月の候補
 * @param {Map<string, object[]>} after  県名 → 今の月の候補
 * @returns {{gone, added, changed, skipped}} `skipped` は片方の月に控えが無い県。
 *   ⚠️ 取得に失敗した県を「全部消えた」と数えないため、比べずに名前だけ返す。
 */
function diffMonths(before, after) {
  const out = { gone: [], added: [], changed: [], skipped: [] };
  for (const pref of new Set([...before.keys(), ...after.keys()])) {
    if (!before.has(pref) || !after.has(pref)) {
      out.skipped.push(pref);
      continue;
    }
    const d = diffPrefecture(before.get(pref), after.get(pref));
    out.gone.push(...d.gone);
    out.added.push(...d.added);
    out.changed.push(...d.changed);
  }
  return out;
}

module.exports = { diffMonths, conditionKey, shapeGap, SAME_SHAPE_METERS, SAME_ID_METERS };
