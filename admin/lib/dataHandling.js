"use strict";
/**
 * dataHandling.js — データの扱いの表（/data に出す中身）。
 *
 * ⚠️ 利用者の要望（2026-12-26）:「現在ユーザーが記録したルート/選択したルート/通ったおすすめ道路のルート生成時のデータは
 *    どのように扱われているか」「各データの扱いなどまとめるようにしたい」。2026-12-26 にアプリ・Web・関数・経路サーバの
 *    コードを読んで書いた。
 * ⚠️ **読める人・書ける人はここに書かない。** 規則（firestore.rules・storage.rules）から作る（lib/accessRules.js）
 * ⚠️ **データの扱いを変えたら、ここと、プライバシーポリシー（public/privacypolicy/）を同時に直すこと。**
 *    規則に新しい置き場を足して、ここに書き忘れると test/dataHandling.test.js が落ちる
 * ⚠️ 開発者のメールアドレスや利用者の ID をここに書かない
 *
 * places.kind … device（端末の中）・firestore・storage・server（経路サーバ。保存しない）・ga4（利用の計測）・auth・external（ほかの会社）
 */
const CHECKED_AT = "2026-12-26";

/** 質問ごとの答え（ページの先頭）。steps は起きる順 */
const FLOWS = [
  {
    id: "recorded", title: "走って記録したルート", place: "走った線は端末の中。送るのは、バックアップか共有をしたときだけ（道の名前は、ログインしていると送る）",
    steps: [
      { at: "device", when: "記録している間", text: "位置と時刻を端末の途中用のファイルに書き足す。ナビを始めると、設定がオン（初めはオン）なら記録も始まる。" },
      { at: "device", when: "記録を止めたとき", text: "走った線・道の名前・区間・高低差・スポットを端末に保存する。サーバには送らない。" },
      { at: "device", when: "保存のすぐあと", text: "線から「走った升目」（約20m四方）を端末の中で作る。おすすめ道路の走行済み、候補の「走った道 62%」に使う。出だしと終わりの12kmの線も控え、出発地・目的地の近くのいつもの道を見つけるのに使う。" },
      { at: "public", when: "保存のすぐあと（ログインしている人）", text: "走った道の名前・県・走破率を計算して送る。線は送らない。ただし名前の一覧と、最近走った10本の日付・距離は公開の置き場に入る。" },
      { at: "self", when: "「今すぐバックアップ」を押したとき", text: "有料プランの人だけ。線・写真・スポットをそのまま送る。自動では送らない。本人だけが読める。" },
      { at: "public", when: "共有したとき", text: "選んだ範囲の線・表紙・区間・高低差を公開する。" },
    ],
    ends: "端末の記録を消しても、バックアップと共有したルートは残る（それぞれの画面で消す）。退会すると、どちらも消える。",
    rows: ["ride-record", "route-backup", "shared-route", "ridden-cells", "usual-way", "road-completion"],
  },
  {
    id: "selected", title: "ルート生成で選んだルート", place: "保存しなければ、どこにも残らない。保存先は端末だけ",
    steps: [
      { at: "server", when: "「ルートを生成」を押したとき", text: "出発地・行き先・途中の点・排気量・避ける条件・走る日時を経路サーバに送る。サーバは線を作って返すだけで、保存しない。" },
      { at: "device", when: "候補が並んでいる間", text: "候補は画面の中だけにある。選ばなかった候補は、画面を閉じると消える。" },
      { at: "stats", when: "別の候補を押したとき", text: "利用の計測に「何番目を押したか」と「左右どちらに着くか」だけを送る。場所・線・名前は送らない。" },
      { at: "device", when: "ルートを保存したとき", text: "選んだ道の線・曲がり方・並んでいた候補・通るおすすめ道路の名前を端末に保存する（50件まで）。サーバには送らないので、機種変更はiPhoneのバックアップからだけ引き継げる。" },
      { at: "self", when: "Webで作ってアプリへ送ったとき", text: "Webだけはアカウントに保存する。本人だけが読める。" },
      { at: "server", when: "ナビの間", text: "道を外れたときなどに、現在地と向きを送って引き直す。保存しない。" },
    ],
    ends: "端末の保存は一覧から消すか、アプリを消すと消える。Webで作ったルートは、一覧から消すか退会で消える（自動では消えない）。",
    rows: ["route-request", "route-candidates", "candidate-event", "saved-route", "web-route", "destination-history"],
  },
  {
    id: "roads", title: "通ったおすすめ道路と、ルート生成", place: "どの道を通ったかは端末で決める。ルート生成に送るのは、通す点だけ",
    steps: [
      { at: "device", when: "ルートを作るとき", text: "配信しているおすすめ道路のデータから、どの道を通すかを端末の中で選ぶ。好み・お気に入り・走行済み（後回し）もここで使う。" },
      { at: "server", when: "ルートを作るとき", text: "選んだ道の上の点を、途中の点として経路サーバに送る。「好み」や「走行済み」という情報は送らない。" },
      { at: "server", when: "「走った道を避ける」を使ったとき", text: "いま選んでいる候補の上で、前に走った区間の点を最大12点だけ送る。走った線は送らない。" },
      { at: "self", when: "道を行き先・プランに入れたとき", text: "道の名前と特徴（札・種類・曲がり具合）、回数をアカウントに記録する（好み）。ログインしていなければ端末に控えるだけ。" },
      { at: "device", when: "その道を走ったとき", text: "線と道の形を端末の中で重ね、6割以上走っていれば走行済みにする。" },
      { at: "self", when: "その日の夜の感想・走りの速さ", text: "感想は答えたときだけ、走りの速さは設定をオンにした人だけ、道ごとの数字と名前を送る。線は送らない。" },
    ],
    ends: "候補に入っていたおすすめ道路は、そのまま走っても「選んだ道」の記録には入らない（行き先・プランに自分で入れた道だけが入る）。走った道は、次にルートを作るときに端末の中で好みの材料になる（ログインしている人だけ）。",
    rows: ["road-data", "road-pick", "avoid-ridden", "user-taste", "ridden-cells", "road-feedback", "road-pace", "popularity"],
  },
];

