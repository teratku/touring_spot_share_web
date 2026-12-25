#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
buildRoadLanes.py — OSM の道ごとの車線数を抜き出す（おすすめ道路の「車線」の札の材料）。

利用者の要望（2026-12-25）「おすすめ道路の札に車線についても表示したい」。
使う所は `lib/roadLanes.js`（`buildRoadRecommend.js` が道の線と重ねて、1車線・片側1車線・片側2車線以上の長さを測る）。

【なぜ要るか】
⚠️ 道の線の元（グリッドCSV）には `lanes` の列が無い。列を足すと全国 4,587マスを作り直して上げ直すことになるので、
   車線数の札がある道の id だけを別ファイルに持つ（未舗装の `road-surface.csv` と同じ考え方）。

⚠️ **グリッドCSVと同じ OSM から作ること**（道の id で引くため）。焼き直したら作り直す。
⚠️ 座標は読まない。全国で約75秒。

【出るもの】 data/road-lanes.csv（osm_id,lanes,forward,backward,oneway）。
  おすすめ道路の対象（国道・主要地方道・県道・その下。名前のある道）で、車線数の札がある道だけ

使い方:
    ~/Documents/OSM道路データ更新/osm-env/bin/python -B buildRoadLanes.py \\
        ~/Documents/OSM道路データ更新/valhalla/japan_files/japan.osm.pbf data/road-lanes.csv
"""

import csv
import sys

#: `buildRoadRecommend.js` の `TARGET_HIGHWAYS` と同じにすること（ほかの道は使わない）
TARGET = {"trunk", "primary", "secondary", "tertiary"}
#: 向きが決まっている道の書き方
ONEWAY = {"yes", "1", "true", "-1"}


def lane_row(way_id, tags):
    """道1本 → 書き出す行。対象でなければ None"""
    if tags.get("highway") not in TARGET or not tags.get("name"):
        return None
    lanes = (tags.get("lanes") or "").strip()
    if not lanes:
        return None
    return [way_id, lanes, (tags.get("lanes:forward") or "").strip(), (tags.get("lanes:backward") or "").strip(),
            1 if (tags.get("oneway") or "").strip() in ONEWAY else ""]


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        return 1
    import osmium

    class Handler(osmium.SimpleHandler):
        def __init__(self, writer):
            super().__init__()
            self.writer, self.roads, self.written = writer, 0, 0

        def way(self, w):
            if w.tags.get("highway") not in TARGET:
                return
            self.roads += 1
            row = lane_row(w.id, w.tags)
            if row:
                self.writer.writerow(row)
                self.written += 1

    with open(sys.argv[2], "w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f, lineterminator="\n")
        writer.writerow(["osm_id", "lanes", "forward", "backward", "oneway"])
        h = Handler(writer)
        h.apply_file(sys.argv[1])
    print(f"対象の道 {h.roads:,}本のうち、車線数の札がある {h.written:,}本を書き出しました → {sys.argv[2]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
