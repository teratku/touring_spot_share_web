/*
 * guide.js — 操作ガイド（/guide/）の共通の動き。
 *
 *   ・YouTube の動画を、ページの [data-videos="<ページ>"] に並べる（公開の日時を過ぎたものだけ）
 *     ⚠️ 押すまで YouTube を読み込まない（サムネだけ i.ytimg.com から。押したら youtube-nocookie.com）
 *   ・次の版の機能の札（.gd-tag--next）と、次の版だけのページ（[data-next-only]）の出し分け
 *   ・アプリの中（?from=app）では App Store の案内を消し、ガイドの中のリンクにも from=app を付けて回る
 *
 * ⚠️ 1年キャッシュ（firebase.json）。変えたら /guide/ の全ページの guide.js?v= を上げる
 * ⚠️ 動画を足したら VIDEOS に1行。ページの名前（guides）は /guide/<名前>.html と同じ
 *    動画の id と公開の日時は tools/promo/youtube/upload.py status（アプリの repo）で分かる
 */
(function () {
  "use strict";

  /** 次の版（2.4.0 の次）をストアに出したら true にする。札が消え、一覧に次の版のページが出る（2.5.0.1 を 2026-11-30 に公開したので true） */
  var NEXT_RELEASED = true;

  /**
   * 動画。at は公開の日時（日本時間）。過ぎるまで出さない（予約中は YouTube で非公開のため、埋め込んでも再生できない）
   * short: true は縦の Shorts
   */
  var VIDEOS = [
    { id: "Jw6RqSpHRRw", at: "2026-11-21T20:00", title: "はじめての使い方｜ルート作りから音声ナビ・寄り道まで", guides: ["index", "route", "nav"] },
    { id: "1ZXojsI96os", at: "2026-11-28T20:00", title: "機能紹介｜峠を通るルート・音声ナビ・道の駅・125cc・Web まで", guides: ["index"] },
    { id: "onh80wYP6bU", at: "2026-12-05T20:00", title: "Web でできること｜パソコンでルートを作ってアプリでナビ", guides: ["web-route"] },
    { id: "82G-BNeEQnw", at: "2026-12-12T20:00", title: "125cc で海まで｜高速を通らないルートと音声ナビ", guides: ["small-bike"] },
    { id: "OlV8na8oTSw", at: "2026-12-19T20:00", title: "道の駅に寄りながら草津温泉へ｜休憩の道の駅を自動で入れるルート", guides: ["michinoeki", "route"] },
    { id: "d-8IgtEqcBo", at: "2026-12-26T20:00", title: "あえて遠回り｜距離ガバモードで楽しい道を5本つなぐ", guides: ["fun-mode"] },
    { id: "0zkwQHJU6BY", at: "2026-12-09T20:00", title: "実際の走りで見る ナビの声と画面｜右折・左折の案内", guides: ["nav"] },
    { id: "MCP9ghTuXLs", at: "2027-01-09T20:00", title: "バイク乗りの日曜日｜前の晩のルート作りから帰宅まで", guides: ["index", "record"] },

    { id: "rhnj9Aacvqw", at: "2026-11-14T20:00", short: true, title: "大通りばかりのナビに飽きたら", guides: ["route"] },
    { id: "enDnw3LOSGQ", at: "2026-11-15T20:00", short: true, title: "投稿したスポットが「旅」にまとまる", guides: ["spot-post"] },
    { id: "NPtKT_2jnPs", at: "2026-11-17T20:00", short: true, title: "125cc・原付で高速を通らないルート", guides: ["small-bike"] },
    { id: "xTdHzMFlRvk", at: "2026-11-20T20:00", short: true, title: "新宿→三峯神社を364kmにする「距離ガバモード」", guides: ["fun-mode"] },
    { id: "sKog3D-nYeo", at: "2026-11-22T20:00", short: true, title: "道の駅、いくつ行った？全国1,204駅を地図で", guides: ["michinoeki"] },
    { id: "rNQKYI9YhmY", at: "2026-11-23T20:00", short: true, title: "パソコンで作ったルートをスマホでナビ", guides: ["web-route"] },
    { id: "tv7TBYzVatc", at: "2026-11-28T20:00", short: true, title: "バイクのツーリングアプリでできること", guides: ["index"] },
    { id: "j5NqzAH4Rps", at: "2026-11-29T20:00", short: true, title: "見つけた絶景を写真1枚で投稿", guides: ["spot-post"] },
    { id: "xNBGskBncrA", at: "2026-12-04T20:00", short: true, title: "土曜の朝、行き先だけ決めたら", guides: ["route"] },
    { id: "pgif8nxyol8", at: "2026-12-06T20:00", short: true, title: "近くの峠を走り尽くしたら", guides: ["roads"] },
    { id: "wrD_t-Ntbm8", at: "2026-12-08T21:00", short: true, title: "125cc で初めての遠出に", guides: ["small-bike"] },
    { id: "l7kGYg6d_jg", at: "2026-12-11T20:00", short: true, title: "何時に出れば間に合う？を逆算", guides: ["route"] },
    { id: "M88v3lax4-E", at: "2026-12-13T20:00", short: true, title: "2時間ごとに道の駅で休憩するルート", guides: ["michinoeki"] },
    { id: "NvrrT57NJ3E", at: "2026-12-15T21:00", short: true, title: "ツーリングの途中で寄り道を探す", guides: ["nav"] },
    { id: "Cnya6thaOIk", at: "2026-12-18T20:00", short: true, title: "遠回り大歓迎の日に、楽しい道を3本つなぐ", guides: ["fun-mode"] },
    { id: "oqU0c3SdPsA", at: "2026-12-20T20:00", short: true, title: "道の駅、いくつ行ったか分かる？", guides: ["michinoeki"] },
    { id: "vxOcXf2cI-I", at: "2026-12-22T21:00", short: true, title: "地図で見つけた場所をプランに", guides: ["plan"] },
    { id: "j5oG7se_eMQ", at: "2026-12-25T20:00", short: true, title: "去年の今ごろ、どこを走ってた？", guides: ["record"] },
    { id: "m1XfgNkB5hA", at: "2026-12-27T20:00", short: true, title: "ナビの声をずんだもんに", guides: ["nav-settings"] }
  ];

  // 検査用（node から読む）。ページの外では DOM を触らない
  if (typeof document === "undefined") {
    if (typeof module !== "undefined") module.exports = { VIDEOS: VIDEOS, NEXT_RELEASED: NEXT_RELEASED, videosFor: videosFor, publishedAt: publishedAt };
    return;
  }

  var root = document.documentElement;
  if (NEXT_RELEASED) root.classList.add("gd-next-released");

  // ---- アプリの中で開いたか（?from=app）。ページを移っても覚えておく ----
  var inApp = false;
  try {
    inApp = new URLSearchParams(location.search).get("from") === "app";
    if (inApp) sessionStorage.setItem("gd.fromApp", "1");
    else inApp = sessionStorage.getItem("gd.fromApp") === "1";
  } catch (e) { /* 読めなければウェブとして出す */ }
  if (inApp) root.classList.add("gd-in-app");

  function publishedAt(v) {
    // 日本時間で書いてあるので +09:00 を付けて読む
    var t = Date.parse(v.at + ":00+09:00");
    return isNaN(t) ? Infinity : t;
  }

  /** そのページの、もう公開された動画（横の動画を先に） */
  function videosFor(page, now) {
    return VIDEOS.filter(function (v) { return v.guides.indexOf(page) >= 0 && publishedAt(v) <= now; })
      .sort(function (a, b) { return (a.short ? 1 : 0) - (b.short ? 1 : 0) || publishedAt(b) - publishedAt(a); });
  }

  function track(name, params) {
    try { if (typeof window.gtag === "function") window.gtag("event", name, params); } catch (e) { /* 計測できなくても動かす */ }
  }

  function videoCard(v, page) {
    var fig = document.createElement("figure");
    fig.className = "gd-video" + (v.short ? " gd-video--short" : "");
    var frame = document.createElement("div");
    frame.className = "gd-video__frame";
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "gd-video__play";
    btn.setAttribute("aria-label", "動画を再生: " + v.title);
    var img = document.createElement("img");
    img.loading = "lazy";
    img.alt = "";
    img.src = "https://i.ytimg.com/vi/" + v.id + "/hqdefault.jpg";
    btn.appendChild(img);
    btn.addEventListener("click", function () {
      var f = document.createElement("iframe");
      f.src = "https://www.youtube-nocookie.com/embed/" + v.id + "?autoplay=1&rel=0&playsinline=1";
      f.title = v.title;
      f.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
      f.allowFullscreen = true;
      frame.replaceChild(f, btn);
      track("guide_video_play", { video_id: v.id, guide: page, in_app: inApp ? 1 : 0 });
    });
    frame.appendChild(btn);
    fig.appendChild(frame);
    var cap = document.createElement("figcaption");
    var a = document.createElement("a");
    a.href = (v.short ? "https://www.youtube.com/shorts/" : "https://www.youtube.com/watch?v=") + v.id;
    a.target = "_blank";
    a.rel = "noopener";
    a.textContent = v.title;
    cap.appendChild(a);
    fig.appendChild(cap);
    return fig;
  }

  function renderVideos() {
    var now = Date.now();
    var boxes = document.querySelectorAll("[data-videos]");
    Array.prototype.forEach.call(boxes, function (box) {
      var page = box.getAttribute("data-videos");
      var list = videosFor(page, now);
      var sec = box.closest("[data-video-section]") || box;
      if (!list.length) { sec.hidden = true; return; }
      list.forEach(function (v) { box.appendChild(videoCard(v, page)); });
      sec.hidden = false;
    });
  }

  /** アプリの中では、ガイドの中のリンクにも from=app を付ける（sessionStorage が使えないときのため） */
  function keepAppFlag() {
    if (!inApp) return;
    Array.prototype.forEach.call(document.querySelectorAll('a[href^="/guide/"], a[href$=".html"]:not([href^="http"])'), function (a) {
      var href = a.getAttribute("href");
      if (!href || href.indexOf("from=app") >= 0 || href.charAt(0) === "#") return;
      var hash = "";
      var i = href.indexOf("#");
      if (i >= 0) { hash = href.slice(i); href = href.slice(0, i); }
      a.setAttribute("href", href + (href.indexOf("?") >= 0 ? "&" : "?") + "from=app" + hash);
    });
  }

  function start() {
    renderVideos();
    keepAppFlag();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
