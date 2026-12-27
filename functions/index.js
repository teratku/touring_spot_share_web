const functions = require("firebase-functions");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { onDocumentUpdated } = require("firebase-functions/v2/firestore");
const admin = require("firebase-admin");
const fs = require("fs");
const path = require("path");
const winterPages = require("./winterPages");

admin.initializeApp();
const db = admin.firestore();

const blogDetailHtml = fs.readFileSync(
  path.join(__dirname, "blog-detail-template.html"),
  "utf8"
);

exports.blogSSR = functions.https.onRequest(async (req, res) => {
  const postId = req.query.id;

  if (!postId) {
    res.redirect("/blog/blog.html");
    return;
  }

  try {
    const doc = await db.collection("blog_posts").doc(postId).get();

    if (!doc.exists) {
      res.status(404).send("<h1>記事が見つかりません</h1>");
      return;
    }

    const post = doc.data();
    const title = escapeHtml(post.title || "ツーリングスポットシェア ブログ");
    const description = escapeHtml(
      (post.content || "").replace(/[#*`\n]/g, "").substring(0, 160)
    );
    const image = post.thumbnailUrl || "https://touringspotshare.com/img/og-default.png";
    const url = "https://touringspotshare.com/blog/blog-detail.html?id=" + postId;

    const metaTags = [
      "<title>" + title + " | ツーリングスポットシェア</title>",
      '<meta name="description" content="' + description + '">',
      '<meta property="og:title" content="' + title + '">',
      '<meta property="og:description" content="' + description + '">',
      '<meta property="og:image" content="' + image + '">',
      '<meta property="og:url" content="' + url + '">',
      '<meta property="og:type" content="article">',
      '<meta property="og:site_name" content="ツーリングスポットシェア">',
      '<meta name="twitter:card" content="summary_large_image">',
      '<meta name="twitter:title" content="' + title + '">',
      '<meta name="twitter:description" content="' + description + '">',
      '<meta name="twitter:image" content="' + image + '">'
    ].join("\n    ");

    const noscriptBlock =
      "<noscript><article><h1>" +
      title +
      "</h1><p>" +
      description +
      "</p></article></noscript>";

    let html = blogDetailHtml;
    html = html.replace("<!-- SSR_META -->", metaTags);
    html = html.replace("<!-- SSR_NOSCRIPT -->", noscriptBlock);

    res.set("Cache-Control", "public, max-age=600, s-maxage=1200");
    res.status(200).send(html);
  } catch (error) {
    console.error("blogSSR error:", error);
    res.status(500).send("<h1>エラーが発生しました</h1>");
  }
});

function escapeHtml(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

// ===== 共有用 動的OGP =====
// /s/:id（スポット）・/u/:id（ユーザー）。クローラは実データのOGを読み、人は本ページへ即リダイレクト。
function shareHtml(o) {
  const t = escapeHtml(o.title || "ツーリングスポットシェア");
  const d = escapeHtml(o.description || "");
  const img = o.image || "https://touringspotshare.com/images/ogp.png";
  return [
    '<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8">',
    "<title>" + t + " | ツーリングスポットシェア</title>",
    '<meta name="description" content="' + d + '">',
    '<meta property="og:title" content="' + t + '">',
    '<meta property="og:description" content="' + d + '">',
    '<meta property="og:image" content="' + img + '">',
    '<meta property="og:url" content="' + o.url + '">',
    '<meta property="og:type" content="' + (o.type || "website") + '">',
    '<meta property="og:site_name" content="ツーリングスポットシェア">',
    '<meta property="og:locale" content="ja_JP">',
    '<meta name="twitter:card" content="summary_large_image">',
    '<meta name="twitter:title" content="' + t + '">',
    '<meta name="twitter:image" content="' + img + '">',
    '<meta name="apple-itunes-app" content="app-id=1466607921">',
    '<link rel="canonical" href="' + o.url + '">',
    '<meta http-equiv="refresh" content="0; url=' + o.url + '">',
    "</head><body>",
    "<script>location.replace(" + JSON.stringify(o.url) + ");</script>",
    '<p><a href="' + o.url + '">ページへ移動</a></p>',
    "</body></html>",
  ].join("\n");
}

function pathId(req) {
  const seg = (req.path || "").split("/").filter(Boolean);
  return seg.length ? decodeURIComponent(seg[seg.length - 1]) : (req.query.id || "");
}

// UTMパラメータをリダイレクト先URLにも引き継ぐ（着地ページ側でも計測できるように）。
function withUtmParams(req, baseUrl) {
  const utmKeys = ["utm_source", "utm_medium", "utm_campaign"];
  const params = utmKeys
    .filter((k) => req.query[k])
    .map((k) => k + "=" + encodeURIComponent(req.query[k]))
    .join("&");
  return params ? baseUrl + "&" + params : baseUrl;
}

// ===== 共有リンクのUTM/クリック計測（成長施策 2.3） =====
// share.js が付与した utm_source/utm_medium/utm_campaign を読み取り、対象ドキュメントの
// shareClickCount をインクリメント＋構造化ログに出力する。レスポンスをブロックしないよう
// await せずファイア&フォーゲットで呼ぶ。
function logShareClick(req, collection, id) {
  if (!id) return;
  const utmSource = req.query.utm_source || "direct";
  const utmMedium = req.query.utm_medium || "";
  const utmCampaign = req.query.utm_campaign || "";

  console.log(
    `share_click collection=${collection} id=${id} utm_source=${utmSource} utm_medium=${utmMedium} utm_campaign=${utmCampaign}`
  );

  db.collection(collection).doc(id).update({
    shareClickCount: admin.firestore.FieldValue.increment(1),
  }).catch((err) => {
    console.warn(`shareClickCount更新失敗 collection=${collection} id=${id}:`, err);
  });
}

exports.spotShare = functions.https.onRequest(async (req, res) => {
  const id = pathId(req);
  const real = withUtmParams(req, "https://touringspotshare.com/detail.html?id=" + encodeURIComponent(id));
  try {
    let title = "ツーリングスポット";
    let image = "https://touringspotshare.com/images/ogp.png";
    let desc = "バイクで行きたいツーリングスポット｜ツーリングスポットシェア";
    if (id) {
      logShareClick(req, "imagedownload", id);
      const doc = await db.collection("imagedownload").doc(id).get();
      if (doc.exists) {
        const x = doc.data() || {};
        title = x.location_name || x.locality || x.administrative || title;
        image = (Array.isArray(x.locationImageURLs) && x.locationImageURLs[0]) || x.iconImageURL || image;
        const area = x.administrative || x.locality || "";
        desc = (area ? area + "の" : "") + "ツーリングスポット｜ツーリングスポットシェア";
      }
    }
    res.set("Cache-Control", "public, max-age=600, s-maxage=1200");
    res.status(200).send(shareHtml({ title, description: desc, image, url: real, type: "article" }));
  } catch (e) {
    console.error("spotShare error:", e);
    res.redirect(real);
  }
});

exports.userShare = functions.https.onRequest(async (req, res) => {
  const id = pathId(req);
  const real = withUtmParams(req, "https://touringspotshare.com/user.html?id=" + encodeURIComponent(id));
  try {
    let title = "ユーザー";
    let image = "https://touringspotshare.com/images/ogp.png";
    let desc = "投稿スポット・ルート・スタンプラリー｜ツーリングスポットシェア";
    if (id) {
      logShareClick(req, "userInfo", id);
      const doc = await db.collection("userInfo").doc(id).get();
      if (doc.exists) {
        const x = doc.data() || {};
        title = x.userName || title;
        image = x.userIcon || image;
        desc = (x.userName ? x.userName + "さんの" : "") + "投稿スポット・ルート・スタンプラリー｜ツーリングスポットシェア";
      }
    }
    res.set("Cache-Control", "public, max-age=600, s-maxage=1200");
    res.status(200).send(shareHtml({ title, description: desc, image, url: real, type: "profile" }));
  } catch (e) {
    console.error("userShare error:", e);
    res.redirect(real);
  }
});

exports.routeShare = functions.https.onRequest(async (req, res) => {
  const id = pathId(req);
  const real = withUtmParams(req, "https://touringspotshare.com/route-detail.html?id=" + encodeURIComponent(id));
  try {
    let title = "ツーリングルート";
    let image = "https://touringspotshare.com/images/ogp.png";
    let desc = "バイクツーリングのルート｜ツーリングスポットシェア";
    if (id) {
      logShareClick(req, "shared_routes", id);
      const doc = await db.collection("shared_routes").doc(id).get();
      if (doc.exists) {
        const x = doc.data() || {};
        title = x.title || title;
        image = x.coverImageUrl || image;
        const km = typeof x.distance === "number" ? x.distance.toFixed(1) + "km" : "";
        desc = (km ? km + "の" : "") + "ツーリングルート｜ツーリングスポットシェア";
      }
    }
    res.set("Cache-Control", "public, max-age=600, s-maxage=1200");
    res.status(200).send(shareHtml({ title, description: desc, image, url: real, type: "article" }));
  } catch (e) {
    console.error("routeShare error:", e);
    res.redirect(real);
  }
});

// ===== 冬季閉鎖の道ごとのページ =====
// /winter/<slug>。中身は winterPages.js（利用者の判断 2026-12-27）。元はアプリと同じ road_restrictions（読むだけ）。
// ⚠️ 1ページで全県の規制とおすすめ道路のファイルを読むので、関数の中でしばらく持っておく（住所の側でも20分持つ）
const RESTRICTIONS_KEEP_MS = 10 * 60 * 1000;
const RECOMMEND_KEEP_MS = 6 * 60 * 60 * 1000;
let restrictionsKept = null;
let recommendKept = {};

async function winterRestrictions() {
  if (!restrictionsKept || Date.now() - restrictionsKept.at > RESTRICTIONS_KEEP_MS) {
    const snap = await db.collection("road_restrictions").get();
    const list = [];
    snap.forEach((doc) => {
      const d = doc.data() || {};
      (d.restrictions || []).forEach((r) => {
        if (r && r.kind === "winterClosure") list.push(Object.assign({}, r, { prefecture: r.prefecture || d.prefecture || "" }));
      });
    });
    restrictionsKept = { at: Date.now(), list };
  }
  return restrictionsKept.list;
}

/** おすすめ道路の配信データ（アプリと同じ）。⚠️ 読めなくてもページは出す（近くの道の欄が無いだけ） */
async function recommendSegments(prefectures) {
  if (!prefectures.length) return [];
  try {
    if (!recommendKept.index || Date.now() - recommendKept.at > RECOMMEND_KEEP_MS) {
      const doc = await db.collection("road_recommend").doc("_index").get();
      recommendKept = { at: Date.now(), index: Object.values((doc.exists && doc.data().prefectures) || {}), files: {} };
    }
    const kept = recommendKept;
    const lists = await Promise.all(kept.index.filter((e) => e && e.fileName && prefectures.includes(e.prefecture)).map(async (e) => {
      if (!kept.files[e.fileName]) {
        const r = await fetch("https://firebasestorage.googleapis.com/v0/b/biketeilen.appspot.com/o/" +
          encodeURIComponent("Json/road_recommend/" + e.fileName) + "?alt=media", { signal: AbortSignal.timeout(8000) });
        if (!r.ok) throw new Error("road_recommend " + e.fileName + " " + r.status);
        kept.files[e.fileName] = (await r.json()).segments || [];
      }
      return kept.files[e.fileName];
    }));
    return lists.flat();
  } catch (e) {
    console.warn("winterClosurePage: おすすめ道路を読めません", e);
    return [];
  }
}

exports.winterClosurePage = functions.https.onRequest(async (req, res) => {
  try {
    // /winter/<slug>。後ろに余分な階層があれば道の名前と合わないので 404 になる
    let slug = "";
    try { slug = decodeURIComponent((req.path || "").replace(/^\/winter\/?/, "").replace(/\/$/, "")); } catch (e) { slug = "?"; }
    const restrictions = await winterRestrictions();
    const answer = winterPages.respond(slug, restrictions, await recommendSegments(winterPages.prefecturesFor(slug, restrictions)));
    res.set("Cache-Control", "public, max-age=600, s-maxage=1200");
    if (answer.location) {
      const query = (req.url || "").split("?")[1];
      res.redirect(answer.status, answer.location + (query ? "?" + query : ""));
      return;
    }
    res.status(answer.status).send(answer.html);
  } catch (e) {
    console.error("winterClosurePage error:", e);
    // ⚠️ 404 にしない。検索から消える（一時の不調は 503）
    res.set("Cache-Control", "no-store");
    res.status(503).send(winterPages.messagePage("いま表示できません", "しばらくしてから、もう一度開いてください。"));
  }
});

// ===== リファラル報酬（紹介した友達の初回アクション達成で付与） =====
// 紹介者・被紹介者ともに userInfo/{uid}.firstActionCompletedAt が初めてセットされた
// タイミングで発火。クライアントが呼び出すエンドポイントは不要（イベント駆動）。
//
// 【注意】userInfo/{uid} の write ルールは isOwner ではなく signedIn() のため、
// firstActionCompletedAt はクライアントから偽装可能。そのため実データ（投稿済みスポット/
// 保存済みルート）の有無で裏取りしてから付与する。
const REFERRAL_BONUS_DAYS = 7;
const REFERRAL_MONTHLY_CAP = 5;

function currentMonthKeyJST() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit",
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === "year").value;
  const m = parts.find((p) => p.type === "month").value;
  return `${y}-${m}`;
}

async function hasRealFirstAction(uid) {
  const spotSnap = await db.collection("imagedownload").where("userID", "==", uid).limit(1).get();
  if (!spotSnap.empty) return true;
  const routeSnap = await db.collection("route_backups").doc(uid).collection("routes").limit(1).get();
  return !routeSnap.empty;
}

exports.processReferralReward = onDocumentUpdated("userInfo/{uid}", async (event) => {
  const uid = event.params.uid;
  const before = event.data.before.data() || {};
  const after = event.data.after.data() || {};

  // 「初めて firstActionCompletedAt がセットされた」遷移でのみ処理する。
  // クライアントが何度この doc を書いても、この条件は生涯で最大1回しか真にならない。
  if (before.firstActionCompletedAt || !after.firstActionCompletedAt) return;

  const referrerUid = after.referredByUserID;
  if (!referrerUid || typeof referrerUid !== "string") return;

  const verified = await hasRealFirstAction(uid);
  if (!verified) {
    console.warn(`processReferralReward: uid=${uid} firstActionCompletedAtはあるが実データ未確認のためスキップ`);
    return;
  }

  const eventRef = db.collection("referralRewardEvents").doc(uid); // docID=referredUid
  const ledgerRef = db.collection("referralRewards").doc(referrerUid);
  const referrerSubRef = db.collection("subscriptions").doc(referrerUid);
  const referredSubRef = db.collection("subscriptions").doc(uid);

  await db.runTransaction(async (tx) => {
    // 冪等性ガード：この referredUid に対して既に付与済みなら何もしない。
    // Cloud Functions のトリガーは at-least-once のため再実行され得るが、これで多重付与を防ぐ。
    const existingEvent = await tx.get(eventRef);
    if (existingEvent.exists) return;

    const ledgerSnap = await tx.get(ledgerRef);
    const monthKey = currentMonthKeyJST();
    let rewardsThisMonth = 0;
    let totalRewardsGranted = 0;
    if (ledgerSnap.exists) {
      const d = ledgerSnap.data();
      totalRewardsGranted = d.totalRewardsGranted || 0;
      rewardsThisMonth = d.monthKey === monthKey ? (d.rewardsThisMonth || 0) : 0; // 月替わりでリセット
    }

    if (rewardsThisMonth >= REFERRAL_MONTHLY_CAP) {
      // 上限到達：referredByUserID の紹介関係自体は registerUser() 実行時に既に記録済みのまま
      // 変更しない。ボーナス付与だけをスキップする。
      tx.set(ledgerRef, {
        monthKey, rewardsThisMonth, totalRewardsGranted,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });
      console.log(`processReferralReward: referrer=${referrerUid} 月間上限(${REFERRAL_MONTHLY_CAP})到達、referred=${uid} は付与スキップ`);
      return;
    }

    const now = admin.firestore.Timestamp.now();
    const bonusMillis = REFERRAL_BONUS_DAYS * 24 * 60 * 60 * 1000;
    const extend = (currentExp) => {
      const base = currentExp && currentExp.toMillis() > now.toMillis() ? currentExp.toMillis() : now.toMillis();
      return admin.firestore.Timestamp.fromMillis(base + bonusMillis); // 既存ボーナスに加算（上書きしない）
    };

    const [referrerSub, referredSub] = await Promise.all([tx.get(referrerSubRef), tx.get(referredSubRef)]);
    const referrerNewExp = extend(referrerSub.exists ? referrerSub.data().referralBonusExpiresAt : null);
    const referredNewExp = extend(referredSub.exists ? referredSub.data().referralBonusExpiresAt : null);

    tx.set(referrerSubRef, {
      referralBonusExpiresAt: referrerNewExp,
      referralBonusGrantedCount: admin.firestore.FieldValue.increment(1),
    }, { merge: true });
    tx.set(referredSubRef, {
      referralBonusExpiresAt: referredNewExp,
      referralBonusGrantedCount: admin.firestore.FieldValue.increment(1),
    }, { merge: true });

    tx.set(eventRef, {
      referrerUid, referredUid: uid,
      grantedAt: admin.firestore.FieldValue.serverTimestamp(),
      bonusDays: REFERRAL_BONUS_DAYS, monthKey,
    });

    tx.set(ledgerRef, {
      monthKey,
      rewardsThisMonth: rewardsThisMonth + 1,
      totalRewardsGranted: totalRewardsGranted + 1,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
  });
});

// ===== 動的サイトマップ =====
// 静的ページ＋公開コンテンツ（ブログ/スポット/ルート）を結合して sitemap.xml を返す。
// 以前は public/sitemap.xml が静的10件のみで、ユーザー生成コンテンツが一切
// インデックスされていなかった（成長施策：SEO対応）。
const STATIC_SITEMAP_URLS = [
  { loc: "https://touringspotshare.com/", changefreq: "daily", priority: "1.0" },
  { loc: "https://touringspotshare.com/about.html", changefreq: "monthly", priority: "0.9" },
  { loc: "https://touringspotshare.com/support.html", changefreq: "monthly", priority: "0.6" },
  { loc: "https://touringspotshare.com/routes.html", changefreq: "daily", priority: "0.8" },
  { loc: "https://touringspotshare.com/winter-closures.html", changefreq: "daily", priority: "0.9" },
  { loc: "https://touringspotshare.com/roads.html", changefreq: "weekly", priority: "0.9" },
  { loc: "https://touringspotshare.com/michinoeki.html", changefreq: "monthly", priority: "0.7" },
  { loc: "https://touringspotshare.com/features.html", changefreq: "monthly", priority: "0.7" },
  { loc: "https://touringspotshare.com/blog/blog.html", changefreq: "weekly", priority: "0.7" },
  { loc: "https://touringspotshare.com/badges/badges.html", changefreq: "monthly", priority: "0.5" },
  { loc: "https://touringspotshare.com/conquest/conquest.html", changefreq: "monthly", priority: "0.5" },
  { loc: "https://touringspotshare.com/completion/completion.html", changefreq: "monthly", priority: "0.5" },
  { loc: "https://touringspotshare.com/privacypolicy/privacypolicy.html", changefreq: "yearly", priority: "0.3" },
  { loc: "https://touringspotshare.com/termsofservice/termsofservice.html", changefreq: "yearly", priority: "0.3" },
  // 操作ガイド（public/guide）。⚠️ ページを足したらここにも足す（admin/test/sitemap.test.js が見張る）
  ...["", "achievements.html", "candidates.html", "discover.html", "fun-mode.html", "michinoeki.html", "nav-settings.html",
    "nav.html", "plan.html", "record.html", "roads.html", "route.html", "small-bike.html", "spot-post.html", "web-route.html"]
    .map((f) => ({ loc: "https://touringspotshare.com/guide/" + f, changefreq: "monthly", priority: "0.6" })),
];

// 現状のコーパス規模を把握する手段が無いため、安全側の上限として各コレクション最新5000件に制限。
// 将来URL数が数万件規模になった場合は sitemap index + 複数ファイル分割に切り替えること
// （sitemaps.org 仕様: 1ファイルあたり50,000URL/50MBまで）。
const SITEMAP_PER_COLLECTION_CAP = 5000;

function sitemapUrlEntry(loc, lastmod, changefreq, priority) {
  return [
    "  <url>",
    "    <loc>" + escapeHtml(loc) + "</loc>",
    lastmod ? "    <lastmod>" + lastmod + "</lastmod>" : "",
    "    <changefreq>" + changefreq + "</changefreq>",
    "    <priority>" + priority + "</priority>",
    "  </url>",
  ].filter(Boolean).join("\n");
}

function toLastmod(ts) {
  return ts && ts.toDate ? ts.toDate().toISOString().split("T")[0] : null;
}

exports.sitemapXml = functions.https.onRequest(async (req, res) => {
  try {
    const [blogSnap, spotSnap, routeSnap, winter] = await Promise.all([
      db.collection("blog_posts").where("status", "==", "published")
        .orderBy("createdAt", "desc").limit(SITEMAP_PER_COLLECTION_CAP).get(),
      db.collection("imagedownload")
        .orderBy("createTimeTimeStamp", "desc").limit(SITEMAP_PER_COLLECTION_CAP).get(),
      db.collection("shared_routes")
        .orderBy("createdAt", "desc").limit(SITEMAP_PER_COLLECTION_CAP).get(),
      // ⚠️ 規制が読めなくても、ほかのページの一覧は出す
      winterRestrictions().catch((e) => { console.warn("sitemapXml: 冬季閉鎖を読めません", e); return []; }),
    ]);

    const urls = [];
    STATIC_SITEMAP_URLS.forEach((u) => urls.push(sitemapUrlEntry(u.loc, null, u.changefreq, u.priority)));
    winterPages.sitemapEntries(winter).forEach((u) => urls.push(sitemapUrlEntry(u.loc, u.lastmod, "daily", "0.8")));
    blogSnap.forEach((doc) => urls.push(sitemapUrlEntry(
      "https://touringspotshare.com/blog/blog-detail.html?id=" + doc.id,
      toLastmod(doc.data().createdAt), "weekly", "0.6"
    )));
    spotSnap.forEach((doc) => urls.push(sitemapUrlEntry(
      "https://touringspotshare.com/s/" + doc.id,
      toLastmod(doc.data().createTimeTimeStamp), "monthly", "0.5"
    )));
    routeSnap.forEach((doc) => urls.push(sitemapUrlEntry(
      "https://touringspotshare.com/r/" + doc.id,
      toLastmod(doc.data().createdAt), "monthly", "0.5"
    )));

    const xml = '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
      urls.join("\n") + "\n</urlset>";

    res.set("Content-Type", "application/xml");
    res.set("Cache-Control", "public, max-age=3600, s-maxage=7200");
    res.status(200).send(xml);
  } catch (error) {
    console.error("sitemapXml error:", error);
    res.status(500).send("<error>sitemap generation failed</error>");
  }
});

// ===== ウィンバック通知（エンゲージメント施策 Phase 1.1） =====
// 14日以上活動（スポット投稿・ルート保存・ルート公開）が無いユーザーに再エンゲージメント通知を送る。
// lastActivityAt はクライアント側（WinBackActivityTracker.swift）が上記アクション時に書き込む。
// 同じ非活動期間に対しては1回だけ送信し、再度活動が記録されるまで再送しない。
const WIN_BACK_INACTIVE_DAYS = 14;

exports.winBackNotification = onSchedule(
  { schedule: "every 24 hours", timeZone: "Asia/Tokyo" },
  async () => {
    const cutoff = admin.firestore.Timestamp.fromMillis(
      Date.now() - WIN_BACK_INACTIVE_DAYS * 24 * 60 * 60 * 1000
    );

    const snapshot = await db
      .collection("userInfo")
      .where("lastActivityAt", "<=", cutoff)
      .get();

    if (snapshot.empty) {
      console.log("winBackNotification: 対象ユーザーなし");
      return null;
    }

    let sent = 0;
    let skipped = 0;
    let failed = 0;

    await Promise.all(
      snapshot.docs.map(async (doc) => {
        const data = doc.data();
        const token = data.userFcmToken;
        const lastActivityAt = data.lastActivityAt;

        if (!token || token === "0") {
          skipped++;
          return;
        }

        // 同じ非活動期間に対して既に送信済みならスキップ
        const alreadyNotified =
          data.winBackNotifiedForActivity &&
          lastActivityAt &&
          data.winBackNotifiedForActivity.isEqual(lastActivityAt);
        if (alreadyNotified) {
          skipped++;
          return;
        }

        try {
          await admin.messaging().send({
            token,
            notification: {
              title: "最近ツーリングしていますか？",
              body: "しばらく記録がありません。お気に入りのスポットを見に行きませんか？",
            },
            data: { type: "win_back" },
          });
          await doc.ref.update({ winBackNotifiedForActivity: lastActivityAt });
          sent++;
        } catch (err) {
          failed++;
          console.error(`winBackNotification: 送信失敗 uid=${doc.id}`, err);
          // トークン失効時はクリーンアップ（次回以降の無駄な送信試行を防ぐ）
          if (
            err.code === "messaging/registration-token-not-registered" ||
            err.code === "messaging/invalid-registration-token"
          ) {
            await doc.ref.update({ userFcmToken: admin.firestore.FieldValue.delete() });
          }
        }
      })
    );

    console.log(
      `winBackNotification: 対象${snapshot.size}件 送信${sent}件 スキップ${skipped}件 失敗${failed}件`
    );
    return null;
  });
// =====================================================
// みんなの人気（選んだ人数）を1日1回数える（popularity.js）
// =====================================================
// アプリの「選んだ記録」（user_taste/{uid}）から、道とスポットごとに選んだ人数を数え、
// 3人以上のものだけを公開の popularity/roads・popularity/spots に書く（誰が選んだかは書かない）。
// 走行記録（road_completion/{uid}）から道の名前ごとに走った人数も数え、popularity/ridden に書く（2026-10-07）。
const { refreshPopularity } = require("./popularity");

exports.popularityRanking = onSchedule(
  { schedule: "every day 04:00", timeZone: "Asia/Tokyo" },
  async () => {
    const result = await refreshPopularity(db, admin.firestore.FieldValue);
    console.log(`popularityRanking: ${result.people}人の記録から 道${result.roads}件 スポット${result.spots}件・` +
                `${result.riders}人の走行記録から 道の名前${result.ridden}件`);
    return null;
  }
);

// =====================================================
// ブログの予約投稿を、時刻が来たら公開にする（blogSchedule.js・2026-11-28）
// =====================================================
const { publishDueBlogs } = require("./blogSchedule");

exports.publishScheduledBlogs = onSchedule(
  { schedule: "every 10 minutes", timeZone: "Asia/Tokyo" },
  async () => {
    const result = await publishDueBlogs(db, admin.firestore.FieldValue);
    if (result.published.length) {
      console.log(`publishScheduledBlogs: 予約${result.scheduled}件のうち ${result.published.join(", ")} を公開`);
    }
    return null;
  }
);

// =====================================================
// おすすめ道路ごとの走りの速さを1日1回集計する（roadPace.js）
// =====================================================
// アプリで「走りの速さの解析に協力する」をオンにした人の道ごとの要約（road_pace）から、
// 3人以上走った道だけ、区分（快走路・流れがよい・ゆっくり走る道・止まりがち）と平均の速さを
// 公開の road_pace_stats/roads に書く（誰が走ったかは書かない）。2026-10-26
const { refreshRoadPace, loadPaceDocs, tallyRoadPace, MIN_USERS: PACE_MIN_USERS } = require("./roadPace");

exports.roadPaceStats = onSchedule(
  { schedule: "every day 04:30", timeZone: "Asia/Tokyo" },
  async () => {
    const result = await refreshRoadPace(db, admin.firestore.FieldValue);
    console.log(`roadPaceStats: ${result.docs}件の要約から 道${result.roads}件`);
    return null;
  }
);

// =====================================================
// 走りの速さの解析をページから始める（roadPaceOffline.js・2026-10-26）
// =====================================================
// 利用者の要望「解析開始は Web ページで実施したい」「前回から更新されているかも確認できるようにしたい」。
// /dev/road-pace.html から呼ぶ。開発者だけ（firestore.rules の isDev と同じ一覧）。
//   roadPaceAnalysisStatus … 前回の解析からの変化（増えた共有ルート・バックアップ・同意の変化・アプリから届いた要約）と過去の記録
//   runRoadPaceAnalysis    … 共有ルートと同意した人のバックアップを計算して road_pace_offline を作り直し、公開の集計（road_pace_stats）も作り直す
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const paceOffline = require("./roadPaceOffline");
/** ⚠️ firestore.rules の isDev() と同じにすること（test/roadPaceAnalysis.test.js が見ている） */
const DEV_EMAILS = ["little_busters_rin_takuya@yahoo.co.jp"];

function requireDev(request) {
  const email = request.auth && request.auth.token && request.auth.token.email;
  if (!email || !DEV_EMAILS.includes(email)) throw new HttpsError("permission-denied", "開発者だけが使えます");
  return email;
}

/** 集計の今の様子（計算できた道・公開に届いた道・走った人） */
async function paceSummary() {
  const docs = await loadPaceDocs(db);
  const all = tallyRoadPace(docs, { minUsers: 1 });
  return {
    roads: all.length,
    publicRoads: all.filter((r) => r.users >= PACE_MIN_USERS).length,
    riders: new Set(docs.map((d) => d.uid)).size,
  };
}

function runView(d) {
  const x = d.data() || {};
  return { id: d.id, ranAt: paceOffline.millis(x.ranAt) || null, by: x.by || "", via: x.via || "",
           stat: x.stat || {}, before: x.before || null, after: x.after || null };
}

exports.roadPaceAnalysisStatus = onCall({ region: "asia-northeast1", timeoutSeconds: 120 }, async (request) => {
  requireDev(request);
  const [inputs, last, runs, stats] = await Promise.all([
    paceOffline.collectInputs(db), paceOffline.lastRun(db),
    db.collection(paceOffline.RUNS).orderBy("ranAt", "desc").limit(10).get(),
    db.collection("road_pace_stats").doc("roads").get(),
  ]);
  const app = await paceOffline.appUploads(db, last ? paceOffline.millis(last.ranAt) : 0);
  return {
    pending: paceOffline.pendingSince(last, inputs, app),
    runs: runs.docs.map(runView),
    statsUpdatedAt: stats.exists ? paceOffline.millis(stats.data().updatedAt) : null,
    summary: await paceSummary(),
  };
});

exports.runRoadPaceAnalysis = onCall({ region: "asia-northeast1", timeoutSeconds: 540, memory: "1GiB" }, async (request) => {
  const by = requireDev(request);
  const lines = [];
  const log = (m) => { lines.push(m); console.log(`runRoadPaceAnalysis: ${m}`); };
  const before = await paceSummary();
  const inputs = await paceOffline.collectInputs(db);
  const { store, stat } = await paceOffline.computeOffline({ db, bucket: admin.storage().bucket(), inputs, log });
  await paceOffline.writeOffline(db, store, admin.firestore.FieldValue);
  await refreshRoadPace(db, admin.firestore.FieldValue);
  const after = await paceSummary();
  await paceOffline.recordRun(db, admin.firestore.FieldValue, { by, via: "web", inputs, stat, before, after });
  return { stat, before, after, log: lines.slice(-200) };
});

// =====================================================
// 投稿画像のセーフサーチ（imageModeration.js）
// =====================================================
// 投稿の写真（images/）とプロフィール画像（userIcon/）が上がったら Cloud Vision で調べ、
// 引っかかったものだけを image_moderation に控える（開発者だけが読める。画像は消さない＝人が判断する）。
// ⚠️ バケットは US の複数地域なので us-central1 に置く。Vision API を有効にしてから配信すること
const { onObjectFinalized } = require("firebase-functions/v2/storage");
const { moderateImage } = require("./imageModeration");
let visionClient = null;

exports.moderateUploadedImage = onObjectFinalized({ region: "us-central1", memory: "256MiB" }, async (event) => {
  if (!visionClient) {
    const vision = require("@google-cloud/vision");
    visionClient = new vision.ImageAnnotatorClient();
  }
  const annotate = async (uri) => {
    const [result] = await visionClient.safeSearchDetection(uri);
    return (result && result.safeSearchAnnotation) || {};
  };
  const result = await moderateImage(event.data, { annotate, db, FieldValue: admin.firestore.FieldValue });
  if (result.flagged) console.log(`moderateUploadedImage: 印を付けた ${event.data.name} ${result.reasons.join(",")}`);
  return null;
});

// =====================================================
// 経路サーバのためだけの匿名のアカウントを週1回片付ける（guestCleanup.js・2026-12-05）
// =====================================================
// ログインしていない人がルートを作るときだけ匿名ログインする（アプリ RouteAPIAuth.swift）。
// 最後に使ってから90日たった匿名を消す。⚠️ 最初は数えるだけ（guestCleanup.js の DELETE_ENABLED）
const { sweepGuestAccounts } = require("./guestCleanup");

exports.cleanupGuestAccounts = onSchedule(
  { schedule: "every monday 05:00", timeZone: "Asia/Tokyo", timeoutSeconds: 300 },
  async () => {
    const r = await sweepGuestAccounts(admin.auth());
    const b = r.buckets;
    console.log(`cleanupGuestAccounts: アカウント${r.users}件のうち匿名${r.guests}件` +
                `（最後に使ってから 30日未満${b.under30}・90日未満${b.under90}・90日以上${b.over90}）。` +
                (r.dryRun ? `消す候補${r.stale}件（数えるだけ・消していない）`
                          : `消した${r.deleted}件・消せなかった${r.failed}件（候補${r.stale}件）`));
    return null;
  }
);
