/*
 * winterPages.js — 冬季閉鎖の道ごとのページ（/winter/<slug>）。中身を入れた HTML をサーバで作って返す。
 *
 * 利用者の判断（2026-12-27）「冬季閉鎖のページを進める」。App Store の外からの入口を増やすため、
 * 「志賀草津道路 冬季閉鎖 いつまで」のような検索で直接開けるページを道ごとに持つ。
 * 一覧（public/winter-closures.html）はブラウザが後から中身を入れるので、道の名前で見つけてもらいにくい。
 *
 * ⚠️ **発表済みの日付と例年の日付を同じ顔で出さない。** 登録は毎年同じ月日で持っていて、今冬の発表が無い道は前の冬の日付。
 *    閉鎖日と開通日は**別々に**確かめる（磐梯山ゴールドラインは閉鎖日だけ発表済み）。確かめられない側は「例年◯月◯日ごろ」
 * ⚠️ **日付は日本時間で数える。** 関数は世界時で動くので、そのまま数えると朝9時まで前の日になる（japanToday）
 * ⚠️ 近くの道を「いま通れる」と言わない。登録していない閉鎖・雪・凍結は分からない
 */
"use strict";
const fs = require("fs");
const path = require("path");
const W = require("./shared/winter-closures-lib.js");
const R = require("./shared/roads-lib.js");

const ORIGIN = "https://touringspotshare.com";
const LIST_PATH = "/winter-closures.html";
const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
/** 開通の予定日を過ぎてから、この日数は「開通したか」を先に出す */
const JUST_OPENED_DAYS = 60;
/** 近くの道: 閉鎖の場所からの範囲と本数 */
const NEARBY_KM = 40;
const NEARBY_MAX = 6;
/** 閉鎖の線からこの距離に入った点は同じ道とみなす */
const SAME_ROAD_METERS = 120;

/** 都道府県の囲み（public/conquest/prefecture-data.js の写し。ブラウザ用でそのまま require できない） */
const PREFECTURES = new Function(
  fs.readFileSync(path.join(__dirname, "shared", "prefecture-data.js"), "utf8") + "\n;return PREFECTURES;")();

const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ---- 日付 ----

/** いまの日本の日付（時刻は 0:00）。⚠️ サーバの時差に関係なく、年月日を日本時間で読む */
function japanToday(now = new Date()) {
  const p = {};
  for (const x of new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Tokyo", year: "numeric", month: "numeric", day: "numeric" })
    .formatToParts(now)) p[x.type] = Number(x.value);
  return new Date(p.year, p.month - 1, p.day);
}
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const daysBetween = (a, b) => Math.round((b - a) / 86400000);
const md = (d) => `${d.getMonth() + 1}/${d.getDate()}`;
const jpDay = (d) => `${d.getMonth() + 1}月${d.getDate()}日`;
const jpDate = (d) => `${d.getFullYear()}年${jpDay(d)}（${WEEKDAYS[d.getDay()]}）`;

/** メモからその日の時刻（"4/21 10時" → "10時"）。無ければ "" */
function hourOf(note, d) {
  const m = String(note || "").match(new RegExp(`(?:^|[^0-9/])${md(d)}\\s*(\\d{1,2}時(?:\\d{1,2}分)?)`));
  return m ? m[1] : "";
}

/**
 * 1件の登録を、今日から見た1回の冬にする。
 * status: closed（閉鎖中）・soon（30日以内に閉まる）・opened（開通の予定日を過ぎて60日以内）・open（通れる時期）
 * closeFixed / openFixed: この冬の発表で確かめた日付か（false は例年の日付）
 */
