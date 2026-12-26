"use strict";
/**
 * testTier.js — ある人を「無料」「Plus」「Pro」として使わせる指定（お試しの指定）を、手元から見る・変える。
 *
 * ⚠️ 利用者の要望（2026-12-26）:「開発者と一部の人はサブスクの上位を強制的に使用できるようにしている。ただ、これだと
 *    サブスクではない人が使ってみてどう思うかわからなかった。ユーザーIDを入力することでそのユーザーがサブスクスイッチ
 *    みたいなものできるといいな（できればローカルwebとテストアプリ内で）」。
 *  ・置き場は `subscriptions/{uid}.testTier`。決め方は service/lib/webAccess.js の `effectiveTier`（画面・アプリも同じ）
 *  ・⚠️ **書くのは testTier と testTierUpdatedAt だけ。** 加入そのもの（tier・期限）と紹介の特典には触れない
 *  ・⚠️ 名簿（INTERNAL_USER_IDS）はここに写さない。経路サーバのファイルから読む
 */
const { INTERNAL_USER_IDS, isInternalUser, isActiveSubscription, effectiveTier, testTierOf, TIERS, FORCED_PRODUCT_ID } =
  require("../../service/lib/webAccess");

const toISO = (t) => (t && typeof t.toDate === "function" ? t.toDate().toISOString() : t || null);
/** Firestore の道になるので、記号の入ったものは受けない */
const isUid = (v) => typeof v === "string" && /^[A-Za-z0-9]{10,128}$/.test(v);

/** 画面に出す形。paid … 本当に加入している段（名簿のおかげで書かれた Pro は数えない） */
function describe(uid, info, sub, now = new Date()) {
  const internal = isInternalUser(uid);
  const real = isActiveSubscription(sub, now) && sub.productID !== FORCED_PRODUCT_ID ? sub.tier : "free";
  return {
    uid, internal, userName: (info && info.userName) || null, userIcon: (info && info.userIcon) || null,
    testTier: testTierOf(sub), paid: real, effective: effectiveTier(sub, { internal, now }),
    testTierUpdatedAt: toISO(sub && sub.testTierUpdatedAt),
  };
}

async function read(db, uid) {
  const [info, sub] = await Promise.all([db.collection("userInfo").doc(uid).get(), db.collection("subscriptions").doc(uid).get()]);
  return { found: info.exists || sub.exists, info: info.exists ? info.data() : null, sub: sub.exists ? sub.data() : null };
}

/** 名簿の人と、指定のある人。指定のある人を先に、名前の順 */
async function listTestTiers(db, now = new Date()) {
  const set = await db.collection("subscriptions").where("testTier", "in", TIERS).get();
  const uids = [...new Set([...set.docs.map((d) => d.id), ...INTERNAL_USER_IDS])];
  const items = await Promise.all(uids.map(async (uid) => { const r = await read(db, uid); return describe(uid, r.info, r.sub, now); }));
  return items.sort((a, b) => (!!b.testTier - !!a.testTier) || String(a.userName || "").localeCompare(String(b.userName || ""), "ja"));
}

/** 指定を変える。tier が null なら指定なしに戻す。知らない人には書かない（打ち間違いで記録だけができるのを防ぐ） */
async function setTestTier(db, FieldValue, uid, tier) {
  if (!isUid(uid)) throw Object.assign(new Error("ユーザーIDの形が正しくありません"), { status: 400 });
  if (tier !== null && !TIERS.includes(tier)) throw Object.assign(new Error("指定は 無料・Plus・Pro・指定なし のどれかです"), { status: 400 });
  const before = await read(db, uid);
  if (!before.found) throw Object.assign(new Error("このIDのユーザーが見つかりません"), { status: 404 });
  await db.collection("subscriptions").doc(uid).set(
    tier === null ? { testTier: FieldValue.delete(), testTierUpdatedAt: FieldValue.delete() }
      : { testTier: tier, testTierUpdatedAt: FieldValue.serverTimestamp() }, { merge: true });
  const after = await read(db, uid);
  return describe(uid, after.info, after.sub);
}

module.exports = { describe, listTestTiers, setTestTier, isUid };
