#!/usr/bin/env python3
"""
admin/buildCensusTraffic.py

**道路交通センサス（令和3年度・国土交通省）の区間の数字を OSM の道に移し**、`admin/data/census-ways.json` に書く。
サーバ（`admin/lib/censusTraffic.js`）が、ルート候補の「混みやすい区間」（平日の朝夕）を数えるのに使う。

【なぜ要るか】
利用者の要望（2026-12-05）「渋滞を避けて…ルートを提案・生成をさらに強化したい」→ 設計書
`docs/route-enhancement-plan.md` の 1 章（app repo）。段階A は候補に「混みやすい区間 4.2km（平日の朝夕）」を出すだけ。

【データ】
公開されているのは CSV（箇所別基本表 `kasyoNN.csv`・CP932）と PDF だけで、**区間の線の形は無い**。
CSV に座標は無く、位置の手がかりは「路線番号・起点側／終点側の接続（交わる道の区間番号・市区町村境）・区間延長」だけ。
利用条件は公共データ利用規約（PDL1.0）。**出典の表示が要る**:
「出典：令和3年度全国道路・街路交通情勢調査（国土交通省）を加工して作成」（アプリの説明にも書く）。

【当て方】（設計書 1.2.1。東京で測った: 国道 92%・主要地方道 86% が区切りの間の距離 ±20% に収まる）
1. 路線ごとに区間を区間番号の順に並べ、「前の区間の終点側＝次の区間の起点側」で鎖にする
2. 区切り（区間の境目）ごとに OSM で目印の候補を探す
   - 交わる道: **区間番号に交わる道の種別と路線番号が入っている**（`13403180150` = 東京・主要地方道・318号＝環七）
     → 同じ `ref` の道との交点。都市高速・高速は番号の対応表（`SHUTO`・`EXPWY`）で、ランプのまとまりから探す
   - 市区町村境（接続区分 6「○○区・○○区境」）: 両方の行政界（admin_level=7）に入っている線との交点
   - 都県境（接続区分 3 で隣の県の区間番号）: admin_level=4 の線との交点
   - バイパスの分かれ目（同じ路線の区間番号）: 路線の本線が3本以上集まる所
3. 区切りを1つずつ決めず、**路線に沿って並べたときに「目印の間の道のり」と「区間延長の和」の差が小さい組み合わせ**を選ぶ
   （外れた目印は罰つきで飛ばす）。目印の無い区切りは区間延長の比で置く
4. **区間の市区町村（CSV の市区町村コード）から 2km より外れた区間がある鎖は、近くの目印だけで当て直す**
   （`Matcher.run`。それでも外れるものは捨てる）。目印の間の道のりは、たまたま別の町でも合う
5. 区間の道筋が通る OSM の道に、その区間の数字を付ける（道の長さの半分以上か 300m 以上を占める区間）

⚠️ 国道の道は **路線リレーション（`network=JP:national`）＋ `ref` が合う trunk** に絞る。`ref` だけだと
   同じ番号の県道（神奈川県道6号など）が混ざり、国道6号が川崎に飛んだ（2026-12-06 実測）
⚠️ 主要地方道は `ref` が合う primary・secondary・tertiary で、その県の中にあるものだけ（隣の県の同じ番号を混ぜない）。
   **OSM に `ref` が無い路線は丸ごと外れる**（都道307号は 28 区間とも 0）
⚠️ 高速との接続は **ランプ（motorway_link）のまとまりがその高速につながる所**。線の交点だと、
   真上を走る首都高（国道4号の上の1号上野線）で外れる

使い方（OSM の焼き直しのたびに作り直す。センサスの CSV は国交省のサイトから落とす）:
  ~/Documents/OSM道路データ更新/osm-env/bin/python admin/buildCensusTraffic.py \\
      ~/Documents/OSM道路データ更新/valhalla/japan_files/japan.osm.pbf <kasyoNN.csv の置き場> [--prefs 13,14] [--jobs 6]
  （pyosmium・shapely・osmium コマンドが要る。東京で約5分・全国は --jobs 6 で約25分）
  県ごとの結果は作業場（--work）に残し、最後に全部をまとめて `admin/data/census-ways.json` に書く。

形: { source, osm, built, prefs: [...], ways: { "<OSM の道 ID>": [混雑度×100, 朝夕の旅行速度×10, 昼間の旅行速度×10(, 細い区間の車道幅員×10)] } }
  旅行速度（km/h）は上り下りの平均（段階A は向きを見ない）。値が無ければ -1。
  4つ目は**細い区間の道だけ**に付く（車道 5.5m 未満＝センサスの車線数 1。幅が分からなければ 0）。
  利用者の判断（2026-12-07）「センサスの1の道で細い区間の目印として使いたい」→ ルート候補の札と地図・おすすめ道路の札・
  ナビの音声・125cc の経路で避ける（設計書 app repo `docs/census-narrow-winter-plan.md`）。

冬期通行不可の区間（異常気象時等通行規制区分 5〜8）は、県ごとに作業場の `census-winter-NN.json` に線の形つきで書く。
`buildCensusWinterCandidates.js` が調整ツールの規制の候補（`data/restriction-census-winter/`）にする（同じ設計書）。
"""
import argparse
import collections
import concurrent.futures
import csv
import heapq
import io
import json
import math
import os
import re
import subprocess
import sys
import tempfile
import time
import unicodedata

PREF_NAMES = ["北海道", "青森県", "岩手県", "宮城県", "秋田県", "山形県", "福島県", "茨城県", "栃木県", "群馬県",
              "埼玉県", "千葉県", "東京都", "神奈川県", "新潟県", "富山県", "石川県", "福井県", "山梨県", "長野県",
              "岐阜県", "静岡県", "愛知県", "三重県", "滋賀県", "京都府", "大阪府", "兵庫県", "奈良県", "和歌山県",
              "鳥取県", "島根県", "岡山県", "広島県", "山口県", "徳島県", "香川県", "愛媛県", "高知県", "福岡県",
              "佐賀県", "長崎県", "熊本県", "大分県", "宮崎県", "鹿児島県", "沖縄県"]
PREF = {f"{i + 1:02d}": n for i, n in enumerate(PREF_NAMES)}

