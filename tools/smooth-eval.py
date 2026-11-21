# -*- coding: utf-8 -*-
"""平滑评估：关键点抖动能不能用滤波压下去（S1-5 补充）。

读 `keypoint-probe.py` 产出的 report/keypoints.csv，做三件事：
  ① 按「检测中断」切分成连续片段，只评估最长的那段（避免把镜头切换当成丢检）；
  ② 对拇指与手腕坐标做平滑（EMA / 中位滤波）；
  ③ 按手腕移动幅度分层，比较平滑前后的抖动。

为什么要平滑：
  上一轮实测里快移段抖动中位 22.6px、p90 96px，直接用会让几何规则频繁误判。
  关键点的帧间抖动多数是高频噪声，用指数滑动平均（EMA）或中位滤波应当能压下去，
  代价是引入少量滞后（几帧），对"判断手腕是否塌陷"这种慢变量可以接受。

用法：
  python tools/smooth-eval.py                      # 用默认 report/keypoints.csv
  python tools/smooth-eval.py --csv path --fps 5
"""

import argparse
import csv
import math
import statistics as st


def load(path):
    rows = []
    with open(path, encoding="utf-8-sig", newline="") as f:
        for r in csv.DictReader(f):
            ok = r["hands"] and int(r["hands"]) > 0 and r["thumb_x"]
            rows.append({
                "ok": bool(ok),
                "frame": r["frame"],
                "bbox": float(r["bbox_px"] or 0),
                "tx": float(r["thumb_x"]) if ok else None,
                "ty": float(r["thumb_y"]) if ok else None,
                "wx": float(r["wrist_x"]) if ok else None,
                "wy": float(r["wrist_y"]) if ok else None,
            })
    return rows


def segments(rows, max_gap=2):
    """把连续有手的帧切成片段（允许 max_gap 帧的短暂丢失）。"""
    segs, cur, gap = [], [], 0
    for r in rows:
        if r["ok"]:
            cur.append(r)
            gap = 0
        else:
            gap += 1
            if gap > max_gap and cur:
                segs.append(cur)
                cur = []
    if cur:
        segs.append(cur)
    return segs


def ema_series(vals, alpha=0.4):
    out, prev = [], None
    for v in vals:
        prev = v if prev is None else alpha * v + (1 - alpha) * prev
        out.append(prev)
    return out


def median_series(vals, k=3):
    out = []
    half = k // 2
    for i in range(len(vals)):
        lo, hi = max(0, i - half), min(len(vals), i + half + 1)
        out.append(st.median(vals[lo:hi]))
    return out


def jitter(pairs_of_points):
    """相邻帧两点（拇指、手腕）各自的欧氏位移中位数。"""
    j = []
    for i in range(1, len(pairs_of_points)):
        (a_tx, a_ty, a_wx, a_wy) = pairs_of_points[i - 1]
        (b_tx, b_ty, b_wx, b_wy) = pairs_of_points[i]
        # 拇指相对手腕的向量变化：剔掉整体移动，只剩检测噪声 + 手型变化
        da = (a_tx - a_wx, a_ty - a_wy)
        db = (b_tx - b_wx, b_ty - b_wy)
        j.append(math.hypot(db[0] - da[0], db[1] - da[1]))
    return j


def move_series(pts):
    m = []
    for i in range(1, len(pts)):
        m.append(math.hypot(pts[i][2] - pts[i - 1][2], pts[i][3] - pts[i - 1][3]))
    return m


def report(name, jit, mv):
    buckets = {
        "静止 <3px": [j for j, m in zip(jit, mv) if m < 3],
        "慢移 3–12": [j for j, m in zip(jit, mv) if 3 <= m < 12],
        "快移 >12px": [j for j, m in zip(jit, mv) if m >= 12],
    }
    print("  %-14s 中位 %5.1fpx  p90 %6.1fpx  n=%d" % (name, st.median(jit), sorted(jit)[int(len(jit) * 0.9)], len(jit)))
    for k, v in buckets.items():
        if v:
            print("      %-10s 中位 %5.1fpx  p90 %6.1fpx  n=%d" %
                  (k, st.median(v), sorted(v)[int(len(v) * 0.9)], len(v)))
        else:
            print("      %-10s n=0" % k)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--csv", default="report/keypoints.csv")
    ap.add_argument("--fps", type=float, default=5.0)
    ap.add_argument("--alpha", type=float, default=0.4, help="EMA 系数，越小越平滑、滞后越大")
    ap.add_argument("--median-k", type=int, default=3)
    args = ap.parse_args()

    rows = load(args.csv)
    segs = segments(rows)
    if not segs:
        print("没有可用片段")
        return 1
    segs.sort(key=len, reverse=True)
    seg = segs[0]
    print("总帧 %d，切出 %d 段，最长一段 %d 帧（%.1f 秒）"
          % (len(rows), len(segs), len(seg), len(seg) / args.fps))

    raw = [(r["tx"], r["ty"], r["wx"], r["wy"]) for r in seg]
    mv = move_series(raw)

    # EMA
    ema = list(zip(ema_series([p[0] for p in raw], args.alpha),
                   ema_series([p[1] for p in raw], args.alpha),
                   ema_series([p[2] for p in raw], args.alpha),
                   ema_series([p[3] for p in raw], args.alpha)))

    # 中位滤波
    med = list(zip(median_series([p[0] for p in raw], args.median_k),
                   median_series([p[1] for p in raw], args.median_k),
                   median_series([p[2] for p in raw], args.median_k),
                   median_series([p[3] for p in raw], args.median_k)))

    print("\n[平滑前]")
    report("原始", jitter(raw), mv)
    print("\n[EMA α=%.2f]" % args.alpha)
    report("EMA", jitter(ema), mv)
    print("\n[中位滤波 k=%d]" % args.median_k)
    report("中位滤波", jitter(med), mv)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