function seasonOf(r, today) {
  const p = W.normalizePeriod(r.activePeriod);
  const note = String(r.note || "");
  if (!p) return { status: W.entries([r], today)[0].status, schedule: W.scheduleOf(r), note, dated: false };
  const from = W.parseMonthDay(p.from), to = W.parseMonthDay(p.to);
  const nextOpen = addDays(W.nextDate(to, addDays(today, -1)), 1);       // 今日以降の開通日（今日が開通日なら今日）
  const closedNow = W.periodContains(p, (today.getMonth() + 1) * 100 + today.getDate());
  // 開通の予定日を過ぎたばかりなら、過ぎた冬を出す
  const lastYear = addDays(W.nextDate(to, addDays(today, -JUST_OPENED_DAYS - 1)), 1);
  const justOpened = !closedNow && lastYear <= today && daysBetween(lastYear, today) <= JUST_OPENED_DAYS;
  const open = closedNow ? nextOpen : justOpened ? lastYear : null;
  const close = open ? W.closeBefore(from, open) : W.nextDate(from, today);
  const reopen = open || addDays(W.nextDate(to, close), 1);
  // 発表で確かめた日付か（一覧と同じ決まり。前の年の日付なら「例年◯日ごろ」）
  const { season, closeFixed, openFixed, varies } = W.certaintyOf(note, close, reopen);
  const days = closedNow ? daysBetween(today, reopen) : daysBetween(today, close);
  return {
    status: closedNow ? "closed" : justOpened ? "opened" : days <= W.SOON_DAYS ? "soon" : "open",
    dated: true, schedule: W.scheduleOf(r), note, season, close, open: reopen, closeFixed, openFixed, varies, days,
    closeHour: closeFixed ? hourOf(note, close) : "", openHour: openFixed ? hourOf(note, reopen) : "",
  };
}

const STATUS_ORDER = { closed: 0, soon: 1, opened: 2, open: 3 };
/** 道の代表の冬（閉鎖中の区間があれば、いちばん遅く開く区間＝道の全部が通れる日） */
function mainSeason(road, today) {
  return road.restrictions.map((r) => seasonOf(r, today)).sort((a, b) =>
    STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || (a.dated && b.dated ? b.open - a.open : 0))[0];
}

// ---- 言葉 ----

const LABEL = { closed: "閉鎖中", soon: "まもなく閉鎖", opened: "開通のころ", open: "閉鎖の期間外" };
const openText = (s) => s.openFixed ? `${jpDate(s.open)}${s.openHour}`
  : s.varies ? `${s.open.getFullYear() - 1}年は ${jpDay(s.open)}（年でかなり違います）` : `例年 ${jpDay(s.open)}ごろ`;
const closeText = (s) => s.closeFixed ? `${jpDate(s.close)}${s.closeHour}` : `例年 ${jpDay(s.close)}ごろ`;

/** いちばん上に大きく出す答えと、その下の一言 */
function headline(s) {
  if (!s.dated) return { main: s.schedule ? `閉鎖は${s.schedule}` : "期間は確認中", sub: "細かい日付は登録されていません。" };
  const unsure = "この冬の開通日は、まだ決まった日付の発表を確かめられていません。前の年の日付なので、前後します。";
  if (s.status === "closed") {
    if (s.varies) return { main: `${s.open.getFullYear() - 1}年の開通は ${jpDay(s.open)}`, sub: "開通日は年でかなり違います。この冬の開通日は、まだ発表を確かめられていません。" };
    return s.openFixed
      ? { main: `開通の予定は ${openText(s)}`, sub: s.days === 1 ? "明日です。" : `あと${s.days}日です。雪の具合で変わることがあります。` }
      : { main: `開通は${openText(s)}`, sub: unsure };
  }
  if (s.status === "opened") {
    return { main: s.openFixed ? `開通の予定日は ${openText(s)}` : s.varies ? `${s.open.getFullYear() - 1}年の開通は ${jpDay(s.open)}` : `開通は${openText(s)}`,
             sub: s.varies ? `開通日は年でかなり違います。${s.open.getFullYear()}年に開通した日は確かめられていません。実際に通れるかは、道路管理者の発表で確かめてください。`
               : "その日を過ぎました。実際に通れるかは、道路管理者の発表で確かめてください。" };
  }
  const closing = s.closeFixed ? `${closeText(s)}から閉鎖の予定` : `${closeText(s)}から閉鎖`;
  return { main: closing, sub: s.closeFixed ? (s.days === 0 ? "今日です。" : `あと${s.days}日です。`)
    : "次の冬の閉鎖日は、まだ決まった日付の発表を確かめられていません。前の年の日付なので、前後します。" };
}