#: 都市高速（道路種別 2）の路線番号 → OSM の ref（首都高）。ほかの都市高速は分からない（目印なし＝距離で置く）
SHUTO = {1: "C1", 2: "C1", 3: "C1", 4: "C1", 5: "KK", 10: "1", 11: "1", 20: "2", 30: "3", 40: "4", 50: "5",
         51: "B", 52: "B", 60: "6", 70: "7", 90: "9", 100: "11", 120: "C2", 130: "S1", 150: "10"}
#: 高速自動車国道（道路種別 1）の路線番号 → OSM の ref（東京で出てきたものだけ）
EXPWY = {1010: "E1", 1101: "E20", 1110: "C3", 1800: "E17"}
#: 交わる道の種別 → OSM の道の種類（`ref` で探すとき）
CLASS = {3: {"trunk", "primary"}, 4: {"primary", "secondary"}, 6: {"secondary", "tertiary"}}
GRAPH_HW = {"motorway", "trunk", "primary", "secondary", "tertiary", "unclassified",
            "motorway_link", "trunk_link", "primary_link", "secondary_link", "tertiary_link"}
MAIN = {"motorway", "trunk", "primary", "secondary", "tertiary"}
NATIONAL_NETWORKS = {"JP:national", "JP:NationalSpur"}
#: 当てる道路種別（3 一般国道・4 主要地方道）。⚠️ 一般県道・市道（6）は交わる道が区道で目印が少ない（まだ測っていない）
ROAD_TYPES = ("3", "4")

#: 目印の間の道のりと区間延長の和の差の許し（±20%・下限 100m。区間延長は 0.1km 単位）
def TOL(S): return max(0.2 * S, 100.0)
#: 目印を飛ばす罰（許しの何倍の外れと同じか）
SKIP_PENALTY = 1.5
#: 何個先の目印までつなぐか
LOOK = 4
#: 1つの区切りで見る目印の候補の数
MAX_CANDIDATES = 12
#: 路線の道から何升目までを探す範囲にするか（升目は `CORRIDOR_CELL` 度＝約300m）
CORRIDOR_CELL = 0.003
#: 区間の数字を道に付ける: 道の長さのこの割合か、この長さ（m）を区間の道筋が通れば付ける
ASSIGN_SHARE = 0.5
ASSIGN_METERS = 300.0
#: 区間の市区町村の境からこの広さ（度＝約2km）までは「その市区町村」とみなす
CITY_MARGIN = 0.02
#: 当てなかった区間の状態（数字を付けない）
UNUSED = ("目印の間の距離が合わない", "目印の間に入らない", "市区町村がちがう")


def hav(a, b):
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * 6371000 * math.asin(math.sqrt(h))


def middle(line):
    """線（[(緯度, 経度)…]）の道のりの真ん中の点"""
    steps = [hav(a, b) for a, b in zip(line, line[1:])]
    left = sum(steps) / 2
    for (a, b), d in zip(zip(line, line[1:]), steps):
        if left <= d:
            t = left / d if d else 0
            return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)
        left -= d
    return line[-1]


def refs_of(ref):
    return [x.strip() for x in (ref or "").split(";") if x.strip()]


