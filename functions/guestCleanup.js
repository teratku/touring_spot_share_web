/**
 * functions/guestCleanup.js
 *
 * 経路サーバのためだけに作った匿名のアカウントを片付ける（index.js の cleanupGuestAccounts・週1回）。
 *
 * ⚠️ 利用者の判断 2026-12-05「これで進めてください」:
 *   - ログインしていない人は、経路サーバ（route-api）に頼むときだけ別の FirebaseApp で匿名ログインする
 *     （アプリ saveRoute/nav/RouteAPIAuth.swift・2026-12-04）。匿名のアカウントは認証の一覧にたまり続ける
 *   - 匿名のアカウントには何も残らない（route-api は uid を回数を数えるのに使うだけで、Firestore にも Storage にも書かない）
 *   - Firebase の自動の片付けは Identity Platform への切り替えが要り、しかも「作ってから30日」で消す（使い続けている人も消える）。
 *     → 使わずに、**最後に使ってから90日たった匿名**をここで消す
 *   - アプリは、消されたと分かったら匿名のアカウントを作り直して1回だけやり直す（RouteAPIAuth.isAccountGone）
 * ⚠️ 匿名＝ログインの方法が1つも付いていない（providerData が空）・メールも電話番号も無いアカウント。
 *    このアプリはカスタムトークンでのログインを使っていない（2026-12-05 に確かめた）。使い始めたら、ここの見分け方を見直す
 * ⚠️ **最初は数えるだけ**（DELETE_ENABLED = false）。利用者が数を見て決めたら true にして配信する
 * ⚠️ 退会の片付け（functions-auth の cleanupDeletedUser）は、呼ばれても匿名には消すものが無いので空振りするだけ
 */
"use strict";

/** 最後に使ってからこの日数たった匿名を消す */
const STALE_DAYS = 90;
/** 1回に消す上限（deleteUsers は1回1000件まで・1秒に1回まで） */
const MAX_DELETE_PER_RUN = 1000;
/** false＝数えるだけ。⚠️ true にするのは利用者が決めてから（本番のアカウントを消す） */
const DELETE_ENABLED = false;

const DAY_MS = 24 * 60 * 60 * 1000;

/** 匿名のアカウントか（ログインの方法が1つも無く、メールも電話番号も無い） */
function isGuestAccount(user) {
  return Array.isArray(user.providerData) && user.providerData.length === 0 && !user.email && !user.phoneNumber;
}

/**
 * 最後に使った時刻（ms）。トークンの取り直し（lastRefreshTime・使っている間は1時間ごと）・ログイン・作った時刻のいちばん新しいもの。
 * 分からなければ NaN（消さない）
 */
function lastUsedMs(user) {
  const m = user.metadata || {};
  const times = [m.lastRefreshTime, m.lastSignInTime, m.creationTime]
    .map((t) => (t ? Date.parse(t) : NaN))
    .filter((t) => Number.isFinite(t));
  return times.length ? Math.max(...times) : NaN;
}

/**
 * 消す匿名を選ぶ。古い順（最後に使ったのが前のもの）。
 * @returns {{ guests: number, stale: { uid: string, lastUsed: number }[], buckets: { under30: number, under90: number, over90: number } }}
 */
function pickStaleGuests(users, nowMs, staleDays = STALE_DAYS) {
  const limit = nowMs - staleDays * DAY_MS;
  const stale = [];
  const buckets = { under30: 0, under90: 0, over90: 0 };
  let guests = 0;
  for (const user of users) {
    if (!isGuestAccount(user)) continue;
    guests += 1;
    const used = lastUsedMs(user);
    if (!Number.isFinite(used)) continue;
    const days = (nowMs - used) / DAY_MS;
    if (days < 30) buckets.under30 += 1;
    else if (days < 90) buckets.under90 += 1;
    else buckets.over90 += 1;
    if (used <= limit) stale.push({ uid: user.uid, lastUsed: used });
  }
  stale.sort((a, b) => a.lastUsed - b.lastUsed);
  return { guests, stale, buckets };
}

/**
 * 認証の一覧を全部見て、古い匿名を消す（deleteEnabled が false なら数えるだけ）。
 * @param {{ listUsers(max: number, pageToken?: string): Promise<{ users: object[], pageToken?: string }>,
 *           deleteUsers(uids: string[]): Promise<{ successCount: number, failureCount: number }> }} auth
 */
async function sweepGuestAccounts(auth, {
  now = Date.now(),
  deleteEnabled = DELETE_ENABLED,
  staleDays = STALE_DAYS,
  maxDelete = MAX_DELETE_PER_RUN,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  const users = [];
  let pageToken;
  do {
    const page = await auth.listUsers(1000, pageToken);
    users.push(...page.users);
    pageToken = page.pageToken;
  } while (pageToken);

  const { guests, stale, buckets } = pickStaleGuests(users, now, staleDays);
  const targets = stale.slice(0, maxDelete).map((s) => s.uid);
  const result = { users: users.length, guests, stale: stale.length, buckets, deleted: 0, failed: 0, dryRun: !deleteEnabled };
  if (!deleteEnabled || targets.length === 0) return result;

  for (let i = 0; i < targets.length; i += 1000) {
    if (i > 0) await wait(1100); // ⚠️ deleteUsers は1秒に1回まで
    const res = await auth.deleteUsers(targets.slice(i, i + 1000));
    result.deleted += res.successCount;
    result.failed += res.failureCount;
  }
  return result;
}

module.exports = {
  STALE_DAYS, MAX_DELETE_PER_RUN, DELETE_ENABLED,
  isGuestAccount, lastUsedMs, pickStaleGuests, sweepGuestAccounts,
};
