"""
buildCensusTraffic.py の区間の割り当て（目印の間に区間がいくつもあるとき）のテスト。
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


if __name__ == "__main__":
    unittest.main()
