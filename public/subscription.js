/*
 * subscription.js — 公開Web用：ログイン中ユーザー自身の購読状態を判定して機能ゲートに使う。
 *
 * 前提: ページで Firebase（compat）を初期化済みで、ユーザーがログインしていること。
 *       購読状態は iOS が subscriptions/{uid} に保存（本人のみ read）。
 *
 * 使い方:
 *   <script src="/subscription.js" defer></script>
 *   TSSSubscription.onReady(function (s) {
 *     if (s.isSubscribed) { // Pro限定機能を表示 } else { // 無料/未ログイン }
 *   });
 *
 * ※ クライアント側ゲートは「UIの出し分け」用。改ざん不可の本当の制限が要るなら
 *    Cloud Functions 等のサーバ側検証を併用すること。
 */
window.TSSSubscription = (function () {
  let cache = null;
  let inflight = null;

  /**
   * 加入の記録が無くてもサブスク（Pro）として扱う人の UID。
   * ⚠️ アプリの `InternalUsers.userIDs` と、経路サーバ（service/lib/webAccess.js の INTERNAL_USER_IDS）と同じにすること
   *    （利用者の要望 2026-10-16:「アプリの特定の uid だけフルを使用できるようにしているが、同じように web もしたい」）。
   * ⚠️ 本人の許可なく他人の UID を足さないこと
   */
  const INTERNAL_USER_IDS = [
    "5elMKe1WEMPVP3LezAuoMwJbJE32",
    "3X7lTlF7bTUOGkb5gWiiLol3a5W2",
  ];

  /**
   * お試しの指定（subscriptions/{uid}.testTier）と実際の加入から、いま使える段を決める。
   * ⚠️ 経路サーバ（service/lib/webAccess.js の effectiveTier）と同じ決め方にすること（表 service/test/testTierCases.json で確かめる）。
   *    利用者の要望（2026-12-26）: 名簿の人にも、加入していない人と同じ使い心地を試してもらう
   * ⚠️ 本当に加入している分より下げない。書けるのは開発者だけ（firestore.rules）
   */
  const TIERS = ["free", "plus", "pro"];
  const FORCED_PRODUCT_ID = "forced_pro_override";
  function testTierOf(d) { return d && TIERS.indexOf(d.testTier) >= 0 ? d.testTier : null; }
  function paidTier(d, now) {
    if (!d || d.isSubscribed !== true) return "free";
    const exp = d.expiration && typeof d.expiration.toDate === "function" ? d.expiration.toDate() : null;
    if (exp && exp <= now) return "free";
    return d.tier === "pro" || d.tier === "plus" ? d.tier : "free";
  }
  function effectiveTier(d, internal, now) {
    const test = testTierOf(d);
    if (!test) return internal ? "pro" : paidTier(d, now);
    const paid = d.productID === FORCED_PRODUCT_ID ? "free" : paidTier(d, now);
    return TIERS.indexOf(paid) > TIERS.indexOf(test) ? paid : test;
  }

  function empty(extra) {
    return Object.assign(
      { loggedIn: false, isSubscribed: false, tier: "free", expiration: null, expired: false, noData: false },
      extra || {}
    );
  }

  /** 現在ログイン中ユーザーの購読状態を取得（subscriptions/{uid} を本人が読む）。 */
  async function forCurrentUser(force) {
    if (cache && !force) return cache;
    if (inflight) return inflight;
    inflight = (async () => {
      try {
        if (typeof firebase === "undefined" || !firebase.auth) return empty({ error: "firebase未初期化" });
        const user = firebase.auth().currentUser;
        if (!user) return empty({ loggedIn: false });
        const internal = INTERNAL_USER_IDS.indexOf(user.uid) >= 0;
        // ⚠️ 名簿の人は、記録が読めなくても今までどおり使える
        const read = firebase.firestore().collection("subscriptions").doc(user.uid).get();
        const doc = await (internal ? read.catch(function () { return { exists: false }; }) : read);
        const testTier = testTierOf(doc.exists ? doc.data() : null);
        if (internal && !testTier) {
          cache = { loggedIn: true, isSubscribed: true, tier: "pro", expiration: null, expired: false, noData: false, internal: true };
          return cache;
        }
        if (testTier) {
          const tier = effectiveTier(doc.data(), internal, new Date());
          cache = { loggedIn: true, isSubscribed: tier !== "free", tier: tier, expiration: null, expired: false, noData: false, testTier: testTier };
          return cache;
        }
        if (!doc.exists) {
          cache = empty({ loggedIn: true, noData: true });
          return cache;
        }
        const d = doc.data() || {};
        const expDate = d.expiration && typeof d.expiration.toDate === "function" ? d.expiration.toDate() : null;
        const expired = !!(expDate && expDate < new Date());
        cache = {
          loggedIn: true,
          isSubscribed: d.isSubscribed === true && !expired,
          tier: d.tier || "free",
          expiration: expDate,
          expired: expired,
          noData: false,
          updatedAt: d.updatedAt && typeof d.updatedAt.toDate === "function" ? d.updatedAt.toDate() : null,
        };
        return cache;
      } catch (e) {
        console.error("[TSSSubscription]", e);
        const loggedIn = !!(typeof firebase !== "undefined" && firebase.auth && firebase.auth().currentUser);
        return empty({ loggedIn: loggedIn, error: e.message });
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  }

  /** 認証確定後にコールバックへ購読状態を渡す（onAuthStateChanged を内包）。 */
  function onReady(callback) {
    if (typeof firebase === "undefined" || !firebase.auth) {
      callback(empty());
      return;
    }
    firebase.auth().onAuthStateChanged(async function () {
      cache = null;
      callback(await forCurrentUser(true));
    });
  }

  /** Pro 判定の簡易ヘルパー。コールバックに (ok, status) を渡す。 */
  async function requirePro(onResult) {
    const st = await forCurrentUser();
    if (typeof onResult === "function") onResult(st.isSubscribed, st);
    return st.isSubscribed;
  }

  return { forCurrentUser: forCurrentUser, onReady: onReady, requirePro: requirePro, effectiveTier: effectiveTier };
})();
