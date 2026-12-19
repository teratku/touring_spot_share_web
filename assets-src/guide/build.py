#!/usr/bin/env python3
"""
操作ガイド（public/guide/*.html）を書き出す。

  python3 assets-src/guide/build.py

利用者の要望（2026-11-27）「各機能を web で画像付きで詳しく操作方法などのページを作成して、
youtube と連携、またアプリでも表示できるようにしたい」。

⚠️ 中身はこのファイルの PAGES に書き、HTML は手で直さない（次に書き出すと消える）
⚠️ 画面の写真は shot.py で public/guide/img/<名前>.webp に作る。番号の印（pin）は写真の上の % で置く
⚠️ アプリの FeatureGuideKind → ページの名前は、アプリの GuideWebLink.swift と同じにする
   （route / nav / spot-post / record / plan / achievements / discover）
⚠️ ストアに出ている版（2.4.0）に無い機能は NEXT=True か next_tag() で「次の版から」を付ける。
   次の版を出したら guide.js の NEXT_RELEASED を true にするだけで札が消える
⚠️ guide.css / guide.js を変えたら CSS_V / JS_V を上げる（1年キャッシュ）
"""
import html
import os
import struct

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(ROOT, "public", "guide")
IMG = os.path.join(OUT, "img")
CSS_V = 1
JS_V = 3
SITE = "https://touringspotshare.com"
STORE = "https://apps.apple.com/jp/app/id1466607921"


# ---------------------------------------------------------------- 部品

def webp_size(name):
    """webp の幅と高さ（img に書いて、読み込み中に段がずれないようにする）"""
    with open(os.path.join(IMG, name + ".webp"), "rb") as f:
        d = f.read(40)
    kind = d[12:16]
    if kind == b"VP8X":
        w = 1 + int.from_bytes(d[24:27], "little")
        h = 1 + int.from_bytes(d[27:30], "little")
    elif kind == b"VP8L":
        b = int.from_bytes(d[21:25], "little")
        w, h = (b & 0x3FFF) + 1, ((b >> 14) & 0x3FFF) + 1
    else:  # VP8
        w, h = struct.unpack("<HH", d[26:30])
        w, h = w & 0x3FFF, h & 0x3FFF
    return w, h


def shot(name, alt, pins=(), rings=(), boxes=(), cap=None):
    """画面の写真。boxes は (番号, x%, y%, 幅%, 高さ%) で、枠で囲んで番号を枠の左上の角に置く（ボタンの文字を隠さない）。
    rings は番号なしの枠 (x%, y%, 幅%, 高さ%)、pins は番号だけ (番号, x%, y%)。x・y は枠の中心"""
    w, h = webp_size(name)
    rings = list(rings) + [(x, y, bw, bh) for _, x, y, bw, bh in boxes]
    pins = list(pins) + [(n, max(3, round(x - bw / 2, 1)), max(2, round(y - bh / 2, 1))) for n, x, y, bw, bh in boxes]
    marks = "".join(f'<span class="gd-pin" style="--x:{x}%;--y:{y}%" aria-hidden="true">{n}</span>' for n, x, y in pins)
    marks += "".join(f'<span class="gd-ring" style="--x:{x}%;--y:{y}%;--w:{rw}%;--h:{rh}%" aria-hidden="true"></span>' for x, y, rw, rh in rings)
    c = f"<figcaption>{cap}</figcaption>" if cap else ""
    return (f'<figure class="gd-shot"><img src="img/{name}.webp" width="{w}" height="{h}" loading="lazy" decoding="async" alt="{html.escape(alt)}">'
            f"{marks}{c}</figure>")


def pair(a, b):
    return f'<div class="gd-pair">{a}{b}</div>'


def step(title, body, media="", wide=False):
    cls = "ts-card gd-step" + (" gd-step--wide" if wide else "")
    return f'<li class="{cls}"><div class="gd-step__body"><h3>{title}</h3>{body}</div>{media}</li>'


def steps(*items):
    return '<ol class="gd-steps">' + "".join(items) + "</ol>"


def k(n):
    """本文の中の番号（写真の印と同じ色）"""
    return f'<span class="gd-key">{n}</span>'


def tip(t):
    return f'<p class="gd-tip">{t}</p>'


def note(t):
    return f'<p class="gd-note">{t}</p>'


def next_tag():
    return '<span class="gd-tag gd-tag--next">次の版から</span>'


TAGS = {
    "free": '<span class="gd-tag gd-tag--free">無料</span>',
    "plus": '<span class="gd-tag gd-tag--plus">Plus</span>',
    "login": '<span class="gd-tag gd-tag--login">ログイン</span>',
    "web": '<span class="gd-tag gd-tag--web">Web</span>',
    "next": next_tag(),
}


def tags(*keys):
    return "".join(TAGS[x] if x in TAGS else f'<span class="gd-tag gd-tag--free">{x}</span>' for x in keys)


def sec(id_, title, intro, inner, tag_html=""):
    p = f"<p>{intro}</p>" if intro else ""
    return f'<section class="gd-sec" id="{id_}" aria-labelledby="h-{id_}"><h2 id="h-{id_}">{title}{tag_html}</h2>{p}{inner}</section>'


def faq(*qa):
    items = "".join(f"<details><summary>{q}</summary><p>{a}</p></details>" for q, a in qa)
    return f'<div class="ts-card gd-faq">{items}</div>'


def legend(*rows):
    return '<dl class="gd-legend">' + "".join(f"<dt>{a}</dt><dd>{b}</dd>" for a, b in rows) + "</dl>"


def swatch(color, dotted=False):
    style = f"background:{color}" if not dotted else f"background:repeating-linear-gradient(90deg,{color} 0 5px,transparent 5px 8px)"
    return f'<span class="gd-swatch" style="{style}"></span>'


# ---------------------------------------------------------------- ページ
# slug, title（ページの見出し）, short（一覧の名前）, lead, group, icon（一覧の小さい写真）, tags, sections

PAGES = []


def page(**kw):
    PAGES.append(kw)


