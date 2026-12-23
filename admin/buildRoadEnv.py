#!/usr/bin/env python3
"""
admin/buildRoadEnv.py

**道路交通センサス（令和3年度・国土交通省）の区間の数字を線つきで書き出す**（`admin/data/census-env/<県番号>.json`）。
調整ツールの「道の環境」（車道の幅・空き具合・大型車・信号・速さ）が、おすすめ道路の線と重ねて使う（`lib/roadEnv.js`）。

【なぜ要るか】
利用者の要望（2026-12-23）「おすすめ道路でその道の環境（車幅、荒さ、走りやすさ、混み具合など）を数値化して…
開発者が道をおすすめ道路に選定するときに指標として使いたい」→ 設計書 `docs/road-environment-plan.md`（app repo）。
**作るのは調整ツールまで**（2026-12-24 の判断）。アプリにもサーバ（route-api）にも渡さない。

【`buildCensusTraffic.py` との違い】
- 当て方は同じもの（`Matcher`）を使う。⚠️ あちらの `census-ways.json` は**本番のルート生成が使う**ので、ここからは触らない
- **一般都道府県道（道路種別 6）も当てる。** おすすめ道路の長さの46%が一般県道
- OSM の道 ID ではなく**区間の線**を書く。調整ツールで足した道・形を直した道も、線を重ねるだけで測れる

⚠️ 目印の間の距離が合わない区間・目印の間に入らない区間は**書かない**（ずれた所の数字を見せない）。
⚠️ 市道（種別 5・7）は OSM に番号が無いので当てない。

【位置が合わなかった区間】路線ごとの平均だけを `routes` に書く（「この路線のどこか」までしか分からない）。
使う側は**「路線の平均」と分かるように出す**こと（位置の合った数字と混ぜない）。

使い方（OSM の焼き直しのたびに作り直す。5県ずつ並べて全国で約20分）:
  ~/Documents/OSM道路データ更新/osm-env/bin/python -B admin/buildRoadEnv.py \\
      ~/Documents/OSM道路データ更新/valhalla/japan_files/japan.osm.pbf ~/Documents/OSM道路データ更新/census-csv \\
      [--prefs 13,14] [--jobs 5]

形: { source, osm, built, pref, prefecture, fields: [...], stats, sections: [ [値…, 線（encoded polyline）] ],
      routes: { "<種別>:<路線番号>": { name, km, values: [値…]（位置の合わなかった区間の長さの重みつき平均） } } }
"""
import argparse
import collections
import concurrent.futures
import json
import os
import re
import tempfile
import time

import buildCensusTraffic as bct

#: 当てる道路種別（3 一般国道・4 主要地方道・6 一般都道府県道）
ROAD_TYPES = ("3", "4", "6")
SOURCE = "令和3年度全国道路・街路交通情勢調査（国土交通省）を加工して作成"
#: 線の間引きの許し（m）。重ねるときの近さ（30m）より十分に小さく
SIMPLIFY_METERS = 3.0
#: 区間1つの値の並び。-1 は値なし
FIELDS = ["type", "route", "lengthM", "width10", "lanes", "konz100", "vol24", "heavy10", "signals10",
          "peak10", "day10", "limit", "roadside", "line"]


class EnvMatcher(bct.Matcher):
    """`Matcher` に「路線の端」の目印を足したもの。

    一般県道は終点が市道・港・駅前で、交わる道の番号が無いことが多い（山梨で延長の44%が入らなかった・2026-12-24 実測）。
    ⚠️ 足すのは**鎖の最初と最後の区切りだけ**。途中の区切りに入れると、枝の行き止まりに引っぱられる
    ⚠️ 端の候補も「目印の間の道のりが区間延長と±20%で合う」ことを満たさないと使われない
    """
    def match_chain(self, rt, chain):
        self._boundary, self._last = 0, len(chain)
        return super().match_chain(rt, chain)

    def anchors(self, rt, kind, xid, label):
        i = self._boundary
        self._boundary += 1
        found, how = super().anchors(rt, kind, xid, label)
        if found or i not in (0, self._last):
            return found, how
        return self.route_ends(rt), "路線の端"

    def route_ends(self, rt):
        if "ends" not in rt:
            deg = collections.Counter()
            for u, v, _ in rt["edges"]:
                deg[u] += 1
                deg[v] += 1
            rt["ends"] = self.cluster([n for n, c in deg.items() if c == 1], 150)
        return rt["ends"]


