/**
 * service/lib/guestLimit.js
 *
 * **ログインしていない人（Firebase の匿名ログイン）の回数を絞る。**
 *
 * 利用者の判断 2026-12-04「これで進めてください」（ログインなしでルートを作れるようにする）。
 * アプリはログインしていない人のために、経路サーバに頼むときだけ匿名ログインの ID トークンを付ける
 * （アプリ repo `saveRoute/nav/RouteAPIAuth.swift`）。
 *
 * ⚠️ **ログインしている人には掛けない。** 今までどおり。前の版のアプリは匿名のトークンを送らないので、
 *    この絞りで前の版が止まることはない。
 * ⚠️ **匿名のアカウントは誰でも作れる**（アプリに入っている Web の鍵で作れる）。1人ごとの絞りだけでは
 *    アカウントを作り直されると抜けるので、**サーバ1台ぶんの匿名の合計**（1分の回数と同時に処理する本数）も絞る。
 *    ログインしている人の分はこの合計に入れない（匿名が混んでもログインしている人は止めない）。
 * ⚠️ **数字の根拠**: 11/20〜12/4 の記録で /v1/route は1分に最大28回（距離ガバモードで何度も引く）。
 *    1人1分40回なら普通の使い方では当たらない。1回が数秒かかる（中央値 3.9秒）ので同時は6本まで。
 * ⚠️ **数えるのはサーバ1台の中だけ**（Cloud Run は最大2台・台をまたいでは数えない）。厳密でなくてよい。
 *    もっと固くするなら App Check（正規のアプリかを確かめる）を足す（議事録 docs/strategy-meeting-2026-12-04.md）。
 */
"use strict";

const DEFAULTS = Object.freeze({
  perUserPerMinute: 40,
  perUserPerHour: 300,
  allGuestsPerMinute: 150,
  allGuestsInFlight: 6,
});

/** トークンが匿名ログインのものか */
function isGuestToken(decoded) {
  return !!(decoded && decoded.firebase && decoded.firebase.sign_in_provider === "anonymous");
}

class GuestLimiter {
  /**
   * @param {Partial<typeof DEFAULTS>} [options]
   * @param {() => number} [now] ミリ秒。試験で時計を差し替える
   */
  constructor(options = {}, now = () => Date.now()) {
    this.limits = { ...DEFAULTS, ...options };
    this.now = now;
    /** uid → この1時間に通した時刻（古い順） */
    this.byUser = new Map();
    /** 匿名の全員ぶん、この1分に通した時刻 */
    this.all = [];
    this.inFlight = 0;
    this.lastSweep = 0;
  }

  /**
   * 通してよいか。通すなら数えて `{ ok: true, release }` を返す。**処理が終わったら必ず `release()`**。
   * 通さないなら `{ ok: false, reason, retryAfterSec }`。
   */
  acquire(uid) {
    const t = this.now();
    const minuteAgo = t - 60 * 1000;
    const hourAgo = t - 3600 * 1000;
    this.sweep(t);

    this.all = this.all.filter((x) => x > minuteAgo);
    const mine = (this.byUser.get(uid) || []).filter((x) => x > hourAgo);
    const mineLastMinute = mine.filter((x) => x > minuteAgo);

    const deny = (reason, oldest, windowMs) => ({
      ok: false,
      reason,
      retryAfterSec: Math.max(1, Math.ceil(((oldest ?? t) + windowMs - t) / 1000)),
    });
    if (this.inFlight >= this.limits.allGuestsInFlight) return { ok: false, reason: "busy", retryAfterSec: 5 };
    if (this.all.length >= this.limits.allGuestsPerMinute) return deny("all_minute", this.all[0], 60 * 1000);
    if (mineLastMinute.length >= this.limits.perUserPerMinute) return deny("user_minute", mineLastMinute[0], 60 * 1000);
    if (mine.length >= this.limits.perUserPerHour) return deny("user_hour", mine[0], 3600 * 1000);

    mine.push(t);
    this.byUser.set(uid, mine);
    this.all.push(t);
    this.inFlight += 1;
    let released = false;
    return {
      ok: true,
      release: () => {
        // ⚠️ 終わり（finish）と切断（close）の両方から呼ばれる。二重に減らさない
        if (released) return;
        released = true;
        this.inFlight = Math.max(0, this.inFlight - 1);
      },
    };
  }

  /** 1時間より古い人を消す（たまに。毎回は回さない） */
  sweep(t) {
    if (t - this.lastSweep < 60 * 1000) return;
    this.lastSweep = t;
    const hourAgo = t - 3600 * 1000;
    for (const [uid, list] of this.byUser) {
      if (!list.length || list[list.length - 1] <= hourAgo) this.byUser.delete(uid);
    }
  }
}

module.exports = { GuestLimiter, isGuestToken, GUEST_LIMIT_DEFAULTS: DEFAULTS };
