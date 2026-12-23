"use strict";
/**
 * road-env.js — 調整ツールの「道の環境」の見せ方（4本の棒・道に沿ったグラフ）。数字は `lib/roadEnv.js` が作る。
 *
 * ⚠️ **位置まで合った数字・路線の平均・データなし を見分けられるように出すこと。** 混ぜると、
 *    「この道は広い」と「この路線のどこかは広い」が同じに見える。
 * ⚠️ 合計点は出さない（広い道が好きな人と細い道が好きな人で、良し悪しが逆になる。設計書 3章）。
 * 画面（地図・状態）には触らない。文字列を返すだけなので、テストは node で動く（`test/roadEnvUi.test.js`）。
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.RoadEnvUI = factory();
})(typeof self !== "undefined" ? self : this, function () {
  const ITEMS = [["width", "広さ"], ["empty", "空き具合（平日）"], ["flow", "流れ"], ["curve", "曲がり"]];
  const COLOR = "#0b8ba5", PALE = "#a9dbe5", LINE = "#e2e5e9";

  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const has = (v) => v != null && Number.isFinite(v);
  const people = (v) => Math.round(v).toLocaleString("ja-JP");
  const meters = (v) => `${Number(v.toFixed(1))}m`;

  const topText = (lv) => lv.best ? "最上位" : `上から${lv.topPercent}%`;
  /** 信号の数。⚠️ 0.03 を「0.0」と書くと、無いのか少ないのか分からない */
  const signalText = (v) => v === 0 ? "信号なし" : v < 0.05 ? "信号ほぼなし" : `信号 ${v.toFixed(1)}/km`;

  /** 項目ごとの元の数字 */
  function valueText(id, s) {
    if (id === "width") {
      if (!has(s.width)) return "データなし";
      return `車道 ${meters(s.width)}` + (has(s.minWidth) && s.width - s.minWidth >= 0.3 ? `（いちばん狭い所 ${meters(s.minWidth)}）` : "");
    }
    if (id === "empty") {
      if (!has(s.vol24)) return "データなし";
      return `1日 ${people(s.vol24)}台` + (has(s.konz) ? `・混雑度 ${s.konz.toFixed(2)}` : "");
    }
    if (id === "flow") {
      if (!has(s.signals)) return "データなし";
      return signalText(s.signals) + (has(s.day) ? `・昼間 ${Math.round(s.day)}km/h` : "");
    }
    return has(s.curviness) ? `${Math.round(s.curviness)}度/km` : "データなし";
  }

  /** 数字の半分より多くが路線の平均か。⚠️ 曲がり以外の棒を薄くして、確かな数字と見分ける */
  const mostlyRoute = (s) => s.basis === "route";
  /** この道の数字だと言えるか（`lib/roadEnv.js` の basis。位置まで合った数字が主） */
  const measured = (m) => !!m && m.summary.basis === "section";

  function bars(m) {
    const pale = mostlyRoute(m.summary);
    return ITEMS.map(([id, label]) => {
      const lv = m.levels && m.levels[id];
      const color = pale && id !== "curve" ? PALE : COLOR;
      const cells = [1, 2, 3, 4, 5].map((i) =>
        `<i style="background:${lv && i <= lv.level ? color : "#e9edf0"}"></i>`).join("");
      return `<div class="envRow"><b>${label}</b><span>${esc(valueText(id, m.summary))}</span></div>`
        + `<div class="envBar" title="${lv ? `おすすめ道路の全国の並びで、${topText(lv)}` : "数字がないので段は付けません"}">${cells}`
        + `<em>${lv ? topText(lv) : "—"}</em></div>`;
    }).join("") + (pale ? `<div class="envPale">薄い棒は、ほとんどが路線の平均です（この道の幅や台数とは限りません）</div>` : "");
  }

  /** 棒にしない数字（車線・大型車・速さ・制限速度） */
  function facts(s) {
    const out = [];
    if (has(s.heavy)) out.push(`大型車 ${Math.round(s.heavy)}%`);
    if (has(s.peak)) out.push(`朝夕 ${Math.round(s.peak)}km/h`);
    if (has(s.limit)) out.push(`制限 ${Math.round(s.limit)}km/h`);
    if (s.narrowKm >= 0.1) out.push(`車道5.5m未満 ${s.narrowKm.toFixed(1)}km`);
    return out.join("・");
  }

  /** どこまで数字があるか。⚠️ 足りないときは必ず書く */
  function coverage(s) {
    const none = Math.max(0, s.totalKm - s.sectionKm - s.routeKm);
    const parts = [];
    if (s.sectionKm >= 0.05) parts.push(`位置まで合った数字 ${s.sectionKm.toFixed(1)}km`);
    if (s.routeKm >= 0.05) parts.push(`路線の平均 ${s.routeKm.toFixed(1)}km`);
    if (none >= 0.05) parts.push(`データなし ${none.toFixed(1)}km`);
    return parts.join("・");
  }

  const flagChips = (flags) => (flags || []).map((f) => `<span class="envFlag" title="${esc(f.why)}">${esc(f.label)}</span>`).join("");
  /** 一覧の行に出す1文字の印 */
  const flagMarks = (flags) => (flags || []).map((f) => `<span class="envMark" title="${esc(`${f.label}: ${f.why}`)}">${esc(f.mark)}</span>`).join("");

  /** 目盛りの刻み（km）。5つ前後になる切りのよい数 */
  function tickStep(km) {
    for (const s of [0.5, 1, 2, 5, 10, 20, 50]) if (km / s <= 6) return s;
    return 100;
  }

  const KIND_LABEL = { section: "", route: "（路線の平均）", none: "" };

  /** 道に沿った位置（m）の数字を1行にする */
  function readout(d, at) {
    const bin = d.curve.find((b) => at >= b.from && at < b.to) || d.curve[d.curve.length - 1];
    const run = d.runs.find((r) => at >= r.from && at < r.to) || d.runs[d.runs.length - 1];
    const parts = [`${(at / 1000).toFixed(1)}km`];
    if (bin) parts.push(`曲がり ${bin.value}度/km`);
    if (!run || !run.values) parts.push("幅・混み具合はデータなし");
    else {
      const v = run.values;
      parts.push((has(v.width) ? `幅 ${meters(v.width)}` : "幅 —") + KIND_LABEL[run.kind]);
      if (has(v.vol24)) parts.push(`1日 ${people(v.vol24)}台`);
      if (has(v.konz)) parts.push(`混雑度 ${v.konz.toFixed(2)}`);
      if (has(v.signals)) parts.push(signalText(v.signals));
    }
    return parts.join("・");
  }

  /**
   * 道に沿ったグラフ（曲がり・車道の幅・1日の台数を縦に並べる。横は始点からの距離）。
   * ⚠️ 2つの物差しを1つの枠に重ねない（枠を分ける）
   * @param opt { width, panel（1枠の高さ）, photos: [{ at }] }
   */
  function chart(d, opt = {}) {
    const W = Math.max(200, Math.round(opt.width || 294)), H = opt.panel || 44;
    const left = 30, right = 6, plot = W - left - right, total = Math.max(1, d.totalMeters);
    const x = (m) => left + (m / total) * plot;
    const n1 = (v) => Number(v.toFixed(1));
    const panels = [
      { label: "曲がり（度/km）", max: Math.max(500, ...d.curve.map((b) => b.value)) },
      { label: "車道の幅（m）", key: "width", max: Math.ceil(Math.max(8, ...d.runs.map((r) => (r.values && r.values.width) || 0))) },
      { label: "1日の台数（平日・千台）", key: "vol24", unit: 1000,
        max: 1000 * Math.ceil(Math.max(2000, ...d.runs.map((r) => (r.values && r.values.vol24) || 0)) / 1000) },
    ];
    let y = 0;
    const parts = [];
    for (const p of panels) {
      const top = y + 15, base = top + H, py = (v) => base - (Math.min(v, p.max) / p.max) * H;
      parts.push(`<text x="0" y="${y + 10}" class="envLabel">${p.label}</text>`);
      if (!p.key) {
        for (const b of d.curve) {
          const w = Math.max(1, x(b.to) - x(b.from) - (plot / d.curve.length > 5 ? 1.5 : 0.5));
          parts.push(`<rect x="${n1(x(b.from))}" y="${n1(py(b.value))}" width="${n1(w)}" height="${n1(base - py(b.value))}" fill="${COLOR}"/>`);
        }
      } else {
        for (const r of d.runs) {
          const w = Math.max(0.5, x(r.to) - x(r.from)), v = r.values && r.values[p.key];
          if (!has(v)) {
            parts.push(`<rect x="${n1(x(r.from))}" y="${top}" width="${n1(w)}" height="${H}" fill="url(#envNone)"><title>データなし</title></rect>`);
            continue;
          }
          const pale = r.kind === "route";
          parts.push(`<rect x="${n1(x(r.from))}" y="${n1(py(v))}" width="${n1(w)}" height="${n1(base - py(v))}" fill="${pale ? PALE : COLOR}"/>`);
        }
      }
      parts.push(`<line x1="${left}" x2="${W - right}" y1="${base}" y2="${base}" stroke="#c2c7cd"/>`);
      parts.push(`<text x="${left - 4}" y="${top + 8}" text-anchor="end" class="envTick">${Math.round(p.max / (p.unit || 1))}</text>`);
      parts.push(`<text x="${left - 4}" y="${base}" text-anchor="end" class="envTick">0</text>`);
      y = base + 6;
    }
    const step = tickStep(total / 1000);
    for (let k = 0; k * step * 1000 <= total; k++) {
      const at = k * step * 1000;
      // ⚠️ 右の端に近い目盛りの字がはみ出さないように、右寄せにする
      const end = x(at) > W - 24;
      parts.push(`<text x="${n1(end ? W - right : x(at))}" y="${y + 6}" text-anchor="${k === 0 ? "start" : end ? "end" : "middle"}" class="envTick">${k * step}${k === 0 ? "km" : ""}</text>`);
    }
    y += 12;
    const photos = opt.photos || [];
    if (photos.length) {
      parts.push(...photos.map((p, i) => `<circle cx="${n1(x(p.at))}" cy="${y + 5}" r="4" fill="#e8590c" stroke="#fff" stroke-width="1.5" data-env-photo="${i}"><title>${esc(p.name || "投稿")}</title></circle>`));
      y += 12;
    }
    return `<svg class="envChart" width="${W}" height="${y}" viewBox="0 0 ${W} ${y}" data-left="${left}" data-plot="${plot}" data-total="${total}" role="img" aria-label="道に沿った曲がり具合・車道の幅・1日の台数">`
      + `<defs><pattern id="envNone" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="#f6f7f9"/><line x1="0" y1="0" x2="0" y2="6" stroke="${LINE}" stroke-width="2"/></pattern></defs>`
      + parts.join("") + `<line class="envCursor" x1="0" x2="0" y1="12" y2="${y - 12}" stroke="#e8590c" stroke-width="1.5" style="display:none"/></svg>`;
  }

  /** グラフの上のマウスの位置（svg の中の x）→ 始点からの m */
  function metersAt(px, left, plot, total) {
    return Math.max(0, Math.min(total, ((px - left) / plot) * total));
  }

  /** 線の上の、始点から `at` m の点と進む向き。`points` は [{lat, lng}] */
  function pointAt(points, at) {
    const R = 6371000 * Math.PI / 180;
    let along = 0;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      const dx = (b.lng - a.lng) * R * Math.cos((a.lat + b.lat) / 2 * Math.PI / 180), dy = (b.lat - a.lat) * R;
      const len = Math.hypot(dx, dy);
      if (len > 0 && (along + len >= at || i === points.length - 1)) {
        const t = Math.max(0, Math.min(1, (at - along) / len));
        return { at: { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t },
                 heading: (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360 };
      }
      along += len;
    }
    return null;
  }

  return { bars, measured, facts, coverage, signalText, flagChips, flagMarks, chart, readout, metersAt, pointAt, tickStep, valueText };
});
