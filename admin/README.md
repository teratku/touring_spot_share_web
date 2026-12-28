# スタンプラリー 管理ツール 操作マニュアル

開発者がローカルでスタンプラリーを作成・投入・運用するためのツール一式。
設計の詳細は iOS 側の `touringSpotShare/STAMP_RALLY_DESIGN.md`（§11〜§13）を参照。

---

## 0. 準備

```bash
cd touring_spot_share_web/admin
npm install            # firebase-admin / express
```

**認証**（全ツール共通）。どちらか：
- `gcloud auth application-default login`（ADC・推奨／鍵ファイル不要）
- もしくは Firebase コンソール → プロジェクト設定 → サービスアカウント → 秘密鍵を `admin/serviceAccount.json` に保存（`.gitignore` 済み）

> ⚠️ いずれも **本番 Firestore（project: biketeilen）に読み書き**します。書き込み系は必ず `--dry-run` で確認してから。

---

## 1. ローカル作成サーバ（ビルダー）

```bash
node server.js          # → http://127.0.0.1:4317（ローカル専用）／npm run serve でも可
```

ブラウザで `http://127.0.0.1:4317` を開くと **手元のツールの入口**（2026-12-26 から。前はラリービルダーが開いた）。
ラリービルダーは `http://127.0.0.1:4317/rally`（地図ベース。Vue3 + Google Maps）。

### 入口・数字・文書・データの扱い（読むだけ。本番のデータも読まない）

| 画面 | 中身 | 直す場所 |
|---|---|---|
| `/` | 手元のツール・別に動かすサーバ（動いているか）・ターミナルの道具の一覧 | `lib/localTools.js` |
| `/stats` | 数値解析の結果。「週の数字」（精査の要点・週ごとのグラフ・新しい人の流れ・ストア・検索順位・動画）と「おすすめ道路」（全国と県ごとの集計・分かれ方・上位の道） | 週: アプリの repo の `tools/stats/weekly.py`（`series`）／道: `lib/roadStats.js` |
| `/docs` | アプリと Web の文書（.md・PDF）を読む・探す。最初に出るのは `UPDATE_HISTORY.md`（更新履歴）。作業のコツは `TIPS.md`。**ファイルをその場で読む**ので、元を直せば変わる。アプリの文書は、いま開いているブランチのもの | 読む場所は `lib/localDocs.js` の `SOURCES` |
| `/data` | データの扱い（何を・いつ・どこに置き、誰が読めて、いつ消えるか）。読める人は `firestore.rules`・`storage.rules` から作る | `lib/dataHandling.js` |

- ⚠️ **`public/`（公開サイト）へ移さないこと。** 方針や数字の報告が公開される
- ⚠️ `SOURCES` に `promo/out` をフォルダごと足さないこと（鍵が入っている）。報告（`stats/reports`）と季節の控えだけを読む
- ⚠️ **`/stats` で数え直さないこと。** 週の数字は `weekly.py series` が、毎週の報告と同じ関数で計算する（別に書くと食い違う）。
  数字を足すときも `weekly.py` の `series_data` に足す。取り直しは `python3 -B tools/stats/weekly.py fetch`（アプリの repo で）
- 画面を足したら `lib/localTools.js` に、規則に置き場を足したら `lib/dataHandling.js` に書く（書き忘れるとテストが落ちる）。
  データの扱いを変えたら、プライバシーポリシーも確かめる
- テスト: `node --test test/localPortal.test.js test/localStats.test.js test/dataHandling.test.js test/markdown.test.js`

### 公開サイトの使われ方の記録（2026-12-27）

公開サイトで「どこを押したか・できたか・どこでつまずいたか」を Google アナリティクスに送る。まとめは毎週の報告の「## Web」と `/stats`。

- 送る所は `public/analytics.js` だけ。ページには `data-track="名前"`（押した・選んだ）か `TSSAnalytics?.action('名前', { choice, result })` を書く
- **名前を足したら `lib/webActions.json` に日本語と段階（find 探した・open 中身を見た・next 次に進んだ・other）を書く。** 書き忘れるとテストが落ちる
- ⚠️ **打った文字・場所・名前・メール・エラーの文を渡さないこと**（プライバシーポリシー 1（5）に「含めない」と書いてある）
- ⚠️ 送る項目は `placement`・`choice`・`result`・`source` だけ（GA4 に登録済みの名前。ほかの名前は登録するまで読めない）
- ⚠️ `analytics.js` を変えたら、全ページと `functions/blog-detail-template.html`・`assets-src/guide/build.py` の `?v=` を上げる（1年キャッシュ）
- ログイン画面は安全のための設定で計測のプログラムを読めないので、控えて次のページで送る（`<html data-analytics="carry">`）
- 人と自動の巡回は `web_first_action`（人が触った印）で分ける。海外の巡回が多いので、報告は日本だけを数える
- テスト: `node --test test/webAnalytics.test.js`

### ある人を「無料」「Plus」「Pro」として使わせる（お試しの指定・2026-12-26）

`http://127.0.0.1:4317/user-lookup.html` で切り替える。強制で上位にしている人に、加入していない人の使い心地を試してもらうため。

| 指定 | どうなるか |
|---|---|
| 指定なし | 名簿の人（`InternalUsers`・`INTERNAL_USER_IDS`）は Pro、ほかの人は実際の加入どおり（今までと同じ） |
| 無料 | 加入していない人と同じ。ストアの版では、開発者向けの表示も隠れる |
| Plus・Pro | 加入していなくても、その段として使える |

- 置き場は `subscriptions/{uid}.testTier`。⚠️ **本当に加入している分より下がらない。** 加入そのもの（`tier`・期限）には書かない
- 書けるのは、この画面（admin SDK）と、開発者のアカウントで開いたテスト用ビルドのアプリ（設定 → サブスクの切り替え）だけ（`firestore.rules`）
- アプリは 2.7.2 の次の版から効く。前の版は指定を見ない。開き直すか、前に出したとき（60秒に1回まで）に変わる
- 決め方は3か所で同じにする: `service/lib/webAccess.js` の `effectiveTier`・`public/subscription.js`・アプリの `SubscriptionTestTier.swift`
- テスト: `node --test test/testTier.test.js ../service/test/webAccess.test.js`／規則: `test-rules/testTier.rules.test.mjs`

### ビルダーでできること
- **ラリー情報**フォーム：rallyId / 名前 / テーマ / エリア / **都道府県**（選ぶと県別チャレンジに・region自動）/ 期間 / **季節(activeMonths)** / バッジ / 称号。
- **対象スポットの追加（5経路・マーカークリックで情報＋操作の InfoWindow）**
  - 🔵 **アプリ保存スポット**（青点。名前/住所で絞り込み。1週間キャッシュ＋新着のみ差分取得で読取最小化）
  - 🟢 **Web検索**（地名・施設名 → Nominatim で正確座標）
  - 🟣 **県データ**（「県データ読込」。手動追加はマゼンタ）
  - ⭐ **おすすめ**（「⭐おすすめ」読込。著名観光地。手動追加も）
  - 🟠 **地図クリック**（「地図クリックで地点追加」ON で任意地点 → 対象/県データ/おすすめへ）
- **InfoWindow**：マーカークリックで画像/名前/住所/座標＋[対象に追加]/[県+]/[⭐おすすめ+]（対象は[削除]）。
- **対象の編集**：名前編集・並べ替え（↑↓）・削除（✕）。
- **保存**：「Firestoreへ保存（upsert）」＝検証して `stampRallies` へ／「JSONダウンロード」。
- **既存ラリーの読込/複製/上書き**：右上「既存ラリーを読込」。
- **ラリー管理**：右上「🗂 管理」→ 一覧（状態フィルタ）で **編集／稼働・停止・終了／アーカイブ（論理削除・推奨）／完全削除（物理・確認必須）**。
- **県データ/おすすめ管理**：地図下パネルで名前編集・✕削除 →「更新」（PUT）。Web結果の「県+」「⭐+」でも蓄積。

> エンドポイントを追加・変更したら **server を再起動**。

---

## 2. ラリー定義（JSON）と投入

