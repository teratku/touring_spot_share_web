#!/usr/bin/env python3
"""
操作ガイド（public/guide/）の画面写真を撮る。

  python3 assets-src/guide/shot.py <名前> [--blur x,y,w,h ...] [--from <png>] [--crop y0,y1]

  ・シミュレーター（既定は利用者の iPhone 17 Pro Max）の今の画面を撮り、
    assets-src/guide/<名前>.png（元）と public/guide/img/<名前>.webp（横780）を書く
  ・--blur は画面の点（タップと同じ 440×956 の座標）で、住所・名前など人の情報をぼかす
    ⚠️ 自宅・最近の検索・保存したルートの住所・アカウント名は必ずぼかす（本番のアカウントで撮るため）
  ・--crop は縦の一部だけ使うとき（点の y で上下）
"""
import argparse, os, subprocess, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
PUB = os.path.join(HERE, "..", "..", "public", "guide", "img")
UDID = "4E50645D-D81D-481E-AEC4-84E9F42E9DA7"
PT_W = 440.0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("name")
    ap.add_argument("--blur", action="append", default=[])
    ap.add_argument("--from", dest="src")
    ap.add_argument("--crop")
    ap.add_argument("--device", default=UDID)
    ap.add_argument("--width", type=int, default=780)
    a = ap.parse_args()

    raw = os.path.join(tempfile.gettempdir(), "guide-" + a.name + ".raw.png")
    if a.src:
        raw = a.src
    else:
        subprocess.run(["xcrun", "simctl", "io", a.device, "screenshot", raw], check=True, capture_output=True)
    w = int(subprocess.run(["sips", "-g", "pixelWidth", raw], capture_output=True, text=True).stdout.split()[-1])
    s = w / PT_W

    chains, last = [], "[0:v]"
    for i, b in enumerate(a.blur):
        x, y, bw, bh = [float(v) * s for v in b.split(",")]
        x, y, bw, bh = int(x), int(y), int(bw), int(bh)
        # モザイク（縮めて戻す）。ぼかしより確実に読めなくなる
        sw, sh = max(1, bw // 28), max(1, bh // 28)
        chains.append(f"{last}split[m{i}][c{i}];[c{i}]crop={bw}:{bh}:{x}:{y},scale={sw}:{sh}:flags=area,scale={bw}:{bh}:flags=neighbor[b{i}];[m{i}][b{i}]overlay={x}:{y}[o{i}]")
        last = f"[o{i}]"
    if a.crop:
        y0, y1 = [int(float(v) * s) for v in a.crop.split(",")]
        chains.append(f"{last}crop=iw:{y1 - y0}:0:{y0}[cr]")
        last = "[cr]"
    out_png = os.path.join(HERE, a.name + ".png")
    if chains:
        fc = ";".join(chains)
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", raw, "-filter_complex", fc, "-map", last, out_png], check=True)
    else:
        subprocess.run(["cp", raw, out_png], check=True)
    out_webp = os.path.join(PUB, a.name + ".webp")
    subprocess.run(["cwebp", "-quiet", "-q", "82", "-resize", str(a.width), "0", out_png, "-o", out_webp], check=True)
    print(out_png, os.path.getsize(out_webp) // 1024, "KB")


if __name__ == "__main__":
    main()