/** 検索の結果に出る題名。いちばん知りたいこと（いつ開くか・いつ閉まるか）を入れる */
function titleOf(road, s) {
  const base = `${road.name}の冬季閉鎖`;
  if (!s.dated) return base + (s.schedule ? `（${s.schedule}）` : "");
  if (s.status === "closed") {
    return `${base}はいつまで？ ` + (s.openFixed ? `${jpDay(s.open)}に開通予定（${s.season}）`
      : s.varies ? `${s.open.getFullYear() - 1}年は${jpDay(s.open)}に開通` : `開通は例年${jpDay(s.open)}ごろ`);
  }
  if (s.status === "opened") {
    return `${base}と開通日 ` + (s.openFixed ? `${s.open.getFullYear()}年は${jpDay(s.open)}の予定`
      : s.varies ? `${s.open.getFullYear() - 1}年は${jpDay(s.open)}` : `例年${jpDay(s.open)}ごろ`);
  }
  return `${base}はいつから？ ` + (s.closeFixed ? `${jpDay(s.close)}から（${s.season}）` : `例年${jpDay(s.close)}ごろから`);
}
function descriptionOf(road, s) {
  return `${road.name}（${road.prefectures.join("・")}）の冬季閉鎖。${headline(s).main}。閉まる区間と発表の出どころ、近くの走りたい道をまとめました。`;
}

/** 見出しが「2027／年4月21日」「開通の予定／は」のように、ことばの途中で折れないようにする */
function wholeDates(html) {
  return html.replace(/^[^ ]+(?= )|(\d{4}年)?\d{1,2}月\d{1,2}日(（.）)?(\d{1,2}時)?/g, (d) => `<span class="wr-date">${d}</span>`);
}

/** メモの中の住所を押せるようにする。⚠️ 先に HTML の印を消してから当てる */
function linkify(note) {
  return esc(note).replace(/https?:\/\/[^\s（）()「」、。・<>]+/g,
    (u) => `<a href="${u}" target="_blank" rel="noopener">発表のページ</a>`);
}

// ---- 近くの道 ----

const toXY = (p, lat0) => ({ x: p.lng * 111320 * Math.cos(lat0 * Math.PI / 180), y: p.lat * 110540 });
function segmentDistance(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}
/** 道の線のうち、閉鎖の線に重なっている点の割合 */
function overlapShare(lines, closureLines) {
  let n = 0, hit = 0;
  const lat0 = (closureLines[0] && closureLines[0][0] || { lat: 36 }).lat;
  const cl = closureLines.map((l) => l.map((p) => toXY(p, lat0)));
  const xs = cl.flat().map((p) => p.x), ys = cl.flat().map((p) => p.y);
  const box = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  for (const line of lines) for (const p of line) {
    n++;
    const q = toXY(p, lat0);
    // 閉鎖の線の囲みから外れた点は比べない（ほとんどの道はここで終わる）
    if (q.x < box[0] - SAME_ROAD_METERS || q.x > box[1] + SAME_ROAD_METERS ||
        q.y < box[2] - SAME_ROAD_METERS || q.y > box[3] + SAME_ROAD_METERS) continue;
    if (cl.some((c) => c.some((a, i) => i > 0 && segmentDistance(q, c[i - 1], a) <= SAME_ROAD_METERS))) hit++;
  }
  return n ? hit / n : 0;
}
const linesOf = (road) => road.restrictions.map((r) => R.decodePolyline(r.polyline || "")).filter((l) => l.length > 1);
/** 場所を開く点（いちばん長い線のまん中） */
function midpoint(road) {
  const longest = linesOf(road).sort((a, b) => b.length - a.length)[0];
  return longest ? longest[Math.floor(longest.length / 2)] : null;
}

/**
 * この道のおすすめ道路としての内容（own）と、近くのおすすめ道路（nearby）。
 * 近くの道に冬季閉鎖の登録があれば closure（その道のページ）を付ける
 */
function roadsAround(road, allRoads, segments) {
  const center = midpoint(road);
  if (!center) return { own: null, nearby: [] };
  const found = R.grouped(R.withinRadius(segments || [], center, NEARBY_KM));
  const ownLines = linesOf(road);
  const others = allRoads.filter((x) => x.slug !== road.slug).map((x) => ({ road: x, lines: linesOf(x), mid: midpoint(x) }))
    .filter((x) => x.mid && R.distance(center, x.mid) < 80000);
  let own = null;
  const nearby = [];
  for (const r of found) {
    const lines = r.polylines.map((p) => R.decodePolyline(p));
    if (overlapShare(lines, ownLines) >= 0.3) { if (!own) own = r; continue; }
    if (nearby.length >= NEARBY_MAX) continue;
    const closed = others.find((x) => overlapShare(lines, x.lines) >= 0.2);
    nearby.push({ road: r, km: R.distance(center, r.representative) / 1000, closure: closed ? closed.road : null });
  }
  return { own, nearby };
}