KANJI = {"〇": 0, "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}


def norm(s):
    """名前の比べ方: 全角半角・漢数字（「八号線」→「8号線」）をそろえる"""
    s = unicodedata.normalize("NFKC", s or "")

    def k2n(m):
        t = m.group(0)
        if "十" not in t:
            return str(int("".join(str(KANJI[c]) for c in t)))
        a, _, b = t.partition("十")
        return str((KANJI[a] if a else 1) * 10 + (KANJI[b] if b else 0))
    return re.sub(r"[〇一二三四五六七八九十]+", k2n, s).replace(" ", "")


def num(x):
    try:
        return float(x)
    except (TypeError, ValueError):
        return None


def mean(xs):
    xs = [x for x in xs if x is not None and x > 0]
    return sum(xs) / len(xs) if xs else None


def read_census(path):
    """kasyoNN.csv（CP932）か UTF-8 に直したもの"""
    raw = open(path, "rb").read()
    for enc in ("utf-8-sig", "cp932"):
        try:
            text = raw.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    rows = list(csv.DictReader(io.StringIO(text)))
    # ⚠️ **区間番号は11桁にそろえる。** 北海道〜栃木（01〜09）の CSV は頭の 0 が落ちて10桁
    #    （`3300451710` = 03・国道・45号）。そのままだと交わる道の種別・路線番号を1桁ずれて読み、
    #    岩手で交わる道の目印がほぼ見つからなかった（2026-12-06 実測）
    for r in rows:
        for k in ID_COLUMNS:
            v = (r.get(k) or "").strip()
            if v.isdigit() and len(v) == 10:
                r[k] = v.zfill(11)
    return rows


#: 区間番号の列（11桁＝県2・道路種別1・路線番号4・連番4）
ID_COLUMNS = ("交通調査基本区間番号", "起点側／交通調査基本区間番号", "終点側／交通調査基本区間番号")


def segment_values(r):
    """区間の数字（混雑度・朝夕と昼間の旅行速度の上り下りの平均・車線数・車道幅員・冬期通行不可など）"""
    return {
        "konz": num(r.get("混雑度")),
        "me": mean([num(r.get("朝夕（混雑時）／上り／旅行速度／合計（ｋｍ／ｈ）")),
                    num(r.get("朝夕（混雑時）／下り／旅行速度／合計（ｋｍ／ｈ）"))]),
        "dt": mean([num(r.get("昼間（非混雑時）／上り／旅行速度／合計（ｋｍ／ｈ）")),
                    num(r.get("昼間（非混雑時）／下り／旅行速度／合計（ｋｍ／ｈ）"))]),
        # ⚠️ 車線数は**上下の合計**（一方通行の区間はその向きだけ）。「1」は車道幅員 5.5m 未満の「1車線道路」
        #    （センサスの説明 kasyorep.pdf (39)）。屈折車線・登坂車線は数えない
        "lanes": num(r.get("車線数")),
        #: 一方通行フラグ 1・2 が一方通行（0 は両方向）。⚠️ 区間まるごとの印なので細い区間の判断には使わない（`is_narrow`）
        "oneway": (r.get("一方通行フラグ") or "").strip() in ("1", "2"),
        #: 車道幅員（m）。区間の代表の断面
        "width": num(r.get("幅員構成／車道幅員（ｍ）")),
        #: 異常気象時等通行規制区分（1 なし・2 雨量・3 雪・4 その他・5 冬期通行不可・6〜8 それぞれ＋冬期通行不可）
        "weather": (r.get("異常気象時等通行規制区分") or "").strip(),
    }


#: 細い区間の車道幅員の上限（m）。センサスの「1車線道路」の定義（車道幅員 5.5m 未満）
NARROW_MAX_WIDTH = 5.5
#: 冬期通行不可を含む異常気象時等通行規制区分
WINTER_CODES = {"5": "冬期通行不可", "6": "雨量規制＋冬期通行不可", "7": "雪の規制＋冬期通行不可",
                "8": "その他の規制＋冬期通行不可"}


def osm_width(s):
    """OSM の width（"5"・"5.5 m"・"5,5"）→ m。読めなければ None"""
    m = re.match(r"\s*([0-9]+(?:[.,][0-9]+)?)\s*(m)?\s*$", s or "")
    return float(m.group(1).replace(",", ".")) if m else None


def is_narrow(v, w):
    """細い区間の道か: センサスの「1車線道路」（車道 5.5m 未満）で、OSM が両方向・広くないとしているもの。

    ⚠️ **OSM が車線2以上・幅 5.5m 以上なら細いと言わない。** センサスは区間の代表の断面1か所（2021年）で、
       区間の一部だけが細い・その後に広げた道がある。OSM の道ごとの札のほうが細かい
    ⚠️ **一方通行かどうかは OSM の道ごとの札で決める**（一方通行の道は外す。上下線が分かれた道の片側は細い道ではない）。
       センサスの一方通行フラグは見ない。区間のどこかが一方通行なら区間まるごとに付くので、麓の約150m だけが
       一方通行の暗峠（国道308号・大阪側 2.1km）で、両方向の峠道まで細い区間から外れていた（利用者 2026-12-24）
    ⚠️ OSM は一方通行の登録が抜けている道がある。センサスが一方通行の区間は、警察の規制でも一方通行なら外す（`PoliceOneways`）
    """
    if v["lanes"] != 1:
        return False
    if v["width"] is not None and v["width"] >= NARROW_MAX_WIDTH:
        return False
    if (w.get("oneway") or "no") not in ("no", "false", "0"):
        return False
    lanes = num((w.get("lanes") or "").split(";")[0])
    if lanes is not None and lanes >= 2:
        return False
    width = osm_width(w.get("width"))
    if width is not None and width >= NARROW_MAX_WIDTH:
        return False
    return True


class PoliceOneways:
    """警察の規制データ（JARTIC・`data/jartic-oneways.json`）の一方通行の線。道がその上にあるかを見る。

    OSM に一方通行の登録が無くても、センサスと警察の両方が一方通行としている道（大阪の八尾茨木線など約1.4km）を
    細い区間にしないため。⚠️ 向きは県で違うので見ない（`lib/jarticOneways.js`）
    """
    CELL = 0.002
    #: 線からの近さ（m）・向きの差（cos。30°）・道のこの割合が重なれば一方通行とみなす
    NEAR, COS, SHARE = 12.0, 0.866, 0.5

    def __init__(self, lines):
        self.grid = collections.defaultdict(list)
        for line in lines:
            for a, b in zip(line, line[1:]):
                xs, ys = sorted((a[0], b[0])), sorted((a[1], b[1]))
                for cx in range(int(xs[0] // self.CELL) - 1, int(xs[1] // self.CELL) + 2):
                    for cy in range(int(ys[0] // self.CELL) - 1, int(ys[1] // self.CELL) + 2):
                        self.grid[(cx, cy)].append((a, b))

    @classmethod
    def load(cls, path, prefecture):
        doc = json.load(open(path, encoding="utf-8"))
        return cls([line for o in doc["oneways"] if o["prefecture"] == prefecture for line in o["lines"]])

    def on(self, at, d):
        """点 at（経度, 緯度）のそばに、向き d の線があるか"""
        k = 111320 * math.cos(math.radians(at[1]))
        for a, b in self.grid.get((int(at[0] // self.CELL), int(at[1] // self.CELL)), ()):
            ax, ay, bx, by = (a[0] - at[0]) * k, (a[1] - at[1]) * 110540, (b[0] - at[0]) * k, (b[1] - at[1]) * 110540
            ex, ey = bx - ax, by - ay
            q = math.hypot(ex, ey)
            if q < 1:
                continue
            t = max(0.0, min(1.0, -(ax * ex + ay * ey) / (q * q)))
            if math.hypot(ax + t * ex, ay + t * ey) < self.NEAR and abs(ex * d[0] + ey * d[1]) / q > self.COS:
                return True
        return False

    def covers(self, pts):
        """道（[(節ID, 緯度, 経度)…]）の半分以上が一方通行の線の上にあるか"""
        total = hit = 0
        for (_, la, lo), (_, lb, lob) in zip(pts, pts[1:]):
            dx, dy = (lob - lo) * 111320 * math.cos(math.radians(la)), (lb - la) * 110540
            length = math.hypot(dx, dy)
            if length < 0.1:
                continue
            n = max(1, int(length // 10))
            for i in range(n):
                t = (i + 0.5) / n
                total += length / n
                if self.on((lo + (lob - lo) * t, la + (lb - la) * t), (dx / length, dy / length)):
                    hit += length / n
        return total > 0 and hit >= self.SHARE * total


# ---------------------------------------------------------------- OSM を読む

def extract_prefecture(pbf, pref_code, prefectures_geojson, work):
    """県の**各部分（本土・島）の四角を約5km広げた範囲**を切り出す（隣の県との境の目印と、境をまたぐ道のため）。

    ⚠️ **県の形そのものを広げて使わないこと。** 手元の県の形はとても粗く（東京の本体で40点）、3km 広げても
       境の近くが切れて、目印の間に入らない区間が 176 → 364 に増えた（2026-12-06 実測。四角なら試作と同じ 1,104 区間が両端の目印で合う）
    """
    from shapely.geometry import shape, mapping, box
    from shapely.ops import unary_union
    doc = json.load(open(prefectures_geojson, encoding="utf-8"))
    feat = next(f for f in doc["features"] if f["properties"].get("iso_3166_2") == f"JP-{pref_code}")
    geom = shape(feat["geometry"])
    parts = getattr(geom, "geoms", [geom])
    poly = unary_union([box(*p.bounds).buffer(0.05, join_style=2) for p in parts])
    area = os.path.join(work, f"area-{pref_code}.geojson")
    json.dump({"type": "Feature", "properties": {}, "geometry": mapping(poly)}, open(area, "w"))
    out = os.path.join(work, f"pref-{pref_code}.osm.pbf")
    # ⚠️ **県・市区町村の境の関係は丸ごと入れる**（`-S types=boundary`）。海の上を通る境（岩手・宮城など）は
    #    四角の外に出るので、入れないと県の輪が閉じず「県の中か」（`Matcher.in_pref`）が盛岡でも偽になり、
    #    主要地方道が全部外れた（2026-12-06 実測・岩手で延長の 65% が入らない）
    subprocess.run(["osmium", "extract", "-p", area, "-s", "smart",
                    "-S", "types=boundary", "-S", "tags=admin_level=4,admin_level=7",
                    pbf, "-o", out, "--overwrite"],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return out


def load_osm(pbf):
    import osmium  # ⚠️ osm-env の Python で動かすこと（pyosmium）

    class Rel(osmium.SimpleHandler):
        def __init__(self):
            super().__init__()
            self.routes = []
            self.bounds = []

        def relation(self, r):
            t = dict(r.tags)
            if t.get("type") == "route" and t.get("route") == "road":
                self.routes.append((r.id, t, [(m.type, m.ref) for m in r.members]))
            elif t.get("boundary") == "administrative" and t.get("admin_level") in ("4", "7"):
                self.bounds.append((t.get("name"), t.get("admin_level"), [m.ref for m in r.members if m.type == "w"]))

    rh = Rel()
    rh.apply_file(pbf)
    bway = set(w for b in rh.bounds for w in b[2])

    class Way(osmium.SimpleHandler):
        def __init__(self):
            super().__init__()
            self.ways = {}
            self.bgeom = {}

        def way(self, w):
            hw = w.tags.get("highway")
            if hw in GRAPH_HW:
                try:
                    pts = [(n.ref, n.lat, n.lon) for n in w.nodes]
                except osmium.InvalidLocationError:
                    return
                # ⚠️ 車線数・幅・一方通行は細い区間の判断（`is_narrow`）に使う
                self.ways[w.id] = dict(hw=hw, ref=w.tags.get("ref"), name=w.tags.get("name"), pts=pts,
                                       lanes=w.tags.get("lanes"), width=w.tags.get("width"),
                                       oneway=w.tags.get("oneway"))
            if w.id in bway:
                try:
                    self.bgeom[w.id] = [(n.lat, n.lon) for n in w.nodes]
                except osmium.InvalidLocationError:
                    pass

    wh = Way()
    wh.apply_file(pbf, locations=True)
    return dict(ways=wh.ways, routes=rh.routes, bounds=rh.bounds, bgeom=wh.bgeom)


# ---------------------------------------------------------------- 当てる

def seg_intersect(p1, p2, q1, q2):
    k = math.cos(math.radians(p1[0]))
    ax, ay = p1[1] * k, p1[0]
    bx, by = p2[1] * k, p2[0]
    cx, cy = q1[1] * k, q1[0]
    dx, dy = q2[1] * k, q2[0]
    den = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx)
    if abs(den) < 1e-15:
        return None
    t = ((cx - ax) * (dy - cy) - (cy - ay) * (dx - cx)) / den
    u = ((cx - ax) * (by - ay) - (cy - ay) * (bx - ax)) / den
    if 0 <= t <= 1 and 0 <= u <= 1:
        return (p1[0] + t * (p2[0] - p1[0]), p1[1] + t * (p2[1] - p1[1]))
    return None


CELL = 0.004


def cells_of(a, b):
    x0, x1 = sorted((a[1], b[1]))
    y0, y1 = sorted((a[0], b[0]))
    for cx in range(int(x0 // CELL), int(x1 // CELL) + 1):
        for cy in range(int(y0 // CELL), int(y1 // CELL) + 1):
            yield (cx, cy)


def corridor_cell(p):
    return (int(p[0] // CORRIDOR_CELL), int(p[1] // CORRIDOR_CELL))


class Matcher:
    #: 市区町村コード → 形。`run` が1回目の結果から決める。空なら目印を絞らない
    areas = {}

    def __init__(self, osm, pref_code):
        self.d = osm
        self.W = osm["ways"]
        self.pref_code = pref_code
        W = self.W
        self.ref_idx = collections.defaultdict(list)
        self.name_idx = collections.defaultdict(list)
        for wid, w in W.items():
            for r in refs_of(w["ref"]):
                self.ref_idx[r].append(wid)
            if w["name"]:
                self.name_idx[norm(w["name"])].append(wid)
        self.rel_by_name = collections.defaultdict(list)
        for name, lvl, members in osm["bounds"]:
            self.rel_by_name[(name, lvl)].append(set(members))
        # 道のつながり（長さだけ。費用は路線ごと）
        self.pos = {}
        self.nbr = collections.defaultdict(list)
        for wid, w in W.items():
            pts = w["pts"]
            for (u, la, lo), (v, lb, lob) in zip(pts, pts[1:]):
                self.pos[u] = (la, lo)
                self.pos[v] = (lb, lob)
                L = hav((la, lo), (lb, lob))
                self.nbr[u].append((v, L, wid))
                self.nbr[v].append((u, L, wid))
        self.virtual = 0
        self.virtual_way = {}
        # 高速のランプのまとまり
        parent = {}

        def find(x):
            while parent.get(x, x) != x:
                parent[x] = parent.get(parent[x], parent[x])
                x = parent[x]
            return x
        for w in W.values():
            if w["hw"] == "motorway_link":
                ns = [p[0] for p in w["pts"]]
                for a, b in zip(ns, ns[1:]):
                    ra, rb = find(a), find(b)
                    if ra != rb:
                        parent[ra] = rb
        self.link_nodes = collections.defaultdict(set)
        for w in W.values():
            if w["hw"] == "motorway_link":
                for p in w["pts"]:
                    self.link_nodes[find(p[0])].add(p[0])
        node_mw = collections.defaultdict(set)
        for w in W.values():
            if w["hw"] == "motorway":
                for p in w["pts"]:
                    node_mw[p[0]].update(refs_of(w["ref"]))
        self.comp_refs = collections.defaultdict(set)
        for comp, ns in self.link_nodes.items():
            for n in ns:
                self.comp_refs[comp] |= node_mw.get(n, set())
        # 県の中かどうか（緯度の帯ごとに境の線分）
        self.band = collections.defaultdict(list)
        for name, lvl, members in osm["bounds"]:
            if lvl == "4" and name == PREF.get(pref_code):
                for w in members:
                    g = osm["bgeom"].get(w)
                    if not g:
                        continue
                    for a, b in zip(g, g[1:]):
                        for bnd in range(int(min(a[0], b[0]) * 100), int(max(a[0], b[0]) * 100) + 1):
                            self.band[bnd].append((a, b))

    def in_pref(self, p):
        y, x = p
        c = False
        for (a, b) in self.band.get(int(y * 100), ()):
            (ya, xa), (yb, xb) = a, b
            if (ya > y) != (yb > y) and xa + (y - ya) * (xb - xa) / (yb - ya) > x:
                c = not c
        return c

    # -------- 路線
    def route(self, road_type, n):
        W = self.W
        if road_type == "3":
            rel = {m for (rid, t, ms) in self.d["routes"]
                   if t.get("network") in NATIONAL_NETWORKS and t.get("ref") == n
                   for (typ, m) in ms if typ == "w"}
            ways = {wid for wid in rel if wid in W} | \
                   {wid for wid in self.ref_idx.get(n, []) if W[wid]["hw"] in {"trunk", "trunk_link", "motorway", "motorway_link"}}
        else:
            ways = {wid for wid in self.ref_idx.get(n, [])
                    if W[wid]["hw"] in {"primary", "secondary", "tertiary", "primary_link", "secondary_link", "tertiary_link"}
                    and self.in_pref(W[wid]["pts"][len(W[wid]["pts"]) // 2][1:])}
        rt = dict(n=n, ways=ways, main_nodes=set(), edges=[], grid=collections.defaultdict(list), corridor=set())
        for wid in ways:
            w = W[wid]
            for p in w["pts"]:
                c = corridor_cell(p[1:])
                for dx in (-1, 0, 1):
                    for dy in (-1, 0, 1):
                        rt["corridor"].add((c[0] + dx, c[1] + dy))
            if w["hw"] not in MAIN:
                continue
            pts = w["pts"]
            for (u, la, lo), (v, lb, lob) in zip(pts, pts[1:]):
                rt["main_nodes"].add(u)
                rt["main_nodes"].add(v)
                e = len(rt["edges"])
                rt["edges"].append((u, v, wid))
                for c in cells_of((la, lo), (lb, lob)):
                    rt["grid"][c].append(e)
        return rt

    def add_virtual(self, rt, e, p):
        u, v, wid = rt["edges"][e]
        self.virtual += 1
        x = -self.virtual
        self.pos[x] = p
        self.virtual_way[x] = wid
        for y in (u, v):
            L = hav(self.pos[y], p)
            self.nbr[x].append((y, L, wid))
            self.nbr[y].append((x, L, wid))
        rt["main_nodes"].add(x)
        return x

    def crossings(self, rt, lines):
        out = []
        for line in lines:
            for a, b in zip(line, line[1:]):
                seen = set()
                for c in cells_of(a, b):
                    for e in rt["grid"].get(c, ()):
                        if e in seen:
                            continue
                        seen.add(e)
                        u, v, _ = rt["edges"][e]
                        p = seg_intersect(self.pos[u], self.pos[v], a, b)
                        if p:
                            out.append(self.add_virtual(rt, e, p))
        return out

    def cluster(self, nodes, r=40.0):
        out = []
        for n in nodes:
            if all(hav(self.pos[n], self.pos[m]) > r for m in out):
                out.append(n)
        return out

    def dijkstra(self, rt, s, cutoff):
        """費用で探し、道のりも持つ。路線の道は1倍・ランプ1.2倍・ほかの道3倍。路線のまわりの升目の外へは出ない"""
        W = self.W
        ways = rt["ways"]
        corridor = rt["corridor"]
        cost = {s: 0.0}
        length = {s: 0.0}
        prev = {}
        q = [(0.0, s)]
        while q:
            c, u = heapq.heappop(q)
            if c > cost.get(u, 1e18) or c > cutoff:
                continue
            for v, L, wid in self.nbr[u]:
                if v >= 0 and corridor_cell(self.pos[v]) not in corridor:
                    continue
                f = (1.0 if W[wid]["hw"] in MAIN else 1.2) if wid in ways else 3.0
                nc = c + L * f
                if nc < cost.get(v, 1e18):
                    cost[v] = nc
                    length[v] = length[u] + L
                    prev[v] = (u, wid, L)
                    heapq.heappush(q, (nc, v))
        return length, prev

    def boundary_lines(self, a, b, lvl):
        A = self.rel_by_name.get((a, lvl))
        B = self.rel_by_name.get((b, lvl))
        if not A or not B:
            return None
        shared = set().union(*A) & set().union(*B)
        return [self.d["bgeom"][w] for w in shared if w in self.d["bgeom"]]

    def anchors(self, rt, kind, xid, label):
        W = self.W
        if kind == "6":
            m = re.match(r"(.+?)・(.+?)境", label or "")
            if not m:
                return [], "境の名前なし"
            lines = self.boundary_lines(m.group(1), m.group(2), "7")
            if lines is None:
                return [], "境の区域なし"
            return self.cluster(self.crossings(rt, lines)), "市区町村境"
        if not xid:
            return [], "接続先なし"
        if kind == "3" and xid[:2] != self.pref_code:
            lines = self.boundary_lines(PREF.get(self.pref_code), PREF.get(xid[:2]), "4")
            if lines is None:
                return [], "県境の区域なし"
            return self.cluster(self.crossings(rt, lines)), "都県境"
        try:
            t = int(xid[2])
            r = int(xid[3:7])
        except ValueError:
            return [], "区間番号が読めない"
        if t == 3 and str(r) == rt["n"]:
            deg = collections.Counter()
            for wid in rt["ways"]:
                if W[wid]["hw"] not in MAIN:
                    continue
                ns = [p[0] for p in W[wid]["pts"]]
                for a, b in zip(ns, ns[1:]):
                    deg[a] += 1
                    deg[b] += 1
            return self.cluster([n for n, c in deg.items() if c >= 3], 150), "バイパスの分かれ目"
        if t in (1, 2):
            key = (SHUTO if t == 2 else EXPWY).get(r)
            if not key:
                return [], "高速の番号なし"
            out = []
            for comp, rs in self.comp_refs.items():
                if key in rs:
                    out += [n for n in self.link_nodes[comp]
                            if n in rt["main_nodes"] or any(w in rt["ways"] for (_, _, w) in self.nbr[n])]
            if out:
                return self.cluster(out), "高速のランプ"
            lines = [[(p[1], p[2]) for p in W[w]["pts"]] for w in self.ref_idx.get(key, []) if W[w]["hw"] == "motorway"]
            return self.cluster(self.crossings(rt, lines)), "高速と交わる所"
        key = str(r)
        cls = CLASS.get(t, {"secondary", "tertiary"})
        ws = [wid for wid in self.ref_idx.get(key, []) if W[wid]["hw"] in cls]
        how = "ref"
        if not ws:
            ws = [wid for wid in self.ref_idx.get(key, []) if W[wid]["hw"] in (MAIN - {"motorway"}) | {"unclassified"}]
            how = "ref(種別ちがい)"
        if not ws:
            nm = norm(re.sub(r"（.*?）", "", label or ""))
            ws = self.name_idx.get(nm, []) or self.name_idx.get(nm.removesuffix("線"), [])
            how = "名前"
        if not ws:
            return [], "交わる道が見つからない"
        shared = set()
        for w in ws:
            for p in W[w]["pts"]:
                if p[0] in rt["main_nodes"]:
                    shared.add(p[0])
        lines = [[(p[1], p[2]) for p in W[w]["pts"]] for w in ws]
        return self.cluster(list(shared) + self.crossings(rt, lines)), "交わる道(" + how + ")"

    # -------- 市区町村
    def city_polygons(self):
        """[(市区町村の名前, 形)]。形は OSM の行政界（admin_level=7。東京23区は区、政令市は市）"""
        from shapely.geometry import LineString
        from shapely.ops import polygonize, unary_union
        out = []
        for name, lvl, members in self.d["bounds"]:
            if lvl != "7":
                continue
            lines = [LineString([(lo, la) for la, lo in g]) for g in (self.d["bgeom"].get(w) for w in members) if g and len(g) > 1]
            if not lines:
                continue
            area = unary_union(list(polygonize(unary_union(lines))))
            if not area.is_empty:
                out.append((name, area))
        return out

    def city_areas(self, results):
        """市区町村コード → その市区町村の形（`CITY_MARGIN` 広げたもの）。決められないコードは入れない。

        CSV にはコードしか無い。①「○○市・△△市境」の区切りにいちばん多く出る名前、②当たった区間がいちばん多く
        入っている市区町村、の順で決める（政令市は区のコードだが、形は市。区の名前では見つからず②になる）
        """
        from shapely.geometry import Point
        from shapely.prepared import prep
        from shapely.strtree import STRtree
        polygons = self.city_polygons()
        if not polygons:
            return {}
        tree = STRtree([a for _, a in polygons])
        by_name = collections.defaultdict(list)
        for i, (name, _) in enumerate(polygons):
            by_name[name].append(i)
        labels, votes = collections.defaultdict(collections.Counter), collections.defaultdict(collections.Counter)
        for r in results:
            for label in (r["frm"], r["to"]):
                m = re.match(r"(.+?)・(.+?)境", label or "")
                if m:
                    labels[r["city"]].update(m.groups())
            if r["status"] not in UNUSED and r["line"]:
                la, lo = middle(r["line"])
                votes[r["city"]].update(int(i) for i in tree.query(Point(lo, la), predicate="intersects"))
        out = {}
        for code in set(labels) | set(votes):
            i = None
            top = labels[code].most_common(2)
            if top and (len(top) == 1 or top[0][1] > top[1][1]) and len(by_name.get(top[0][0], ())) == 1:
                i = by_name[top[0][0]][0]
            elif votes[code]:
                best, n = votes[code].most_common(1)[0]
                if n >= 3 and n * 2 > sum(votes[code].values()):
                    i = best
            if i is not None:
                out[code] = prep(polygons[i][1].buffer(CITY_MARGIN))
        return out

    def in_city(self, city, p):
        """点 p（緯度, 経度）が市区町村（コード）の中か、すぐ近くか。市区町村が分からなければ真"""
        from shapely.geometry import Point
        area = self.areas.get(city)
        return area is None or area.intersects(Point(p[1], p[0]))

    # -------- 鎖を当てる
    def match_chain(self, rt, chain):
        """鎖（区間の列）を当てる。区間ごとに (状態, [(道ID, 通った長さ m)], 道筋の点 [(緯度, 経度)]) を返す"""
        Ls = [(num(r["区間延長（ｋｍ）"]) or 0) * 1000 for r in chain]
        cum = [0.0]
        for L in Ls:
            cum.append(cum[-1] + L)
        bnds = [("起点側", chain[0])] + [("終点側", r) for r in chain]
        cands = []
        for side, r in bnds:
            if not rt["main_nodes"]:
                cands.append(([], "OSM に路線なし"))
                continue
            c, how = self.anchors(rt, r[side + "／接続区分"], r[side + "／交通調査基本区間番号"], r[side + "／路線名等"])
            if self.areas:
                # ⚠️ 数を絞る（MAX_CANDIDATES）前に落とす。遠い候補で埋まると、正しい候補が残らない
                c = [n for n in c if self.in_city(r.get("市区町村コード") or "", self.pos[n])]
            cands.append((c[:MAX_CANDIDATES], how))
        A = [i for i, (c, _) in enumerate(cands) if c]
        best, back, cache = {}, {}, {}

        def dists(i, k):
            if (i, k) not in cache:
                ai = A.index(i)
                far = A[min(ai + LOOK, len(A) - 1)]
                cache[(i, k)] = self.dijkstra(rt, cands[i][0][k], 1.5 * (cum[far] - cum[i]) + 3000)
            return cache[(i, k)]

        for ai, i in enumerate(A):
            for k in range(len(cands[i][0])):
                bestv, bk = SKIP_PENALTY * ai, None
                for aj in range(max(0, ai - LOOK), ai):
                    j = A[aj]
                    for kk in range(len(cands[j][0])):
                        if (j, kk) not in best:
                            continue
                        length, _ = dists(j, kk)
                        x = cands[i][0][k]
                        if x not in length or x == cands[j][0][kk]:
                            continue
                        S = cum[i] - cum[j]
                        e = min(abs(length[x] - S) / TOL(S), 5.0)
                        v = best[(j, kk)] + e + SKIP_PENALTY * (ai - aj - 1)
                        if v < bestv:
                            bestv, bk = v, (j, kk)
                best[(i, k)] = bestv
                back[(i, k)] = bk
        chosen = []
        if best:
            endk = min(best, key=lambda ik: best[ik] + SKIP_PENALTY * (len(A) - 1 - A.index(ik[0])))
            x = endk
            while x is not None:
                chosen.append(x)
                x = back[x]
            chosen.reverse()
        out = [("目印の間に入らない", [], [])] * len(chain)
        for (j, kk), (i, k) in zip(chosen, chosen[1:]):
            length, prev = dists(j, kk)
            x = cands[i][0][k]
            S = cum[i] - cum[j]
            D = length[x]
            ok = abs(D - S) <= TOL(S)
            # 道筋（終わりから戻る）を、始まりからの道のりつきの辺の列にする
            edges = []
            node = x
            while node != cands[j][0][kk]:
                u, wid, L = prev[node]
                edges.append((u, node, wid, L))
                node = u
            edges.reverse()
            scale = D / S if S > 0 else 1
            per = [collections.Counter() for _ in range(j, i)]
            # ⚠️ 道筋の点も区間ごとに持つ（冬期通行不可の区間の形に使う。道を丸ごと使うと区間の外まで伸びる）
            line = [[] for _ in range(j, i)]
            along = 0.0
            for u, v, wid, L in edges:
                mid = (along + L / 2) / scale
                along += L
                s = j
                # ⚠️ `mid` は目印 j からの道のり、`cum` は鎖の先頭からの和。そろえずに比べると、鎖の途中の目印の間は
                #    全部が最初の区間に入り、残りの区間が空になっていた（2026-12-24 に見つけて直した）
                while s < i - 1 and mid > cum[s + 1] - cum[j]:
                    s += 1
                per[s - j][wid] += L
                pts = line[s - j]
                if not pts or pts[-1] != self.pos[u]:
                    pts.append(self.pos[u])
                pts.append(self.pos[v])
            for s in range(j, i):
                status = ("両端が目印" if i - j == 1 else "距離で置いた区切りを含む") if ok else "目印の間の距離が合わない"
                out[s] = (status, list(per[s - j].items()), line[s - j])
        return out

    def run(self, rows):
        """県の区間すべて → (区間の数字, 状態, 通った道)。

        1回目は目印だけで当て、その結果から市区町村コードの場所を決める。別の市区町村に付いた区間か、当たらなかった
        区間がある鎖だけを、市区町村の近くの目印だけで当て直す（2026-12-24。前はあきる野市の都道7号の区間が武蔵野市の
        井ノ頭通りに付くなど、国道・主要地方道の延長の 1.2% が別の市区町村にあった）
        """
        self.areas = {}
        chains = [(rt, chain, self.results_of(rt, chain)) for rt, chain in self.chains(rows)]
        self.areas = self.city_areas([r for _, _, rs in chains for r in rs])
        results = []
        for rt, chain, first in chains:
            if any(r["status"] in UNUSED or not self.placed(r) for r in first):
                first = self.results_of(rt, chain)
            for r in first:
                if not self.placed(r):
                    r.update(status="市区町村がちがう", ways=[], line=[])
                results.append(r)
        return results

    def placed(self, r):
        """当てた区間の真ん中が、その区間の市区町村にあるか（当たっていない区間は真）"""
        return r["status"] in UNUSED or not r["line"] or self.in_city(r["city"], middle(r["line"]))

    def results_of(self, rt, chain):
        return [dict(id=r["交通調査基本区間番号"], type=r["道路種別"], route=r["路線番号"],
                     L=(num(r["区間延長（ｋｍ）"]) or 0) * 1000,
                     values=segment_values(r), status=status, ways=ways, line=line,
                     name=r.get("路線名") or "",
                     frm=r.get("起点側／路線名等") or "", frm_note=r.get("起点側／備考") or "",
                     to=r.get("終点側／路線名等") or "", to_note=r.get("終点側／備考") or "",
                     city=r.get("市区町村コード") or "")
                for r, (status, ways, line) in zip(chain, self.match_chain(rt, chain))]

    def chains(self, rows):
        """(路線, 区間の鎖) を順に出す"""
        for road_type in ROAD_TYPES:
            by_route = collections.defaultdict(list)
            for r in rows:
                if r["道路種別"] == road_type:
                    by_route[r["路線番号"]].append(r)
            for n, segs in sorted(by_route.items(), key=lambda kv: int(kv[0]) if kv[0].isdigit() else 0):
                rt = self.route(road_type, n)
                segs.sort(key=lambda r: r["交通調査基本区間番号"])
                chains, cur = [], []
                for r in segs:
                    if cur and (cur[-1]["終点側／路線名等"], cur[-1]["終点側／交通調査基本区間番号"]) != \
                               (r["起点側／路線名等"], r["起点側／交通調査基本区間番号"]):
                        chains.append(cur)
                        cur = []
                    cur.append(r)
                if cur:
                    chains.append(cur)
                for chain in chains:
                    yield rt, chain


def assign_ways(results, ways_osm, police=None):
    """道ごとに、いちばん長く通った区間の数字を付ける（道の長さの半分以上か 300m 以上）。police は `PoliceOneways`"""
    cover = collections.defaultdict(collections.Counter)
    seg = {}
    for i, r in enumerate(results):
        if r["status"] in UNUSED:
            continue
        seg[i] = r
        for wid, L in r["ways"]:
            cover[wid][i] += L
    out = {}
    for wid, c in cover.items():
        i, L = c.most_common(1)[0]
        w = ways_osm.get(wid)
        if not w:
            continue
        wl = sum(hav(a[1:], b[1:]) for a, b in zip(w["pts"], w["pts"][1:]))
        if L < ASSIGN_SHARE * wl and L < ASSIGN_METERS:
            continue
        v = seg[i]["values"]
        narrow = is_narrow(v, w)
        if narrow and v["oneway"] and police and police.covers(w["pts"]):
            narrow = False
        if v["konz"] is None and v["me"] is None and not narrow:
            continue
        values = [round(v["konz"] * 100) if v["konz"] is not None else -1,
                  round(v["me"] * 10) if v["me"] is not None else -1,
                  round(v["dt"] * 10) if v["dt"] is not None else -1]
        if narrow:
            # ⚠️ 細い区間の道だけ4つ目（車道幅員×10。分からなければ 0）。ほかの道は3つのまま（ファイルを太らせない）
            values.append(round(v["width"] * 10) if v["width"] is not None else 0)
        out[str(wid)] = values
    return out


def winter_sections(results):
    """冬期通行不可の区間（異常気象時等通行規制区分 5〜8）。当たらなかった区間も形なしで返す（調整ツールで手で足す）"""
    out = []
    for r in results:
        code = r["values"]["weather"]
        if code not in WINTER_CODES:
            continue
        matched = r["status"] not in UNUSED and len(r["line"]) >= 2
        out.append(dict(id=r["id"], type=r["type"], route=r["route"], name=r["name"], code=code,
                        label=WINTER_CODES[code], frm=r["frm"], frmNote=r["frm_note"], to=r["to"], toNote=r["to_note"],
                        city=r["city"], meters=round(r["L"]), status=r["status"],
                        line=[[round(lo, 6), round(la, 6)] for la, lo in r["line"]] if matched else None))
    return out


def report(results):
    tot = len(results)
    totL = sum(r["L"] for r in results) or 1
    c = collections.Counter(r["status"] for r in results)
    cl = collections.Counter()
    for r in results:
        cl[r["status"]] += r["L"]
    lines = [f"  区間 {tot}・延長 {totL / 1000:.1f}km"]
    for k, v in c.most_common():
        lines.append(f"    {k}: {v}（{v / max(tot, 1):.0%}）・延長 {cl[k] / totL:.0%}")
    return "\n".join(lines)


def build(job):
    """1県ぶんを作って作業場に書く（並べて走らせるので、受け渡しは1つの組にする）"""
    pbf_all, csv_path, code, work, prefectures, oneways = job
    t0 = time.time()
    rows = read_census(csv_path)
    with tempfile.TemporaryDirectory(dir=work) as tmp:
        pbf = extract_prefecture(pbf_all, code, prefectures, tmp)
        osm = load_osm(pbf)
    results = Matcher(osm, code).run(rows)
    ways = assign_ways(results, osm["ways"], PoliceOneways.load(oneways, PREF[code]))
    json.dump({"pref": code, "ways": ways,
               "stats": {k: v for k, v in collections.Counter(r["status"] for r in results).items()}},
              open(os.path.join(work, f"census-ways-{code}.json"), "w"), ensure_ascii=False)
    winter = winter_sections(results)
    json.dump({"pref": code, "prefecture": PREF[code], "osm": os.path.basename(pbf_all),
               "built": time.strftime("%Y-%m-%d"), "sections": winter},
              open(os.path.join(work, f"census-winter-{code}.json"), "w"), ensure_ascii=False)
    narrow = sum(1 for v in ways.values() if len(v) > 3)
    return (f"{code} {PREF[code]}: 道 {len(ways)} 本・細い区間の道 {narrow} 本・冬期通行不可 {len(winter)} 区間"
            f"（{time.time() - t0:.0f}秒）\n{report(results)}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("pbf")
    ap.add_argument("census_dir", help="kasyoNN.csv の置き場")
    ap.add_argument("--prefs", default="", help="作る県の番号（例 13,14）。省略すると置き場にある CSV すべて")
    ap.add_argument("--jobs", type=int, default=1, help="並べて作る県の数（1つで約2GB使う）")
    ap.add_argument("--work", default=os.path.expanduser("~/Documents/OSM道路データ更新/census-work"))
    here = os.path.dirname(os.path.abspath(__file__))
    ap.add_argument("--prefectures", default=os.path.join(here, "data", "japan-prefectures.geojson"))
    ap.add_argument("--oneways", default=os.path.join(here, "data", "jartic-oneways.json"),
                    help="警察の一方通行（buildJarticMopedTurns.js が書く）")
    ap.add_argument("--out", default=os.path.join(here, "data", "census-ways.json"))
    a = ap.parse_args()
    os.makedirs(a.work, exist_ok=True)
    files = {}
    for f in os.listdir(a.census_dir):
        m = re.match(r"(?:kasyo|k)(\d\d)\.csv$", f)
        if m:
            files[m.group(1)] = os.path.join(a.census_dir, f)
    prefs = [p.strip() for p in a.prefs.split(",") if p.strip()] or sorted(files)
    for code in prefs:
        if code not in files:
            sys.exit(f"{code} の CSV が無い（{a.census_dir}）")
    # 大きい県から始める（最後に大きい県だけ残って待つのを避ける）
    prefs.sort(key=lambda p: -os.path.getsize(files[p]))
    failed = []
    with concurrent.futures.ProcessPoolExecutor(max_workers=max(1, a.jobs)) as pool:
        futures = {pool.submit(build, (a.pbf, files[p], p, a.work, a.prefectures, a.oneways)): p for p in prefs}
        for f in concurrent.futures.as_completed(futures):
            try:
                print(f.result(), flush=True)
            except Exception as e:   # 1県が落ちても、ほかの県は続ける
                failed.append(futures[f])
                print(f"❌ {futures[f]}: {type(e).__name__}: {e}", flush=True)
    if failed:
        # ⚠️ まとめを書かない。作業場に残る前の結果と混ざって、気づかずに配信してしまう
        sys.exit(f"作れなかった県: {','.join(sorted(failed))}（まとめは書いていない）")
    # 作業場にある県をすべてまとめる（あとに作った県が先の県の道を上書きする）
    merged, built = {}, []
    for f in sorted(os.listdir(a.work)):
        m = re.match(r"census-ways-(\d\d)\.json$", f)
        if m:
            doc = json.load(open(os.path.join(a.work, f), encoding="utf-8"))
            merged.update(doc["ways"])
            built.append(m.group(1))
    json.dump({"source": "令和3年度全国道路・街路交通情勢調査（国土交通省）を加工して作成",
               "osm": os.path.basename(a.pbf), "built": time.strftime("%Y-%m-%d"), "prefs": built,
               "format": "ways: { OSMの道ID: [混雑度×100, 朝夕の旅行速度×10, 昼間の旅行速度×10(, 細い区間の車道幅員×10)] }"
                         "（-1 は値なし。4つ目は車道 5.5m 未満の道だけ・幅が分からなければ 0）",
               "ways": merged}, open(a.out, "w"), ensure_ascii=False, separators=(",", ":"))
    print(f"{a.out}: {len(built)} 県・道 {len(merged)} 本")


if __name__ == "__main__":
    main()
