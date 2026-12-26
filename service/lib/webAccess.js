"use strict";

/**
 * Web からのルート作成はサブスク（Plus・Pro・3日間コース）の人だけ。
 *
 * ⚠️ 利用者の判断（2026-10-08）:「web でルート生成できるようにしたい（サブスク限定）。生成したルートをアプリ側で連携」。
 *    範囲は「プランから作って保存 → アプリで開く」。**経路サーバでもサブスクを確かめる**（画面だけで隠しても、
 *    窓口を直接たたけば使えてしまう）。
 * ⚠️ アプリが使う `/v1/route` には掛けない（無料の人もアプリでルートを作れる。今まで通り）。
 * ⚠️ 加入の状態はアプリ（SubscriptionStateManager）が `subscriptions/{uid}` に書いている。
 *    規則（firestore.rules の isValidSubscriptionWrite）で tier と isSubscribed は揃っている
 */

const PAID_TIERS = ["plus", "pro"];

/**
 * 加入の記録が無くてもサブスク（Pro）として扱う人の UID。
 * ⚠️ **アプリの `InternalUsers.userIDs`（touringSpotShare/saveRoute/nav/InternalUsers.swift）と同じにすること。**
 *    利用者の要望（2026-10-16）:「アプリの特定の uid だけフルを使用できるようにしているが、同じように web もしたい」。
 *    画面側（public/subscription.js の INTERNAL_USER_IDS）とも同じ（service/test/webAccess.test.js が突き合わせる）
 * ⚠️ **本人の許可なく他人の UID を足さないこと。** 判定を「空なら全員」のように緩めないこと
 */
const INTERNAL_USER_IDS = new Set([
  "5elMKe1WEMPVP3LezAuoMwJbJE32",
  "3X7lTlF7bTUOGkb5gWiiLol3a5W2",
]);

function isInternalUser(uid) { return typeof uid === "string" && INTERNAL_USER_IDS.has(uid); }

function toDate(v) {
  if (!v) return null;
  if (typeof v.toDate === "function") return v.toDate();
  if (v instanceof Date) return v;
  return null;
}

/** 加入中か（加入の印・有料の段・期限があれば期限内） */
function isActiveSubscription(data, now = new Date()) {
  if (!data || data.isSubscribed !== true || !PAID_TIERS.includes(data.tier)) return false;
  const expiration = toDate(data.expiration);
  return !expiration || expiration > now;
}

// ---- お試しの指定（testTier） ----
/**
 * ある人を「無料」「Plus」「Pro」として使わせる指定。`subscriptions/{uid}.testTier`。
 *
 * ⚠️ 利用者の要望（2026-12-26）:「開発者と一部の人はサブスクの上位を強制的に使用できるようにしている。ただ、これだと
 *    サブスクではない人が使ってみてどう思うかわからなかった。ユーザーIDを入力することでそのユーザーがサブスクスイッチ
 *    みたいなものできるといいな」。
 *  ・指定があれば、上の名簿（INTERNAL_USER_IDS）より先に見る。無ければ今までどおり
 *  ・⚠️ **本当に加入している分より下げない。**「無料」は「加入していない人と同じ」であって、払った人から取り上げない
 *  ・書けるのは手元の管理ツール（admin SDK）と、開発者のアカウントだけ（firestore.rules）。本人は書けない
 *  ・同じ決め方が3か所にある: ここ・画面（public/subscription.js）・アプリ（SubscriptionTestTier.swift）。
 *    表は service/test/testTierCases.json（3か所とも同じ表で確かめる）
 */
const TIERS = ["free", "plus", "pro"];
/** 名簿の人に、アプリが加入の記録として書いてきた印。買ったものではない */
const FORCED_PRODUCT_ID = "forced_pro_override";

function testTierOf(data) { return data && TIERS.includes(data.testTier) ? data.testTier : null; }

/** いま使える段（free・plus・pro） */
function effectiveTier(data, { internal = false, now = new Date() } = {}) {
  const test = testTierOf(data);
  if (!test) return internal ? "pro" : (isActiveSubscription(data, now) ? data.tier : "free");
  // ⚠️ 指定があるときは、名簿のおかげで書かれた「Pro」を加入と数えない（数えると「無料」にしても Pro のまま）
  const paid = isActiveSubscription(data, now) && data.productID !== FORCED_PRODUCT_ID ? data.tier : "free";
  return TIERS.indexOf(paid) > TIERS.indexOf(test) ? paid : test;
}

/** 認証（requireAuth）のあとに置く。加入していなければ 403 */
function makeRequireSubscription(db, { now = () => new Date() } = {}) {
  return async function requireSubscription(req, res, next) {
    // ⚠️ 特定の UID はアプリと同じく加入の記録が無くても通す（お試しの指定があるときは、そちらに従う）
    const internal = isInternalUser(req.user && req.user.uid);
    try {
      const snap = await db.collection("subscriptions").doc(req.user.uid).get();
      if (effectiveTier(snap.exists ? snap.data() : null, { internal, now: now() }) === "free") {
        return res.status(403).json({ error: "Web でのルート作成は、サブスク（Plus・Pro）の方だけ使えます" });
      }
      next();
    } catch (e) {
      if (internal) return next(); // 記録が読めないだけで、名簿の人を止めない
      res.status(500).json({ error: "サブスクの状態を確かめられません" });
    }
  };
}

module.exports = { isActiveSubscription, makeRequireSubscription, PAID_TIERS, INTERNAL_USER_IDS, isInternalUser,
  TIERS, FORCED_PRODUCT_ID, testTierOf, effectiveTier };