function traits(r) {
  const out = [`全長${r.lengthKm.toFixed(0)}km`, `曲がり具合 ${R.windingStars(r.curvinessDegPerKm)}/5`];
  const lane = R.laneLabel(r.lanes, r.lengthKm);
  if (lane) out.push(lane.text);
  if (r.toll) out.push(r.toll === "full" ? "有料道路" : "一部が有料");
  for (const t of r.tags) if (["scenic", "winding", "flowing"].includes(R.tagKey(t))) out.push(R.tagLabel(t));
  return out;
}

// ---- 組み立て ----

const CSS = `
  .wr-crumbs { font-size: 13px; color: var(--ts-text-2); margin: 0 0 12px; }
  .wr-answer { border-top: 4px solid var(--ts-line); }
  .wr-answer--closed { border-top-color: #D93838; }
  .wr-answer--soon { border-top-color: #FF9500; }
  .wr-pill { display: inline-block; font-size: 13px; font-weight: 700; padding: 4px 12px; border-radius: 999px;
             background: rgba(91, 102, 112, .12); color: var(--ts-text-2); }
  .wr-answer--closed .wr-pill { background: rgba(217, 56, 56, .12); color: #B42828; }
  .wr-answer--soon .wr-pill { background: rgba(255, 149, 0, .15); color: #A55400; }
  .wr-main { font-size: 22px; font-weight: 700; line-height: 1.4; margin: 10px 0 4px; text-wrap: balance; font-variant-numeric: tabular-nums; }
  .wr-date { display: inline-block; }
  .wr-sub { margin: 0; color: var(--ts-text-2); font-size: 14px; }
  .wr-dl { display: grid; grid-template-columns: max-content 1fr; gap: 8px 16px; margin: 0; font-size: 15px; }
  .wr-dl dt { color: var(--ts-text-2); }
  .wr-dl dd { margin: 0; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
  .wr-note { margin: 0; font-size: 15px; line-height: 1.7; overflow-wrap: anywhere; }
  .wr-note + .wr-note, .wr-small { margin-top: 10px; }
  .wr-small { font-size: 13px; color: var(--ts-text-2); line-height: 1.6; margin-bottom: 0; }
  .wr-list { list-style: none; margin: 0; padding: 0; }
  .wr-list li { padding: 10px 0; border-top: 1px solid var(--ts-line); }
  .wr-list li:first-child { border-top: 0; padding-top: 0; }
  .wr-list li:last-child { padding-bottom: 0; }
  .wr-name { font-weight: 700; }
  .wr-meta { font-size: 13px; color: var(--ts-text-2); }
  @media (prefers-color-scheme: dark) {
    .wr-answer--closed .wr-pill { background: rgba(255, 69, 58, .18); color: #FF8A80; }
    .wr-answer--soon .wr-pill { background: rgba(255, 159, 10, .18); color: #FFB340; }
  }`;

/** 古い住所で開いたら新しい住所へ（全ページと同じ1行） */
const OLD_HOST = `<script>if(/^biketeilen\\.(web\\.app|firebaseapp\\.com)$/.test(location.hostname))location.replace("${ORIGIN}"+location.pathname+location.search+location.hash);</script>`;

