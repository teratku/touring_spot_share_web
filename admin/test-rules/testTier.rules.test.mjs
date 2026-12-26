/**
 * subscriptions のお試しの指定（testTier。2026-12-26）のルール検証。
 * ⚠️ 書けるのは開発者のアカウント（メール確認済み）だけ。本人が自分を Pro にできないこと
 * ⚠️ 開発者も、ほかの人の加入そのもの（tier・期限）や紹介の特典は書けないこと
 * ⚠️ 指定が付いていても、アプリの今までの書き込み（配信中の版を含む）が通ること
 * 動かし方: firebase emulators:exec --only firestore --project biketeilen "node admin/test-rules/testTier.rules.test.mjs"
 */
import { readFileSync } from "fs";
import { initializeTestEnvironment, assertSucceeds, assertFails } from "@firebase/rules-unit-testing";
import { doc, setDoc, getDoc, updateDoc, deleteField, serverTimestamp, Timestamp } from "firebase/firestore";

const RULES = readFileSync(new URL("../../firestore.rules", import.meta.url).pathname, "utf8");
const DEV = RULES.match(/token\.email in \[\s*"([^"]+)"/)[1]; // ⚠️ ここに写さない（規則から読む）
const env = await initializeTestEnvironment({ projectId: "biketeilen", firestore: { rules: RULES, host: "127.0.0.1", port: 8080 } });
const results = [];
const check = async (label, promise) => {
  try { await promise; results.push(["○", label]); }
  catch (e) { results.push(["×", label + " … " + e.message.split("\n")[0]]); }
};
const at = (ctx, id) => doc(ctx.firestore(), "subscriptions", id);
const me = env.authenticatedContext("u1", { email: "u1@example.test", email_verified: true });
const other = env.authenticatedContext("u2", { email: "u2@example.test", email_verified: true });
const dev = env.authenticatedContext("dev", { email: DEV, email_verified: true });
const fake = env.authenticatedContext("fake", { email: DEV, email_verified: false });
const anon = env.unauthenticatedContext();
const M = { merge: true };
const set = (t) => ({ testTier: t, testTierUpdatedAt: serverTimestamp() });
const appWrite = (tier, extra = {}) => ({ tier, isSubscribed: tier !== "free", updatedAt: serverTimestamp(), platform: "ios", ...extra });

// 開発者
await check("開発者は、記録の無い人にも指定できる", assertSucceeds(setDoc(at(dev, "u1"), set("free"), M)));
await check("開発者は、ほかの人の加入を読める", assertSucceeds(getDoc(at(dev, "u1"))));
await check("本人は、指定だけの記録に今までどおり書ける", assertSucceeds(setDoc(at(me, "u1"), appWrite("pro", { productID: "forced_pro_override" }), M)));
await check("開発者は、記録のある人の指定を変えられる", assertSucceeds(setDoc(at(dev, "u1"), set("plus"), M)));
await check("本人は、指定が付いていても加入を書ける", assertSucceeds(setDoc(at(me, "u1"), appWrite("free", { productID: deleteField() }), M)));
await check("開発者は、指定を消せる", assertSucceeds(updateDoc(at(dev, "u1"), { testTier: deleteField(), testTierUpdatedAt: deleteField() })));
await check("開発者も、知らない段は書けない", assertFails(setDoc(at(dev, "u1"), set("gold"), M)));
await check("開発者も、加入そのものは書けない", assertFails(setDoc(at(dev, "u1"), { ...set("pro"), tier: "pro", isSubscribed: true }, M)));
await check("開発者も、紹介の特典は書けない", assertFails(setDoc(at(dev, "u1"), { ...set("pro"), referralBonusExpiresAt: Timestamp.now() }, M)));
await check("開発者も、記録の無い人に加入は作れない", assertFails(setDoc(at(dev, "u9"), { ...set("pro"), tier: "pro", isSubscribed: true })));
await check("開発者は、自分にも指定できる", assertSucceeds(setDoc(at(dev, "dev"), set("free"), M)));
// 本人・他人
await check("本人は、自分を Pro に指定できない（上書き）", assertFails(setDoc(at(me, "u1"), set("pro"), M)));
await check("本人は、自分を Pro に指定できない（初回）", assertFails(setDoc(at(other, "u2"), { ...appWrite("free"), testTier: "pro" })));
await setDoc(at(dev, "u1"), set("free"), M);
await check("本人は、付いた指定を消せない", assertFails(updateDoc(at(me, "u1"), { testTier: deleteField() })));
await check("本人は、自分の指定を読める（アプリと Web が見る）", assertSucceeds(getDoc(at(me, "u1"))));
await check("他人は読めない", assertFails(getDoc(at(other, "u1"))));
await check("他人は書けない", assertFails(setDoc(at(other, "u1"), set("pro"), M)));
await check("未ログインは書けない", assertFails(setDoc(at(anon, "u1"), set("pro"), M)));
await check("メール確認の済んでいない人は、開発者のメールでも書けない", assertFails(setDoc(at(fake, "u1"), set("pro"), M)));
await check("メール確認の済んでいない人は、開発者のメールでも読めない", assertFails(getDoc(at(fake, "u1"))));
await env.cleanup();
for (const [m, l] of results) console.log(` ${m} ${l}`);
console.log(`${results.filter(([m]) => m === "○").length}/${results.length}`);
process.exit(results.some(([m]) => m === "×") ? 1 : 0);
