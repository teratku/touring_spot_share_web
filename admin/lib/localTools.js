"use strict";
/**
 * localTools.js — 手元で動かすものの一覧（管理ツールの入口 http://127.0.0.1:4317/ に並べる）。
 *
 * ⚠️ 利用者の要望（2026-12-26）:「ローカルで動かすサイト(おすすめ道路調整ツールなど)もまとめて欲しい」。
 * ⚠️ 管理ツールに画面（admin/public/*.html）を足したら、ここにも足すこと（test/localPortal.test.js が見張る）。
 *
 * writes … "none"（本番に書かない）・"button"（画面のボタンを押したときだけ本番に書く）
 * file   … admin/public の中のファイル名（公開サイトのページには付けない）
 */
const SECTIONS = [
  { title: "道とナビ", tools: [
    { href: "/roads", file: "road-builder.html", name: "おすすめ道路 調整ツール", text: "道を足す・外す・札を付ける・区間を直す。通行規制の登録もここ。県ごとに配信する。", writes: "button" },
    { href: "/valhalla", file: "valhalla.html", name: "Valhalla ルート生成 確認", text: "アプリと同じ条件でルートを引き、案内の声・引き直し・おすすめ道路の選び方を確かめる。", writes: "none", needs: "valhalla" },
    { href: "/ride-sim", file: "ride-sim.html", name: "走行シミュレーター", text: "実際に走らずに、アプリの案内を試す。曲がり損ねる・逆向きに出る・圏外などを起こして、声と引き直しを確かめる。", writes: "none", needs: "valhalla" },
    { href: "/readings", file: "nav-readings.html", name: "ナビの読み替え", text: "地名や道の名前の読み違いを直し、アプリへ配る。", writes: "button" },
    { href: "/feedback", file: "feedback.html", name: "走った道の感想", text: "送られた感想を読む。札にするかは調整ツールで決める。", writes: "none" },
  ] },
  { title: "通行規制", tools: [
    { href: "/jartic.html", file: "jartic.html", name: "JARTIC の規制の取り込み確認", text: "取り込んだ二輪の規制の候補を、地図と一覧で見る。登録は調整ツールでする。", writes: "none" },
    { href: "/rebuild.html", file: "rebuild.html", name: "二普協の規制の作り直し", text: "二普協の一覧から作った規制を、JARTIC の同じ規制で作り直して配信する。", writes: "button" },
    { href: "/dev/winter-closures.html", name: "冬季閉鎖の登録", text: "外からも使える開発者ページ。冬季閉鎖を足す・直す・消す。", writes: "button", login: true },
  ] },
  { title: "スポット・投稿・ラリー", tools: [
    { href: "/rally", file: "rally-builder.html", name: "スタンプラリー ビルダー", text: "ラリーを作る・直す・止める。", writes: "button" },
    { href: "/unknown", file: "unknown-spots.html", name: "未知のスポット", text: "まだ誰も投稿していない場所を地図で見る。プランへの追加もできる。", writes: "button" },
    { href: "/moderation", file: "moderation.html", name: "画像の確認", text: "自動の判定で印が付いた画像を見て、問題がないか決める。", writes: "button" },
    { href: "/spot-pickup.html", name: "スポットピックアップ", text: "X の「本日のおすすめスポット」の画像と文を作る。", writes: "none" },
  ] },
  { title: "利用者", tools: [
    { href: "/riders", file: "riders.html", name: "利用者の好みと行き先", text: "選んだ道・いいね・プランから、好みと行き先の傾向を見る。", writes: "none" },
    { href: "/user-lookup.html", file: "user-lookup.html", name: "ユーザーの加入の確認と切り替え", text: "ID から、プランの状態を確かめる。その人を無料・Plus・Pro として使わせる切り替えもここ。", writes: "button" },
    { href: "/dev/feedback.html", name: "意見と通報", text: "アプリから届いた意見・短い質問への答え・通報を読む。", writes: "none", login: true },
    { href: "/dev/road-pace.html", name: "走りの速さ", text: "道ごとの速さの集計を見る・解析を始める。", writes: "button", login: true },
  ] },
  { title: "公開サイトを手元で見る", tools: [
    { href: "/index.html", name: "トップ（スポットの地図）", text: "配信する前の見た目を確かめる。データは本番のもの。", writes: "button", login: true },
    { href: "/roads.html", name: "おすすめ道路", text: "一覧と詳細。ログインするとプランに追加できる。", writes: "button", login: true },
    { href: "/route-maker.html", name: "ルート作成", text: "経路は本番のサーバで作る。「アプリへ送る」は本番に保存する。", writes: "button", login: true },
    { href: "/features.html", name: "機能ガイド", text: "機能の一覧と比べ表。", writes: "none" },
    { href: "/guide/", name: "操作ガイド", text: "使い方のページ。", writes: "none" },
  ] },
];