function pageHtml({ title, description, url, body, jsonLd, noindex }) {
  const t = esc(title), d = esc(description || "");
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8" />
${OLD_HOST}
<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png">
<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
<link rel="icon" href="/favicon.ico">
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${t} | ツーリングスポットシェア</title>
${noindex ? '<meta name="robots" content="noindex" />' : `<meta name="description" content="${d}" />
<link rel="canonical" href="${esc(url)}" />
<meta property="og:title" content="${t}" />
<meta property="og:description" content="${d}" />
<meta property="og:image" content="${ORIGIN}/images/ogp.png" />
<meta property="og:url" content="${esc(url)}" />
<meta property="og:type" content="article" />
<meta property="og:site_name" content="ツーリングスポットシェア" />
<meta property="og:locale" content="ja_JP" />
<meta name="twitter:card" content="summary_large_image" />`}
<meta name="apple-itunes-app" content="app-id=1466607921" />
<link rel="stylesheet" href="/site.css?v=6">
<script defer src="/__/firebase/12.4.0/firebase-app-compat.js"></script>
<script defer src="/__/firebase/12.4.0/firebase-auth-compat.js"></script>
<script defer src="/__/firebase/12.4.0/firebase-analytics-compat.js"></script>
<script defer src="/__/firebase/init.js"></script>
<script defer src="/analytics.js?v=3"></script>
<script defer src="/app-link.js?v=2"></script>
<script defer src="/menu.js?v=9"></script>
${jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, "\\u003c")}</script>` : ""}
<style>${CSS}
</style>
</head>
<body class="ts-page">
${body}
  <footer class="ts-footer">
    <nav aria-label="サイトの案内">
      <a href="/about.html">アプリ紹介</a>
      <a href="${LIST_PATH}">冬季閉鎖の一覧</a>
      <a href="/roads.html">おすすめ道路</a>
      <a href="/support.html">サポート</a>
      <a href="/privacypolicy/privacypolicy.html">プライバシーポリシー</a>
      <a href="/termsofservice/termsofservice.html">利用規約</a>
    </nav>
    <div>© ツーリングスポットシェア（biketeilen）</div>
  </footer>
</body>
</html>`;
}
const header = (h1, sub) => `  <header class="ts-header">
    <div>
      <h1 class="ts-header__title">${esc(h1)}</h1>
      <p class="ts-header__sub">${esc(sub)}</p>
    </div>
  </header>`;

/** 期間の行。区間で日が違う道は区間（県）ごとに出す */
function periodRows(road, today) {
  const seen = new Set(), rows = [];
  for (const r of road.restrictions) {
    const s = seasonOf(r, today);
    if (seen.has(s.schedule)) continue;
    seen.add(s.schedule);
    rows.push({ s, prefecture: r.prefecture || "" });
  }
  return rows.map(({ s, prefecture }) => {
    const where = rows.length > 1 && prefecture ? `（${esc(prefecture)}）` : "";
    if (!s.dated) return `<dt>期間${where}</dt><dd>${esc(s.schedule || "確認中")}</dd>`;
    return `<dt>閉まる日${where}</dt><dd>${esc(closeText(s))}</dd><dt>開く日${where}</dt><dd>${esc(openText(s))}</dd>`;
  }).join("");
}

