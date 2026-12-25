# -*- coding: utf-8 -*-
"""buildRoadLanes.py（OSM の車線数の抜き出し）の検査。 python3 -B -m unittest test.test_build_road_lanes"""
import os
import re
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
import buildRoadLanes as b  # noqa: E402


class LaneRow(unittest.TestCase):
    def test_行(self):
        road = {"highway": "secondary", "name": "県道70号"}
        self.assertEqual(b.lane_row(7, {**road, "lanes": " 2 "}), [7, "2", "", "", ""])
        self.assertEqual(b.lane_row(7, {**road, "lanes": "4", "lanes:forward": "3", "lanes:backward": "1"}), [7, "4", "3", "1", ""])
        self.assertEqual(b.lane_row(7, {**road, "lanes": "2", "oneway": "yes"})[4], 1)
        self.assertEqual(b.lane_row(7, {**road, "lanes": "2", "oneway": "-1"})[4], 1)
        self.assertEqual(b.lane_row(7, {**road, "lanes": "2", "oneway": "no"})[4], "")

    def test_使わない道(self):
        self.assertIsNone(b.lane_row(7, {"highway": "secondary", "name": "x"}), "車線数の無い道を書いた")
        self.assertIsNone(b.lane_row(7, {"highway": "secondary", "lanes": "2"}), "名前の無い道を書いた")
        self.assertIsNone(b.lane_row(7, {"highway": "motorway", "name": "x", "lanes": "2"}))

    def test_対象の道は生成と同じ(self):
        with open(os.path.join(os.path.dirname(HERE), "buildRoadRecommend.js"), encoding="utf-8") as f:
            found = re.search(r"TARGET_HIGHWAYS = new Set\(\[([^\]]+)\]\)", f.read()).group(1)
        self.assertEqual(b.TARGET, set(re.findall(r'"(\w+)"', found)))


if __name__ == "__main__":
    unittest.main()
