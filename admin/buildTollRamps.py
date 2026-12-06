#!/usr/bin/env python3
"""
admin/buildTollRamps.py

**有料の高速の出口・入口（IC のランプの先の一般道の点）**を OSM から作り、`admin/data/toll-ramps.json` に書く。
サーバ（`admin/lib/tollSaver.js`）が「いいとこ取り」（どこで乗ってどこで降りるか）を選ぶのに使う。
設計書: app repo `docs/toll-route-plan.md`（7章・15章）。

【作り方】
- 出口: 有料の本線（highway=motorway・toll=yes）の点から出ていくランプ（motorway_link）を、
  ランプの向き（oneway）に沿ってたどり、**一般道（有料でない・通れる道）に着いた点**を出口の先とする。
  ほかの高速にしか着かないもの（JCT）・どこにも着かないもの（SA/PA）は入れない。
- 入口: 有料の本線の点に入ってくるランプを逆にたどり、一般道から上がる点を入口の先とする。
- 本線の点の向き（度）を持つ。経路が同じ向きでその点を通るときだけ、その出口・入口を使える（上下線の区別）。
- 名前は分岐の点の IC 名（無ければ近くの IC 名）。スマート IC（ETC 専用）は印 1。

⚠️ 一般道は trunk〜residential（service は入れない。SA/PA の裏の道を出口にしないため）・有料でない・
   通行止めでない道。ランプの oneway が無いときは両向きにたどる。

使い方（**OSM の焼き直しのたびに作り直す**。`buildTollFees.py` と同じとき）:
  ~/Documents/OSM道路データ更新/osm-env/bin/python -I -B admin/buildTollRamps.py \\
      ~/Documents/OSM道路データ更新/valhalla/japan_files/japan.osm.pbf
  （pyosmium と osmium コマンドが要る。数分）
"""
import collections
import heapq
import json
import math
import os
import re
import subprocess
import sys
import tempfile
import unicodedata

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from buildTollFees import haversine, norm_ic  # noqa: E402

OUT = os.path.join(HERE, "data", "toll-ramps.json")
#: ランプをたどる長さの上限（km）。料金所の広場を回っても届く長さ
MAX_RAMP_KM = 5.0
#: 一般道として出口の先にしてよい道
LOCAL = {"trunk", "trunk_link", "primary", "primary_link", "secondary", "secondary_link", "tertiary",
         "tertiary_link", "unclassified", "residential", "living_street"}
FLAG_SMART = 1


def bearing(a, b):
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    y = math.sin(lo2 - lo1) * math.cos(la2)
    x = math.cos(la1) * math.sin(la2) - math.sin(la1) * math.cos(la2) * math.cos(lo2 - lo1)
    return (math.degrees(math.atan2(y, x)) + 360) % 360


def read(pbf):
    import osmium
    work = tempfile.mkdtemp(prefix="tollramps-")
    small = os.path.join(work, "mw.osm.pbf")
    subprocess.run(["osmium", "tags-filter", pbf, "w/highway=motorway,motorway_link", "n/highway=motorway_junction",
                    "-o", small, "--overwrite"], check=True)
    main, links, junctions, loc = {}, {}, {}, {}

    class A(osmium.SimpleHandler):
        def node(self, n):
            if n.tags.get("highway") == "motorway_junction" and n.tags.get("name"):
                junctions[n.id] = (unicodedata.normalize("NFKC", n.tags.get("name")), (n.location.lat, n.location.lon))

        def way(self, w):
            hw = w.tags.get("highway")
            try:
                pts = [(n.lat, n.lon) for n in w.nodes]
            except Exception:
                return
            ids = [n.ref for n in w.nodes]
            for i, p in zip(ids, pts):
                loc[i] = p
            ow = w.tags.get("oneway", "")
            if hw == "motorway":
                main[w.id] = dict(nodes=ids, toll=w.tags.get("toll") == "yes", rev=ow == "-1")
            elif hw == "motorway_link":
                if w.tags.get("access") in ("no", "private") or w.tags.get("motorcycle") == "no":
                    return
                links[w.id] = dict(nodes=ids, ow=ow)

    A().apply_file(small, locations=True)
    link_nodes = {n for w in links.values() for n in w["nodes"]}
    touch = set()

    class B(osmium.SimpleHandler):
        def way(self, w):
            hw = w.tags.get("highway")
            if hw not in LOCAL or w.tags.get("toll") == "yes":
                return
            if w.tags.get("access") in ("no", "private") or w.tags.get("motorcycle") == "no":
                return
            for n in w.nodes:
                if n.ref in link_nodes:
                    touch.add(n.ref)

    # ⚠️ 一般道は全部の道を読む（点の位置は要らない）。ランプの点に触れる点だけ控える
    B().apply_file(pbf)
    return main, links, junctions, loc, touch