# ===== ルートを作る =====
page(
    slug="route", group="走りに行く", short="ルートを作る", icon="route-04",
    title="ルートを作る",
    desc="行き先を決めて、峠や海沿いの「おすすめ道路」を通るルートを作るまで。立ち寄り先・避ける道・バイクの設定も。",
    lead="行き先を入れると、峠や海沿いの<b>おすすめ道路</b>をつないだルートを作ります。ふつうのナビのような大通りの最短ではなく、遠回りを抑えたまま走って楽しい道を選びます。",
    tags=("free",),
    sections=[
        sec("start", "行き先を決める", "", steps(
            step("「目的地を検索」を押す",
                 f"<p>発見タブのいちばん上にある {k(1)}<b>目的地を検索</b> を押します。</p>"
                 "<p>となりの「おすすめ道路」から道を選んで、その道を走るルートを作ることもできます（<a href=\"roads.html\">おすすめ道路</a>）。</p>",
                 shot("route-01", "発見タブ。上に「目的地を検索」「おすすめ道路」「人気ランキング」のボタン", boxes=[(1, 17.6, 9, 31, 4)])),
            step("場所を探す",
                 "<p>上の欄に場所の名前を入れると候補が出ます。自宅・お気に入り・保存したルート・最近の検索からも選べます。</p>"
                 "<p>右上の「地図」で、地図を長押しして場所を決めることもできます。</p>",
                 pair(shot("route-02", "目的地を決める画面。自宅・お気に入り・保存したルート・最近の検索が並ぶ（住所はぼかしています）"),
                      shot("route-03a", "「あし」と入れると芦ノ湖などの候補が出る"))),
            step("「ここへナビ」で作成画面へ",
                 f"<p>選んだ場所が地図に出ます。{k(1)}<b>ここへナビ</b> を押すと、ルートの作成画面に進みます。</p>",
                 shot("route-03", "芦ノ湖のピンと「ここへナビ」のボタン", boxes=[(1, 50, 92, 94, 7)])),
        )),
        sec("setup", "条件を決めて「ルートを生成」", "作成画面では、出発地と行き先のほかに、通り方の条件を決められます。決めたら下の「ルートを生成」を押します。", steps(
            step("作成画面の見かた",
                 f"<ul><li>{k(1)} <b>立ち寄り先を追加</b> … 途中で寄りたい場所を足します（次の段）</li>"
                 f"<li>{k(2)} <b>避ける</b> … 有料・高速・フェリーを避けます。オレンジが「避ける」</li>"
                 f"<li>{k(3)} <b>距離ガバモード</b>・<b>区間ごとの設定</b> … 遠回りしてでも走りたい日に（<a href=\"fun-mode.html\">距離ガバモード</a>）、行き先ごとに条件を変えるとき（<a href=\"candidates.html#legs\">区間ごとの設定</a>）</li>"
                 f"<li>{k(4)} <b>ルートを生成</b> … この条件でルートを探します</li></ul>"
                 "<p>右上の「251cc以上」のような札は、いま選んでいるバイクの排気量です。</p>",
                 shot("route-04", "ルートの作成画面。出発地・行き先・立ち寄り先を追加・避ける・距離ガバモード・ルートを生成",
                      boxes=[(1, 20, 66.9, 36, 5), (2, 38, 71.8, 58, 4.5), (3, 35, 81.4, 65, 4.5), (4, 50, 92.8, 94, 7)])),
            step("立ち寄り先を足す",
                 "<p>「立ち寄り先を追加」から、よく使う場所・おすすめ道路・道の駅などを足せます。<b>道</b> のタブでは、近くのおすすめ道路を範囲（30・50・100km・全国）と札で絞って選べます。</p>"
                 "<p>足した順に通ります。並べ替えは右の ≡ をつかんで動かします。</p>",
                 pair(shot("route-05", "立ち寄り先を追加の「よく使う」タブ（住所はぼかしています）"),
                      shot("route-06", "立ち寄り先を追加の「道」タブ。探索範囲と札で絞り込み"))),
            step("困ったときは「?」",
                 "<p>「避ける」の右の <b>?</b> から、ルート生成の使い方や、距離ガバモード・別の道筋を探す・走った道の説明をいつでも開けます。</p>",
                 shot("route-help", "「?」のメニュー。ルート生成の使い方・距離ガバモードについて・別の道筋を探すについて・走った道について")),
        )),
        sec("bike", "バイクの排気量を合わせる", "125cc 以下を選ぶと、自動車専用道や原付が通れない道を避けたルートになります。最初に一度、乗っているバイクに合わせてください。", steps(
            step("設定 →「バイクの設定」",
                 "<p>マイページ右上の「設定」→「<b>バイクの設定</b>」で、50cc・125cc・普通・大型（251cc 以上）から選びます。ETC 車載器の有無もここで決めます（無いときは ETC 専用のスマート IC を通りません）。</p>"
                 "<p>125cc・原付の詳しい使い方は <a href=\"small-bike.html\">125cc・原付で走る</a> へ。</p>",
                 shot("route-bike", "バイクの設定。普通・大型にチェック")),
        )),
        sec("next", "ルートができたら", "", steps(
            step("候補を見比べてナビへ",
                 "<p>ルートの候補がカードで並びます。地図の色の意味、候補の選び方、通る道の選び直しは <a href=\"candidates.html\">ルートの候補を選ぶ</a> にまとめました。</p>"
                 "<p>決めたら「このルートでナビ開始」で案内が始まります（<a href=\"nav.html\">音声ナビ</a>）。</p>",
                 shot("route-07", "芦ノ湖までの候補。23.4km 31分")),
        )),
        sec("faq", "よくある質問", "", faq(
            ("おすすめ道路を通らないルートになりました", "近くにおすすめ道路が無いときや、遠回りが大きくなりすぎるときは、通らないことがあります。遠回りしてでも通りたい日は <a href=\"fun-mode.html\">距離ガバモード</a> を使ってください。"),
            ("有料道路を避けたのに有料の区間を通ります", "有料を避けると行けない場所（橋や島など）では、有料の区間を通ります。候補のカードに「避けきれない有料」と出ます。"),
            ("ナビは信じてよいですか", "ナビは目安です。実際の交通規制・標識に従って走行してください。"),
        )),
    ],
)

