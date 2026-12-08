"""
admin/buildSpokenReadings.py

OSM の読み仮名（name:ja-Hira・name:ja_kana）から、ナビの音声で使う「名前 → 読み」の表
`admin/data/spoken-readings.json` を作る（`admin/lib/spokenReadings.js` が読む）。

利用者の報告（2026-12-07）「ナビの音声案内で地名や道路名、交差点名などが言い間違いが発生する」
（iOS の声が「圏央道」を「けんひしみち」と読んだ）→ 判断「A OSM の読み仮名を送る」「B 読み替えの表をサーバから配る」。
設計書 app repo `docs/nav-spoken-reading-plan.md`。

全国の数（2026-12-07）: 地名 215,485 のうち読み仮名つき 126,790（59%）・道路の線 614,396 のうち 105,035（17%）・
交差点 80,545 のうち 6,376（8%）。

作り方（OSM を焼き直したら作り直す。⚠️ osmium の CLI は動かないので pyosmium で読む）:
  ~/Documents/OSM道路データ更新/osm-env/bin/python3 -I admin/buildSpokenReadings.py \
      ~/Documents/OSM道路データ更新/valhalla/japan_files/japan.osm.pbf admin/data/spoken-readings.json

形: { source, built, osm, cellDegrees, names: { 名前: "よみ" | [[セル, "よみ"], ...] } }
  ・読みが全国で1つ → 文字列
  ・場所で読みが違う（神戸＝こうべ・かんべ・ごうど）→ セル（緯度・経度を cellDegrees で切った "行,列"）ごとの読み。
    同じセルの中で読みが割れる名前は入れない（どちらか分からないので言わせない）
⚠️ 読みは平仮名にそろえる（片仮名は平仮名へ・空白は取る）。漢字・英字の混ざった読みは捨てる
⚠️ 漢字を含まない名前は入れない（仮名の名前は読み違えない）
⚠️ 地名は「市・町・村・区」を落とした形も入れる（「〜方面」は「川越市」でなく「川越」と言う。`buildTowardPlaces.py` の spoken）。
   落とすのは読みの終わりが対応するときだけ（市=し・町=まち/ちょう・村=むら/そん・区=く）
"""
import json, math, re, sys, time, datetime, unicodedata
import osmium

CELL = 0.5
ROADS = {"motorway", "trunk", "primary", "secondary", "tertiary", "unclassified", "residential",
         "motorway_link", "trunk_link", "primary_link", "secondary_link", "tertiary_link", "living_street"}
PLACES = {"city", "town", "village", "suburb", "quarter", "neighbourhood", "hamlet", "locality", "island"}
POINT_HIGHWAYS = {"traffic_signals", "motorway_junction", "services", "rest_area"}
KANJI = re.compile(r"[㐀-鿿豈-﫿々〆ヶヵ]")
# 括弧や区切りのある名前（「南丹PA(上り)」「京都縦貫自動車道;綾部宮津道路」）は読みが名前の一部にしか付いていない
SEPARATORS = re.compile(r"[()（）\[\]［］;；/／,，、「」<>]")
KANA_OK = re.compile(r"^[ぁ-ゖー・0-9０-９]+$")
SUFFIX_READINGS = {"市": ("し",), "町": ("まち", "ちょう"), "村": ("むら", "そん"), "区": ("く",)}


def hira(s):
    """片仮名を平仮名に・空白を取る"""
    s = re.sub(r"[\s　]+", "", s or "")
    return "".join(chr(ord(c) - 0x60) if "ァ" <= c <= "ヶ" else c for c in s)


def reading_of(tags):
    for key in ("name:ja-Hira", "name:ja_kana", "name:ja-Kana"):
        r = hira(tags.get(key))
        if r and KANA_OK.match(r):
            return r
    return None


def plausible(name, reading):
    """名前に見合う長さの読みか。OSM には略称の名前に正式名の読みが付いていることがある
    （「圏央道」に「しゅとけんちゅうおうれんらくじどうしゃどう」・2026-12-07）。1字あたり4音＋2を超えたら捨てる。
    括弧や区切りのある名前も捨てる（読みが名前の一部にしか付いていない）。
    名前の数字を読んでいない読みも捨てる（`reads_digits`）。
    ⚠️ `lib/spokenReadings.js` の `plausible` と同じ"""
    if SEPARATORS.search(name):
        return False
    return 0 < len(reading) <= 4 * len(name) + 2 and reads_digits(name, reading)


# 数字の読み方。桁の読み（じゅう・ひゃく・せん）は 0 と 1 にも入れる。促音・連濁も入れる
# ⚠️ `lib/spokenReadings.js` の `DIGIT_KANA` と同じ
DIGIT_KANA = {
    "0": ["れい", "ぜろ", "まる", "じゅう", "じゅっ", "じっ", "ひゃく", "びゃく", "ぴゃく", "せん", "ぜん", "とお"],
    "1": ["いち", "いっ", "ひと", "じゅう", "じゅっ", "じっ", "ひゃく", "せん", "とお"],
    "2": ["に", "ふた", "ふつ", "はた"],
    "3": ["さん", "ざん", "み"],
    "4": ["よん", "よっ", "よ", "し"],
    "5": ["ご", "いつ"],
    "6": ["ろく", "ろっ", "む"],
    "7": ["なな", "しち", "なの"],
    "8": ["はち", "はっ", "ぱち", "や", "よう"],
    "9": ["きゅう", "く", "ここの"],
}


