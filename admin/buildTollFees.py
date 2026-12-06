#!/usr/bin/env python3
"""
admin/buildTollFees.py

**有料の道の料金の区分**を OSM から作り、`admin/data/toll-fee-ways.json` に書く。
サーバ（`admin/lib/tollFee.js`）が経路の辺（OSM の道 ID）から高速料金の目安を計算するのに使う。
設計書: app repo `docs/toll-route-plan.md`（4章）。

【なぜ道の名前で決めるか】実測（2026-12-06・japan.osm.pbf 2026-08-26）
- 有料の高速（motorway＋toll=yes）は延長 19,810km（上下線を別に数えた長さ）。
- ⚠️ **運営会社（operator）が入っているのは約1%** → 会社・料金の仕組みは**道の名前**で決める
  （名前が無いのは 4km だけ・名前の種類は 369）。
- 料金の仕組み（`system`）:
  - `N` NEXCO の対距離（名前に「自動車道」「高速道路」、または `toll-sections.json` の nexcoRoutes）
  - `S` 首都高・`H` 阪神高速・`F` 福岡高速・`K` 北九州高速（料金は `toll-rates.json`）
  - `G` 名古屋高速・`R` 広島高速・`U` そのほか（料金不明として数だけ出す）
  - `L` 一般有料道路・観光道路で `toll-local-*.json` に表のある道（道の5つめの値が道の id）。
    表に無い道は `U` のまま（料金不明）
- NEXCO の区分（`flags`）は `toll-sections.json`: 1=単価1.2倍（大都市近郊の水準）・
  2=休日割引なし・4=北海道（二輪車定率割引の期間が短い）・8=二輪車定率割引なし・
  16=別の走行（名二環。前後の NEXCO とつながっても固定額を別に払う）・
  32=本線料金所で走行が切れる（ETC も現金も）・64=本線料金所で現金だけ切れる（首都圏の ETC は一体の料金）。
  大都市近郊区間（`urban`）は 1+2、中京圏・圏央道の「近郊の水準で休日割引あり」（`urbanRate`）は 1 だけ。
  単価が特別な道（伊勢湾岸道路＝名港の橋）は `rateFactor`（道の4つめの値・単価の倍率）。
  本四の海峡部は `extraKm`（区間を通しで走ったときに足す距離）を区間の長さで割って倍率にする。
  128=現金の料金が分からない（本四は現金が橋ごとの別の表）。
  区間は「路線名＋IC から IC」。IC の名前は全角半角・「IC」「JCT」などの付け足しを外して比べ、
  路線の道の上で IC から IC への最短の道のりにある道に付ける（上下線それぞれ）。

⚠️ 名前の無い有料の道（ランプ・橋の名前だけの道）は**表に入れない**。サーバは「つなぎ」として
   走行を切らず、JCT のつなぎ（前後に有料の道）のときだけ距離に数える（`tollFee.js`）。
   例外は本線料金所のあるランプ（札幌本線料金所）＝走行を切る印のために入れる。

使い方（**OSM の焼き直しのたびに作り直す**＝道 ID が変わる）:
  ~/Documents/OSM道路データ更新/osm-env/bin/python -I -B admin/buildTollFees.py \\
      ~/Documents/OSM道路データ更新/valhalla/japan_files/japan.osm.pbf
  （pyosmium と osmium コマンドが要る。1分ほど）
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
OUT = os.path.join(HERE, "data", "toll-fee-ways.json")
SECTIONS = os.path.join(HERE, "data", "toll-sections.json")
#: 一般有料道路・観光道路の料金の表（道の名前 `routes` で道に付ける。料金は lib/tollFee.js が読む）
#: 観光道路は手で書く（scenic）・ドラぷらの IC の組は料金検索で引いて書く（driveplaza。手順は app repo docs/toll-route-plan.md 14章）
LOCAL = [os.path.join(HERE, "data", "toll-local-scenic.json"), os.path.join(HERE, "data", "toll-local-driveplaza.json")]

FLAG_URBAN, FLAG_NO_HOLIDAY, FLAG_HOKKAIDO, FLAG_NO_MOTO = 1, 2, 4, 8
FLAG_OWN_TRIP, FLAG_SPLIT_ETC, FLAG_SPLIT_CASH, FLAG_CASH_UNKNOWN = 16, 32, 64, 128
#: 北海道（二輪車定率割引の期間が短い）。津軽海峡より北
HOKKAIDO_LAT = 41.35
#: 路線の道で IC から IC へたどる道のりの上限（直線の何倍＋何km）
PATH_FACTOR, PATH_EXTRA_KM = 2.5, 15.0
#: 路線の行き止まりから別の道へ橋渡しする距離（km）。中国道の宝塚あたりは 2km 切れている（2026-12-06）
BRIDGE_KM = 2.5


def system_of(name, sections):
    """道の名前 → 料金の仕組み"""
    parts = [p.strip() for p in (name or "").split(";") if p.strip()]
    if not parts:
        return None
    joined = ";".join(parts)
    if any(p in sections.get("unknownRoutes", []) for p in parts):
        return "U"
    if joined.startswith("首都高") or "首都高速" in joined:
        return "S"
    if joined.startswith("阪神高速"):
        return "H"
    if "名古屋高速" in joined or "名古屋都市高速" in joined:
        return "G"
    if "広島高速" in joined:
        return "R"
    if "北九州高速" in joined or "北九州都市高速" in joined:
        return "K"
    if "福岡高速" in joined or "福岡都市高速" in joined:
        return "F"
    if any(p in sections.get("nexcoRoutes", []) for p in parts):
        return "N"
    if any(("自動車道" in p or "高速道路" in p) for p in parts):
        return "N"
    return "U"


def norm_ic(name):
    """IC・JCT の名前をそろえる（全角→半角・空白・かっこ・IC/JCT/SA/PA などを外す）"""
    s = unicodedata.normalize("NFKC", name or "")
    s = re.split(r"[/／]", s)[0]
    s = re.sub(r"[\(（].*?[\)）]", "", s)
    s = re.sub(r"\s+", "", s)
    s = re.sub(r"(スマートIC|SIC|IC|JCT|SA|PA|ランプ|出口|入口|料金所)$", "", s, flags=re.I)
    s = re.sub(r"(IC|JCT)$", "", s, flags=re.I)
    return s


#: 路線の名前らしい言葉（無ければ橋・トンネルなどの「かけら」）
ROUTE_WORDS = re.compile(r"自動車道|道路|高速|バイパス|新道|有料|スカイライン|ライン|ウェイ|線|国道|連絡道")


def is_fragment(name):
    """路線の名前ではない（橋・トンネル・高架の名前だけ、または名前なし）

    ⚠️ 路線の途中の橋に「○○橋」だけが付いていると、路線の道がそこで切れる
       （中央道 高井戸→八王子・名神 大津→西宮がたどれなかった。2026-12-06）
    """
    return not name or not ROUTE_WORDS.search(name)


def route_match(name, route):
    return any(p.strip() == route or p.strip().startswith(route) for p in (name or "").split(";"))


def haversine(a, b):
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * 6371.0088 * math.asin(math.sqrt(h))


def read_osm(pbf):
    import osmium
    work = tempfile.mkdtemp(prefix="tollfee-")
    small = os.path.join(work, "toll.osm.pbf")
    subprocess.run(["osmium", "tags-filter", pbf, "w/toll=yes", "n/highway=motorway_junction",
                    "n/barrier=toll_booth", "-o", small, "--overwrite"], check=True)
    ways, junctions, jpos = {}, {}, collections.defaultdict(list)
    booths = {}

    class H(osmium.SimpleHandler):
        def node(self, n):
            if n.tags.get("barrier") == "toll_booth" and n.tags.get("name"):
                booths[n.id] = (unicodedata.normalize("NFKC", n.tags.get("name")), (n.location.lat, n.location.lon))
            if n.tags.get("highway") == "motorway_junction" and n.tags.get("name"):
                junctions[n.id] = norm_ic(n.tags.get("name"))
                jpos[junctions[n.id]].append((n.location.lat, n.location.lon))

        def way(self, w):
            hw = w.tags.get("highway", "")
            if w.tags.get("toll") != "yes" or not hw:
                return
            try:
                pts = [(n.lat, n.lon) for n in w.nodes]
            except Exception:
                return
            ways[w.id] = dict(name=w.tags.get("name") or "", hw=hw, nodes=[n.ref for n in w.nodes], pts=pts,
                              oneway=w.tags.get("oneway", "yes" if hw.startswith("motorway") else "no"))

    H().apply_file(small, locations=True)
    return ways, junctions, jpos, booths


def mark_section(ways, junctions, jpos, sec):
    """区間の道 ID の集まり（見つからなければ理由）

    ⚠️ 終点の IC（高井戸・海老名南・西宮など）は**片側の車線にしか分岐の印が無い**ことが多く、
       同じ名前の IC が遠くにもある（大津＝滋賀と熊本）。そこで IC を**路線のいちばん近い点に寄せ**
       （2km 以内）、**向きを気にせず**たどり、たどった道の**すぐ隣（120m 以内）の路線の道**も入れる
       （反対の車線）。実測 2026-12-06: 向きつきでたどると 25 区間中 8 区間が外れた
    """
    route = sec["route"]
    rw = {wid: w for wid, w in ways.items() if route_match(w["name"], route) and not w["hw"].endswith("_link")}
    if not rw:
        return set(), f"路線が無い: {route}"
    if sec.get("whole"):
        return set(rw), None
    if sec.get("bbox"):
        # 範囲（[南, 西, 北, 東]）の中に真ん中がある路線の道。IC からたどれない所（来島海峡大橋）に使う
        s_, w_, n_, e_ = sec["bbox"]
        hit = {wid for wid, w in rw.items()
               if s_ <= w["pts"][len(w["pts"]) // 2][0] <= n_ and w_ <= w["pts"][len(w["pts"]) // 2][1] <= e_}
        return hit, (None if hit else f"範囲に道が無い: {route} {sec['bbox']}")
    # 橋・トンネルのかけらも通れるようにする（下の「反対の車線」と同じく、たどったものは区間に入れる）
    rw.update({wid: w for wid, w in ways.items()
               if w["hw"] == "motorway" and is_fragment(w["name"])})
    adj = collections.defaultdict(list)
    pos = {}
    for wid, w in rw.items():
        ns, ps = w["nodes"], w["pts"]
        for (u, pu), (v, pv) in zip(zip(ns, ps), zip(ns[1:], ps[1:])):
            d = haversine(pu, pv)
            pos[u], pos[v] = pu, pv
            adj[u].append((v, d, wid))
            adj[v].append((u, d, wid))
    grid = collections.defaultdict(list)
    for n, p in pos.items():
        grid[(int(p[0] / 0.01), int(p[1] / 0.01))].append(n)
    # ⚠️ **行き止まりから 2.5km 以内の別の道へ橋渡しする。** 有料の印の無い短い道・名前の違う道で
    #    路線が切れている（名神は 11 の塊・中国道は 11 の塊。2026-12-06）。橋渡しは道に数えない
    degree = collections.Counter()
    for u, lst in adj.items():
        degree[u] = len(lst)
    #    ⚠️ いちばん近い行き止まりは**反対の車線**の行き止まり（30m 先）なので、近い1つではなく
    #       **範囲の中の行き止まりすべて**とつなぐ（切れ目の向こう側の行き止まりに届くように）
    dead = [u for u in pos if degree[u] == 1]
    rng = int(BRIDGE_KM / 1.0) + 1
    dgrid = collections.defaultdict(list)
    for u in dead:
        dgrid[(int(pos[u][0] / 0.01), int(pos[u][1] / 0.01))].append(u)
    for u in dead:
        pu = pos[u]
        cy, cx = int(pu[0] / 0.01), int(pu[1] / 0.01)
        for dy in range(-rng, rng + 1):
            for dx in range(-rng, rng + 1):
                for v in dgrid.get((cy + dy, cx + dx), ()):
                    if v <= u:
                        continue
                    d = haversine(pu, pos[v])
                    if d <= BRIDGE_KM:
                        # ⚠️ 橋渡しは重くする（短い区間＝新東名 海老名南→厚木南で、IC どうしを橋渡しだけで結んで道が0本になった）
                        cost = d * 3 + 0.5
                        adj[u].append((v, cost, None))
                        adj[v].append((u, cost, None))

    def snap(name):
        out = set()
        for p in jpos.get(name, []):
            cy, cx = int(p[0] / 0.01), int(p[1] / 0.01)
            best = None
            for dy in (-2, -1, 0, 1, 2):
                for dx in (-2, -1, 0, 1, 2):
                    for n in grid.get((cy + dy, cx + dx), ()):
                        d = haversine(p, pos[n])
                        if d <= 2.0 and (best is None or d < best[0]):
                            best = (d, n)
            if best:
                out.add(best[1])
        return out
    A, B = snap(sec["from"]), snap(sec["to"])
    if not A or not B:
        return set(), f"IC が無い: {route} {'' if A else sec['from']} {'' if B else sec['to']}".strip()
    straight = min(haversine(pos[a], pos[b]) for a in A for b in B)
    limit = straight * PATH_FACTOR + PATH_EXTRA_KM
    dist = {a: 0.0 for a in A}
    prev = {}
    q = [(0.0, a) for a in A]
    goal = None
    while q:
        d, u = heapq.heappop(q)
        if d > dist.get(u, 1e18) or d > limit:
            continue
        if u in B:
            goal = u
            break
        for v, l, wid in adj[u]:
            nd = d + l
            if nd < dist.get(v, 1e18):
                dist[v] = nd
                prev[v] = (u, wid)
                heapq.heappush(q, (nd, v))
    path = set()
    while goal is not None and goal in prev:
        u, wid = prev[goal]
        if wid is not None:
            path.add(wid)
        goal = u
    if not path:
        return set(), f"道のりが無い: {route} {sec['from']}→{sec['to']}"
    # 反対の車線: たどった道の点から 120m 以内に全部の点がある路線の道
    pg = collections.defaultdict(list)
    for wid in path:
        for p in rw[wid]["pts"]:
            pg[(int(p[0] / 0.002), int(p[1] / 0.002))].append(p)

    def near(p):
        cy, cx = int(p[0] / 0.002), int(p[1] / 0.002)
        return any(haversine(p, q) <= 0.12 for dy in (-1, 0, 1) for dx in (-1, 0, 1)
                   for q in pg.get((cy + dy, cx + dx), ()))
    out = set(path)
    for wid, w in rw.items():
        if wid not in out and all(near(p) for p in w["pts"]):
            out.add(wid)
    return out, None


def inherit_fragments(ways, table, names, name_idx, rounds=6):
    """橋・トンネルのかけら（と名前の無い有料の高速）に、つながった道の仕組みを移す

    ⚠️ 移さないと、東名の途中の「○○橋」が料金不明になり、走行がそこで切れて固定額を二重に数える
    """
    by_node = collections.defaultdict(list)
    frag = []
    for wid, w in ways.items():
        if w["hw"] != "motorway":
            continue
        by_node[w["nodes"][0]].append(wid)
        by_node[w["nodes"][-1]].append(wid)
        if is_fragment(w["name"]):
            frag.append(wid)
    done = 0
    for _ in range(rounds):
        moved = 0
        for wid in frag:
            if wid in table and table[wid][0] != "U":
                continue
            w = ways[wid]
            near = [table[o] for n in (w["nodes"][0], w["nodes"][-1]) for o in by_node[n]
                    if o != wid and o in table and table[o][0] != "U"]
            if not near:
                continue
            best = collections.Counter(v[0] for v in near).most_common(1)[0][0]
            same = [v for v in near if v[0] == best]
            flags = 0
            for v in same:
                flags |= v[1]
            table[wid] = [best, flags, same[0][2]]
            moved += 1
        done += moved
        if not moved:
            break
    return done



def squash(s):
    """全角半角と空白の違いをなくす（OSM は「アネスト岩田　ターンパイク箱根」と全角の空白がまちまち）"""
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", s or ""))


def local_road_of(name, roads):
    """道の名前 → toll-local-*.json の道の id（いちばん長い路線名で合うもの）"""
    parts = [squash(p) for p in (name or "").split(";") if p.strip()]
    best, best_len = None, -1
    for r in roads:
        for route in r.get("routes", []):
            q = squash(route)
            if any(p == q or p.startswith(q) for p in parts) and len(q) > best_len:
                best, best_len = r["id"], len(q)
    return best


def inherit_local(ways, table, rounds=6):
    """L の道の途中の橋・トンネルのかけら（「○○橋」だけの名前）に、つながった L の道を移す

    ⚠️ 移さないと走行がかけらで切れ、定額を二重に数える（観光道路は motorway でないので
       inherit_fragments では移らない）
    """
    by_node = collections.defaultdict(list)
    frag = []
    for wid, w in ways.items():
        if w["hw"].endswith("_link"):
            continue
        by_node[w["nodes"][0]].append(wid)
        by_node[w["nodes"][-1]].append(wid)
        if wid in table and table[wid][0] == "U" and is_fragment(w["name"]):
            frag.append(wid)
    done = 0
    for _ in range(rounds):
        moved = 0
        for wid in frag:
            if table[wid][0] == "L":
                continue
            w = ways[wid]
            near = [table[o] for n in (w["nodes"][0], w["nodes"][-1]) for o in by_node[n]
                    if o != wid and o in table and table[o][0] == "L"]
            if near:
                table[wid] = list(near[0])
                moved += 1
        done += moved
        if not moved:
            break
    return done


def fill_flag_gaps(ways, table, rounds=4):
    """区間の途中で印の抜けた NEXCO の道に、両端でつながった道の区分を移す

    ⚠️ 区間の印は「たどった道＋すぐ隣の反対の車線」なので、JCT の前後などで 1〜2km の抜けが残る
       （名神 大津→西宮の途中に 0.9km と 2.0km。2026-12-06）。両端とも同じ区分の道につながる道だけ埋める
       （区間の端の道は片側しかつながらないので広がらない）
    """
    by_node = collections.defaultdict(list)
    for wid in table:
        w = ways.get(wid)
        if w is None:
            continue
        by_node[w["nodes"][0]].append(wid)
        by_node[w["nodes"][-1]].append(wid)
    moved = 0
    for _ in range(rounds):
        changed = 0
        for wid, v in table.items():
            if v[0] != "N" or wid not in ways:
                continue
            w = ways[wid]
            ends = []
            for n in (w["nodes"][0], w["nodes"][-1]):
                fl = [table[o][1] for o in by_node[n] if o != wid and table[o][0] == "N"]
                ends.append(fl)
            if not ends[0] or not ends[1]:
                continue
            add = 0
            for bit in (FLAG_URBAN, FLAG_NO_HOLIDAY, FLAG_NO_MOTO, FLAG_CASH_UNKNOWN):
                if v[1] & bit:
                    continue
                if any(f & bit for f in ends[0]) and any(f & bit for f in ends[1]):
                    add |= bit
            if add:
                v[1] |= add
                changed += 1
        moved += changed
        if not changed:
            break
    return moved


def build(pbf):
    sections = json.load(open(SECTIONS, encoding="utf-8"))
    ways, junctions, jpos, booths = read_osm(pbf)
    names, name_idx = [], {}
    table = {}
    for wid, w in ways.items():
        if w["hw"].endswith("_link") or not w["name"]:
            continue
        sysc = system_of(w["name"], sections)
        if not sysc:
            continue
        flags = 0
        mid = w["pts"][len(w["pts"]) // 2]
        if sysc == "N" and mid[0] >= HOKKAIDO_LAT:
            flags |= FLAG_HOKKAIDO
        if w["name"] not in name_idx:
            name_idx[w["name"]] = len(names)
            names.append(w["name"])
        table[wid] = [sysc, flags, name_idx[w["name"]]]
    print("  橋・トンネルのかけらに仕組みを移した:", inherit_fragments(ways, table, names, name_idx), "本")
    problems = []
    for sec in sections["sections"]:
        hit, why = mark_section(ways, junctions, jpos, sec)
        if why:
            problems.append(why)
        f = (FLAG_URBAN | FLAG_NO_HOLIDAY if sec.get("urban") else 0) \
            | (FLAG_URBAN if sec.get("urbanRate") else 0) \
            | (FLAG_NO_HOLIDAY if sec.get("noHoliday") else 0) | (FLAG_NO_MOTO if sec.get("noMoto") else 0) \
            | (FLAG_OWN_TRIP if sec.get("ownTrip") else 0) | (FLAG_CASH_UNKNOWN if sec.get("cashUnknown") else 0)
        km = 0.0
        for wid in hit:
            if wid in table and table[wid][0] == "N":
                table[wid][1] |= f
                if sec.get("rateFactor"):
                    table[wid][3:] = [sec["rateFactor"]]
                w = ways[wid]
                km += sum(haversine(a, b) for a, b in zip(w["pts"], w["pts"][1:]))
        if sec.get("extraKm") and km > 0:
            # ⚠️ 片道の長さ: 一方通行の道は上下線で2本あるので半分・両方向の道（しまなみの橋など）はそのまま
            one = sum(sum(haversine(a, b) for a, b in zip(ways[wid]["pts"], ways[wid]["pts"][1:]))
                      * (1.0 if ways[wid]["oneway"] == "no" else 0.5)
                      for wid in hit if wid in table and table[wid][0] == "N")
            factor = round(1 + sec["extraKm"] / one, 3)
            for wid in hit:
                if wid in table and table[wid][0] == "N":
                    table[wid][3:] = [factor]
            print(f"    海峡部の倍率 {factor}（片道 {one:.1f}km）")
        print(f"  {sec['route']} {sec.get('from', sec.get('label', '全線'))}→{sec.get('to', '')}: 道 {len(hit)} 本・{km:.1f}km（上下線）")
    print("  区間の途中の印の抜けを埋めた:", fill_flag_gaps(ways, table), "本")
    # 一般有料道路・観光道路（L）: toll-local-*.json の路線名で付ける（料金不明 U の道だけ）
    local = {"roads": [r for f in LOCAL if os.path.exists(f) for r in json.load(open(f, encoding="utf-8"))["roads"]]}
    local_hit = collections.Counter()
    local_by_id = {r["id"]: r for r in local["roads"]}
    for wid, v in table.items():
        rid = local_road_of(names[v[2]], local["roads"])
        # ⚠️ override の道（仙台松島道路）は名前に「三陸沿岸道路」も持ち、NEXCO の対距離 N に分けられる
        #    → 表のある道として上書きする。ほかは料金不明 U の道だけ
        if not rid or (v[0] != "U" and not local_by_id[rid].get("override")):
            continue
        table[wid] = ["L", 0, v[2], 0, rid]
        local_hit[rid] += 1
    print("  一般有料道路のかけらに道を移した:", inherit_local(ways, table), "本")
    for r in local["roads"]:
        km = sum(sum(haversine(a, b) for a, b in zip(ways[w]["pts"], ways[w]["pts"][1:]))
                 for w, v in table.items() if v[0] == "L" and v[4] == r["id"])
        print(f"  一般有料道路 {r['id']}: 道 {local_hit[r['id']]} 本・{km:.1f}km")
        if not local_hit[r["id"]]:
            problems.append(f"一般有料道路の道が無い: {r['id']} {r.get('routes')}")
    # 本線料金所（名前で選ぶ・料金所の点から 150m 以内を通る本線の道に印）
    # ⚠️ 料金所の点が片側の車線にしか無いことがある（札幌本線料金所。2026-12-06）→ 点を含む道だけでなく近くの道も
    split = sections.get("boothSplits", {})
    want = {unicodedata.normalize("NFKC", n): FLAG_SPLIT_ETC for n in split.get("etc", [])}
    want.update({unicodedata.normalize("NFKC", n): FLAG_SPLIT_CASH for n in split.get("cash", [])})
    spots = [(nm, p) for nm, p in booths.values() if nm in want]
    found = collections.Counter()
    #    ⚠️ 札幌本線料金所は道央道と札樽道の JCT の**つなぎの道（ランプ）の上**にある → 料金所の点から 50m 以内の
    #       ランプも表に入れる（名前が無ければ名前なし。サーバは区分の印を読んで走行を切る）
    for wid, w in ways.items():
        if w["hw"] == "motorway_link" and wid not in table:
            for nm, bp in spots:
                if any(haversine(bp, q) <= 0.05 for q in w["pts"]):
                    nm_w = w["name"] if w["name"] in name_idx else ""
                    if nm_w not in name_idx:
                        name_idx[nm_w] = len(names)
                        names.append(nm_w)
                    flags = FLAG_HOKKAIDO if bp[0] >= HOKKAIDO_LAT else 0
                    table[wid] = ["N", flags | want[nm], name_idx[nm_w]]
                    found[nm] += 1
                    break
            continue
        if wid not in table or table[wid][0] != "N" or w["hw"] != "motorway":
            continue
        for nm, bp in spots:
            if any(haversine(bp, q) <= 0.15 for q in w["pts"]):
                if not table[wid][1] & want[nm]:
                    table[wid][1] |= want[nm]
                    found[nm] += 1
    for n in want:
        print(f"  本線料金所 {n}: 道 {found[n]} 本" + ("" if found[n] else " ⚠️ 見つからない"))
        if not found[n]:
            problems.append(f"本線料金所が無い: {n}")
    doc = {
        "note": "有料の道の料金の区分。ways: { OSMの道ID: [仕組み, 区分, 名前の番号, 単価の倍率(特別な道だけ), 一般有料道路の id(Lだけ)] }。仕組み N=NEXCO S=首都高 H=阪神高速 F=福岡高速 K=北九州高速 G=名古屋高速 R=広島高速 L=一般有料道路(toll-local-*.json) U=不明。区分 1=単価1.2倍 2=休日割引なし 4=北海道 8=二輪車定率割引なし 16=別の走行 32=本線料金所で切れる 64=本線料金所で現金だけ切れる 128=現金の料金が不明。作り方は admin/buildTollFees.py",
        "osm": os.path.basename(pbf),
        "names": names,
        "ways": {str(k): v for k, v in sorted(table.items())},
    }
    with open(OUT, "w", encoding="utf-8") as fp:
        json.dump(doc, fp, ensure_ascii=False, separators=(",", ":"))
    print(f"{OUT}: 道 {len(table)} 本・名前 {len(names)}")
    # 仕組みは途中で変わる（かけら・L）→ 書き出す表で数え直す
    kinds = collections.Counter()
    for wid, v in table.items():
        kinds[v[0]] += sum(haversine(a, b) for a, b in zip(ways[wid]["pts"], ways[wid]["pts"][1:]))
    print("  仕組みごとの長さ（上下線）:", {k: round(v) for k, v in kinds.most_common()})
    for p in problems:
        print("  ⚠️", p)
    return doc, problems


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    build(sys.argv[1])