def build(pbf):
    main, links, junctions, loc, touch = read(pbf)
    motor_nodes = {n for w in main.values() for n in w["nodes"]}
    # 有料の本線の点 → 本線の向き（度。上下線の区別に使う）
    toll_bearing = {}
    for w in main.values():
        if not w["toll"]:
            continue
        ns = list(reversed(w["nodes"])) if w["rev"] else w["nodes"]
        for i, n in enumerate(ns):
            a, b = ns[max(0, i - 1)], ns[min(len(ns) - 1, i + 1)]
            if a != b and n not in toll_bearing:
                toll_bearing[n] = bearing(loc[a], loc[b])
    fwd, back = collections.defaultdict(list), collections.defaultdict(list)
    for w in links.values():
        ns = w["nodes"]
        for u, v in zip(ns, ns[1:]):
            d = haversine(loc[u], loc[v])
            pairs = [(v, u)] if w["ow"] == "-1" else [(u, v)] if w["ow"] in ("yes", "true", "1") else [(u, v), (v, u)]
            for a, b in pairs:
                fwd[a].append((b, d))
                back[b].append((a, d))

    def reach(start, adj):
        """ランプをたどって一般道に着く最初の点（道のりの近い順）。本線（ほかの高速も）には入らない"""
        best = {start: 0.0}
        heap = [(0.0, start)]
        while heap:
            d, u = heapq.heappop(heap)
            if d > best.get(u, 1e9):
                continue
            if u in touch:
                return u
            for v, w in adj[u]:
                if v in motor_nodes:
                    continue
                nd = d + w
                if nd <= MAX_RAMP_KM and nd < best.get(v, 1e9):
                    best[v] = nd
                    heapq.heappush(heap, (nd, v))
        return None

    # IC の名前（分岐の点 → 名前・点の近くの IC を探す升目）
    grid = collections.defaultdict(list)
    for jid, (nm, p) in junctions.items():
        grid[(int(p[0] / 0.02), int(p[1] / 0.02))].append((nm, p))

    def near_name(p, limit_km):
        best, bd = None, limit_km
        gy, gx = int(p[0] / 0.02), int(p[1] / 0.02)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                for nm, q in grid[(gy + dy, gx + dx)]:
                    d = haversine(p, q)
                    if d < bd:
                        best, bd = nm, d
        return best

    names, name_idx = [], {}

    def idx(nm):
        nm = nm or ""
        if nm not in name_idx:
            name_idx[nm] = len(names)
            names.append(nm)
        return name_idx[nm]

    def clean(nm):
        """名前をそろえる。⚠️ OSM の名前には「蓮田SA;蓮田」「上里SA、」「増穂IC・」のような
        並べ書きがある（スマートIC と SA/PA が同じ点）。区切りで分けて、そろえて残る最初のものにする"""
        for part in re.split(r"[;、,・]", nm or ""):
            n = norm_ic(norm_ic(part))
            if n:
                return n
        return ""

    def flags_of(nm):
        s = unicodedata.normalize("NFKC", nm or "")
        return FLAG_SMART if ("スマート" in s or s.upper().endswith("SIC")) else 0

    exits, entries = [], []
    off_name = {}
    for u in toll_bearing:
        for v, _ in fwd[u]:
            if v in motor_nodes:
                continue
            end = reach(v, fwd)
            if end is None:
                continue
            nm = junctions[u][0] if u in junctions else near_name(loc[u], 1.5)
            off_name[end] = nm
            exits.append([round(loc[u][0], 6), round(loc[u][1], 6), round(toll_bearing[u]),
                          round(loc[end][0], 6), round(loc[end][1], 6), idx(clean(nm)), flags_of(nm)])
    for m in toll_bearing:
        for v, _ in back[m]:
            if v in motor_nodes:
                continue
            start = reach(v, back)
            if start is None:
                continue
            # 同じ料金所の広場から出る出口があればその名前（無ければ近くの IC）
            nm = off_name.get(start)
            if nm is None:
                near = [(haversine(loc[start], loc[e]), n) for e, n in off_name.items()
                        if abs(loc[e][0] - loc[start][0]) < 0.01 and abs(loc[e][1] - loc[start][1]) < 0.012]
                nm = min(near)[1] if near and min(near)[0] < 0.6 else near_name(loc[m], 2.0)
            entries.append([round(loc[m][0], 6), round(loc[m][1], 6), round(toll_bearing[m]),
                            round(loc[start][0], 6), round(loc[start][1], 6), idx(clean(nm)), flags_of(nm)])
    doc = {
        "note": "有料の高速の出口・入口。exits: [分岐の点の緯度, 経度, 本線の向き(度), 出口の先の一般道の点の緯度, 経度, 名前の番号, 印]・entries: [合流の点の緯度, 経度, 本線の向き, 入口の手前の一般道の点の緯度, 経度, 名前の番号, 印]。印 1=スマートIC。作り方は admin/buildTollRamps.py",
        "osm": os.path.basename(pbf),
        "names": names,
        "exits": exits,
        "entries": entries,
    }
    with open(OUT, "w", encoding="utf-8") as fp:
        json.dump(doc, fp, ensure_ascii=False, separators=(",", ":"))
    unnamed = sum(1 for e in exits + entries if not names[e[5]])
    print(f"{OUT}: 出口 {len(exits)}・入口 {len(entries)}・名前 {len(names)}・名前なし {unnamed}")
    return doc


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    build(sys.argv[1])