def reads_digits(name, reading):
    """名前の数字（全角も）を、読みがどれも読んでいるか。読みに同じ数字がそのまま入っていてもよい。
    OSM には番号の名前に別の名前の読みが付いていることがある（「環状4号」に「はらじゅくむつうらせん」・
    「国道107号」に「くちないばいぱす」・全国で39件・2026-12-08）。漢数字は見ない（地名の読みが決まっていない）
    ⚠️ `lib/spokenReadings.js` の `readsDigits` と同じ"""
    digits = set(re.findall(r"[0-9]", unicodedata.normalize("NFKC", name)))
    r = unicodedata.normalize("NFKC", reading or "")
    return all(d in r or any(k in r for k in DIGIT_KANA[d]) for d in digits)


def cell_of(lat, lon):
    return f"{math.floor(lat / CELL)},{math.floor(lon / CELL)}"


def wanted_name(name):
    return name and len(name) >= 2 and KANJI.search(name)


class Pass1(osmium.SimpleHandler):
    """読みのある名前を集める。点は場所ごと、線は最初の点の番号だけ（場所は2回目で取る）"""

    def __init__(self):
        super().__init__()
        self.points = []      # (名前, 読み, 緯度, 経度, 地名か)
        self.ways = []        # (名前, 読み, 最初の点の番号)
        self.need = set()

    def node(self, n):
        t = n.tags
        name = t.get("name")
        if not wanted_name(name):
            return
        is_place = t.get("place") in PLACES
        if not (is_place or t.get("highway") in POINT_HIGHWAYS or "junction" in t):
            return
        r = reading_of(t)
        if r and n.location.valid():
            self.points.append((name, r, n.location.lat, n.location.lon, is_place))

    def way(self, w):
        t = w.tags
        if t.get("highway") not in ROADS and t.get("highway") not in ("services", "rest_area"):
            return
        name = t.get("name")
        if not wanted_name(name) or len(w.nodes) == 0:
            return
        r = reading_of(t)
        if r:
            ref = w.nodes[0].ref
            self.ways.append((name, r, ref))
            self.need.add(ref)


class Pass2(osmium.SimpleHandler):
    def __init__(self, need):
        super().__init__()
        self.need = need
        self.pos = {}

    def node(self, n):
        if n.id in self.need and n.location.valid():
            self.pos[n.id] = (n.location.lat, n.location.lon)


def stripped(name, reading):
    """「川越市/かわごえし」→「川越/かわごえ」。残りが1文字なら落とさない（「津市」）"""
    for suffix, kana in SUFFIX_READINGS.items():
        if name.endswith(suffix) and len(name) - len(suffix) >= 2:
            for k in kana:
                if reading.endswith(k) and len(reading) > len(k):
                    return name[: -len(suffix)], reading[: -len(k)]
    return None


def main(src, dst):
    t0 = time.time()
    p1 = Pass1()
    p1.apply_file(src)
    print(f"1回目: 点 {len(p1.points)}・線 {len(p1.ways)}（{time.time() - t0:.0f}秒）", flush=True)
    p2 = Pass2(p1.need)
    p2.apply_file(src)
    print(f"2回目: 線の位置 {len(p2.pos)}/{len(p1.need)}（{time.time() - t0:.0f}秒）", flush=True)

    # 名前 → セル → 読み → 数
    seen = {}

    def add(name, reading, lat, lon):
        if not plausible(name, reading):
            return
        seen.setdefault(name, {}).setdefault(cell_of(lat, lon), {}).setdefault(reading, 0)
        seen[name][cell_of(lat, lon)][reading] += 1

    for name, r, lat, lon, is_place in p1.points:
        add(name, r, lat, lon)
        if is_place:
            s = stripped(name, r)
            if s and wanted_name(s[0]):
                add(s[0], s[1], lat, lon)
    for name, r, ref in p1.ways:
        if ref in p2.pos:
            add(name, r, *p2.pos[ref])

    names = {}
    single = multi = dropped = 0
    for name, cells in seen.items():
        readings = {r for c in cells.values() for r in c}
        if len(readings) == 1:
            names[name] = next(iter(readings))
            single += 1
            continue
        per_cell = [[cell, next(iter(rs))] for cell, rs in sorted(cells.items()) if len(rs) == 1]
        if per_cell:
            names[name] = per_cell
            multi += 1
        else:
            dropped += 1

    out = {
        "source": "OpenStreetMap contributors (ODbL) name:ja-Hira / name:ja_kana",
        "built": datetime.date.today().isoformat(),
        "osm": src.split("/")[-1],
        "cellDegrees": CELL,
        "names": dict(sorted(names.items())),
    }
    with open(dst, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    print(f"{dst}: 名前 {len(names)}（読みが1つ {single}・場所で違う {multi}・同じ場所で割れて捨てた {dropped}）"
          f"（{time.time() - t0:.0f}秒）")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