### スキーマ（1ラリー）
| キー | 必須 | 説明 |
|---|---|---|
| `rallyId` | ✓ | 一意ID。**年度内で固定・再利用しない**。ファイル名と揃えると管理しやすい |
| `name` / `theme` | ✓ | 表示名 / テーマ（michinoeki, zekkei, hanto, island, onsen, extreme, recommend…） |
| `fiscalYear` | ✓ | 年度(整数, 4/1〜3/31)。**フォルダ名 `--year` と一致必須** |
| `startAt` / `endAt` | ✓ | ISO8601（例 `2026-04-01T00:00:00+09:00`）。`startAt < endAt` |
| `targets[]` | ✓ | 対象スポット配列（1件以上） |
| `activeMonths` / `season` | 任意 | 季節限定。`[6,7,8]` または `"夏"`（空/未指定=通年） |
| `category` / `prefecture` | 任意 | `"standard"`(既定)/`"prefecture"` ＋ 県名（県別チャレンジ） |
| `region` / `description` / `coverImageURL` | 任意 | `coverImageURL` は URL手入力のほか、**「🎨生成」ボタン**でラリー情報からカバー画像をCanvas生成できる（プレビュー→画像DL／💾サーバ保存）。「💾サーバ保存」は `public/images/rallies/{rallyId}.jpg` に書き出し、URLを `https://biketeilen.web.app/images/rallies/{rallyId}.jpg` に自動設定（`firebase deploy` で反映） |
| `rewardBadgeId` / `completionTitle` | 任意 | 完了報酬・称号 |

### target
| キー | 必須 | 説明 |
|---|---|---|
| `targetId` | ✓ | ラリー内で一意。**年度内で変更しない**（変更するとユーザーのスタンプ紐付けがズレる） |
| `name` | ✓ | スポット名 |
| `lat` / `lng` | ✓ | 緯度経度（チェックインの300m判定に使用） |
| `order` | 任意 | 表示順（無ければ配列順） |
| `spotId` | 任意 | 既存スポット（`imagedownload` の docID）。あると重複を避けられる |
| `address` / `imageURL` | 任意 | |

- 季節キーワード：`通年/春/夏/秋/冬`・`all/spring/summer/autumn/winter`（importRallies が月へ展開）。
- `_note` などアンダースコア始まりキーは投入時に無視（メモ用）。

### 投入
```bash
node importRallies.js --year 2026 --dry-run     # 検証のみ（rallies/2026/*.json／1件でも不正なら中断）
node importRallies.js --year 2026               # 本番へ upsert（set merge:true）
node importRallies.js --file path/to/one.json   # 単体
```
- `importRallies` は `status` を書かない＝運用状態は後述の `setRallyStatus` 管理。**再投入で停止が解除されない**。
- 改訂も同じスクリプトで反映（既存フィールドを保ちつつ更新）。

---

## 3. 県別ラリーの一括生成

### 3-1. 各県の最東西南北（四端）
```bash
node genPrefectureRallies.js
# → generated/prefecture-extreme-2026/<romaji>-extreme-2026.json（47本）
```
- 出典：国土地理院の都道府県東西南北端点（DMS→十進）。
- 到達不能点は OVERRIDES で代替（北海道N/E=宗谷/納沙布、東京=雲取山/葛西臨海/城南島/高尾山、島根N=隠岐の島町）。
- 北海道の南西端（離島）は要差し替えフラグ。`_note` 参照。

### 3-2. 各県のおすすめスポット（データ参照・一気通貫）
```bash
# 1) おすすめスポットデータを生成（著名地名を Nominatim でジオコーディング）
node savePrefectureRecommend.js
#    lib/prefectureRecommendSeed.js（県別の著名スポット名）→ data/prefecture-recommend/<romaji>.json
#    ※「名前 県名」でヒットしなければ「名前」単独で再検索。手動追加(manual)はマージ保持。約5分。
# 2) データからラリーJSONを生成
node genPrefectureRecommend.js
#    data/prefecture-recommend/ を読んで → generated/prefecture-recommend-2026/<romaji>-recommend-2026.json
```
- 座標は地図サービス由来。**ビルダーの⭐おすすめで編集 → genPrefectureRecommend を再実行**で反映（一気通貫）。
- スポットを増やす：`lib/prefectureRecommendSeed.js` に名前を追記 → 1) を再実行。

### 3-3. 県別ラリーの投入
```bash
for f in generated/prefecture-extreme-2026/*.json;   do node importRallies.js --file "$f"; done
for f in generated/prefecture-recommend-2026/*.json; do node importRallies.js --file "$f"; done
```
> `generated/` は `rallies/<year>/` の外＝`--year` 一括投入に含まれない（誤投入防止）。

### 3-4. 座標の精緻化フロー
1. 投入 → 2. ビルダー「既存ラリーを読込」→ 3. ズレた対象を✕削除し Web検索/県データ/地図クリックで正しい地点を追加 → 4.「Firestoreへ保存（upsert）」。

---

## 4. 県別スポットデータ（ビルダーの素材）

```bash
node savePrefectureData.js
# アプリの imagedownload を県別(administrative)に集約 → data/prefecture-spots/<romaji>.json
```
- 各スポットに `source`：`app`（アプリ由来）/ `manual`（ビルダー手動追加）。
- **再実行してもアプリ最新を取り込みつつ、手動追加(`manual`)はマージ保持**。
- ビルダー「県データ読込」で 🟣 表示 → クリックで対象に。Web結果「県+」「対象を県データに保存」で蓄積。
- ⚠️ アプリ由来(`app`)の編集/削除は再実行で元に戻る（恒久にしたい名所は手動追加が確実）。

### 4-2. おすすめデータ（県データと並列・dataset=recommend）
- `data/prefecture-recommend/<romaji>.json`（生成元: §3-2）。ビルダー「⭐おすすめ」で読込（金色）→ クリックで対象に。
- `source`: `curated`（シード）/ `manual`（ビルダー追加）。`savePrefectureRecommend.js` 再実行で manual はマージ保持。
- 県データ(spots)とおすすめ(recommend)は**同一 API の dataset 違い**（§6）。Web結果「⭐+」「⭐おすすめ管理」で編集。

---

## 5. ラリーの停止・削除・季節

```bash
node setRallyStatus.js --list [--year 2026]                 # 状態一覧
node setRallyStatus.js --rally <id> --status paused          # 一時停止（再開可）
node setRallyStatus.js --rally <id> --status active          # 再開
node setRallyStatus.js --rally <id> --status ended --end-now # 終了（endAtもnow）
node setRallyStatus.js --rally <id> --status archived        # 論理削除（=削除）
node setRallyStatus.js --year 2026 --status paused           # 年度一括
# どれも --dry-run 可
```
- status: `active`/`paused`/`ended`/`archived`。**獲得スタンプ・バッジ・称号は剥奪しない**。物理削除はしない。
- 季節は **コンテンツ**（JSON の activeMonths/season）。シーズン外は一覧に残り「受付終了/淡色」表示。

---

## 6. API リファレンス（server.js / 127.0.0.1）

| メソッド | パス | 用途 |
|---|---|---|
| GET | `/` `/stats` `/docs` `/data` | 入口・数字・文書・データの扱い（home.html・stats.html・docs.html・data.html） |
| GET | `/api/local/home` `docs` `doc?id=` `doc-search?q=` `doc-file?id=&path=` `data` `stats` `stats/reports` `stats/notes?week=` `stats/season?week=` `road-stats` | 上の画面の中身（読むだけ・127.0.0.1／localhost で開いたときだけ） |
| GET | `/rally` | ラリービルダー（rally-builder.html） |
| GET | `/api/spots?limit=` | アプリ保存スポット（imagedownload） |
| GET | `/api/geocode?q=` | Web地名検索（Nominatim・日本限定） |
| GET | `/api/prefectures` | 県マスタ（name/romaji/region＋県データ/おすすめ件数） |
| GET·POST·PUT | `/api/prefecture-data/:dataset/:romaji` | 県別データ（dataset=`spots`\|`recommend`）取得/追加/全置換 |
| GET·POST·PUT | `/api/prefecture-spots/:romaji` | 上記 `spots` の互換エイリアス |
| GET | `/api/rallies?year=` | 既存ラリー一覧 |
| GET | `/api/rally/:id` | 1ラリー取得（編集/複製） |
| POST | `/api/rally` | 検証して stampRallies へ upsert |
| POST | `/api/rally/:id/status` | 状態変更（active/paused/ended/archived。ended は endNow で endAt=now） |
| DELETE | `/api/rally/:id` | 物理削除（通常は status=archived 推奨） |
| GET | `/api/restrictions/roads-at?lat=&lng=&radius=&prefecture=` | 指した点のまわりの道路を手元のCSVから組み立てて返す（索引不要） |
| GET | `/api/restrictions/route?fromLat=&fromLng=&toLat=&toLng=` | 両端をつないだ線を返す（手元のCSVを道路網として辿る） |
| POST | `/api/rally-cover/:rallyId` | 「🎨生成」のカバー画像（`{dataUrl}` JPEG/PNG base64）を `../public/images/rallies/{rallyId}.jpg` へ書き出し |