def route_averages(items):
    """位置の合わなかった区間の、値ごとの長さの重みつき平均（-1＝値なしは除く）"""
    out = []
    for i in range(2, len(FIELDS) - 1):
        pairs = [(v[i], v[2]) for v in items if v[i] >= 0 and v[2] > 0]
        total = sum(w for _, w in pairs)
        # ⚠️ 沿道の区分は番号なので平均しない（いちばん長い区分）
        if FIELDS[i] == "roadside" and pairs:
            c = collections.Counter()
            for x, w in pairs:
                c[x] += w
            out.append(c.most_common(1)[0][0])
        elif i == 2:
            out.append(sum(v[2] for v in items))
        else:
            out.append(round(sum(x * w for x, w in pairs) / total) if total else -1)
    return out


def number(row, key, scale=1):
    v = bct.num(row.get(key))
    return -1 if v is None or v < 0 else round(v * scale)


def section_values(row, result):
    """区間の数字。列の名前はセンサスの箇所別基本表のまま"""
    v = result["values"]
    volume = next((k for k in row if k and k.startswith("２４時間自動車類交通量") and "合計" in k and k.endswith("合計（台）")), None)
    return [
        int(result["type"]), re.sub(r"^0+", "", str(result["route"])), round(result["L"]),
        round(v["width"] * 10) if v["width"] else -1,
        round(v["lanes"]) if v["lanes"] else -1,
        round(v["konz"] * 100) if v["konz"] is not None else -1,
        number(row, volume) if volume else -1,
        number(row, "昼間１２時間大型車混入率（％）", 10),
        number(row, "交差点密度／信号交差点（箇所／ｋｍ）", 10),
        round(v["me"] * 10) if v["me"] is not None else -1,
        round(v["dt"] * 10) if v["dt"] is not None else -1,
        number(row, "指定最高速度（ｋｍ／ｈ）"),
        number(row, "代表沿道状況"),
    ]


def simplify(points):
    """[(緯度, 経度)] を約3m の許しで間引く"""
    from shapely.geometry import LineString
    if len(points) < 3:
        return points
    return list(LineString(points).simplify(SIMPLIFY_METERS / 111000, preserve_topology=False).coords)


def encode(points):
    """Google の encoded polyline（1e-5）。`lib/polyline.js` と同じ形"""
    out, prev = [], (0, 0)
    for la, lo in points:
        cur = (round(la * 1e5), round(lo * 1e5))
        for d in (cur[0] - prev[0], cur[1] - prev[1]):
            d = ~(d << 1) if d < 0 else d << 1
            while d >= 0x20:
                out.append(chr((0x20 | (d & 0x1F)) + 63))
                d >>= 5
            out.append(chr(d + 63))
        prev = cur
    return "".join(out)


def build(job):
    pbf, csv_path, code, work, prefectures, out_dir = job
    t0 = time.time()
    # ⚠️ 並べて動かす子の中でも毎回入れる（元の道具の既定は国道と主要地方道だけ）
    bct.ROAD_TYPES = ROAD_TYPES
    rows = bct.read_census(csv_path)
    by_id = {r["交通調査基本区間番号"]: r for r in rows}
    with tempfile.TemporaryDirectory(dir=work) as tmp:
        osm = bct.load_osm(bct.extract_prefecture(pbf, code, prefectures, tmp))
    # ⚠️ `run` は路線の種別を順に当てる。端の目印を足した方を使う
    results = EnvMatcher(osm, code).run(rows)
    sections, km, used = [], collections.Counter(), collections.Counter()
    missed, names, why = collections.defaultdict(list), {}, collections.defaultdict(collections.Counter)
    for r in results:
        km[r["type"]] += r["L"]
        values = section_values(by_id[r["id"]], r)
        names[(values[0], values[1])] = r["name"]
        if r["status"] in ("目印の間の距離が合わない", "目印の間に入らない") or len(r["line"]) < 2:
            missed[(values[0], values[1])].append(values)
            why[r["type"]][r["status"]] += r["L"] / 1000
            continue
        used[r["type"]] += r["L"]
        sections.append(values + [encode(simplify(r["line"]))])
    routes = {f"{t}:{n}": {"name": names[(t, n)], "km": round(sum(v[2] for v in vs) / 1000, 1), "values": route_averages(vs)}
              for (t, n), vs in sorted(missed.items())}
    stats = {t: {"km": round(km[t] / 1000, 1), "matchedKm": round(used[t] / 1000, 1),
                 "missedKm": {k: round(v, 1) for k, v in why[t].items()}} for t in ROAD_TYPES}
    json.dump({"source": SOURCE, "osm": os.path.basename(pbf), "built": time.strftime("%Y-%m-%d"),
               "pref": code, "prefecture": bct.PREF[code], "fields": FIELDS, "stats": stats,
               "sections": sections, "routes": routes},
              open(os.path.join(out_dir, f"{code}.json"), "w"), ensure_ascii=False, separators=(",", ":"))
    share = "・".join(f"{n} {stats[t]['matchedKm'] / max(stats[t]['km'], 0.1):.0%}"
                      for t, n in (("3", "国道"), ("4", "主要地方道"), ("6", "一般県道")))
    return f"{code} {bct.PREF[code]}: 区間 {len(sections)}/{len(results)}・当たった延長 {share}（{time.time() - t0:.0f}秒）"


