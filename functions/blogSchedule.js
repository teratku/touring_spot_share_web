// =====================================================
// ブログの予約投稿（2026-11-28）
// =====================================================
// 利用者の要望「ブログの予約投稿できる機能を追加したい」。
// ブログの編集画面で「⏰ 予約」にすると、blog_posts に status: "scheduled" と publishAt（公開の日時）が入る。
// ここで時刻が来たものを status: "published" にする。一覧・詳細・サイトマップはどれも
// status == "published" だけを出すので、ほかは変えなくてよい。
// createdAt は publishAt にそろえる（一覧は createdAt の新しい順なので、予約を入れた日ではなく公開した日の位置に並ぶ）。

/**
 * 公開の時刻が来た予約投稿を公開にする。
 * @param {FirebaseFirestore.Firestore} db
 * @param {typeof import("firebase-admin").firestore.FieldValue} FieldValue
 * @param {Date} now
 * @returns {Promise<{scheduled: number, published: string[]}>}
 */
async function publishDueBlogs(db, FieldValue, now = new Date()) {
  // status だけで引く（単一の項目の索引で足りる。予約中の記事は数件なので時刻は手元で比べる）
  const snap = await db.collection("blog_posts").where("status", "==", "scheduled").get();
  const published = [];
  for (const doc of snap.docs) {
    const at = doc.data().publishAt;
    if (!at || typeof at.toDate !== "function" || at.toDate() > now) continue;
    await doc.ref.update({
      status: "published",
      createdAt: at,
      updatedAt: FieldValue.serverTimestamp(),
    });
    published.push(doc.id);
  }
  return { scheduled: snap.size, published };
}

module.exports = { publishDueBlogs };