/** 別に動かすもの。check があるものは、動いているかをサーバが見に行く */
const SERVERS = [
  { id: "valhalla", name: "Valhalla（経路の計算）", url: "http://127.0.0.1:8002", check: "http://127.0.0.1:8002/status",
    text: "「Valhalla ルート生成 確認」と、経路のテストが使う。先に Docker を起動しておく。", command: "docker start valhalla-jp", doc: "app/docs/valhalla-plan.md" },
  { id: "firestore", name: "Firestore エミュレーター", url: "http://127.0.0.1:4000", check: "http://127.0.0.1:8080/",
    text: "本番に触らずに、ログイン・投稿・規則を試す。", command: "cd ~/Documents/touring_spot_share_web/admin && npm run emulators", doc: "web/admin/README.md" },
  { id: "character", name: "マスコットの3D試作（CharacterViewer）", text: "別のフォルダの Xcode のプロジェクト（~/Documents/Xcode/CharacterViewer）。", doc: "app/docs/mascot-design.md" },
];

/** 画面の無い道具（ターミナルで動かす）。続けて打つ順に1行ずつ */
const COMMANDS = [
  { name: "毎週の数字の報告", text: "YouTube・アプリ・App Store の数字を取って、週の報告を書く（毎週木曜の予定の作業がしている）。結果は上の「数字」で見られる。",
    commands: ["cd ~/Documents/Xcode/biketeilen_iOS_clean && python3 -B tools/stats/weekly.py fetch", "cd ~/Documents/Xcode/biketeilen_iOS_clean && python3 -B tools/stats/weekly.py report"], writes: "none" },
  { name: "YouTube のアップロード", text: "上げる予定の一覧を出す（この行だけなら送らない）。", commands: ["cd ~/Documents/Xcode/biketeilen_iOS_clean && python3 tools/promo/youtube/upload.py plan"], writes: "none", doc: "app/tools/promo/youtube/README.md" },
  { name: "おすすめ道路のデータを作り直す", text: "全県を作り直す（約1分）。配信はしない。", commands: ["cd ~/Documents/touring_spot_share_web/admin && node --max-old-space-size=10000 buildRoadRecommend.js --build"], writes: "none", doc: "web/admin/README.md" },
  { name: "今週閉まる道の画像", text: "X に出す画像と文を作る。本番は読むだけ。", commands: ["cd ~/Documents/touring_spot_share_web/admin && node buildWeeklyClosures.js"], writes: "none", doc: "web/admin/README.md" },
];

/** 管理ツールの画面のうち、一覧に出さないもの（理由つき） */
const HIDDEN_FILES = { "home.html": "この入口", "stats.html": "数字（入口の上に出す）", "docs.html": "文書（入口の上に出す）", "data.html": "データの扱い（入口の上に出す）", "streetview.html": "調整ツールから開く小さな窓" };

const allTools = () => SECTIONS.flatMap((s) => s.tools);

/** 動いているか。⚠️ 返事があれば動いているとみなす（中身は見ない） */
async function serverStatus(fetchImpl = fetch) {
  return Object.fromEntries(await Promise.all(SERVERS.filter((s) => s.check).map(async (s) => {
    try { await fetchImpl(s.check, { signal: AbortSignal.timeout(1500) }); return [s.id, true]; }
    catch (e) { return [s.id, false]; }
  })));
}

module.exports = { SECTIONS, SERVERS, COMMANDS, HIDDEN_FILES, allTools, serverStatus };