# ===== ルートの候補 =====
page(
    slug="candidates", group="走りに行く", short="ルートの候補を選ぶ", icon="route-07",
    title="ルートの候補を選ぶ",
    desc="ルートの候補のカードと地図の色の見かた、別の道筋を探す、高速・有料の切り替え、区間ごとの設定、走った道の割合。",
    lead="ルートを生成すると、候補がカードで並びます。カードを左右にずらして見比べ、気に入った1本でナビを始めます。",
    tags=("free",),
    sections=[
        sec("read", "候補の見かた", "", steps(
            step("地図の色",
                 legend((swatch("#1E6FE8") + "青", "下道（一般道）"),
                        (swatch("#F5B400") + "金色", "おすすめ道路を走る区間"),
                        (swatch("#1E6FE8", True) + "青の点線", "前に走った道（走行記録とナビで走った形から）" + next_tag()),
                        (swatch("#999") + "縁取り", "ほかの候補。カードの左下の線と同じ色")) +
                 "<p>右上の札は、いま選んでいるバイクの排気量です。</p>",
                 shot("route-07", "芦ノ湖までの候補。地図の下に凡例（下道・おすすめ道路・走った道）")),
            step("カードの見かた",
                 "<ul><li>距離と時間、着く時刻と着く頃の天気</li>"
                 "<li>どう作った案か（「規制を避けた経路」「距離ガバモード」「距離ガバブースト 1/3」「国道17号経由」など）"
                 + next_tag() + "</li>"
                 "<li>行き先の左右どちら側に着くか</li>"
                 "<li>前に走った道の割合（「走った道 2%」）" + next_tag() + "</li></ul>"
                 "<p>カードを押すとその候補を選び、地図がその道に変わります。</p>",
                 shot("fun-04", "候補のカード3枚。距離ガバモード・距離ガバブーストの札が付いている",
                      rings=[(20, 78.8, 34, 13)])),
        )),
        sec("more", "ほかの候補を足す", "候補の下のボタンで、条件を変えた候補を足せます。いまの候補は消えません。", steps(
            step("高速・有料・別の道筋",
                 f"<ul><li>{k(2)} <b>高速・有料を使う</b>／<b>有料を避ける</b>／<b>高速を避ける</b> … その条件で引いた候補を足します（右へずらすと続きが出ます）</li>"
                 f"<li>{k(1)} <b>別の道筋を探す</b> " + next_tag() + " … 本命とは違う道を通る候補を足します。Google マップの「別のルート」のような使い方です。押すたびに遠くの道を探します（残りの回数はボタンの横）。1回目は誰でも、2回目からは Plus</li>"
                 "<li><b>道の駅で休憩</b> … 60・90・120分ごとに、寄り道の少ない道の駅を立ち寄り先に入れます（<a href=\"michinoeki.html#rest\">道の駅</a>）</li></ul>"
                 + note("別の道筋を探すは、立ち寄り先があるとき・距離ガバモードのときは出ません。"),
                 shot("route-08", "候補の下のボタン（別の道筋を探す あと3/3・高速・有料を使う）、通る道、距離ガバモード、区間ごとの設定", boxes=[(1, 23, 73.3, 41, 5), (2, 77, 73.3, 46, 5)])),
        )),
        sec("roads", "通るおすすめ道路を選び直す", "", steps(
            step("外す・戻す",
                 f"<p>おすすめ道路を通る候補では、地図の下に通る道の名前が{k(1)}札で並びます。気に入らない道は × で外すと、残りの道のまま組み直します。外した道はあとから戻せます。</p>"
                 f"<p>{k(2)}「詳細」では、通るおすすめ道路の本数と、そのうち走る距離が分かります。</p>",
                 shot("fun-02", "「おすすめ道路を1本通ります」の帯と、熱海箱根峠線 9km の札", boxes=[(1, 17, 61.8, 27, 3), (2, 93, 59.5, 9, 3)])),
        )),
        sec("legs", "区間ごとの設定", "行き先が何か所かあるとき、区間ごとに有料・高速・おすすめ道路を「使う／避ける」で決められます。行きは高速、帰りは下道、もできます。", steps(
            step("「区間ごとの設定」を開く",
                 f"<p>作成画面か候補の下の「区間ごとの設定」を押します。区間ごとに {k(1)}有料 {k(2)}高速 {k(3)}おすすめ道路 を切り替えて「この設定にする」。</p>"
                 f"<p>{k(4)}「ルートの途中で切り替える」で、1つの区間の途中から条件を変えることもできます。</p>"
                 + note("有料・高速を使う区間では、おすすめ道路は選べません。"),
                 shot("cand-legs", "区間ごとの設定。現在地→芦ノ湖の区間に有料・高速・おすすめ道路の切り替え",
                      boxes=[(1, 16, 51.5, 14, 6), (2, 32, 51.5, 15, 6), (3, 53, 51.5, 24, 6), (4, 50, 88, 91, 12)])),
        )),
        sec("ridden", "走った道を避ける", "まだ走っていないおすすめ道路同士をつなぐルートにします。", steps(
            step("「避ける」の「走った道」",
                 "<p>「避ける」の並びの <b>走った道</b> を押すと、走ったことのあるおすすめ道路を外し、つなぐ一般道も走った区間の少ない候補を選びます。</p>"
                 + note("Plus で、走行記録をバックアップしている人だけが使えます。走った形は端末の中だけで判定します。"),
                 shot("route-08", "「避ける」の並びにある「走った道」のボタン", rings=[(59, 51, 16, 4)])),
            "", ) + "", tag_html=next_tag()),
    ],
)

# ===== 距離ガバモード =====
page(
    slug="fun-mode", group="走りに行く", short="距離ガバモード", icon="fun-02",
    title="距離ガバモードとブースト",
    desc="遠回りしてでも楽しい道を走りたい日のための距離ガバモードと、さらに遠くの道まで探す距離ガバブーストの使い方。",
    lead="時間はあるから、遠回りしてでも峠を走りたい。そんな日のためのモードです。走る距離を大きく広げて、遠くのおすすめ道路まで通るルートにします。",
    tags=("無料は月3回", "plus"),
    sections=[
        sec("on", "距離ガバモードにする", "", steps(
            step("作成画面の「距離ガバモード」",
                 "<p>ルートの作成画面か候補の下にある <b>距離ガバモード</b> を押します。初めてのときは説明が出ます（「次回から表示しない」で消せます）。</p>"
                 "<p>押したあとは「この条件で作り直す」でルートを作り直します。元に戻すときは同じ場所の「ガバ解除」。</p>",
                 shot("fun-01", "「距離ガバモードについて」の説明。距離ガバモードとは・作れないことがあります・距離ガバブーストとは")),
            step("寄り道の量を決める",
                 f"<p>{k(1)} のつまみで、最短から「たっぷり」まで、おすすめ道路のための寄り道の量を決めます。右へ動かすほど、遠くの道まで通ります。</p>"
                 f"<p>候補のカードには {k(2)}「距離ガバモード」の札が付きます" + next_tag() + "。</p>"
                 + tip("無料は月3回まで（開いて最初に作ったときだけ数えます）。Plus は回数の制限がありません。"),
                 shot("fun-02", "距離ガバモードの候補。最短〜楽しい〜たっぷりのつまみと、距離ガバモードの札が付いたカード",
                      boxes=[(1, 50, 65, 94, 3.5), (2, 53, 75, 23, 2.5)])),
        )),
        sec("boost", "距離ガバブーストで、もっと遠くへ", "つまみを「たっぷり」にしても足りないときに。おすすめ道路を探す範囲を広げて、もっと遠くの道まで通る候補を足します。", steps(
            step("「距離ガバブースト」を押す",
                 f"<p>つまみの下の {k(1)}<b>距離ガバブースト</b> を押すと説明が出ます" + next_tag() + f"。{k(2)}「1/3段目に広げてルートを生成」で探します。</p>"
                 "<ul><li>押すたびに1段ずつ広がります（3段まで）</li><li>最後の段では、ふつうのルートの約5倍の距離になることがあります</li><li>探すのに数十秒かかることがあります</li></ul>",
                 pair(shot("fun-02", "つまみの下の「距離ガバブースト 0/3」", boxes=[(1, 17, 67.7, 28, 3)]),
                      shot("fun-03", "距離ガバブーストの説明と「1/3段目に広げてルートを生成」", boxes=[(2, 50, 89.4, 88, 5)]))),
            step("足された候補",
                 "<p>ブーストで足した候補には「距離ガバブースト 1/3」のような札が付きます" + next_tag() + "。それまでの候補も残るので、見比べて選べます。</p>"
                 "<p>同じ道を行って戻るだけの案は、自動で外します（「同じ道を戻る案を1件外しました」）。</p>",
                 shot("fun-04", "ブースト1段目の候補。35.9km の「距離ガバブースト」のカードが足されている", rings=[(89, 76, 22, 2.5)])),
        )),
        sec("faq", "よくある質問", "", faq(
            ("距離ガバモードでも候補が1本しか出ません", "行き先のまわりにおすすめ道路が少ないと、遠回りの案が作れないことがあります。ブーストで範囲を広げるか、立ち寄り先におすすめ道路を足してみてください。"),
            ("別の道筋を探すが出ません", "距離ガバモードのときは「別の道筋を探す」は出ません。ガバ解除してから使ってください。"),
        )),
    ],
)

