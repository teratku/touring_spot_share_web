"""
buildCensusTraffic.py の区間の割り当て（目印の間に区間がいくつもあるとき）と、細い区間の決まりのテスト。
  ~/Documents/OSM道路データ更新/osm-env/bin/python -B test/test_census_match.py
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import buildCensusTraffic as bct  # noqa: E402


class FakeMatcher(bct.Matcher):
    """0-1-2-…-n とまっすぐ並ぶ道（1本 1km・道の番号は 100+i）。目印は `at` の点だけ"""

    def __init__(self, n, at):
        self.n, self.at, self.pos = n, at, {i: (35.0, 139 + i * 0.01) for i in range(n + 1)}

    def anchors(self, rt, kind, number, name):
        i = int(name)
        return ([i], "目印") if i in self.at else ([], "なし")

    def dijkstra(self, rt, start, limit):
        length = {i: abs(i - start) * 1000 for i in range(self.n + 1) if abs(i - start) * 1000 <= limit}
        prev = {i: (i - 1, 100 + i - 1, 1000) if i > start else (i + 1, 100 + i, 1000) for i in length if i != start}
        return length, prev


def chain(n):
    def end(side, i):
        return {f"{side}／接続区分": "", f"{side}／交通調査基本区間番号": "", f"{side}／路線名等": str(i)}
    return [{"区間延長（ｋｍ）": "1.0", **end("起点側", i), **end("終点側", i + 1)} for i in range(n)]


class MatchChain(unittest.TestCase):
    def sections(self, n, at):
        out = FakeMatcher(n, at).match_chain({"main_nodes": True}, chain(n))
        return [[wid for wid, _ in ways] for _, ways, _ in out]

    def test_目印の間の区間に順に割り当てる(self):
        self.assertEqual(self.sections(6, {0, 6}), [[100], [101], [102], [103], [104], [105]])

    def test_鎖の途中の目印の間でも順に割り当てる(self):
        # 前は、2つ目より後ろの目印の間が全部その最初の区間（3）に入り、4・5 が空になっていた
        self.assertEqual(self.sections(6, {0, 3, 6}), [[100], [101], [102], [103], [104], [105]])

    def test_目印の外は空のまま(self):
        self.assertEqual(self.sections(5, {1, 4}), [[], [101], [102], [103], []])


class IsNarrow(unittest.TestCase):
    #: 暗峠（国道308号・大阪側）の形: センサスは区間まるごと一方通行・1車線
    V = {"oneway": True, "lanes": 1, "width": 3.5}

    def test_センサスが一方通行でも地図で両方向なら細い(self):
        for tag in (None, "no"):
            self.assertTrue(bct.is_narrow(self.V, {"oneway": tag}), tag)

    def test_地図で一方通行の道は細いと言わない(self):
        for tag in ("yes", "-1", "alternating"):
            for census in (True, False):
                self.assertFalse(bct.is_narrow({**self.V, "oneway": census}, {"oneway": tag}), (tag, census))

    def test_広いと分かっている道は細いと言わない(self):
        self.assertFalse(bct.is_narrow({**self.V, "lanes": 2}, {}))
        self.assertFalse(bct.is_narrow({**self.V, "width": 5.5}, {}))
        self.assertFalse(bct.is_narrow(self.V, {"lanes": "2"}))
        self.assertFalse(bct.is_narrow(self.V, {"width": "6 m"}))


class PoliceOneway(unittest.TestCase):
    """センサスも警察も一方通行の道は、地図に一方通行の登録が無くても細いと言わない（大阪の八尾茨木線）"""

    #: 南北 0.01 度（約1.1km）の道
    PTS = [(1, 34.69, 135.58), (2, 34.70, 135.58)]

    def narrow(self, police, census_oneway=True):
        osm = {7: {"pts": self.PTS, "oneway": None, "lanes": None, "width": None}}
        values = {"oneway": census_oneway, "lanes": 1, "width": 3.0, "konz": 1.0, "me": 30.0, "dt": 30.0}
        out = bct.assign_ways([{"status": "両端が目印", "ways": [(7, 1100)], "values": values}], osm, bct.PoliceOneways(police))
        return len(out["7"]) > 3

    def test_警察の一方通行が重なれば外す(self):
        self.assertFalse(self.narrow([[[135.58005, 34.70], [135.58005, 34.69]]]))

    def test_重ならない_一部だけ_横切るだけなら細いまま(self):
        self.assertTrue(self.narrow([]))
        self.assertTrue(self.narrow([[[135.581, 34.69], [135.581, 34.70]]]))      # 約90m 離れた並行の道
        self.assertTrue(self.narrow([[[135.58, 34.69], [135.58, 34.694]]]))       # 4割だけ
        self.assertTrue(self.narrow([[[135.579, 34.69 + i / 5000], [135.581, 34.69 + i / 5000]] for i in range(51)]))

    def test_センサスが両方向なら警察のデータでは外さない(self):
        self.assertTrue(self.narrow([[[135.58, 34.69], [135.58, 34.70]]], census_oneway=False))


def square(west, east):
    """北緯 34.95〜35.05 の四角（市区町村の境。1本の輪）"""
    return [(34.95, west), (34.95, east), (35.05, east), (35.05, west), (34.95, west)]


class CityMatcher(FakeMatcher):
    """0〜40 の点がまっすぐ並ぶ道。あ市は 0〜10、い市は 20〜30 のあたり。目印は名前ごとの候補（`PLACES`）"""
    PLACES = {**{f"p{i}": [i] for i in range(41)}, "x": [22, 2], "y": [23, 3], "far1": [24], "far2": [25]}

    def __init__(self):
        super().__init__(40, set())
        self.d = {"bounds": [("あ市", "7", [1]), ("い市", "7", [2]), ("県", "4", [1])],
                  "bgeom": {1: square(138.995, 139.105), 2: square(139.195, 139.305)}}

    def route(self, road_type, n):
        return {"n": n, "main_nodes": True}

    def anchors(self, rt, kind, number, name):
        found = self.PLACES.get(name, [])
        return found, "目印" if found else "なし"


def section(i, frm, to, city, km="1.0"):
    row = {"道路種別": "4", "路線番号": "7", "交通調査基本区間番号": f"{i:011d}", "市区町村コード": city, "区間延長（ｋｍ）": km}
    for side, name in (("起点側", frm), ("終点側", to)):
        row.update({f"{side}／接続区分": "", f"{side}／交通調査基本区間番号": "", f"{side}／路線名等": name})
    return row


class City(unittest.TestCase):
    """別の市区町村に付いた区間（あきる野市の都道7号が武蔵野市の井ノ頭通りに付いていた）"""

    #: あ市（コード A）に確かにある区間3つ（1つずつ離して、別の鎖にする）
    HOME = [section(1, "p4", "p5", "A"), section(2, "p6", "p7", "A"), section(3, "p8", "p9", "A")]

    def run_rows(self, *rows):
        return {r["id"][-2:]: r for r in CityMatcher().run(self.HOME + list(rows))}

    def test_別の市にも合う目印があれば_近い方で当て直す(self):
        first = CityMatcher().match_chain({"main_nodes": True}, [section(9, "x", "y", "A")])
        self.assertEqual([w for w, _ in first[0][1]], [122])   # 絞らなければ い市 に付く
        r = self.run_rows(section(9, "x", "y", "A"))["09"]
        self.assertEqual([w for w, _ in r["ways"]], [102])

    def test_近くに目印が無ければ数字を付けない(self):
        r = self.run_rows(section(9, "far1", "far2", "A"))["09"]
        self.assertIn(r["status"], bct.UNUSED)
        self.assertEqual((r["ways"], r["line"]), ([], []))

    def test_当て直しても外れる区間だけ捨てる(self):
        # 目印は両端だけ。終わりの目印は場所の分からない市（Z）の区間のものなので絞れず、あ市の2つが外に置かれる
        rows = [section(7, "p9", "?1", "A", "10.0"), section(8, "?1", "?2", "A", "2.0"), section(9, "?2", "p31", "Z", "10.0")]
        got = self.run_rows(*rows)
        self.assertEqual([got[k]["status"] for k in ("07", "08", "09")], ["市区町村がちがう"] * 2 + ["距離で置いた区切りを含む"])
        self.assertEqual((got["07"]["ways"], got["07"]["line"]), ([], []))
        self.assertEqual(len(got["09"]["ways"]), 10)

    def test_正しい所の区間と_場所の分からない市はそのまま(self):
        got = self.run_rows(section(9, "far1", "far2", "Z"))
        self.assertEqual([[w for w, _ in got[k]["ways"]] for k in ("01", "02", "03", "09")], [[104], [106], [108], [124]])

    def test_市の場所は境の名前で決め_無ければ区間の多さで決める(self):
        m = CityMatcher()
        line = lambda i: [(35.0, 139 + i * 0.01), (35.0, 139 + (i + 1) * 0.01)]   # noqa: E731
        r = lambda city, i, frm="", to="", status="両端が目印": dict(city=city, line=line(i), frm=frm, to=to, status=status)   # noqa: E731
        m.areas = m.city_areas([
            r("名前", 25, "あ市・い市境"), r("名前", 25, to="う市・あ市境"),             # 線は い市 でも、名前は あ市
            r("多さ", 21), r("多さ", 22), r("多さ", 23), r("多さ", 5),
            r("同点", 5, "い市・あ市境"), r("同点", 4), r("同点", 3),                 # 名前が同じ数なら区間の多さ
            r("少ない", 21), r("少ない", 22),
            r("使わない", 21, status="目印の間の距離が合わない"), r("使わない", 22), r("使わない", 23)])
        self.assertEqual(sorted(m.areas), sorted(["名前", "多さ", "同点"]))
        self.assertTrue(m.in_city("同点", (35.0, 139.05)))
        self.assertTrue(m.in_city("名前", (35.0, 139.05)))
        self.assertFalse(m.in_city("名前", (35.0, 139.25)))
        self.assertTrue(m.in_city("多さ", (35.0, 139.25)))
        self.assertFalse(m.in_city("多さ", (35.0, 139.05)))

    def test_真ん中の点(self):
        self.assertEqual(bct.middle([(35.0, 139.0), (35.0, 139.0), (35.0, 139.02)]), (35.0, 139.01))


if __name__ == "__main__":
    unittest.main()