> ⚠️ `/api/rally-cover`・`/api/rally/:id/status`・`DELETE /api/rally/:id` は新規エンドポイント。**server.js を再起動**してから使うこと。

### 利用者の好みと行き先（`/riders`・開発者だけ・本番を読むだけ）

| メソッド | パス | 用途 |
|---|---|---|
| GET | `/riders` | 画面（riders.html）。地図に行き先の集まり（約11kmの升目）、全体の合計、札・おすすめポイント・近くの道・県の分布、利用者ごとの好み |
| GET | `/api/riders/insights?refresh=1` | 投稿・スポット配下のいいね・口コミ・プラン・選んだ記録（user_taste）を読んで集計（1時間覚える。`refresh=1` で読み直し） |

- ⚠️ **誰かは出さない。** uid・名前・メールは返さず、活動の多い順の番号（利用者 #1…）だけ
- 好みの決め方はアプリ（`RiderSignals.swift`）と同じ（`lib/riderInsights.js`。重み: 投稿・プラン 1.0／★4以上の口コミ 0.8／いいね 0.6／選んだ記録は回数）。片方だけ変えない
- 投稿の「近くの道」は、この画面では道の種類だけを使う（アプリは配信データから道を引き当てて札・曲がり具合まで使う）

### 未知のスポット（`/unknown`・開発者だけ・本番を読むだけ）

定義はアプリの repo の `docs/unknown-spots-definition.md`。利用者の判断（2026-11-06）: B（アプリにとって未知・OSM から）を本命・A（自分にとって未知）も一緒・通り過ぎたは未知のまま。まずはこの画面で開発者だけが確かめる。

| メソッド | パス | 用途 |
|---|---|---|
| GET | `/unknown` | 画面（unknown-spots.html）。種類ごとの数（未知・投稿済み・道が遠い・手がかりなし）、地図に未知の候補（近いものは数の丸にまとめる・markerclusterer）、外した候補を灰色で、A の一覧 |
| GET | `/api/unknown/spots?refresh=1` | `data/unknown-spots.json` の候補をアプリの投稿・おすすめ道路と比べて判定（1週間覚える。候補を作り直すと読み直す） |
| GET | `/api/unknown/others?uid=` | A: その人の投稿から 300m 以内に無い、ほかの人の投稿 |

- 候補は OSM から作る（OSM を焼き直したら作り直す。日本全体で約20分・メモリ約9GB。⚠️ osmium の CLI は動かないので pyosmium）:
  `python3 -B admin/buildUnknownSpots.py ~/Downloads/japan-260823.osm.pbf admin/data/unknown-spots.json`
- 判定は `lib/unknownSpots.js`（投稿から 300m＋広い地物は形の大きさ・車の通れる道のそば・立入禁止でない・wiki／文化財／展望所・滝・峠・岬／おすすめ道路 1km のどれか）。投稿は毎日増えるので候補のファイルに焼き込まない
- 画面に「© OpenStreetMap contributors」を出す（ODbL）
- A の「寄った」（走行記録で 150m に 5分）は端末の中にしか無いので、ここでは見ない（アプリで作るときに端末の中で比べる）

### 走った人の声（`/api/roads/feedback`・開発者だけ・本番を読むだけ）

アプリの「走った道の感想」（`RoadFeedback.swift`。記録を保存した日の夜20時に通知で聞く）が `road_feedback` に書いたものを、道ごとにまとめる。

| メソッド | パス | 用途 |
|---|---|---|
| GET | `/api/roads/feedback?refresh=1` | 道ごとの声（また走りたい・ふつう・いまいちの人数、札・注意の人数、新しいひとこと5件）。1時間覚える |

- 調整ツール（road-builder）の一覧の印「🗣人数」・絞り込み「走った人の声」・編集パネルの「走った人の声」に出す
- ⚠️ **札は人が採用する**（編集パネルの札のボタンで付ける。声から自動では付けない。利用者の判断 2026-10-08）
- ⚠️ 誰が書いたかは返さない（`lib/roadFeedback.js`）。道の鍵は開発者の評価（`road_reviews`）と同じ形（`/` → `_`）
- `/riders` の合計に「道の感想」「感想を答えた人」を出す（どれくらい答えてもらえているか）

### 画像の確認（`/moderation`・開発者だけ・本番を読み「問題なし」だけ書く）

| メソッド | パス | 用途 |
|---|---|---|
| GET | `/moderation` | 画面（moderation.html）。セーフサーチで印が付いた画像（ぼかして出し、押すと見える）と、その写真を使っている投稿 |
| GET | `/api/moderation/pending` | まだ判断していない印（`image_moderation` の status: pending）。中身は `lib/moderationReview.js` |
| POST | `/api/moderation/ok` | `{id}` に「問題なし」（status: ok）を付ける。⚠️ ID は「images%2Fa.jpg」の形なので URL ではなく本文で渡す |

- 印は関数 `moderateUploadedImage`（`functions/imageModeration.js`）が付ける。投稿の写真（images/）とプロフィール画像（userIcon/）だけ
- 印の基準: 成人向け・暴力は LIKELY 以上、きわどい・医療は VERY_LIKELY だけ（海辺の写真などで印だらけにしない）
- ⚠️ 画像は消さない（利用者の判断 2026-10-07: 開発者が判断する）。消すときは今までの手順で

---

## 7. ファイル構成

```
admin/
  server.js                      ローカル作成サーバ
  public/home.html・stats.html・docs.html・data.html・portal.css   入口・数字・文書・データの扱い（lib/localPortal.js）
  public/rally-builder.html      ビルダーUI（Vue3 + Google Maps）
  lib/rallyValidation.js         ラリー検証（共用）
  lib/prefectures.js             県メタ（romaji/region・共用）
  lib/prefectureRecommendSeed.js おすすめ著名スポット名（シード）
  importRallies.js               ラリー投入
  setRallyStatus.js              状態管理（停止/削除/年度一括）
  genPrefectureRallies.js        県別 最東西南北 生成
  genPrefectureRecommend.js      県別 おすすめ 生成（data/prefecture-recommend/ 参照）
  savePrefectureData.js          県データ保存（アプリ由来 imagedownload）
  savePrefectureRecommend.js     おすすめ保存（シード名→ジオコーディング）
  rallies/<year>/*.json          ラリー定義（テーマ別・四極など）
  generated/prefecture-*/        生成された県別ラリー（投入待ち）
  data/prefecture-spots/         県データ（アプリ由来＋手動）
  data/prefecture-recommend/     おすすめ（著名＋手動）
```

---

## 8. アプリ側の表示

- 実績タブ → **「スタンプラリー」**（標準：テーマ別・四極）。履歴（年・月別）/どこ行こ/Web公開トグル。
- 実績タブ → **「都道府県別チャレンジ」**（`category:"prefecture"`：地方チップ→県カード→詳細の地図）。
- Web 公開：`user.html?id=<uid>` で年度別の獲得数（本人が公開設定時）。

---

## 9. 年度切替

新年度フォルダ（例 `rallies/2027/`）に JSON を足して `--year 2027` で投入。生成器は `FY` を変更。
**過去年度のマスタは削除しない**（ユーザーの過去スタンプ閲覧のため読取可のまま）。