/** 気をつけること。level: fix（ポリシーや見た目と違う・直すか決める）・know（決めたとおりだが知っておく） */
const NOTES = [
  { id: "private-shared-route", level: "fix", title: "共有ルートを「非公開」にしても、規則の上では誰でも読める",
    text: "「非公開」は一覧から外すだけで、IDを知っていれば中身と線のファイルを開ける。",
    code: ["web:firestore.rules（shared_routes）", "web:storage.rules（routes）"], rows: ["shared-route"] },
  { id: "inquiry-readable", level: "fix", title: "お問い合わせ・通知・ブロックの記録は、規則の上ではログインした人なら読める",
    text: "アプリの画面には自分の分しか出ない。ただし規則は「ログインしていること」しか見ていないので、アプリの外から頼めば他の人の分も読める。書き換えもできる。",
    code: ["web:firestore.rules（inquiry・inquiryDetail・pushNatification・blockList・commentRoom）", "web:storage.rules（inquiryDetailImage）"], rows: ["inquiry", "notification", "block", "comments"] },
  { id: "social-writable", level: "fix", title: "投稿・共有ルート・プロフィールは、ログインした人なら他の人の分も書き換えられる",
    text: "フォローやいいねを他の人の下に書くため、規則をゆるくしてある（規則の先頭に理由がある）。",
    code: ["web:firestore.rules（imagedownload・shared_routes・userInfo）"], rows: ["spot-post", "shared-route", "profile"] },
  { id: "completion-public", level: "know", title: "走った道の名前の一覧と、最近走った10本の日付は公開の置き場にある",
    text: "ポリシーの3は「統計と走破率」を公開される情報に挙げている。日付まで入ることは書いていない。",
    code: ["app:touringSpotShare/RoadCompletionCalculator.swift"], rows: ["road-completion"] },
  { id: "delete-local-only", level: "know", title: "端末の記録を消しても、バックアップと共有したルートは残る",
    text: "それぞれの画面で別に消す。退会では全部消える。",
    code: ["app:touringSpotShare/saveRoute/RoutesHistoryView.swift（deleteRoute）"], rows: ["ride-record", "route-backup", "shared-route"] },
  { id: "saved-route-local", level: "know", title: "保存したルートと、走った升目は、アカウントに残らない",
    text: "機種変更は、iPhoneのバックアップから復元したときだけ引き継がれる。走行記録をバックアップから戻せば、記録の分の升目は作り直される（ナビだけで通った分は戻らない）。",
    code: ["app:touringSpotShare/saveRoute/nav/SavedNavRouteStore.swift", "app:touringSpotShare/saveRoute/RoadRiddenCoverage.swift"], rows: ["saved-route", "ridden-cells"] },
];

const AREAS = [
  { key: "ride", label: "走った記録" },
  { key: "route", label: "ルートの作成とナビ" },
  { key: "roads", label: "おすすめ道路と好み" },
  { key: "spots", label: "スポット・交流" },
  { key: "account", label: "アカウント・購入・連絡" },
  { key: "master", label: "配信しているデータ（個人の情報は無い）" },
];

const fs_ = (name, path) => ({ kind: "firestore", name, path: path || name });
const st = (name, path) => ({ kind: "storage", name, path: path || name });
const device = (path) => ({ kind: "device", path });