def decode_bbox(sections):
    """区間の線の範囲 [西, 南, 東, 北]"""
    w, s, e, n = 180.0, 90.0, -180.0, -90.0
    for sec in sections:
        line, i, la, lo = sec[-1], 0, 0, 0
        while i < len(line):
            for k in (0, 1):
                shift = value = 0
                while True:
                    b = ord(line[i]) - 63
                    i += 1
                    value |= (b & 0x1F) << shift
                    shift += 5
                    if b < 0x20:
                        break
                d = ~(value >> 1) if value & 1 else value >> 1
                if k == 0:
                    la += d
                else:
                    lo += d
            w, e, s, n = min(w, lo / 1e5), max(e, lo / 1e5), min(s, la / 1e5), max(n, la / 1e5)
    return [round(w, 5), round(s, 5), round(e, 5), round(n, 5)]


def write_index(out):
    """県ごとの線の範囲と当たり具合を1つに（`lib/roadEnv.js` が、関係する県だけを開くのに使う）"""
    bbox, stats, built = {}, {}, ""
    for f in sorted(os.listdir(out)):
        if not re.match(r"\d\d\.json$", f):
            continue
        doc = json.load(open(os.path.join(out, f), encoding="utf-8"))
        bbox[doc["pref"]] = decode_bbox(doc["sections"])
        stats[doc["pref"]] = doc["stats"]
        built = max(built, doc["built"])
    json.dump({"source": SOURCE, "built": built, "bbox": bbox, "stats": stats},
              open(os.path.join(out, "index.json"), "w"), ensure_ascii=False, separators=(",", ":"))
    total = {t: (sum(s[t]["km"] for s in stats.values()), sum(s[t]["matchedKm"] for s in stats.values())) for t in ROAD_TYPES}
    print(f"index.json: {len(bbox)} 県・" + "・".join(
        f"{n} {total[t][1] / max(total[t][0], 0.1):.1%}（{total[t][0]:.0f}km）"
        for t, n in (("3", "国道"), ("4", "主要地方道"), ("6", "一般県道"))))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("pbf")
    ap.add_argument("census_dir")
    ap.add_argument("--prefs", default="")
    ap.add_argument("--jobs", type=int, default=5)
    ap.add_argument("--index-only", action="store_true", help="県ごとの計算はせず、index.json だけ作り直す")
    ap.add_argument("--work", default=os.path.expanduser("~/Documents/OSM道路データ更新/census-work"))
    here = os.path.dirname(os.path.abspath(__file__))
    ap.add_argument("--prefectures", default=os.path.join(here, "data", "japan-prefectures.geojson"))
    ap.add_argument("--out", default=os.path.join(here, "data", "census-env"))
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    os.makedirs(a.work, exist_ok=True)
    if a.index_only:
        return write_index(a.out)
    files = {m.group(1): os.path.join(a.census_dir, f) for f in os.listdir(a.census_dir)
             if (m := re.match(r"(?:kasyo|k)(\d\d)\.csv$", f))}
    prefs = [p.strip() for p in a.prefs.split(",") if p.strip()] or sorted(files)
    missing = [p for p in prefs if p not in files]
    if missing:
        raise SystemExit(f"CSV が無い: {missing}（{a.census_dir}）")
    # 大きいファイルから始める（最後に北海道だけ残って待つのを避ける）
    prefs.sort(key=lambda p: -os.path.getsize(files[p]))
    jobs = [(a.pbf, files[p], p, a.work, a.prefectures, a.out) for p in prefs]
    failed = 0
    with concurrent.futures.ProcessPoolExecutor(max_workers=a.jobs) as pool:
        futures = {pool.submit(build, j): j[2] for j in jobs}
        for f in concurrent.futures.as_completed(futures):
            try:
                print(f.result(), flush=True)
            except Exception as e:   # 1県が落ちても、ほかの県は続ける
                failed += 1
                print(f"❌ {futures[f]}: {type(e).__name__}: {e}", flush=True)
    write_index(a.out)
    if failed:
        raise SystemExit(f"{failed} 県が作れなかった")


if __name__ == "__main__":
    main()