# ===== 音声ナビ =====
page(
    slug="nav", group="走りに行く", short="音声ナビ", icon="nav-01",
    title="音声ナビで走る",
    desc="ナビ画面の見かた、曲がる前の音声案内、外れたときの引き直し、ナビ中の道の駅・スポット・記録のボタン。",
    lead="ルートの候補で「このルートでナビ開始」を押すと、案内が始まります。曲がる前に声で知らせ、外れたらその場から引き直します。",
    tags=("free",),
    sections=[
        sec("screen", "ナビ画面の見かた", "", steps(
            step("画面の各部",
                 f"<ul><li>{k(1)} 次に曲がる方向と、そこまでの距離・道の名前</li>"
                 f"<li>{k(2)} その先の曲がり角</li>"
                 f"<li>{k(3)} 走りながら使うボタン（道の駅・スポット・記録）</li>"
                 f"<li>{k(4)} 着く時刻・残りの距離・かかる時間</li>"
                 f"<li>{k(5)} 音・ナビの設定・ナビを終える</li></ul>",
                 shot("nav-01", "ナビ画面。49m先 119号線 日光街道を右折",
                      boxes=[(1, 50, 11.8, 96, 7), (2, 22, 17.3, 40, 3), (3, 82, 75.5, 30, 18), (4, 27, 88.5, 48, 5), (5, 83, 94, 30, 5)])),
            step("地図の向きと表示",
                 "<p>交差点の手前では、地図を傾けて先を見やすくします。左上のボタンで <b>3D・2D・矢印だけ</b> を切り替えられます" + next_tag() + "（<a href=\"nav-settings.html#screen\">ナビの設定</a>）。</p>",
                 shot("nav-02", "ナビ画面。1.4km先 120号線を左折")),
        )),
        sec("voice", "声の案内", "曲がる前に、遠めの予告・近めの予告・直前の3回知らせます。", steps(
            step("こんなふうに言います",
                 "<ul><li>「700メートル先、右折です」</li><li>「300メートル先、右折です」</li><li>「100メートル先、信号を右です」「2つ目の信号を右です」</li></ul>"
                 "<p>高速では JCT・IC の分岐や出口を 2km・1km・500m・200m 手前で。通るおすすめ道路に入るとき・終わるときにも知らせます。</p>"
                 "<p>距離や数え方、ナビの声（ずんだもん など）は <a href=\"nav-settings.html\">ナビの設定</a> で変えられます。</p>",
                 "", wide=True),
        )),
        sec("ride", "走りながら", "", steps(
            step("外れたら自動で引き直し",
                 "<p>ルートを外れると、その場から新しいルートを引き直し「新しいルートで案内します」と知らせます。ロック画面と Dynamic Island にも次の曲がり角を出します。</p>", "", wide=True),
            step("道の駅・スポット・記録",
                 "<ul><li><b>道の駅</b> … 走っている道の先にある道の駅を出し、選ぶとその場で立ち寄り先に入れます</li>"
                 "<li><b>スポット</b> … 撮った写真をその場でスポットにします（<a href=\"spot-post.html\">スポット投稿</a>）</li>"
                 "<li><b>記録</b> … 走った道を残します。ナビを終えても記録は続きます（<a href=\"record.html\">走行記録</a>）</li></ul>"
                 "<p>高速では次の SA/PA までの距離を出し、寄れる SA/PA を立ち寄り先に入れられます。</p>", "", wide=True),
            step("電池・温度・渋滞のお知らせ" + next_tag(),
                 "<p>電池が 20%・10%・5% になったとき、端末が熱くなったときに声と画面で知らせます。予定よりずっと遅い進み方が続くと渋滞として知らせ、「渋滞を避ける」で引き直せます。どれも <a href=\"nav-settings.html#alerts\">ナビの設定</a> で止められます。</p>", "", wide=True),
        )),
        sec("faq", "よくある質問", "", faq(
            ("画面を消しても案内しますか", "はい。画面を消しても、ほかのアプリを開いても声で案内します。位置情報は「常に許可」にしてください。"),
            ("ナビを終えるには", "右下の × を押します。記録をしているときは、記録は続きます。"),
        )),
    ],
)

# ===== ナビの設定 =====
page(
    slug="nav-settings", group="走りに行く", short="ナビの設定と声", icon="navset-01",
    title="ナビの設定とナビの声",
    desc="案内する距離、信号の数え方、画面の表示（3D・2D・矢印だけ）、電池・渋滞のお知らせ、ずんだもんなどのナビの声。",
    lead="案内のタイミングや言い方、ナビの声は「ナビの設定」で変えられます。設定 →「ナビの設定」で開き、右上の「保存」で決まります。",
    tags=("free",),
    sections=[
        sec("screen", "画面の表示とかんたん設定", "", steps(
            step("3D・2D・矢印だけ" + next_tag(),
                 f"<p>{k(1)} ナビ画面を、傾けた地図（3D）・真上から（2D）・矢印だけ から選べます。選んだ画面は次のナビでも使います。ナビ画面の左上のボタンでも切り替えられます。</p>"
                 f"<p>{k(2)} <b>かんたん設定</b> は案内のタイミングをまとめて決めます。早め（1000m / 300m / 100m）・標準・遅め。</p>",
                 shot("navset-01", "ナビの設定。画面の表示（3D・2D・矢印だけ）と、かんたん設定（早め・標準・遅め）",
                      boxes=[(1, 50, 22.8, 82, 3.5), (2, 50, 52.8, 91, 25)])),
        )),
        sec("distance", "曲がる前の案内と数え方", "", steps(
            step("距離と、信号の数え方",
                 f"<p>遠めの予告・近めの予告・直前の案内の距離を、ひとつずつ変えられます（「なし」でその案内をやめます）。高速は 2.0km・1.0km・500m・200m で固定です。</p>"
                 f"<p>{k(1)} <b>曲がり角の手前で数える</b> をオンにすると、直前の案内で「2つ目の信号を右です」のように数えます。{k(2)} <b>距離の言い方</b> で 300・200・100・50m と刻んで言うこともできます。</p>"
                 "<p>まっすぐ長いときは、1km ごとなどに「あと○キロ」と知らせます。</p>",
                 shot("navset-02", "曲がり角の手前で案内する距離・直前の案内で数える・まっすぐ長いときの案内",
                      boxes=[(1, 50, 58.8, 91, 5), (2, 50, 66.3, 91, 7.5)])),
        )),
        sec("alerts", "お知らせ", "", steps(
            step("通信・電池と温度・渋滞",
                 "<ul><li><b>通信の断・復帰を知らせる</b> … 山の中で通信が切れた・戻ったとき（既定はオフ）</li>"
                 "<li><b>電池の残りと端末の温度を知らせる</b> " + next_tag() + " … 充電していないときの 20%・10%・5%、端末が熱くなったとき</li>"
                 "<li><b>渋滞を見つけて知らせる</b> " + next_tag() + " … 遅い進み方が5分ほど続いたら。「渋滞を避ける」で引き直すか、Google マップで続けるかを選べます</li></ul>",
                 shot("navset-03", "お知らせのスイッチ3つと、ナビの声の一覧", boxes=[(1, 50, 50.2, 91, 5.4), (2, 50, 65.6, 91, 5.4)])),
        )),
        sec("voices", "ナビの声", "", steps(
            step("ずんだもん・四国めたん など",
                 "<p>「ナビの声」で、iOS の声のほかに VOICEVOX の9人から選べます。▶ で試聴は誰でもできます。</p>"
                 "<p>選んだ声のデータを一度ダウンロードすると、声は端末の中で作るので、通信が無い山の中でも話します。消すときは左へずらします。</p>"
                 + tip("キャラクターの声は Plus の機能です。"),
                 shot("navset-03", "ナビの声の一覧。iOS の声（標準）・ずんだもん（ダウンロード済み）・四国めたん", rings=[(50, 90, 91, 19)])),
        ), tag_html=TAGS["plus"]),
        sec("faq", "よくある質問", "", faq(
            ("変えた設定が効きません", "右上の「保存」を押すと決まります。「キャンセル」で閉じると元のままです。"),
        )),
    ],
)

