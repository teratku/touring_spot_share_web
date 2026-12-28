"use strict";
/**
 * rideStray.js — 走行シミュレーターの「外れたあとに走る道」（lib/rideSim.js から使う）。
 *
 * 曲がり損ねた人は、次の道を選ばずに、しばらくそのまま走る。その道の線を Valhalla に聞く。
 * ⚠️ 直線で飛ばさないこと。道の無い所を走ると、引き直しが実際と違う始まり方をする
 */

const R = 6371008.8, RAD = Math.PI / 180;
const meters = (a, b) => 2 * R * Math.asin(Math.sqrt(Math.sin((b[0] - a[0]) * RAD / 2) ** 2 + Math.cos(a[0] * RAD) * Math.cos(b[0] * RAD) * Math.sin((b[1] - a[1]) * RAD / 2) ** 2));
const bearing = (a, b) => (Math.atan2(Math.sin((b[1] - a[1]) * RAD) * Math.cos(b[0] * RAD), Math.cos(a[0] * RAD) * Math.sin(b[0] * RAD) - Math.sin(a[0] * RAD) * Math.cos(b[0] * RAD) * Math.cos((b[1] - a[1]) * RAD)) / RAD + 360) % 360;
/** 向きの差（-180〜180） */
const turn = (from, to) => ((to - from + 540) % 360) - 180;
const ahead = (p, heading, m) => [p[0] + Math.cos(heading * RAD) * m / 111320, p[1] + Math.sin(heading * RAD) * m / (111320 * Math.cos(p[0] * RAD))];
const length = (line) => line.slice(1).reduce((s, p, i) => s + meters(line[i], p), 0);

/** 線の始まりから m 先の点 */
function pointAt(line, m) {
  let left = m;
  for (let i = 1; i < line.length; i++) {
    const d = meters(line[i - 1], line[i]);
    if (d >= left) { const t = d ? left / d : 0; return [line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t, line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t]; }
    left -= d;
  }
  return line[line.length - 1];
}
/** 線の始まり・終わりの向き。⚠️ 始まりは2か所で見る（広い交差点は、中を20mほど進んでから向きが決まる） */
const startHeadings = (line) => [bearing(line[0], pointAt(line, 25)), bearing(pointAt(line, 25), pointAt(line, 55))];
const endHeading = (line) => { const back = line.slice().reverse(); return bearing(pointAt(back, 25), back[0]); };

/** 出だしの向きが違ってよい幅・まっすぐより長くてよい割合・試す長さ */
const HEADING_SLACK = 40, MAX_RATIO = 1.3;
const TRY_METERS = [900, 600, 400, 250, 150, 90];

/**
 * 点から、向きのとおりに「そのまま」走る道。
 * @param {object} q     { lat, lng, heading, meters, to? }（to があればそこへ向かう）
 * @param {function} draw async (from, heading, to) => { line: [[lat, lng]…], seconds } | null
 * @returns {{ line, speed }|null} speed は m/s。道が無ければ null
 */
async function strayLine(q, draw) {
  const from = [q.lat, q.lng];
  if (q.to) {
    const r = await draw(from, q.heading, [q.to.lat, q.to.lng]) || await draw(from, null, [q.to.lat, q.to.lng]);
    return r && r.line.length > 1 ? { line: r.line, speed: length(r.line) / Math.max(1, r.seconds) } : null;
  }
  let line = [], seconds = 0, p = from, heading = q.heading;
  while (length(line) < q.meters) {
    let leg = null;
    for (const m of TRY_METERS) {
      const to = ahead(p, heading, m), r = await draw(p, heading, to);
      if (!r || r.line.length < 2) continue;
      const got = length(r.line);
      // ⚠️ 着いた所が狙いから遠い（道が無くて手前や隣の道に寄った）・遠回り・出だしが違う道は使わない
      if (got < m * 0.6 || got > m * MAX_RATIO || meters(r.line[0], p) > 25) continue;
      if (!startHeadings(r.line).some((h) => Math.abs(turn(heading, h)) <= HEADING_SLACK)) continue;
      leg = r; break;
    }
    if (!leg) break;
    line = line.concat(line.length ? leg.line.slice(1) : leg.line);
    seconds += leg.seconds; p = line[line.length - 1]; heading = endHeading(leg.line);
  }
  return line.length > 1 ? { line, speed: length(line) / Math.max(1, seconds) } : null;
}

module.exports = { strayLine, meters, bearing, turn, ahead, length, pointAt, startHeadings, endHeading, TRY_METERS, HEADING_SLACK, MAX_RATIO };