---

## 10. 注意

- server は **127.0.0.1 のみ**。公開しない。`POST/PUT` は本番 Firestore／ローカルファイルへ書き込む。
- `node_modules` / `serviceAccount.json` は `.gitignore` 済み。`data/`・`generated/` は生成物（コミット要否は運用判断）。
- Nominatim は低頻度利用（ボタン/Enter実行のみ）。

---

## 11. ローカルでブログを確認する（本番とテスト環境の差異を無くす）

`blog-detail.html`（`functions/blogSSR`）は記事本文の他に `imagedownload`（スポット）/
`shared_routes`（ルート）も読んで `{{spot:xxx}}` 等の埋め込みカードを描画する。
Firestoreエミュレータは空データで起動するため、そのままだと本番と表示が食い違う
（記事が「見つかりません」になったり、埋め込みが展開されず生テキストのまま出たりする）。

### 手順

```bash
# 1) エミュレータを「永続化あり」で起動（初回のみ --import 先が無くてもエラーにならない）
cd admin && npm run emulators
#   実体: cd .. && firebase emulators:start --import=./admin/emulator-data --export-on-exit

# 2) 別ターミナルで、本番の blog_posts と、記事が参照する spot/route だけをローカルへ同期
cd admin && npm run sync-blog-data
```

`--export-on-exit` により、Ctrl+C で終了するたびに `admin/emulator-data/`
（`.gitignore` 済み・コミットしない）へ自動保存され、**次回からは `npm run emulators`
だけでデータが復元される**（`sync-blog-data` の再実行は、本番に新しい記事/スポットを
追加した後だけでよい）。

`syncBlogTestData.js` は読み取りを本番Firestoreから行うだけで、**本番データへの書込みは一切行わない**
（書込み先は常にローカルエミュレータ）。
- 検証規則は `lib/rallyValidation.js` と `importRallies.js` のインライン版を**同一に保つ**こと。
- 公開前にテスト用 uid でアプリ表示・チェックイン・写真付与を確認。

---

# おすすめ道路（road_recommend）操作マニュアル

道路データから「走って楽しい区間」を**開発者のPCで一括生成して配信する**仕組み。
アプリ側は読むだけになるので、以前のように端末で毎回曲率を計算しない。

## 0. 元データ

`~/Documents/grid_csvs_japan_empty/`（4,587ファイル / 266MB / 0.1度グリッド）

⚠️ **`~/Downloads/python/` を使ってはいけない。** 列は豊富（`prefecture` / `city` を持つ）が
緯度 24.0〜36.0度ぶんしか無く、**北海道・東北6県・栃木・群馬・新潟・富山・石川の12県が
丸ごと欠けている**。いろは坂も草津も入らない。
全国側は列が `osm_id,name,highway,ref,geometry` の5つだけなので、
都道府県は座標から判定する（`lib/prefectureLocator.js`）。

## 1. 元データの確認（作り直すときは毎回やる）

```bash
cd admin
node buildRoadRecommend.js --audit            # 全国 25秒
node buildRoadRecommend.js --audit --limit 200 # 一部だけ見る
```

47県すべてに道路があるか、`highway` の分布、欠損率が出る。
**「❌ N県が欠けている」が出たら生成に進まないこと。**

## 2. 生成

```bash
node buildRoadRecommend.js --build                      # 全国 22秒 → data/road-recommend/*.json
node buildRoadRecommend.js --build --prefecture 栃木県   # 1県だけ試す
node --test test/                                       # 純粋関数のテスト
```

出力に必ず目を通すところが2つある。

- **信号の分布** … 「振り切れ」が2割を超えたら `lib/funSegments.js` の `NORMALIZERS` を
  90パーセンタイル付近へ直す。振り切れていると上位の点数が潰れて順位がつかない。
- **既知の道の順位** … いろは坂・妙義・美ヶ原などが上位に来ているか。
  来ていなければ重みか区間の切り出しが間違っている。
  ⚠️ 正解リストは **OSM に載っている名前**で書くこと。「椿ライン」「ヤビツ峠」「麦草峠」
  「金精道路」「霧降高原道路」はいずれも名前として存在しない（椿ラインは正式名の
  「湯河原箱根線」で入っている）。通称で書くと、取れているのに「抜き出せていない」と出る。

## 3. 配信

**画面からやる場合**（1県ずつ・おすすめ）

`/roads` の右上「配信…」→ **下見**（書き込まない）で中身を確かめ、通ったら
**本番に配信する**。再生成から投入までまとめて走る。

- 未保存の調整があると止まる
- 下見が通るまで配信ボタンは押せない
- 実行ログをそのまま画面に出す
- 画面から `--all` は叩けない（誤爆すると全県ぶんユーザーが落とし直すため）
- 配信が終わっても、見ている県と地図の位置はそのまま（作り直した中身を読み直す）

**配信の記録**（直近どれを配信したか）

右上「配信の記録」で、本番へ配信したもの（おすすめ道路・通行規制）を新しい順に見られる。
「この県だけ」で絞れる。配信の確認画面の上にも「この県の前回の配信」が出る。

- 記録は `data/publish-log.jsonl`（1行1件）。**配信する本体**（`importRoadRecommend.js` /
  `importRestrictions.js`）が本番へ書き終えてから書くので、画面からでもコマンドからでも残る
  （「どこから」に 調整ツール／コマンド と出る）。下見は残らない
- 記録を始める前（2026-09-26 朝より前）の配信は入っていない。その朝の5県（群馬・栃木・埼玉・神奈川・千葉）は、
  世代が上がった日時（`road-generation.json`）から書き起こした（「世代から復元」）
- ⚠️ 画面の「配信の記録」は `server.js` を立て直さないと出ない（窓口 `/api/publish-log` が増えたため）

**コマンドからやる場合**

```bash
node importRoadRecommend.js --all                     # 検証のみ（既定・書き込まない）
node importRoadRecommend.js --prefecture 栃木県 --commit # 1県だけ投入
node importRoadRecommend.js --all --commit            # 全県投入
node importRoadRecommend.js --all --index-only --commit # 索引だけ作り直す
```

### 世代（generation）

**手で管理しない。** `--build` が中身のハッシュを見て、変わったときだけ +1 する
（`data/road-generation.json` に控えている）。

- 固定のままだと、調整を反映して再配信してもすでに落としたユーザーに永遠に届かない
- 毎回上げると47県ぶん 3.6MB をユーザー全員が落とし直す

同じ内容で `--build` を回し直しても世代は据え置かれる。調整を変えれば上がる。

- Storage `Json/road_recommend/<romaji>_v<generation>.json` … 本体（1県 80KB 前後）
- Firestore `road_recommend/_index` … 全県ぶんの世代表。**アプリはこれ1件だけ読む**
- Firestore `road_recommend/<romaji>` … 県ごとの明細（運用の確認用）

⚠️ `generation` を上げるとアプリのキャッシュが失効して再ダウンロードが走る。
**47県ぶん一斉に上げるとユーザー全員が落とし直す。** 更新は必要な県だけにすること。

`firestore.rules` に公開読み取りの行が要る（追加済み・デプロイは別途）。

```
match /road_recommend/{id} { allow read: if true; allow write: if false; }
```

## 4. 調整するとき

| 変えたいこと | 場所 |
|---|---|
| 重み（曲率・flow・長さ・道種） | `lib/funSegments.js` の `WEIGHTS` |
| 点数の伸び方 | `lib/funSegments.js` の `NORMALIZERS` |
| 区間の長さ・切り出し方 | `lib/funSegments.js` の `EXTRACT` |
| 対象の道種 | `buildRoadRecommend.js` の `TARGET_HIGHWAYS` |
| 配信するポリラインの粗さ | `buildRoadRecommend.js` の `OUTPUT_TOLERANCE_METERS` |
| 1県あたりの件数 | `--top`（既定150） |

⚠️ **スコアの式はここが「正」。** アプリ側（`RoadCurvinessScorer`）にも似た計算が残っているが、
そちらは配信が取れなかった県の受け皿でしかない。2か所で同じ式を維持すると必ずずれるので、
**アプリ側は直さない**。

## 5. いまの限界