/**
 * 1行 = 1つのデータ。
 * what 中身 ／ when いつ書くか ／ places 置き場 ／ ends いつ消えるか（退会を含む）／ policy プライバシーポリシーの章 ／ code 見る場所
 */
const ROWS = [
  // ---- 走った記録 ----
  { id: "ride-record", area: "ride", name: "走行記録", what: "位置と時刻の列、道の名前、区間、高低差、スポットの場所、題、時間",
    when: "記録している間と、止めたとき", places: [device("Core Data（Route・RoutePoint）"), device("Documents/<記録のID>_road.json・_markers.json・_segments.json・_elevation.json"), device("Documents/<記録のID>_intermediate.json（記録中だけ）")],
    ends: "履歴から消す・アプリを消す。iPhone 自体のバックアップには入る", policy: "1（3）", code: ["app:touringSpotShare/LocationManager.swift", "app:touringSpotShare/saveRoute/saveRouteToCoreData.swift"] },
  { id: "route-backup", area: "ride", name: "走行記録のバックアップ", what: "走行記録のファイルそのまま、スポットの写真、題、距離、一覧の絵にする間引いた線",
    when: "有料プランの人が「今すぐバックアップ」を押したとき（自動では送らない）", places: [fs_("route_backups", "route_backups/{uid}/routes/{記録}"), st("route_backups", "route_backups/{uid}/…")],
    ends: "バックアップの画面から1件ずつ／全部消す。退会で消す", policy: "1（3）・7", use: "復元、Web のマイルート。走りの速さに協力した人の分だけ、開発者が道ごとの数字を計算する",
    code: ["app:touringSpotShare/saveRoute/RouteBackupManager.swift", "web:public/my-routes.html"] },
  { id: "old-backup", area: "ride", name: "以前の形のバックアップ", what: "前の版が送ったルートのファイル", when: "いまの版の画面からは書かない（使っていない画面にコードが残っている）", places: [st("routeBackups", "routeBackups/{uid}_…")],
    ends: "退会の処理に入っていない（ファイル名が uid で始まる）", policy: "1（3）", code: ["app:touringSpotShare/searchResultView.swift", "web:storage.rules"] },
  { id: "shared-route", area: "ride", name: "共有したルート", what: "選んだ範囲の線、表紙、区間、高低差、題、距離、公開の印", when: "ルートを共有したとき",
    places: [fs_("shared_routes", "shared_routes/{ルート}"), st("routes", "routes/…")],
    ends: "共有を消す・範囲を変えて共有し直すと、前のファイルを消す。退会で消す", policy: "1（2）・3", use: "一覧と詳細、共有リンク。公開しているものは走りの速さの集計にも使う（設定で外せる）",
    code: ["app:touringSpotShare/biketeilen_firebase/Managers/SharedRouteStore.swift", "web:public/route-detail.html"] },
  { id: "old-routes", area: "ride", name: "以前の形の共有ルートと下書き", what: "前の版が書いた共有ルートと、その下書き", when: "下書きは共有ルートの編集中",
    places: [fs_("routes", "routes/{ルート}"), fs_("routes_private", "routes_private/{ルート}")], ends: "下書きは退会で消す", policy: "1（2）", code: ["app:touringSpotShare/RouteDraftManager.swift"] },
  { id: "ridden-cells", area: "ride", name: "走った升目", what: "走った場所を約20m四方の番号にしたもの（時刻は無い）。手で付けた「走行済み」の付け外し", when: "記録を保存したあと・ナビの間",
    places: [device("Application Support/RoadRidden/（記録ごとに1つ・ナビの分は1つ）"), device("UserDefaults roadRiddenOverrides")], ends: "記録を消すと、その記録の分と、同じ道にナビ中に付いた分がすぐ消える（2.7.2 までは、ナビ中に付いた分が残る）。記録せずにナビだけで走った分と、手で付けた「走行済み」は、アプリを消すまで残る", policy: "1（11）",
    use: "おすすめ道路の走行済み、候補の「走った道」、走った道の後回し", code: ["app:touringSpotShare/saveRoute/RoadRiddenCoverage.swift", "app:touringSpotShare/saveRoute/nav/NavRiddenSpans.swift"] },
  { id: "usual-way", area: "ride", name: "いつもの道の控え", what: "記録ごとの出だしと終わりの12kmの線（時刻は無い）", when: "記録を保存したあと・アプリを開いたとき",
    places: [device("Application Support/RoadRidden/usual_heads.json"), device("UserDefaults navUsesUsualWay")], ends: "記録を消すと、すぐに外れる", policy: "1（3）",
    use: "出発地・目的地の近くで何度も通っている道を使うルートにする。経路サーバには、その道の上の点（それぞれ12点まで）だけを送る。2.7.2 の次の版から",
    code: ["app:touringSpotShare/saveRoute/nav/UsualWay.swift"] },
  { id: "ride-ledger", area: "ride", name: "記録の台帳", what: "記録ごとの日付・距離・県ごとの長さ", when: "記録を保存したあと", places: [device("Application Support/RideLedger.json")],
    ends: "記録を消すと外れる", policy: "1（11）", use: "「おつかれさま」の画面、週末のお知らせ", code: ["app:touringSpotShare/saveRoute/RideFinish.swift"] },
  { id: "oil-care", area: "ride", name: "オイル交換の記録", what: "交換した日、メーターの数字、目安の距離と期間、お知らせを受け取るか", when: "オイル交換の画面で入れたとき。走った距離は、そのつど端末の走行記録から数える（送らない）",
    places: [device("UserDefaults oilCare"), device("端末の中のお知らせの予約（oilCare.…）")], ends: "画面から消す・アプリを消す。iPhone 自体のバックアップには入る", policy: "1（11）", use: "次の交換の時期の表示とお知らせ。2.7.2 の次の版から",
    code: ["app:touringSpotShare/saveRoute/OilCare.swift", "app:touringSpotShare/saveRoute/OilCareView.swift"] },
  { id: "road-completion", area: "ride", name: "走破率・走った道の名前・訪れた県", what: "走った道の名前（8,000本まで）、最近走った10本の名前・日付・距離、県ごとの走破率、訪れた県",
    when: "記録を保存したあと・実績を開いたとき（ログインしている人）", places: [fs_("road_completion", "road_completion/{uid}"), fs_("user_stats", "user_stats/{uid}")],
    ends: "次の計算で上書き。退会で消す", policy: "1（3）・3", use: "実績とバッジ、好み、道を走った人数", code: ["app:touringSpotShare/RoadCompletionCalculator.swift", "app:touringSpotShare/BadgeManager.swift"] },
  { id: "michinoeki", area: "ride", name: "道の駅の訪問", what: "道の駅の名前・ID・訪問した日時", when: "記録・ナビ・投稿の位置から端末の中で決める。送るのは、バックアップしたときか「Webの道の駅マップにも出す」がオンのとき",
    places: [device("端末の道の駅の控え"), fs_("micinoEkiBackUp", "micinoEkiBackUp/{uid}")], ends: "退会で消す", policy: "1（10）", code: ["app:touringSpotShare/saveRoute/MichiNoEkiAutoVisit.swift", "web:public/michinoeki.html"] },

  // ---- ルートの作成とナビ ----
  { id: "route-request", area: "route", name: "ルートを作るときの条件", what: "出発地・行き先・途中の点、排気量、有料・高速・フェリーを避けるか、走る日時、向き（引き直しのとき）", when: "ルートを作るとき・ナビの引き直し・なぞった線・道の駅やSA/PAを探すとき",
    places: [{ kind: "server", path: "route-api（東京）/v1/route・/v1/route/corridors・/v1/snap・/v1/sapa・/v1/michinoeki" }], ends: "保存しない。通信の記録（IPアドレス・日時・窓口の名前）だけが一定期間残る", policy: "1（3）・5",
    code: ["app:touringSpotShare/saveRoute/nav/ValhallaRouteService.swift", "web:service/server.js"] },
  { id: "avoid-ridden", area: "route", name: "避けてほしい道の点", what: "いま選んでいる候補の上で、前に走った区間の点（最大12点）。ナビの「渋滞を避ける」では、渋滞している道の上の点。「この先通れない」では、通れない道の上の点（ナビを終えるまで、引き直すたびに送る。2.7.2 の次の版から）", when: "「走った道を避ける」や、ナビ中の「渋滞を避ける」「この先通れない」を使ったとき", places: [{ kind: "server", path: "route-api の avoidPoints" }],
    ends: "保存しない", policy: "1（3）", code: ["app:touringSpotShare/saveRoute/nav/NavRiddenSpans.swift（NavUnriddenRoute）"] },
  { id: "guest-id", area: "route", name: "匿名の識別子", what: "ログインしていない人の、端末ごとの番号（名前・メールは無い）", when: "ログインせずにルートを作ったとき", places: [{ kind: "auth", path: "Firebase Authentication（匿名）" }],
    ends: "最後に使ってから90日で、関数が消す（週1回）", policy: "1（3）・7", code: ["app:touringSpotShare/saveRoute/nav/RouteAPIAuth.swift", "web:functions/guestCleanup.js"] },
  { id: "route-candidates", area: "route", name: "並んだ候補", what: "候補の線、曲がり方、距離、時間、料金、通るおすすめ道路", when: "ルートを作ったあと", places: [device("画面の中だけ（ファイルには書かない）")],
    ends: "画面を閉じると消える", policy: "1（11）", code: ["app:touringSpotShare/saveRoute/nav/RouteCandidatesView.swift"] },
  { id: "candidate-event", area: "route", name: "ルート生成の計測", what: "「生成」を押した入口、押した候補の番号、おすすめ道路の本数、遠回りの割合、保存した行き先の数、ナビの距離", when: "それぞれを押したとき", places: [{ kind: "ga4", path: "route_build_tapped・route_candidate_selected・fun_route_applied・nav_route_saved・nav_started・nav_arrived" }],
    ends: "Google アナリティクスの決めた期間", policy: "1（5）・5", use: "場所・線・道の名前は送らない。開発者の分は除く", code: ["app:touringSpotShare/saveRoute/AnalyticsLogger.swift"] },
  { id: "saved-route", area: "route", name: "保存したルート", what: "行き先、区間ごとの条件、選んだ道の線と曲がり方、並んでいた候補、通るおすすめ道路の名前、走る日時・滞在", when: "ルートを保存したとき", places: [device("UserDefaults navSavedRoutes（50件まで）")],
    ends: "一覧から消す・アプリを消す。iPhone 自体のバックアップには入る", policy: "1（11）", use: "開き直すと、引き直さずに同じ道を出す", code: ["app:touringSpotShare/saveRoute/nav/SavedNavRouteStore.swift"] },
  { id: "web-route", area: "route", name: "Webで作ったルート", what: "名前、行き先、条件、選んだ道の線と曲がり方、距離と時間。出発地は自分で決めたときだけ。「現在地から」のときは、出発地を入れず、線の始まりも約500m切る", when: "Web のルート作成で「アプリへ送る」を押したとき（有料プラン）",
    places: [fs_("web_routes", "web_routes/{uid}/routes/{ルート}")], ends: "アプリの一覧から消す。退会で消す。自動では消えない", policy: "1（9）", code: ["web:public/route-maker.html", "app:touringSpotShare/saveRoute/nav/WebRouteStore.swift"] },
  { id: "destination-history", area: "route", name: "行き先の履歴・自宅・お気に入りの場所", what: "名前・住所・場所", when: "行き先を選んだとき・登録したとき", places: [device("UserDefaults navDestinationHistory（20件）・navHomeDestination・navFavoriteDestinations（30件）")],
    ends: "画面から消す・アプリを消す", policy: "1（11）", code: ["app:touringSpotShare/saveRoute/nav/DestinationHistoryStore.swift"] },
  { id: "google-search", area: "route", name: "場所の検索・地図", what: "検索した言葉、地図の範囲、まわりを探す位置", when: "行き先を検索したとき・地図を出したとき", places: [{ kind: "external", path: "Google Maps Platform（地図・場所の検索・住所）" }],
    ends: "Google の決めた期間", policy: "5", use: "一般の人のルートは Google で作らない（開発者の見比べだけ）", code: ["app:touringSpotShare/saveRoute/nav/DestinationSearchService.swift"] },

  // ---- おすすめ道路と好み ----
  { id: "road-pick", area: "roads", name: "ルートに入れるおすすめ道路の選び方", what: "範囲の中の道、好み、お気に入り、走行済み（後回し）、通れない規制", when: "おすすめ道路を通すルートを作るとき", places: [device("端末の中で計算（残さない）"), { kind: "server", path: "route-api には、選んだ道の上の点だけを送る" }],
    ends: "残らない（ルートを保存すれば、名前だけ端末に残る）", policy: "1（3）", code: ["app:touringSpotShare/saveRoute/nav/FunRouteBuilder.swift"] },
  { id: "user-taste", area: "roads", name: "選んだ道・スポットの記録（好み）", what: "名前、特徴（札・種類・曲がり具合・おすすめポイント）、選んだ回数と日時、お気に入りの道、走りの速さに協力する印", when: "プランに入れた・ルートの行き先にした・おまかせで選んだ・☆を付けたとき",
    places: [fs_("user_taste", "user_taste/{uid}")], ends: "退会で消す", policy: "1（6）", use: "あなた向け、似た道、ルートの道選び。みんなの人気は人数だけ数える", code: ["app:touringSpotShare/saveRoute/RiderChoices.swift", "app:touringSpotShare/saveRoute/FavoriteRoads.swift"] },
  { id: "guest-choices", area: "roads", name: "ログイン前に選んだ道・スポット", what: "好みと同じもの", when: "ログインせずに選んだとき", places: [device("GuestChoices.json（iPhone のバックアップにも入れない）")],
    ends: "ログインすると好みへ移して消す", policy: "1（6）", code: ["app:touringSpotShare/saveRoute/LoginNudge.swift（GuestChoiceStore）"] },
  { id: "popularity", area: "roads", name: "みんなの人気・走った人数", what: "道・スポットの名前と人数（3人以上だけ）。誰かは入れない", when: "関数が毎日4時に数え直す", places: [fs_("popularity", "popularity/roads・spots・ridden")],
    ends: "毎日書き直す", policy: "1（6）・3", code: ["web:functions/popularity.js"] },
  { id: "road-feedback", area: "roads", name: "走った道の感想", what: "道の名前とID、評価、札、注意、ひとこと、走った距離と日時", when: "走った日の夜のお知らせや、記録タブのカードから答えたとき", places: [device("感想待ちの控え（7日・10本まで。走った線も端末だけ）"), fs_("road_feedback", "road_feedback/{uid_道}")],
    ends: "退会で消す", policy: "1（7）", use: "調整ツールで開発者が読み、札を人が決める。ほかの人には出さない", code: ["app:touringSpotShare/saveRoute/RoadFeedback.swift", "web:admin/lib/roadFeedback.js"] },
  { id: "road-pace", area: "roads", name: "走りの速さ", what: "道ごとの長さ・平均の速さ・止まった回数・排気量の区分・年月（1本につき10回まで）", when: "設定をオンにした人だけ、記録を保存したとき（初めはオフ）", places: [fs_("road_pace", "road_pace/{uid_道}"), fs_("road_pace_offline", "road_pace_offline/{uid}")],
    ends: "退会で消す", policy: "1（8）", use: "開発者がバックアップ（協力した人）と共有ルートからも同じ数字を計算する", code: ["app:touringSpotShare/saveRoute/RoadPace.swift", "web:functions/roadPace.js", "web:functions/roadPaceOffline.js"] },
  { id: "road-pace-public", area: "roads", name: "走りの速さの集計", what: "道ごとの区分と平均の速さ（3人以上だけ）。解析の記録には使ったルートのIDが入る", when: "関数が毎日4時半に数え直す", places: [fs_("road_pace_stats", "road_pace_stats/roads"), fs_("road_pace_runs", "road_pace_runs/{回}")],
    ends: "毎日書き直す", policy: "1（8）・3", code: ["web:functions/roadPace.js"] },
  { id: "road-reviews", area: "roads", name: "開発者の道の評価", what: "開発者が走って付けた評価とメモ", when: "開発者がアプリの評価の画面で付けたとき", places: [fs_("road_reviews", "road_reviews/{道}")], ends: "消さない", policy: "—", code: ["app:touringSpotShare/saveRoute/RoadReviewView.swift"] },

  // ---- スポット・交流 ----
  { id: "spot-post", area: "spots", name: "投稿したスポット", what: "写真、文章、場所、撮影日、おすすめポイント、いいね、閲覧の記録", when: "投稿したとき", places: [fs_("imagedownload", "imagedownload/{スポット}"), st("images", "images/…"), st("iconImage", "iconImage/…")],
    ends: "投稿を消す。退会で消す", policy: "1（2）・3", code: ["app:touringSpotShare/biketeilen_firebase/Managers/SpotUploadManager.swift"] },
  { id: "likes", area: "spots", name: "いいねの一覧", what: "自分が付けたいいね（まとめて読めるのは本人だけ。スポットごとの数は公開）", when: "いいねを押したとき", places: [fs_("yaehCount", "imagedownload/{スポット}/yaehCount/{いいね}"), fs_("favoriteCount", "favoriteCount/{いいね}")],
    ends: "ほかの人の投稿に付けた分は、退会後も残ることがある", policy: "1（2）・7", code: ["app:touringSpotShare/saveRoute/RiderSignals.swift"] },
  { id: "word-of-mouth", area: "spots", name: "口コミ", what: "星と文章、口コミの数", when: "口コミを書いたとき", places: [fs_("wordOfMouth", "wordOfMouth/{口コミ}"), fs_("wordOfMouthCounter", "wordOfMouthCounter/{スポット}")], ends: "退会で消す", policy: "1（2）・3", code: ["web:firestore.rules"] },
  { id: "comments", area: "spots", name: "コメント", what: "コメントの文章と写真、やりとりの部屋", when: "コメントを書いたとき", places: [fs_("withGotoComment", "withGotoComment/{コメント}"), fs_("commentDetails", "commentDetails/{…}"), fs_("commentRoom", "commentRoom/{…}")],
    ends: "コメントは退会で消す。やりとりの部屋は残ることがある", policy: "1（2）・7", code: ["app:touringSpotShare/biketeilen_firebase/bikeCommentViewController.swift"] },
  { id: "plans", area: "spots", name: "ツーリングプラン・スタンプ", what: "プランの名前・日付・行き先、スタンプを押した場所と日時", when: "プランを作ったとき・チェックインしたとき", places: [fs_("users", "users/{uid}/touringPlans・stamps")], ends: "プランを消す。退会で消す", policy: "1（3）・3", code: ["app:touringSpotShare/TouringPlanDetailView.swift"] },
  { id: "selected-spots", area: "spots", name: "選んだスポットの一覧の控え", what: "スポットの詳細などから選んで並べたスポットの一覧（以前からあるルート用の一覧）", when: "ログインしている人が、一覧の中身を変えたとき（自動で送る）", places: [fs_("selectedLocationBackup", "selectedLocationBackup/{uid}"), st("selectedLocationBackup", "selectedLocationBackup/{uid}.json")], ends: "退会で消す", policy: "7", code: ["app:touringSpotShare/locationDetail.swift"] },
  { id: "image-moderation", area: "spots", name: "画像の確認の印", what: "不適切かもしれない画像の場所と、判断", when: "写真が上がったとき、関数が Google の画像の判定に渡す", places: [fs_("image_moderation", "image_moderation/{画像}"), { kind: "external", path: "Google Cloud Vision" }], ends: "判断の記録として残す", policy: "5", code: ["web:functions/imageModeration.js"] },

  // ---- アカウント・購入・連絡 ----
  { id: "profile", area: "account", name: "プロフィール・バッジ・フォロー", what: "ユーザー名、画像、紹介文、バッジ、フォロー、通知の宛先", when: "登録・変更したとき", places: [fs_("userInfo", "userInfo/{uid}"), st("userIcon", "userIcon/…"), { kind: "auth", path: "Firebase Authentication（メールアドレス・パスワード）" }], ends: "退会で消す", policy: "1（1）・3", code: ["app:touringSpotShare/Auth/AccountDeletion.swift"] },
  { id: "subscription", area: "account", name: "有料プランと友だち紹介", what: "プランの種類・期限、紹介の特典の記録、お試しの指定（開発者がその人を無料・Plus・Pro として使わせる印）", when: "購入・復元したとき、紹介した人が条件を満たしたとき、開発者が切り替えたとき", places: [fs_("subscriptions", "subscriptions/{uid}"), fs_("referralRewards", "referralRewards/{uid}"), fs_("referralRewardEvents", "referralRewardEvents/{紹介された人}")], ends: "退会で、関数が消す", policy: "1（4）", code: ["app:touringSpotShare/subscView/SubscriptionStateManager.swift", "web:admin/lib/testTier.js", "web:functions-auth/deletedUserCleanup.js"] },
  { id: "notification", area: "account", name: "アプリの中のお知らせ", what: "誰が誰に何をしたか（いいね・フォロー・コメント）", when: "相手に知らせるとき", places: [fs_("pushNatification", "pushNatification/{知らせ}")], ends: "自分が出した分は退会で消す", policy: "2", code: ["web:firestore.rules"] },
  { id: "block", area: "account", name: "ブロックと通報", what: "ブロックした人とされた人、通報の内容", when: "ブロック・通報したとき", places: [fs_("blockList", "blockList/{ブロック}"), fs_("reportInf", "reportInf/{通報}")], ends: "通報は退会後も残すことがある。ブロックの記録は退会の処理に入っていない", policy: "1（2）・7", code: ["app:touringSpotShare/User/BlockedUsers.swift"] },
  { id: "inquiry", area: "account", name: "お問い合わせ", what: "件名・本文・やりとり・添えた画像", when: "お問い合わせを送ったとき", places: [fs_("inquiry", "inquiry/{件}"), fs_("inquiryDetail", "inquiryDetail/{文}"), st("inquiryDetailImage", "inquiryDetailImage/…")], ends: "退会後も残すことがある", policy: "1（2）・7", code: ["app:touringSpotShare/biketeilen_firebase/inquiryListFormViewController.swift"] },
  { id: "feedback", area: "account", name: "アプリへの意見", what: "意見の文章、短い質問への答え", when: "意見を送ったとき", places: [fs_("user_feedback", "user_feedback/{意見}"), fs_("micro_feedback", "micro_feedback/{答え}")], ends: "対応の記録として残す", policy: "1（2）", code: ["app:touringSpotShare/biketeilen_firebase/MicroFeedbackView.swift", "web:public/dev/feedback.html"] },
  { id: "deleting", area: "account", name: "以前の退会の予約", what: "退会を予約した人のID", when: "いまの版は書かない", places: [fs_("user_deleting_scheduled", "user_deleting_scheduled/{予約}")], ends: "残っている分は手で消す", policy: "—", code: ["app:touringSpotShare/accountDeactivationView.swift"] },
  { id: "web-usage", area: "account", name: "Web の使われ方の計測", what: "開いたページ、人が触ったか、押したボタン・選んだ条件・開いたスポットやおすすめ道路・結果（できた／できなかった）、エラーの起きたページと行、おおまかな地域", when: "公開サイトを使っている間", places: [{ kind: "ga4", path: "page_view・web_first_action・web_action・web_error・view_spot・app_store_click ほか" }],
    ends: "Google アナリティクスの決めた期間", policy: "1（5）・5", use: "打った文字・場所・名前・メールは送らない。利用者の ID は住所からも外す。手元のサーバと開発者のブラウザ（?noanalytics=1）は除く。まとめは毎週の報告（/stats）",
    code: ["web:public/analytics.js", "web:admin/lib/webActions.json", "app:tools/stats/webuse.py"] },

  // ---- 配信しているデータ ----
  { id: "road-data", area: "master", name: "おすすめ道路のデータ", what: "道の形・札・車線・曲がり具合・有料かどうか", when: "調整ツールから県ごとに配信", places: [fs_("road_recommend", "road_recommend/_index"), st("Json", "Json/road_recommend/*.json"), device("Documents/road_recommend_<県>.json（取り寄せた写し）")],
    ends: "配信すると、アプリが次に開いたときに取り直す", policy: "—", code: ["app:touringSpotShare/saveRoute/RoadRecommendStore.swift", "web:admin/importRoadRecommend.js"] },
  { id: "restrictions", area: "master", name: "通行規制", what: "二輪の規制の場所・時間・排気量、冬季閉鎖", when: "調整ツール・開発用ページから配信", places: [fs_("road_restrictions", "road_restrictions/{県}")], ends: "配信で書き直す", policy: "—", use: "経路サーバが1日1回読む", code: ["web:admin/importRestrictions.js", "app:touringSpotShare/saveRoute/nav/RoadRestrictionStore.swift"] },
  { id: "road-names", area: "master", name: "道の名前と升目の道路データ", what: "道の名前の一覧、県の境、升目ごとの道路（走った道の名前を出す）", when: "開発者が作って配信", places: [fs_("road_names", "road_names/_index"), fs_("grids_metadata", "grids_metadata/{升目}"), fs_("grids_metadata_empty", "grids_metadata_empty/{升目}"), fs_("grid_boundaries", "grid_boundaries/{升目}"), st("grids_empty", "grids_empty/…"), st("grid_boundaries.csv", "grid_boundaries.csv")],
    ends: "配信で書き直す", policy: "—", code: ["app:touringSpotShare/saveRoute/RoadNameInventoryStore.swift", "web:admin/importRoadNames.js"] },
  { id: "nav-readings", area: "master", name: "ナビの読み替えと声", what: "地名・道の名前の読み、声を作る部品", when: "管理ツールから配信", places: [fs_("nav_readings", "nav_readings/current"), st("voicevox", "voicevox/…")], ends: "配信で書き直す", policy: "—", code: ["web:admin/public/nav-readings.html", "app:touringSpotShare/saveRoute/nav/NavSpokenReading.swift"] },
  { id: "rally-master", area: "master", name: "スタンプラリーと道の駅の一覧", what: "ラリーの内容と場所、道の駅の一覧の版", when: "管理ツールから配信", places: [fs_("stampRallies", "stampRallies/{ラリー}"), fs_("MicinoEki", "MicinoEki/{版}")], ends: "配信で書き直す", policy: "—", code: ["web:admin/importRallies.js"] },
  { id: "blog", area: "master", name: "ブログ", what: "記事・画像・閲覧数・いいねの数", when: "開発者が書いたとき。閲覧数だけは誰が開いても増える", places: [fs_("blog_posts", "blog_posts/{記事}"), st("blog_images", "blog_images/…"), st("blog_thumbnails", "blog_thumbnails/…")], ends: "開発者が消す", policy: "—", code: ["web:functions/blogSchedule.js"] },
];

/** 規則と合わせた表（画面に渡す形）。@param rules lib/accessRules.js の loadRules() */
function withAccess(rules, { levels }) {
  return ROWS.map((row) => ({ ...row, places: row.places.map((p) => {
    const entries = rules[p.kind] && rules[p.kind].get(p.name);
    if (!entries) return p;
    const conditions = entries.flatMap((e) => e.allows.map((a) => ({ path: e.path, ops: a.ops.join("・"), condition: a.condition })));
    return { ...p, ...levels(entries), conditions };
  }) }));
}

/** 規則にあるのに表に無い置き場・表にあるのに規則に無い置き場 */
function gaps(rules) {
  const out = { missing: [], unknown: [] };
  for (const kind of ["firestore", "storage"]) {
    const listed = new Set(ROWS.flatMap((r) => r.places.filter((p) => p.kind === kind).map((p) => p.name)));
    for (const name of rules[kind].keys()) if (!listed.has(name)) out.missing.push(`${kind}:${name}`);
    for (const name of listed) if (!rules[kind].has(name)) out.unknown.push(`${kind}:${name}`);
  }
  return out;
}

module.exports = { CHECKED_AT, FLOWS, NOTES, AREAS, ROWS, withAccess, gaps };