# ===== おすすめ道路 =====
page(
    slug="roads", group="走りに行く", short="おすすめ道路", icon="roads-01",
    title="おすすめ道路を探す",
    desc="峠・ワインディング・海沿いのおすすめ道路を範囲と札で探す、道の詳細、冬季閉鎖、走行済み、お気に入り、あなた向け。",
    lead="走って気持ちのよい道を、曲がり具合や長さから選んで並べています。見つけたら、そのままその道を走るルートを作れます。",
    tags=("free", "login", "web"),
    sections=[
        sec("list", "一覧で探す", "", steps(
            step("発見タブ →「おすすめ道路」",
                 f"<ul><li>{k(1)} <b>探索範囲</b> … 現在地から 30・50・100km、または全国</li>"
                 f"<li>{k(2)} <b>札で絞る</b> … 絶景・ワインディング・快走・林道ぎみ、国道・県道 など</li>"
                 f"<li>{k(3)} <b>冬季閉鎖</b>　{k(4)} <b>地図で見る</b></li></ul>"
                 "<p>◆ の数は曲がり具合（ワインディング度）、「全長」は道の長さです。</p>"
                 + tip("50km までの道は無料ですべて見られます。Plus なら 100km・全国まで広げて探せます。"),
                 shot("roads-01", "おすすめ道路の一覧。探索範囲 50km、札の絞り込み、仁科峠宇久須線など",
                      boxes=[(1, 54, 21.2, 70, 3.5), (2, 50, 25, 97, 3.5), (3, 77, 10.9, 6, 3.5), (4, 90, 10.9, 6, 3.5)])),
            step("あなた向け",
                 "<p>上の「あなた向け」では、これまでに選んだ道と似た道を先に並べます（「選んだ道と同じ『ワインディング』」）。</p>",
                 shot("roads-04", "あなた向けの一覧。各道に「選んだ道と同じ『ワインディング』」の理由")),
        )),
        sec("detail", "道の詳細", "", steps(
            step("詳細で分かること",
                 f"<ul><li>曲がり具合・全長・札</li><li>{k(1)} 走ったかどうか（走行記録とナビで走った形から自動で判定。{k(2)}「走ったことにする」で手でも付けられます）</li>"
                 f"<li>{k(3)} いまのバイクで走れるか</li><li>近くの投稿の数</li></ul>"
                 f"<p>{k(4)}<b>この道を走るルートを作る</b> で、その道を通るルートの作成画面に進みます。右上の {k(5)}☆ でお気に入りにすると、ルートを作るときにその道を優先します。</p>",
                 shot("roads-02", "沼津土肥線の詳細。曲がり540/km、30km、絶景・ワインディング、まだ走っていません、251cc以上で走れます",
                      boxes=[(1, 22, 73.6, 38, 4), (2, 83, 73.4, 26, 3.2), (3, 19, 77.2, 32, 2.5), (4, 50, 87.4, 92, 5), (5, 90.5, 10.9, 10, 4.5)])),
        )),
        sec("winter", "冬季閉鎖", "スカイラインや峠道の冬季閉鎖を、県ごとに「閉鎖中」「まもなく閉鎖」で出します。行ってから閉まっていた、を減らせます。", steps(
            step("一覧の右上の雪のボタン",
                 "<p>都道府県を選ぶと、閉鎖の期間と「あと○日で開通」「あと○日で閉鎖」が分かります。</p>"
                 + note("登録済みの冬季閉鎖だけです（すべてではありません）。開通日・閉鎖日は年や雪で変わるので、道路管理者の発表で確かめてください。"),
                 shot("roads-03", "長野県の冬季閉鎖。鹿教湯別所上田線など閉鎖中4本と、まもなく閉鎖の田沢中挾線")),
        )),
        sec("web", "Web でも見られます", "おすすめ道路と冬季閉鎖は、パソコンのブラウザからも見られます。", "<p><a href=\"/roads.html\">おすすめ道路（Web）</a>・<a href=\"/winter-closures.html\">冬季閉鎖（Web）</a></p>"),
    ],
)

# ===== 125cc・原付 =====
page(
    slug="small-bike", group="125cc・原付", short="125cc・原付で走る", icon="small-03",
    title="125cc・原付で走る",
    desc="50cc・125cc を選ぶと、自動車専用道や原付が通れない道を避けたルートになります。設定のしかたと、ルート・ナビでの違い。",
    lead="バイクの設定で 50cc・125cc を選ぶと、自動車専用道や、原付が通れない道を避けてルートを作ります。",
    tags=("free",),
    sections=[
        sec("set", "排気量を選ぶ", "", steps(
            step("設定 →「バイクの設定」",
                 "<p>マイページ右上の「設定」→「バイクの設定」で <b>125cc</b>（原付二種）か <b>50cc</b>（原付一種）を選びます。</p>",
                 shot("small-01", "バイクの設定。125cc にチェック")),
            step("作成画面の札で確かめる",
                 "<p>ルートの作成画面の右上に、いまの排気量の札が出ます。違っていたら設定で直してから作ってください。</p>",
                 shot("small-02", "125cc でのルートの作成画面", rings=[(85, 49, 26, 3.5)])),
        )),
        sec("route", "ルートの違い", "", steps(
            step("走れない道を外して探す",
                 "<p>候補の上に「原付二種（125cc）が走れない道を除いて探しています」と出ます。</p>"
                 "<ul><li>自動車専用道・高速道路を通りません</li><li>片側2車線以上の大きな国道は、なるべく避けます</li>"
                 "<li>原付ではしまなみ海道を船に回さず、原付の道（陸路）で渡ります</li>"
                 "<li>おすすめ道路に、その排気量で走れない区間があるときは札で知らせます</li></ul>",
                 shot("small-03", "125cc の候補。23.3km と 35.1km、原付二種が走れない道を除いて探しています")),
            step("二段階右折（50cc）",
                 "<p>50cc で二段階右折が要る交差点では、手前で声で知らせます。</p>", "", wide=True),
        )),
        sec("faq", "よくある質問", "", faq(
            ("125cc なのに二段階右折の案内がありません", "二段階右折は原付一種（50cc）の決まりなので、125cc では案内しません。"),
            ("通れるはずの道を通りません", "道の規制は地図のデータから判断しています。データで「原付は通れない」となっている道は通りません。現地の標識に従ってください。"),
        )),
    ],
)