- **ビーナスラインが118位**。29.9km・曲率435と数字は悪くないが、あの道の価値は見晴らしで、
  標高も景観もデータに無い。手動キュレーション層（`docs/road-weighting.md`）で持ち上げる想定。
- `popularity`（走行実績）は重み0.15の枠だけで **0固定**。Cloud Functions での集計が要る。
- `city` が無いので、区間の表示は県名までになる。

## 6. 手直しの画面（road-builder）

```bash
node server.js     # → http://127.0.0.1:4317/roads
```

### 画面の構成

左＝一覧 ／ 中＝地図 ／ 右＝編集パネル（常に見える）。

- **絞り込み** … 道路名で検索、「すべて／調整済み／評価あり／非表示」で切り替え、点数・長さ・曲率・名前・道の環境で並べ替え
- **地図** … その県の150区間すべてを描く。選択中は橙、押し上げ済みは緑、非表示は灰色。
  線をクリックしても選べる
- **キーボード** … <kbd>↑</kbd><kbd>↓</kbd> で選択を移動、<kbd>S</kbd> で保存
- 未保存の件数がヘッダに出る。保存せずに県を切り替えようとすると確認が入る

### 区間の手直し

行か地図の線を選ぶと、右のパネルで手直しできる。

| できること | 効果 |
|---|---|
| **点数の加算** | −10 / −5 / ＋5 / ＋10 のボタンか直接入力。ビーナスラインは +15 で118位→1位になった |
| **表示名** | OSM の名前が実感と違うとき（湯河原箱根線 → 椿ライン）。元の名前は残る |
| **ひとこと説明** | アプリの一覧に1行で出る |
| **札** | 絶景／ワインディング／快走／林道ぎみ／要注意 から選ぶか自由入力。アプリには2つまで出る |
| **一覧から外す** | 曲がってはいるが走って面白くない道を消す |
| **ストリートビュー** | 始点／中間／終点を選んで別タブで開く。実際に走らずに道の様子を確かめる |
| **道の形** | 「切り詰める」「先へ延ばす」。自動の切り出しが合っていないときに直す |

変更はその場で一覧と地図に反映される（保存はしない）。「保存」で
`data/road-overrides/<romaji>.json` に書かれる。
**⚠️ 保存しただけでは配信に反映されない。** `--build` → `--commit` まで回すこと。

調整は**道路名と場所**で紐づけてある（並び順の id ではない）。重みを変えて順位が動いても、
区間の切り出しが 3km 程度ずれても追随する。どの区間にも当たらなくなった調整は
一覧の上に警告が出て、まとめて削除できる。

### 道の環境（車道の幅・空き具合・信号・曲がり）

選んだ道の右のパネルに、4本の棒（広さ・空き具合・流れ・曲がり）と、道に沿ったグラフ、近くの投稿の写真が出る。
利用者の要望（2026-12-23）で足した。**調整ツールだけのもので、配信にもアプリにも入らない**
（設計書は app repo `docs/road-environment-plan.md`。2026-12-24 の判断）。

- 空き具合の段は**1日の台数**で決める（混雑度は添えるだけ）
- **棒の段**は、配信中のおすすめ道路の全国の並びを下から20%ずつに分けたもの。「上から12%」も出る（いちばん良い値と同じなら「最上位」。信号の無い道は全体の4割ある）。合計点は出さない
- **グラフ**はなぞると数字と地図の印が出て、押すとそこのストリートビューを開く。「大きく」で地図の下に広げる。
  濃い色＝位置まで合った数字、薄い色＝**路線の平均**（位置が合わなかった区間の平均。「この路線のどこか」までしか分からない）、斜線＝データなし
- **一覧**は「車道の広い順・空いている順・信号の少ない順・大型車の多い順」で並べ、印（狭・混・大・信）で絞れる。
  数字の無い道は後ろに置き、「印なし」に混ぜない（路線の平均しか無い道も同じ。並べ替えの数字には「約」を付ける）
- **道を足すとき**も、線が決まると足す前に棒が出る
- **荒さ**は使えるデータが無い。走った人の感想の「路面が荒い」の人数だけを出す

| 印 | 付く条件（`lib/roadEnv.js` の `flagsOf`） |
|---|---|
| 狭 | 車道 5.5m 未満が 300m 以上（位置まで合った区間だけで数える） |
| 混 | 混雑度の平均が 1.0 以上で、1日 3,000台以上（混雑度は細い道ほど大きく出るので台数でも見る） |
| 大 | 大型車が 20% 以上で、1日 1,000台以上 |
| 信 | 信号が 1.5か所/km 以上 |

数字のある長さが3割に満たない道は「データなし」にする。混・大・信の印は、路線の平均が主の道には付けない。

元のデータは道路交通センサス（令和3年度）。**2021年秋の平日の調べ**なので、休日の観光地の混み方は分からない。
⚠️ **出典の表示が要る**（公共データ利用規約 PDL1.0）。画面の下の「出典：…」を消さないこと。

作り直し（OSM の焼き直しのたび。全国で約25分）:

```bash
~/Documents/OSM道路データ更新/osm-env/bin/python -B buildRoadEnv.py \
    ~/Documents/OSM道路データ更新/valhalla/japan_files/japan.osm.pbf ~/Documents/OSM道路データ更新/census-csv --jobs 6
node buildRoadEnvLevels.js     # 段の物差し（data/road-env-levels.json）
```

### 車線（1車線・片側1車線・片側2車線以上）

道を選ぶと、右の編集パネルに「車線: 片側1車線（1車線の区間 5.1km）」と内訳が出る。**アプリと Web の札と同じ文**
（`public/roads-lib.js` の `laneLabel`）。上の「道の環境」と違い、車線は**アプリにも配信する**（区間の `lanes`）。
決め方は `lib/roadLanes.js` の頭と、アプリの repo の `docs/census-narrow-winter-plan.md` 4.5。

作り直し（OSM の焼き直しのたび。約75秒。上のセンサスの作り直しのあとに）:

```bash
~/Documents/OSM道路データ更新/osm-env/bin/python -B buildRoadLanes.py \
    ~/Documents/OSM道路データ更新/valhalla/japan_files/japan.osm.pbf data/road-lanes.csv
node --max-old-space-size=10000 buildRoadRecommend.js --build               # 全県の作り直し（約1分）
```

ここまでは手元だけ。アプリに届けるには、いつもどおり県ごとの配信が要る。

### 道の形を直す（切り詰める・延ばす）

自動生成は「曲がっている所」を機械的に切り出すので、
**面白いのは途中までなのに市街地まで入っている**／**峠の入口が少し足りない**
というズレが出る。編集パネルの「道の形」で直す。

- **切り詰める** … 線の上に**掴める点**（橙の丸）が出るので、残す範囲の始めと終わりを
  2回クリックする。点の無い場所を地図でクリックしてもよく、その場合は一番近い点が選ばれる。
  消す範囲ではなく「**残す範囲**」を指す作りにしてある（真ん中を消すと線が2本に割れて
  1区間として扱えなくなるため）
  - 点は最大40個まで。多い線は間引くが、**両端は必ず出す**（端ちょうどで切れないと
    必ず余るか足りないかになる）
  - 1つ目に選んだ点は色が変わる。選び終わるか別の道を選ぶと点は消える
- **先へ延ばす** … 「**始点側へ延ばす**」「**終点側へ延ばす**」でどちらの端から延ばすかを決め、
  どこまで延ばすかを地図でクリックする。手元のCSVの道でつないだ線を**紫で下見**として出し、
  「この形で延ばす」を押して初めて当たる
  - 延ばす端には「始」「終」の印が地図に出る（言葉だけだと取り違える）
  - **変な形は当てる前に知らせる**。元の道と25%以上重なっている（＝逆走して戻った）／
    延ばした先で行って戻りが入っている／直線距離の3倍かつ300m以上の遠回り
  - ⚠️ **知らせるだけで、禁止はしない。** 道路網の都合でどうしても回り込む場所はあり、
    機械的に止めると直せなくなる。判定は `test/extensionIssues.test.js` で固定
- **元に戻す** … 手で直した形を捨てて、自動生成の形に戻す

