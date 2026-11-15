"""
admin/buildTowardPlaces.py

OSM から市町村・政令市の区の位置 `admin/data/toward-places.json` を作る（`admin/lib/towardPlaces.js` が読む）。
一般道の「〜方面」を経路から推定するのに使う。

利用者の要望（2026-11-15・125cc の実走）:「青看板のように〜方面(例：所沢・新座方面)みたいな案内があると
音声案内がさらにわかりやすくなる」。判断: 一般道は経路から推定する（OSM の青看板は全国137か所しか無く、
Valhalla は一般道の曲がる指示に方面を返さない＝231件中0件）。

作り方（OSM を焼き直したら作り直す。⚠️ osmium の CLI は動かないので pyosmium で読む）:
  ~/Documents/OSM道路データ更新/osm-env/bin/python3 -I admin/buildTowardPlaces.py \
      ~/Documents/OSM道路データ更新/valhalla/japan_files/japan.osm.pbf admin/data/toward-places.json

形: { places: [[緯度, 経度, 種類, 読む名前, 英語の名前], ...] }
  種類: "city"（市・東京の区）/ "town" / "village" / "ward"（政令市の区）

⚠️ **政令市は区で言う。** 看板は「さいたま」ではなく「浦和」「大宮」と出す。市の点は区の点（区役所）と
   重なっているので、名前のある区が近くにあれば市の点は捨てる。
⚠️ **「中央区」「北区」のような向きの名前の区は使わない**（「北方面」と言ってしまう）。
   そこは市の名前で言う（市の点を捨てない）。
⚠️ 地区（quarter・7.8万件）は細かすぎるので入れない。
"""
import json, math, sys
import osmium

KINDS = {"city", "town", "village", "suburb"}
SUFFIXES = ("市", "町", "村", "区")
GENERIC_WARDS = {"中央", "北", "南", "東", "西", "中"}


def spoken(name):
    """読む名前（「川越市」→「川越」）。残りが1文字なら付けたまま（「津市」）"""
    for s in SUFFIXES:
        if name.endswith(s) and len(name) - len(s) >= 2:
            return name[: -len(s)]
    return name


def english(name_en):
    for s in (" City", " Ward", " Town", " Village", "-shi", "-ku", "-machi", "-cho", "-mura"):
        if name_en.endswith(s):
            return name_en[: -len(s)]
    return name_en


def meters(a, b):
    k = math.cos(math.radians(a[0])) * 111320
    return math.hypot((a[0] - b[0]) * 111320, (a[1] - b[1]) * k)


class H(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.raw = []

    def node(self, n):
        p = n.tags.get("place")
        name = n.tags.get("name")
        if p not in KINDS or not name:
            return
        if p == "suburb":
            # ⚠️ 政令市の区だけ（「〇〇区」）。ほかの suburb は地区で細かすぎる
            if not name.endswith("区"):
                return
            p = "ward"
        self.raw.append([round(n.location.lat, 5), round(n.location.lon, 5), p, name,
                         n.tags.get("name:en", "")])


def main(src, dst):
    h = H()
    h.apply_file(src)
    wards = [r for r in h.raw if r[2] == "ward" and r[3][:-1] not in GENERIC_WARDS]
    out = []
    dropped_city = 0
    for lat, lon, kind, name, en in h.raw:
        if kind == "ward" and name[:-1] in GENERIC_WARDS:
            continue
        if kind == "city" and name.endswith("市") and any(meters((lat, lon), (w[0], w[1])) < 3000 for w in wards):
            dropped_city += 1
            continue
        out.append([lat, lon, kind, spoken(name), english(en)])
    with open(dst, "w") as f:
        json.dump({"places": out}, f, ensure_ascii=False, separators=(",", ":"))
    counts = {}
    for r in out:
        counts[r[2]] = counts.get(r[2], 0) + 1
    print(f"{len(out)} 件 {counts}・政令市の市の点を捨てた {dropped_city}")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