# ===== 道の駅 =====
page(
    slug="michinoeki", group="道の駅と記録", short="道の駅", icon="michi-02",
    title="道の駅をめぐる",
    desc="寄った道の駅の自動記録、道の駅マップ、訪問した道の駅の一覧、ルートに休憩の道の駅を入れる。",
    lead="全国 1,204 の道の駅を地図で。寄った道の駅は自動で記録し、県ごとの達成も分かります。ルートに休憩の道の駅を入れることもできます。",
    tags=("free",),
    sections=[
        sec("data", "はじめに：道の駅のデータを入れる", "", steps(
            step("実績タブ →「道の駅訪問」→「ダウンロード」",
                 "<p>道の駅のデータを端末に入れると、訪問の記録と集計が始まります。無料は広告を見てダウンロード、Plus は広告なしで入ります。</p>",
                 shot("michi-01", "道の駅データが未ダウンロードです。ダウンロードのボタン")),
            step("寄った道の駅は自動で記録",
                 "<p>走行記録やナビで道の駅のそばに5分以上いたとき、道の駅でスポットを投稿したときに、訪問として残します。</p>"
                 f"<p>{k(1)}「道の駅マップで見る」で地図を開きます。{k(2)}「Web の道の駅マップにも出す」をオンにすると、ログインした Web の道の駅マップでも見られます（本人だけ）。</p>",
                 shot("michi-03", "道の駅訪問のカード。訪問済み・総訪問回数・道の駅マップで見る・Web の道の駅マップにも出す",
                      boxes=[(1, 50, 59.7, 82, 4), (2, 50, 69.7, 82, 5)])),
        )),
        sec("map", "道の駅マップ", "", steps(
            step("行った駅・まだの駅",
                 "<p>「すべて・訪問済み・まだ」で切り替えます。下の県の札を押すとその県に寄り、駅を押すと訪問の回数が出ます。駅のカードからプランに入れることもできます。</p>"
                 "<p>右上のボタンで、マップを画像にして共有できます。</p>",
                 shot("michi-02", "道の駅マップ。山形県の道の駅、道の駅月山のカード「まだ訪問していません」")),
            step("訪問した道の駅の一覧" + next_tag(),
                 "<p>年ごと・全期間で、訪問した駅と回数、初めて行った駅が分かります。間違って付いた訪問は、一覧で左へずらすと消せます。</p>", "", wide=True),
        )),
        sec("rest", "ルートに休憩の道の駅を入れる", "", steps(
            step("候補の下の「道の駅で休憩」",
                 "<p>ルートの候補の下のボタンの並びにある <b>道の駅で休憩</b> から、60・90・120分ごとを選ぶと、寄り道が 3km 未満の道の駅を選んで立ち寄り先に入れます。</p>",
                 shot("michi-04", "三峯神社までのルートに、道の駅べに花の郷おけがわなど3か所が休憩として入っている")),
        )),
        sec("web", "Web でも", "", "<p>道の駅の一覧と地図は <a href=\"/michinoeki.html\">道の駅マップ（Web）</a> でも見られます。</p>"),
    ],
)

# ===== 走行記録 =====
page(
    slug="record", group="道の駅と記録", short="走行記録", icon="record-02",
    title="走った道を記録する",
    desc="走行記録の始め方、走行履歴・地図・統計、バックアップ、ルートの共有、1年の振り返り。",
    lead="走った道を GPS で記録します。距離・時間・通った道路名・標高を自動で残し、あとから地図で見返せます。無料で回数の制限はありません。",
    tags=("free",),
    sections=[
        sec("start", "記録を始める", "", steps(
            step("記録タブの「+」、またはナビ中の「記録」",
                 "<ul><li>位置情報は「常に許可」にしてください（画面を消しても記録を続けるため）</li>"
                 "<li>初めてのときは、道路名を取るためのデータをダウンロードします</li>"
                 "<li>食事や休憩のあいだは一時停止できます</li>"
                 "<li>記録中はカメラボタンで写真を撮れます。撮った場所は走行ルートの地図にも残ります</li></ul>"
                 "<p>ナビと一緒に使えます。ナビを終えても記録は続きます。</p>", "", wide=True),
        )),
        sec("history", "走行履歴", "", steps(
            step("リスト・マップ・統計",
                 "<p>記録タブの上で、リスト・マップ・統計を切り替えます。リストはタイトルを付け直せます。</p>",
                 pair(shot("record-01", "走行履歴のリスト。10月19日の走行 40.89km 39分"),
                      shot("record-02", "統計。総走行距離・総走行時間・記録日数・平均距離/日・今月の統計"))),
            step("記録を止めたとき",
                 "<p>初めて走った県や、いちばん長く走った日などの節目には「おつかれさま」の1枚が出ます。</p>", "", wide=True),
        )),
        sec("backup", "バックアップと共有", "", steps(
            step("クラウドに預ける・共有する",
                 "<p>左上の雲のボタンで、記録をクラウドに預けます（Plus）。機種を変えたときに戻せます。</p>"
                 "<p>記録したルートは共有できます。出発地のまわりは自動で切り取るので、家の場所は出ません。</p>", "", wide=True),
        )),
        sec("lookback", "振り返る", "", steps(
            step("○年前の今日・ツーリングの1年",
                 "<p>前の年の同じ日に旅（投稿）があれば、記録タブでお知らせします。12月から1月までは、1年に走った距離や行った県をカードで振り返れます。</p>", "", wide=True),
        )),
    ],
)

# ===== 実績 =====
page(
    slug="achievements", group="道の駅と記録", short="実績とバッジ", icon="ach-01",
    title="実績とバッジ",
    desc="バッジ、スタンプラリー、都道府県制覇、統計ダッシュボード、道の駅訪問、道路走破率。",
    lead="走った分だけ実績が貯まります。記録しているだけで自動で増えます。",
    tags=("free",),
    sections=[
        sec("tab", "実績タブ", "", steps(
            step("並んでいるもの",
                 "<ul><li><b>獲得バッジ</b> … 走った距離・記録の数・投稿・道の駅・続けて走った日など</li>"
                 "<li><b>スタンプラリー</b> … 決められた場所を巡ってスタンプを集めます。近くに行くと集められます</li>"
                 "<li><b>都道府県別チャレンジ</b>・<b>都道府県制覇・都道府県レベル</b> … 県ごとに、居住・宿泊・訪問・接地・通過で色分け</li>"
                 "<li><b>統計ダッシュボード</b></li>"
                 "<li><b>道の駅訪問</b>（<a href=\"michinoeki.html\">道の駅</a>）</li>"
                 "<li><b>道路走破率</b> … どの道をどれだけ走ったか</li></ul>",
                 shot("ach-01", "実績タブ。獲得バッジ 36/47、バッジギャラリー・スタンプラリーなど")),
            step("都道府県レベル",
                 "<p>行った県を地図で色分けします。「くわしく見る・編集する」で、県ごとの行き方を手で直せます。</p>",
                 shot("ach-02", "都道府県レベル 65点。制覇 25/47 の日本地図")),
        )),
    ],
)