⚠️ **形を直すと距離・曲率・flow・点数も測り直す。** 生成と同じ式（`funSegments` の
`build` / `score`）を使っている。形だけ差し替えると「6.0km・曲率123」と出したまま
実際は3kmの線、という嘘が配信される。

⚠️ 点数の加算は「**直したあとの点数**」に足す。逆にすると切り詰めで下がったぶんが
加算に食われる。

⚠️ 調整の鍵は「道路名＠始点」。**先頭側を切り詰めると始点が動いて鍵が変わる**。
その場合、いま保存した調整は次の生成で当たらなくなる（一覧の上に「当たらない調整」
として出る）。先頭を大きく削るときは、削ったあとに調整を付け直すこと。

### ストリートビューで下見する

編集パネルの「ストリートビュー」で **始点 / 中間 / 終点** を選び、「別画面で開く」を押すと
新しいタブで Google のストリートビューが開く。

- **どちらの端からでも道の中を向く。** 始点なら道の先、終点なら道をさかのぼる向き。
  方角を付けないと Google は真北を向いて開くので、畑や壁を見ていることが多い
- 端そのものではなく少し内側の点との方角を使う。端の1点だけだと交差点の中心を向いて
  その道が見えない
- **地図には埋め込んでいない。** 埋め込むと選び直すたびにパノラマを読み込んで地図が重くなる。
  タブで何本も並べて見比べられる方が手直しの役に立つ
- 開くのは**自前の `streetview.html`**（Googleマップの URL ではない）。上がパノラマ、
  下が大きな地図で、**倍率を指定して開ける**。境目はドラッグで高さを変えられる
- 倍率は編集パネルの「下の地図の倍率」で選ぶ（14=広め〜18=近め・既定16）。
  開いたページ側でも切り替えられる

⚠️ **Googleマップの URL を直接開かないこと。** `maps/@?api=1&map_action=pano` だと
下の地図が**隅の小さなもの**になり、拡大した状態も倍率も URL では指定できない
（実際に開いて確認した）。道の形を見ながら下見したいので自前のページにしてある。
`test/streetViewUrl.test.js` が「Googleマップに戻していないか」を見張っている。

### アプリの評価を見る・取り込む

アプリの開発者向け「おすすめ道路の評価」で付けた評価（Firestore の `road_reviews`）を
この画面に出す。◎採用 / △保留 / ×外す が一覧に色付きで並び、選ぶと編集パネルに
表示名の案・ひとこと・札が出る。

- **「この評価を取り込む」を押したときだけ**調整に写る。自動では写さない。
  評価は走りながら気軽に付けるものなので、そのまま配信に流すと試しに付けた分まで出てしまう
- 写るのは表示名・ひとこと・札と、「×外す」なら一覧から外す指定。**点数は触らない**
  （勝手に動かすと重みの試算が読めなくなる）
- 既にある調整は壊さない。点数の加算は残り、札は足し算になる
- 同じ道が複数区間に分かれていることがある（埼玉は150区間→113本）。取り込みは
  **その道の区間すべて**に効く。1区間だけに写すと「外す」評価なのに続きが一覧に残る
- 読み取り回数を抑えるため1時間ためる。アプリで付けた直後に見たいときは一覧の「⟳ 評価」

#### 評価のルールを確かめる

`road_reviews` は **`isDev()`（開発者のメールでログイン）だけ**が読み書きできる。
ルールが抜けているとアプリ側は**黙って失敗する**（保存したように見えて何も残らない）ので、
`firestore.rules` を触ったら必ず確かめること。

```bash
cd admin/test-rules && npm install      # 初回だけ（admin 本体とは別の依存）
cd ../.. && firebase emulators:exec --only firestore --project biketeilen \
  "node admin/test-rules/roadReviews.rules.test.mjs"
```

⚠️ 依存を `admin/test-rules/` に分けてあるのは、ESM が `NODE_PATH` を見ないため。

#### ファイル置き場のルールを確かめる

`storage.rules`（2026-10-03）。それまで本番は**誰でも一覧・読み書き・削除できた**（ルート記録のバックアップ＝走った軌跡を含む）。
バックアップは本人だけ、公開の投稿は誰でも読めてログインした人が書ける、マスタ（`Json/`・グリッド）は書けない、
ここに無い場所は拒否。**置き場を足したら `storage.rules` にも足すこと**（漏れると保存が黙って失敗する）。

```bash
cd admin/test-rules && npm install      # 初回だけ
cd ../.. && firebase emulators:exec --only storage --project biketeilen \
  "node admin/test-rules/storage.rules.test.mjs"
```

⚠️ **エミュレーターで通っても本番で拒否されることがある**（2026-10-09: 読み込みにも大きさの上限 `within()` を
掛けていて、本番の評価器では `request.resource` が無く「Property resource is undefined」で拒否。Web のバックアップルートが
本人なのに読めなかった。エミュレーターは通していた）。上限は `create, update` だけに掛ける（`admin/test/storageRulesShape.test.js`）。
本番の評価器では Rules API の test で確かめられる（規則の中身と試す要求を渡すだけ・データに触れない）:
`POST https://firebaserules.googleapis.com/v1/projects/biketeilen:test`（`{source:{files:[…]}, testSuite:{testCases:[…]}}`）

⚠️ 保存済みのダウンロード URL（`?alt=media&token=…`）はルールを通らない。画面の写真は URL で読んでいるので、
締めても表示は壊れない。ルールが効くのは SDK の読み書き・`getDownloadURL`・一覧。
別の場所に入れて実行しようとすると `ERR_MODULE_NOT_FOUND` になる（一度そう書いて踏んだ）。

開発者が読み書きできること・他人と未ログインが弾かれること・配信データ（`road_recommend`）が
巻き添えで緩んでいないことを見ている。

**⚠️ 突き合わせのキーはアプリの `EnjoyableRoadsService.groupKey` と同じ式でなければならない。**
`ref` があれば `r:県|番号|種別`、無ければ `n:県|名前|種別`（`/` は `_` に置換）。
県名は区間IDの頭から取る（`埼玉県:0` → `埼玉県`）。ずれると評価が1件も当たらないが、
**エラーは出ず黙って空になる**ので気付けない。片方を直したら必ず両方を見ること。

### 重みの試算

スライダーで重みを動かすと、その県の上位40件がどう入れ替わるかが即座に出る
（`data/road-tuning/*.json` を使うので再生成は不要）。「合計を1.0にそろえる」で
重みの合計を戻せる。

例: curviness 0.35→0.10 / flow 0.25→0.50 にすると、栃木の上位40のうち32件が入れ替わる。

**⚠️ この画面から重みは保存しない。** 採用するときは `lib/funSegments.js` の `WEIGHTS` を
書き換えて `--build` を回す。画面から勝手に変えられると、配信済みのデータと
食い違ったまま気付けなくなるため。

### 触るときの注意

`road-builder.html` の `overrideKey()` と `lib/roadOverrides.js` の `overrideKey()` は
**同じ式でなければならない**。ずれると保存した調整が生成時に当たらず、
エラーも出ないまま「調整したのに反映されない」という形で出る。
`test/keyParity.test.js` が両者を突き合わせているので、片方を直したら必ず `node --test test/` を回すこと。

---

# 二輪の通行規制（road_restrictions）操作マニュアル

ルート検索で「二輪通行禁止」「冬季閉鎖」などを警告するためのデータを作る。

## 0. なぜ手作業が要るのか

**地図データにはほとんど入っていない。** ただし「皆無」ではない（→ 1-B）。
都道府県公安委員会の規制で、標識にしか無いのが理由。

公開情報は**二普協**（日本二輪車普及安全協会）が都道府県警察から提供を受けてまとめている。
ただし **緯度経度・CSV・API は無く、位置は住所（番地）で書かれている**。
そのため「取り込みは機械、区間の確定は人」という分担になる。

⚠️ 二普協の規約に書かれているのは「非営利目的ならリンク自由」で、データ転用の許諾ではない。
本アプリは有料プランを持つため、一覧をそのまま配信しない。
**配信するのは自前で作った区間形状＋規制の事実**とし、出典を明記する（importRestrictions.js が付与）。