/** 道のページ。segments はおすすめ道路の配信データ（読めなければ空でよい。その欄を出さない） */
function roadPage(road, allRoads, segments, now) {
  const today = japanToday(now);
  const s = mainSeason(road, today), h = headline(s);
  const url = `${ORIGIN}/winter/${encodeURIComponent(road.slug)}`;
  const prefs = road.prefectures.join("・");
  const mid = midpoint(road);
  const { own, nearby } = roadsAround(road, allRoads, segments);
  const notes = [...new Set(road.restrictions.map((r) => r.note).filter(Boolean))];
  const checked = road.restrictions.map((r) => String(r.checkedAt || "").slice(0, 10)).sort().pop();
  const same = allRoads.filter((x) => x.slug !== road.slug && x.prefectures.some((p) => road.prefectures.includes(p)));
  const card = (title, inner) => `    <h2 class="ts-h2">${title}</h2>\n    <section class="ts-card">${inner}</section>`;

  const body = `${header(`${road.name}の冬季閉鎖`, prefs + (s.season ? `・${s.season}の冬` : ""))}
  <main class="ts-main">
    <p class="wr-crumbs"><a href="${LIST_PATH}" data-track="winter_road">冬季閉鎖の一覧</a> › ${esc(prefs)}</p>
    <section class="ts-card wr-answer wr-answer--${s.status}">
      <span class="wr-pill">${LABEL[s.status]}</span>
      <p class="wr-main">${wholeDates(esc(h.main))}</p>
      <p class="wr-sub">${esc(h.sub)}</p>
    </section>
${card("閉まる日・開く日", `<dl class="wr-dl">${periodRows(road, today)}${checked ? `<dt>情報の時点</dt><dd>${esc(checked)}</dd>` : ""}</dl>` +
    (mid ? `<p class="wr-small"><a href="https://www.google.com/maps/search/?api=1&amp;query=${mid.lat},${mid.lng}" target="_blank" rel="noopener">Google マップで場所を見る</a></p>` : ""))}
${notes.length ? card("閉まる区間と出どころ", notes.map((n) => `<p class="wr-note">${linkify(n)}</p>`).join("") +
    '<p class="wr-small">開通日・閉鎖日は雪の具合で変わり、前後に夜間通行止めになる道もあります。出かける前に道路管理者の発表で確かめてください。</p>') : ""}
    <h2 class="ts-h2">開通したら、アプリで走る</h2>
    <section class="ts-card" data-placement="winter-road-cta" data-app-cta="行き先を入れると、おすすめ道路を通るルートを作ってナビします。閉鎖中・まもなく閉鎖の道は、ルートを作るときに注意で知らせます。"></section>
${own ? card("この道について", `<p class="wr-note">${esc(`おすすめ道路「${own.name}」に入っています。${traits(own).join("・")}`)}</p>`) : ""}
${nearby.length ? card("開通したら一緒に走りたい、近くの道", `<ul class="wr-list">${nearby.map((n) =>
    `<li><span class="wr-name">${esc(n.road.name)}</span>${n.closure ? ` <a href="/winter/${encodeURIComponent(n.closure.slug)}" data-track="winter_road">❄️ 冬季閉鎖あり</a>` : ""}` +
    `<div class="wr-meta">${esc([`ここから約${Math.max(1, Math.round(n.km))}km`].concat(traits(n.road)).join("・"))}</div></li>`).join("")}</ul>` +
    '<p class="wr-small">冬のあいだ通れるかは確かめていません（雪・凍結や、登録していない閉鎖があります）。ほかの道は <a href="/roads.html">おすすめ道路</a> で探せます。</p>') : ""}
${same.length ? card(`${esc(prefs)}のほかの冬季閉鎖`, `<ul class="wr-list">${same.map((x) => {
    const m = mainSeason(x, today);
    return `<li><a class="wr-name" href="/winter/${encodeURIComponent(x.slug)}" data-track="winter_road">${esc(x.name)}</a><div class="wr-meta">${esc(LABEL[m.status])}・${esc(headline(m).main)}</div></li>`;
  }).join("")}</ul>`) : ""}
  </main>`;
  return pageHtml({
    title: titleOf(road, s), description: descriptionOf(road, s), url, body,
    jsonLd: { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: [
      { "@type": "ListItem", position: 1, name: "ツーリングスポットシェア", item: ORIGIN + "/" },
      { "@type": "ListItem", position: 2, name: "冬季閉鎖", item: ORIGIN + LIST_PATH },
      { "@type": "ListItem", position: 3, name: road.name, item: url }] },
  });
}

function messagePage(title, text) {
  return pageHtml({ title, noindex: true, body: `${header(title, "冬季閉鎖")}
  <main class="ts-main"><section class="ts-card"><p class="wr-note">${esc(text)}</p>
    <p class="wr-note"><a href="${LIST_PATH}">冬季閉鎖の一覧を見る</a></p></section></main>` });
}

/** /winter/<slug> の答え { status, html } か { status, location } */
function respond(slug, restrictions, segments, now) {
  if (!slug) return { status: 302, location: LIST_PATH };
  const all = W.roads(restrictions);
  const road = all.find((x) => x.slugs.includes(slug));
  if (!road) return { status: 404, html: messagePage("ページが見つかりません", "この道の冬季閉鎖は登録されていないか、名前が変わりました。") };
  // 同じ道のほかの id（県境の反対側・別の区間）は1つの住所へ寄せる
  if (road.slug !== slug) return { status: 301, location: `/winter/${encodeURIComponent(road.slug)}` };
  return { status: 200, html: roadPage(road, all, segments, now) };
}

/** おすすめ道路を読む県（近くの道の欄に使う） */
function prefecturesFor(slug, restrictions) {
  const road = W.roads(restrictions).find((x) => x.slug === slug);
  const mid = road && midpoint(road);
  return mid ? R.prefecturesWithin(mid, NEARBY_KM, PREFECTURES) : [];
}

/** サイトの一覧（sitemap.xml）に載せる道のページ */
function sitemapEntries(restrictions) {
  return W.roads(restrictions).map((x) => ({
    loc: `${ORIGIN}/winter/${encodeURIComponent(x.slug)}`,
    lastmod: x.restrictions.map((r) => String(r.checkedAt || "").slice(0, 10)).filter((d) => /^\d{4}-\d\d-\d\d$/.test(d)).sort().pop() || null,
  }));
}

module.exports = { japanToday, seasonOf, mainSeason, headline, titleOf, descriptionOf, linkify, overlapShare, roadsAround,
                   roadPage, messagePage, respond, prefecturesFor, sitemapEntries, PREFECTURES };