# ===== スポット投稿 =====
page(
    slug="spot-post", group="スポットとプラン", short="スポット投稿", icon="spot-02",
    title="スポットを投稿する",
    desc="見つけた景色や立ち寄った店を、写真と位置でスポットとして残す。おすすめポイント、近くの道、旅ごとの見返し。",
    lead="景色のいい場所や立ち寄った店を、写真と位置で残せます。走っている途中でも、あとからでも投稿できます。",
    tags=("free", "login"),
    sections=[
        sec("post", "投稿のしかた", "", steps(
            step("発見タブ右下の「+」→「スポットを投稿」",
                 "<p>写真を選ぶか、「カメラを開く」でその場で撮ります。「スポット投稿の使い方」でいつでも説明を見られます。</p>",
                 shot("spot-01", "操作を選択。スポットを投稿・カメラを開く・スポット投稿の使い方", rings=[(50, 45.1, 65, 5)])),
            step("写真と場所",
                 "<p>写真に残っている位置情報から場所を決めます。位置情報が入っていない写真は使えません（カメラの位置情報をオンに）。</p>"
                 "<p>何枚か載せるときは、同じ場所で撮ったものにしてください。1枚目から離れすぎた写真は保存できません。</p>",
                 shot("spot-02", "投稿の入力画面。画像ギャラリー・画像を追加する・位置情報")),
            step("おすすめポイントと近くの道",
                 "<p><b>おすすめポイント</b>（景色・絶景、ワインディング、グルメ、カフェ、温泉、休憩・道の駅 など）はいくつでも選べます。選んでおくと、札で探す人や「あなた向け」に届きやすくなります。</p>"
                 "<p><b>近くの道</b> は自動で入ります。違うときは鉛筆で直せます。場所の名前・コメント・タグを入れて「登録」で投稿します。</p>",
                 shot("spot-03", "住所情報・おすすめポイント・近くの道", rings=[(50, 71.8, 94, 18.5)])),
        )),
        sec("look", "投稿を見返す", "", steps(
            step("旅ごとにまとまる",
                 "<p>マイページの「投稿したスポット」から、旅ごと・新しい順・県ごと・地図で見返せます。おすすめポイントが無い投稿は、あとから写真を見ながら足せます。</p>",
                 shot("spot-04", "投稿した場所。旅ごとに 10月31日 群馬県 1か所 などとまとまっている")),
        )),
    ],
)

# ===== 発見 =====
page(
    slug="discover", group="スポットとプラン", short="スポットを探す", icon="discover-01",
    title="行きたい場所を探す",
    desc="発見タブで、ほかの人が投稿したスポットを地図と一覧で探す。札・言葉での絞り込み、人気ランキング。",
    lead="ほかの人が投稿したスポットを、地図や一覧で探せます。気になる場所が見つかったら、目的地にしてルートを作るか、プランにまとめておけます。",
    tags=("free",),
    sections=[
        sec("find", "地図と一覧", "", steps(
            step("マップ表示・リスト表示",
                 "<p>発見タブの「マップ表示」「リスト表示」で切り替えます。上の検索欄で言葉を、札（景色・絶景、ワインディング、グルメ、カフェ…）で種類を絞れます。</p>"
                 "<p>「共有ルート」では、ほかの人が共有した走行ルートを探せます。</p>",
                 pair(shot("route-01", "発見タブのマップ表示"), shot("discover-01", "発見タブのリスト表示。写真のカード"))),
            step("地図の長押し",
                 "<p>地図を長押しすると、その場所の住所が出て、プランに入れたり Google マップで開いたりできます。</p>", "", wide=True),
        )),
        sec("rank", "人気ランキング", "", steps(
            step("みんなの人気・あなた向け",
                 "<p>発見タブの「人気ランキング」では、ルートの行き先やプランに選ばれた数から、人気の道とスポットを出します。3人以上に選ばれたものだけで、誰が選んだかは出しません。全期間と直近90日を切り替えられます。</p>", "", wide=True),
        )),
    ],
)

# ===== プラン =====
page(
    slug="plan", group="スポットとプラン", short="ツーリングプラン", icon="plan-01",
    title="ツーリングプランを作る",
    desc="行きたいスポットをまとめたツーリングプランの作り方、おまかせ、プランからルートを作ってナビ。",
    lead="行きたいスポットをまとめて、ひとつのツーリングプランにできます。当日はそのままルートを作れます。",
    tags=("free", "login", "web"),
    sections=[
        sec("make", "プランを作る", "", steps(
            step("プランタブ",
                 f"<p>{k(1)} <b>+</b> で新しいプラン、{k(2)} <b>サイコロ</b> でおまかせ（行き先が決まっていないときに、出てきた案から選べます）、{k(3)} 地図ですべてのプランを見られます。</p>"
                 "<p>無料は3つ、Plus は10までプランを持てます。</p>",
                 shot("plan-01", "ツーリングプランの一覧", boxes=[(1, 10, 8.8, 7, 4.5), (2, 23, 8.8, 7, 4.5), (3, 64, 8.8, 7, 4.5)])),
            step("スポットを足す・並べる",
                 f"<p>プランを開いて {k(1)}<b>+</b> で、スポット・地図と検索・おすすめ道路から足します。「編集」で順番を入れ替えます。</p>"
                 f"<p>{k(2)} のナビのボタンで、このプランを順に回るルートの作成画面に進みます。</p>",
                 shot("plan-02", "プラン「散歩」。道の駅和紙の里ひがしちちぶなど3スポット", boxes=[(1, 73, 13.9, 7, 6), (2, 82, 13.9, 7, 6)])),
        )),
        sec("web", "Web でも", "", "<p>プランは Web の <a href=\"/touring-plan.html\">ツーリングプラン</a> でも作れます。パソコンで作ったプランはアプリにも出ます（<a href=\"web-route.html\">Web でルートを作る</a>）。</p>"),
    ],
)

# ===== Web でルート =====
page(
    slug="web-route", group="Web", short="Web でルートを作る", icon="web-02",
    title="Web でルートを作って、アプリでナビ",
    desc="パソコンのブラウザでツーリングプランからルートを作り、アプリに送ってナビを始めるまで。",
    lead="大きな画面でじっくりルートを作って、当日はアプリで走る。Web でプランからルートを作り、アプリに送れます。",
    tags=("plus", "web", "login"),
    sections=[
        sec("make", "Web でルートを作る", "", steps(
            step("プランを開いて条件を決める",
                 f"<p>Web のメニューの「<a href=\"/route-maker.html\">ルートを作る</a>」で、<a href=\"/touring-plan.html\">ツーリングプラン</a> を選んでルートを作ります。出発地（走るときの現在地か、プランの最初の場所）・バイク・避ける道・{k(1)}楽しい道（つまみ）・走る日時を決めて {k(2)}「ルートを作る」。</p>",
                 shot("web-01", "Web のルート作成。バイク・避ける道・楽しい道のつまみ・走る日時と、右に地図", boxes=[(1, 18, 50, 31, 10), (2, 18, 84, 31, 5)]), wide=True),
            step("候補を選んでアプリに送る",
                 f"<p>候補の距離・時間・有料の区間を見比べて選び、{k(1)}「このルートをアプリに送る」。足りないときは {k(2)}「距離ガバでもっと広く探す」。</p>"
                 "<p>アプリでは、目的地を決める画面の「Web で作ったルート」に届きます。開くとそのままナビを始められます。</p>",
                 shot("web-02", "候補3本（235.9km・260.5km・217.7km）と「このルートをアプリに送る」", boxes=[(1, 18, 73, 30, 5), (2, 18, 65.8, 30, 4.5)]), wide=True),
        )),
        sec("faq", "よくある質問", "", faq(
            ("Web でルートを作れません", "Web のルート作成は Plus の機能です。アプリと同じアカウントでログインしてください。"),
        )),
    ],
)


# ---------------------------------------------------------------- 書き出し