## 1. 取り込み

```bash
node fetchRestrictions.js --list                # 掲載のある県を確認（30県）
node fetchRestrictions.js --all                 # 全国476件を取り込む
node fetchRestrictions.js --all --diff          # 前回との増減を出す（月1回程度）
```

→ `data/restriction-source/<romaji>.json`（**開発者の下書き。配信物ではない**）

⚠️ 差分で「消えた」と出ても**自動で削除しない**。解除されたのか掲載が変わっただけか
判別できない。誤って消すと「通れる」と誤案内することになるので、外すのは人の判断で。

## 1-B. OSM からの取り込み（もう一つの入り口）

```bash
node fetchOsmRestrictions.js --prefecture 石川県     # 1県だけ
node fetchOsmRestrictions.js --all                  # 全国47県（8〜10分）
```

→ `data/restriction-osm/<romaji>.json`（**候補。配信物ではない**）

OSM に `motorcycle=no` などが付いている道を拾う。二普協の一覧と違い、
**最初から道なりの線として取れる**ので、地図で確かめるのが速い。

### なぜ要るのか（実測）

おすすめ道路（`buildRoadRecommend.js`）は OSM 由来だが、二輪が通れるかを見ていなかった。
配信中のデータを調べたら、二輪通行禁止の道が上位に入っていた。

| 県 | おすすめ道路 | 点数 |
|---|---|---|
| 新潟 | 弥彦山スカイライン | 83.3 |
| 大阪 | 茨木能勢線 | 83.5 |
| 大阪 | 豊中亀岡線 | 81.2 / 76.4 |
| 石川 | 白山白川郷ホワイトロード | 70.9 |

規制を外す仕組みは入っているが（`blockedByRestrictions`）、**登録されていて初めて働く**。

### どれくらい取れるか

日本国内・実車道で二輪規制タグが付くのは **302片**。名前で束ねると **35本**。
最長は白山白川郷ホワイトロード 18.7km（55片が1本に繋がる）。

⚠️ **これで二普協の取り込みは置き換えられない。** OSM に付いていない規制の方が多い。
   手の届いていない県を埋めるもの。

### 踏んだ落とし穴（同じ轍を踏まないこと）

- ⚠️ **全国を bbox で引かない。** 日本を囲む矩形（24-46N, 122-146E）には韓国が丸ごと入り、
  実測で1,367件中1,065件が国外だった。県の `area` で引く。
- ⚠️ **クエリに `highway` の絞りを書かない。** 石川県で実測 **127.7秒 → 8.4秒**（15倍）。
  歩道・自転車道は取ってきてからこちらで落とす。
- ⚠️ **標識番号（`traffic_sign=JP:307`）は使えない。** 全国0件。`JP:310` は1件あるが
  中身は連結車両の規制で二輪とは無関係（307が二輪通行止め、二人乗り禁止は310の2）。
- ⚠️ **429 のあとは30秒以上待つ。** 8秒→16秒では千葉県で2回続けて断られた。

## 2. 候補区間の生成

```bash
node buildRestrictionCandidates.js --prefecture 茨城県
```

道路名を手元の道路データに突き合わせ、住所をジオコーディングして区間を切り出す。
→ `data/restriction-candidates/<romaji>.json`

**実際の当たり具合（全国476件）**

| | 件数 |
|---|---|
| 道路の当たりが付いた | 277件 (58%) |
| 道路名はあるが手元に無い（私有道路・トンネル等） | 87件 (18%) |
| 道路名が書かれていない（「〇〇交差点から」形式） | 112件 (24%) |

## 3. 登録（`/roads` の「通行規制」タブ）

⚠️ **候補をそのまま登録してはいけない。** ジオコーディングの精度が場所で大きく違い、
茨城で試したとき県警公表 1,300m の規制が **510m**、別の区間が **21m** になった。

画面では次が見える。判断材料にすること。

- 道路の当て方（**確実／要確認**）
- 住所の精度（`ROOFTOP` / `GEOMETRIC_CENTER` / `APPROXIMATE`）
- 自動生成が諦めた理由（「片方の住所しか当たらないので前後500mを仮に置いた」など）

**地図の「始」「終」をドラッグして区間を直す。**つまみは道路の上にだけ乗る。
種別・対象排気量・補足・有効月・**確認日**を付けて「この区間で登録」→「保存」。

→ `data/road-restrictions/<romaji>.json`

### 対象排気量について

⚠️ 「二輪禁止／原付禁止」の区分では足りない。実データには
「自動二輪（250cc超）」37件、「125cc以上400cc以下」のような**範囲指定**がある。
区分で持つと 250cc超の規制を125ccの人に警告してしまう。**下限・上限（cc）で入れる。**
空欄なら排気量を問わない。

候補生成の時点で自動的に入るが、原文（`規制対象`）が編集パネルに出るので確かめること。

## 4. 配信

```bash
node importRestrictions.js --all                      # 検証のみ（既定）
node importRestrictions.js --prefecture 茨城県 --commit
```

→ Firestore `road_restrictions/{romaji}`。件数が少ないので Storage は使わない。

`firestore.rules` に公開読み取りの行が要る（追加済み・デプロイは別途）。

投入前の検証で次を止める。**自動生成の失敗が本番に出ないための最後の砦**。

- 区間が 50m 未満（自動生成の失敗を疑う）／100km 超
- 確認日が無い
- 排気量の下限＞上限
- 区間が日本の外

## 5. 作業量の見立て

全国476件のうち、**大型ライダーに関係するのは218件**（原付一種のみ434件、125cc以下203件）。
大型から始めるのが効率的。1件あたり地図で1〜2分として、218件で4〜7時間ほど。

## 6. 一覧に無い規制を新しく追加する

二普協の一覧に無い規制もある。

- **冬季閉鎖** … 道路管理者の情報で、二普協には載らない
- **候補を作れなかったもの** … 住所しか書かれておらず区間を割り出せなかった（茨城14件のうち8件）
- **ユーザーからの報告** … これから集める分

追加のしかたは2つある。**場所で探す**方が使える場面が広い。

### 6-1. 地図の位置から探す（索引が要らない）

`/roads` の「通行規制」タブ →「**＋ 新規**」→「**地図をクリックして探す**」→ 地図上の道を指す。
手元のグリッドCSV（`~/Documents/grid_csvs_japan_empty`）から、その場所の道路断片を読んで
**1本につないだ形**を作り、近い順に並べる。選ぶと 6-2 と同じく区間を切れる。

- **索引（`buildRoadIndex.js`）が要らない**ので、どの県でもすぐ使える
- **道路名を知らなくてよい**。二普協の名前（「筑波公園永井線」）と地図の名前（「フルーツライン」）が
  食い違っていても、場所さえ分かれば出せる
- 半径は 150m / 300m / 800m / 2km から選ぶ。既定は 300m
- 道が出ないときは半径を広げるか、少しずらしてクリックする

**座標を直接入れてもよい。**「座標で探す」の欄に貼って Enter。地図もその場所へ寄る。

| 入れられる形 | 例 |
|---|---|
| Googleマップの「座標をコピー」 | `35.541343, 138.873705` |
| 空白・全角カンマ区切り | `35.541343 138.873705` ／ `35.541343，138.873705` |
| GoogleマップのURL | `https://www.google.com/maps/@35.68,139.76,17z` |

⚠️ 緯度と経度が逆でも直す（日本の緯度20〜46と経度122〜154は重ならない）。
⚠️ 場所付きURLでは `!3d!4d`（その場所）を `@`（地図の中心）より先に見る。逆にすると
表示位置を拾って目的地とずれる。`test/parseLatLng.test.js` で固定してある。

⚠️ **CSV は開発機のローカルにしかない。** 無ければ「道路CSVが見つかりません」と返る。

**既に登録した規制も直せる。** 一覧から選ぶと編集パネルに「**道筋を引き直す**」が出るので、
正しい道を地図で指し直す。当たっている道が違う・道筋が途中で切れている、といったときに使う。

- 種別・排気量・確認日・補足は**そのまま残る**。直すのは道筋だけ
- 区間は新しい道の上に取り直す（古い区間は別の道の上にあり、そのままだとつまみが乗らない）
- 置き直す場所は「**元の区間の真ん中に一番近いところ**」。新しい道の真ん中に置くと、
  長い道に差し替えたとき直したい場所から何kmも離れる（`test/segmentOnNewRoad.test.js` で固定）

⚠️ グリッドは 0.1度マスで、ファイル名は `a = floor(lat*10)+900` / `b = floor(lng*10)+1800`。
**この式を間違えると、エラーにならないまま別の場所のCSVを読む**（「その辺に道が無いのだろう」
としか見えない）。`test/roadsAtPoint.test.js` で固定してあるので、触ったら必ず回すこと。

### 6-1-2. 両端を決めてつなぐ（規制の書かれ方に近い）

規制は「◯◯橋から△△トンネルまで」と**両端**で決まっていることが多い。
1本の道を選んでドラッグする方式だと、複数の道路にまたがる規制を表せない。

「＋ 新規」または既存の「道筋を引き直す」の中にある **始 / 終** に、
地図クリックか座標で両端を入れて「**この2点をつなぐ**」。
手元のCSVを道路網として辿り、あいだをつないだ線を**紫**で地図に出す。
よければ上の行をクリックすると、その形が区間になる。

- **出た線をいきなり区間にしない。** 遠回りしていたり、道が途切れている所を
  跨いでいたりする。必ず地図で見てから採る手順にしてある
- 「つなぎ目 最大◯m」を出している。大きいときは道がつながっていない所を
  またいだ可能性があるので、形を確かめること
- 始点・終点が道から100m以上離れていると警告を出す

⚠️ **これは車の経路探索ではない。** 一方通行も進入禁止も見ていない。
規制区間の形を作るための「道でつながった線」であって、走る順路ではない。

⚠️ 端点は 50m 以内なら同じ場所として繋ぐ。CSV の端点は測量誤差で完全一致せず、
繋がないと孤立した断片ができて経路が出ない（実測：大月→青梅は45m以下だと
「つなぐ道が見つからない」。50mで54.9km、55m以上で53.2km）。
広げすぎると川や立体交差を跨ぐ余地が出るので、`joinGapMeters` を必ず画面に出すこと。

### 6-2. 道路名で探す（先に索引が要る）

```bash
node buildRoadIndex.js --prefecture 茨城県   # 先に道路の索引を作る（1県 0.2MB / 約1,500本）
```

`/roads` の「通行規制」タブ →「**＋ 新規**」→ 道路名で検索（2文字以上）。
候補が長い順に出るので選ぶと、**真ん中に1kmほどの区間が仮に置かれる**。
そこから「始」「終」をドラッグして本来の区間に合わせ、種別・排気量・確認日を付けて登録する。

一覧では **✚** が手で追加したもの、**◻︎** が二普協由来の未登録、**✋** が候補を作れなかったもの、
**✅** が登録済み。

⚠️ 索引に無い道（私有道路・新しい道）は検索に出ない。その場合は **6-1 の地図から探す**を使うか、
`buildRoadIndex.js` の `TARGET`（対象の道種）や `MIN_METERS`（最短長）を見直す。

## 7. 参照データの一覧表示

`/roads` の「通行規制」タブ →「一覧で見る」で、二普協から取り込んだ**元データを全件テーブルで見比べられる**。

| 列 | 中身 |
|---|---|
| 状態 | ✅登録済み ／ ◻︎候補あり ／ ✋要手動 |
| 道路名・区間・規制対象・時間 | **元データそのまま**（生成した候補ではなく、二普協の表記） |
| 当て方 | 道路名の確からしさ（確実／要確認） |
| 登録内容 | 実際に登録した種別・排気量・確認日 |

行をクリックすると地図モードに戻り、その項目を選んだ状態で開く。

ヘッダの「元データ：二普協のページを開く ↗」から一次情報に直接飛べる（取得日つき）。
**現地名・実際の距離は必ずここか都道府県警のページで裏取りすること。**

⚠️ 茨城で「不動橋」という目標物の座標を裏取りしたとき、直線距離が規制長を上回っている
（道路長は直線距離を下回れない）ことに気付けたのは、全件を並べて見比べたから。
1件ずつの地図確認だけでは見えにくい矛盾が、一覧なら見つけやすい。

## 8. X の「今週閉まる道」の画像（毎週）

本番の冬季閉鎖（road_restrictions を**読むだけ**）から、X 用の画像（1600×900）と投稿文を作る。

```bash
node buildWeeklyClosures.js                    # 明日から8日（水曜に走らせて木曜21時に投稿する前提）
node buildWeeklyClosures.js --from 2027-04-15  # 日付を指定（春は「今週開く道」になる）
```

- 出力は `generated/weekly-closures/<始まりの日>/card.png`・`post.txt`（git には入れない）
- 毎週水曜18時（10〜6月）に Claude の予定の作業「【毎週水曜】今週閉まる道の X 画像」が走らせて、画像と文を送ってくる。**投稿は自分で**
- 今冬の発表が無い道（メモに「未発表」）は「例年の日付」の札・投稿文では「*」。発表が出たら開発用 Web で直してから作り直す
- 時刻はメモの「11/11 13時」を拾えたときだけ出る
- 投稿文は X の数え方（日本語は2・URL は23）で 280 に収まるまで行を減らす（`lib/weeklyClosures.js` の `xLength`）
- 画像は Chrome の headless で撮る（`/Applications/Google Chrome.app` が要る）

---

# 信号データ（案内の「この交差点で」）

ルート案内で、信号のある交差点で曲がるときだけ「この交差点で右折です」と言うための
データ。⚠️ **Valhalla は信号を教えてくれない**（`trace_attributes` の節点に項目が無く、
節点の種別にも出てこない。実測）。OSM から自前で持つしかない。

## 0. 置き場所と形

| | |
|---|---|
| 実体 | `admin/data/traffic-signals.bin`（1.56MB・204,697点） |
| 形 | 緯度・経度を 1e6 倍した Int32 の組を**緯度の昇順**で並べただけ（1点8バイト） |
| 読む側 | `admin/lib/trafficSignals.js`（緯度で二分探索。1プロセスに1回だけ読む） |
| 使う側 | `admin/lib/valhallaRoute.js` の `atSignal`（曲がる地点から `SIGNAL_RADIUS_METERS` 以内か） |
| 配信 | `service/Dockerfile` の `COPY admin/data/traffic-signals.bin` |

⚠️ **並びを崩さないこと。** 読む側は緯度で二分探索している。
⚠️ **Dockerfile の COPY を忘れても落ちない。** 読めなければ「信号なし」として動くので、
   案内が今までどおりに戻るだけ。**エラーは出ない**ので気付けない。

## 1. 作り直し方（元データを更新したとき）

```bash
osmium tags-filter -o signals.osm.pbf japan.osm.pbf n/highway=traffic_signals
osmium export signals.osm.pbf -f geojsonseq -o signals.geojsonseq
node admin/buildTrafficSignals.js signals.geojsonseq admin/data/traffic-signals.bin
```

確かめ方: `node --test admin/test/trafficSignals.test.js`
（点の数が15万を切っていたら作り直しで壊れている）

## 2. 半径 20m の根拠

⚠️ **信号は交差点の中心ではなく停止線に打たれ、向きごとに複数ある。**
座標がぴったり一致することも多いが、ずれることもある。

実測（2026-09-19・市街地と郊外の4経路・曲がる指示18件、曲がる地点から最寄りの信号まで）:

```
 0m …………… 10件   ← 交差点の節点そのものに信号が打たれている
 6〜16m ……… 4件   ← 停止線に打たれていてずれる
150m以上 ……… 4件   ← 信号の無い交差点
```

**20mと150mのあいだが大きく空いている**ので、そこで切る。
⚠️ 0mまで詰めると4件を取りこぼし、200mまで広げると信号の無い交差点まで拾う
（どちらも変異テストで落ちることを確認済み）。

⚠️ **見るのは「曲がる地点」。**指示の終点は*次の*交差点なので、そちらを見ると
別の交差点の信号で「この交差点で」と言ってしまう（実測で、曲がる地点に信号があって
終点には無い角が渋谷→新宿に2つある）。