HEAD = """<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="utf-8">
  <script>/* 古い住所（biketeilen.web.app）で開いたら同じページの新しい住所へ移す（2026-12-17 touringspotshare.com へ）。/.well-known と /v1/web はページでないので移らない */if(/^biketeilen\\.(web\\.app|firebaseapp\\.com)$/.test(location.hostname))location.replace("https://touringspotshare.com"+location.pathname+location.search+location.hash);</script>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png">
  <link rel="icon" type="image/png" sizes="16x16" href="/favicon-16x16.png">
  <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
  <link rel="icon" href="/favicon.ico">
  <title>{title} | 操作ガイド | ツーリングスポットシェア</title>
  <meta name="description" content="{desc}">
  <meta name="robots" content="index, follow">
  <meta property="og:type" content="article">
  <meta property="og:title" content="{title} — ツーリングスポットシェア 操作ガイド">
  <meta property="og:description" content="{desc}">
  <meta property="og:image" content="{og}">
  <link rel="canonical" href="{site}/guide/{file}">
  <!-- ⚠️ assets-src/guide/build.py で書き出したファイル。手で直さない -->
  <script src="/menu.js?v=9" defer></script>
  <link rel="stylesheet" href="/site.css?v=6">
  <link rel="stylesheet" href="/guide/guide.css?v={css_v}">
  <script defer src="/__/firebase/12.4.0/firebase-app-compat.js"></script>
  <script defer src="/__/firebase/12.4.0/firebase-analytics-compat.js"></script>
  <script defer src="/__/firebase/init.js"></script>
  <script defer src="/analytics.js?v=2"></script>
  <script defer src="/app-link.js?v=2"></script>
  <script defer src="/guide/guide.js?v={js_v}"></script>
</head>
"""

FOOT = """
    <section class="ts-card gd-cta" aria-labelledby="h-cta">
      <h2 id="h-cta">次の週末の1本を、探しに。</h2>
      <p>ツーリングスポットシェアは無料でダウンロードできます（iOS）。</p>
      <div class="store-badges" data-placement="guide-{slug}">
        <a href="{store}" target="_blank" rel="noopener">
          <img src="https://developer.apple.com/app-store/marketing/guidelines/images/badge-download-on-the-app-store.svg" alt="App Store からダウンロード" width="120" height="40">
        </a>
      </div>
    </section>
    <p class="gd-foot-note">画面は開発中の版で撮ったもので、ストアの版と少し違うことがあります。「次の版から」の札は、次のアップデートで使えるようになる機能です。ナビは目安です。実際の交通規制・標識に従って走行してください。動画は YouTube（youtube-nocookie.com）から、再生を押したときだけ読み込みます。</p>
  </main>

  <footer class="ts-footer">
    <nav aria-label="サイトの案内">
      <a href="/about.html">アプリ紹介</a>
      <a href="/features.html">機能ガイド</a>
      <a href="/guide/">操作ガイド</a>
      <a href="/support.html">サポート</a>
      <a href="/privacypolicy/privacypolicy.html">プライバシーポリシー</a>
      <a href="/termsofservice/termsofservice.html">利用規約</a>
    </nav>
    <div>© ツーリングスポットシェア（biketeilen）</div>
  </footer>
</body>
</html>
"""


def video_block(slug):
    return (f'<section class="gd-sec" data-video-section hidden aria-labelledby="h-videos">'
            f'<h2 id="h-videos">動画で見る</h2><div class="gd-videos" data-videos="{slug}"></div>'
            f'<p class="gd-video-note">再生を押すと YouTube の動画を読み込みます。</p></section>')


def render_page(i, p):
    toc = "".join(
        f'<li><a href="#{s.split(chr(34))[3]}">{html.unescape(s.split("<h2")[1].split(">", 1)[1].split("<")[0])}</a></li>'
        for s in p["sections"] if s.startswith('<section class="gd-sec" id="'))
    prev_p = PAGES[i - 1] if i > 0 else None
    next_p = PAGES[i + 1] if i + 1 < len(PAGES) else None
    pager = '<nav class="gd-pager" aria-label="前後のページ">'
    pager += (f'<a class="ts-card" href="{prev_p["slug"]}.html"><small>前へ</small>{prev_p["short"]}</a>' if prev_p else "<span></span>")
    pager += (f'<a class="ts-card" href="{next_p["slug"]}.html"><small>次へ</small>{next_p["short"]}</a>' if next_p else "<span></span>")
    pager += "</nav>"
    og = f'{SITE}/guide/img/{p["icon"]}.webp'
    out = HEAD.format(title=p["title"], desc=html.escape(p["desc"]), og=og, site=SITE, file=p["slug"] + ".html", css_v=CSS_V, js_v=JS_V)
    out += f"""<body class="ts-page">
  <header class="ts-header">
    <a class="ts-header__back" href="/guide/" aria-label="操作ガイドの一覧へ">‹</a>
    <h1 class="ts-header__title">{p["title"]}</h1>
  </header>

  <main class="ts-main">
    <p class="gd-crumb"><a href="/guide/">操作ガイド</a></p>
    <p class="gd-lead">{p["lead"]}</p>
    <div class="gd-meta">{tags(*p["tags"])}</div>
    <nav class="ts-card gd-toc" aria-label="このページの中身"><h2>このページの中身</h2><ol>{toc}<li><a href="#h-cta">アプリを入れる</a></li></ol></nav>
    {video_block(p["slug"])}
    {"".join(p["sections"])}
    {pager}
"""
    out += FOOT.format(slug=p["slug"], store=STORE)
    return out


def render_index():
    groups = []
    for p in PAGES:
        if p["group"] not in groups:
            groups.append(p["group"])
    body = ""
    for g in groups:
        cards = ""
        for p in PAGES:
            if p["group"] != g:
                continue
            w, h = webp_size(p["icon"])
            cards += (f'<a class="ts-card gd-card" href="{p["slug"]}.html"><img src="img/{p["icon"]}.webp" width="{w}" height="{h}" loading="lazy" alt="">'
                      f'<div><h3>{p["short"]}</h3><p>{html.escape(p["desc"])}</p></div></a>')
        body += f'<section class="gd-group"><h2>{g}</h2><div class="gd-grid">{cards}</div></section>'
    out = HEAD.format(title="操作ガイド", desc="バイクのナビ「ツーリングスポットシェア」の使い方を、画面の写真と動画で。ルートの作り方、距離ガバモード、音声ナビ、おすすめ道路、125cc・原付、道の駅、走行記録まで。",
                      og=f"{SITE}/images/ogp.png", site=SITE, file="", css_v=CSS_V, js_v=JS_V)
    out = out.replace("<title>操作ガイド | 操作ガイド | ", "<title>操作ガイド | ")
    out += f"""<body class="ts-page">
  <header class="ts-header ts-header--hero">
    <h1 class="ts-header__title">操作ガイド</h1>
    <p class="ts-header__sub">画面の写真と動画で、ひとつずつ。</p>
  </header>

  <main class="ts-main">
    <p class="gd-lead">行き先を入れて楽しい道を通るルートを作り、声の案内で走って、記録に残すまで。アプリの画面を順に追って説明します。できることの一覧は <a href="/features.html">機能ガイド</a> へ。</p>
    {video_block("index")}
    {body}
"""
    out += FOOT.format(slug="index", store=STORE)
    return out


def main():
    os.makedirs(OUT, exist_ok=True)
    for i, p in enumerate(PAGES):
        with open(os.path.join(OUT, p["slug"] + ".html"), "w", encoding="utf-8") as f:
            f.write(render_page(i, p))
    with open(os.path.join(OUT, "index.html"), "w", encoding="utf-8") as f:
        f.write(render_index())
    print(f"書き出し: {len(PAGES)} ページ + index.html → {OUT}")


if __name__ == "__main__":
    main()
