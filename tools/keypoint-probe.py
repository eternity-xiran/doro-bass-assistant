# -*- coding: utf-8 -*-
"""关键点可行性探针（S1 任务 5）。

回答一个问题：**在真实拍摄条件下，MediaPipe 能不能稳定定位到拇指与手腕？**

为什么先问这个：
  路线 X（现在）：抽帧 → 多模态模型看 → 出标签         每次几分钱
  路线 Y（更省）：抽帧 → 关键点 → 几何规则算标签        零成本、可解释、可复现
  路线 Y 成立的前提是关键点稳。不稳的话整条 Y 线直接放弃，
  省掉后面几周的建模工作——所以这一步只花两天，但要先做。

输入：
  --video  一个或多个视频文件（需要 opencv）
  --frames 已经抽好的图片目录（不需要 opencv，只要 mediapipe + PIL）
输出：
  report/keypoints.csv    每帧的检测结果与像素坐标
  report/summary.txt      人话结论（能不能用）

两种跑法：
  本地（需要装一次）：
      pip install mediapipe opencv-python
      python tools/keypoint-probe.py --video clip1.mp4 clip2.mp4
  Colab（零安装，推荐）：见 tools/keypoint-probe-colab.md

判定阈值（写死在代码里，改这里要同步改文档）：
  · 手部包围盒宽度中位数 < 60px  → 判指腹无望，路线 Y 放弃
  · 60–120px                      → 只能判粗粒度（手腕/拇指是否离开琴颈）
  · > 120px                       → 可判细粒度（指腹/按弦位置）
  · 检测率 < 70%                  → 机位或光线有问题，先调拍摄条件再谈算法
"""

import argparse
import csv
import glob
import json
import os
import sys

OUT_DIR = "report"
# 判指腹需要的像素宽度（经验值：指腹约 1.5cm，要占到 60px 才分得清）
THRESH_FINE = 120
THRESH_COARSE = 60
THRESH_DETECT_RATE = 0.70


def die(msg):
    print("[x] " + msg)
    sys.exit(1)


def load_mediapipe():
    try:
        import mediapipe as mp
    except ImportError:
        die(
            "没有 mediapipe。装一次：\n"
            "    pip install mediapipe opencv-python\n"
            "或者用 Colab：见 tools/keypoint-probe-colab.md"
        )
    return mp


def iter_frames(args):
    """产出 (帧名, BGR 图)。图片目录模式不依赖 opencv。"""
    if args.frames:
        try:
            from PIL import Image
            import numpy as np
        except ImportError:
            die("图片模式需要 pillow 与 numpy")
        files = sorted(
            f for f in glob.glob(os.path.join(args.frames, "*"))
            if f.lower().endswith((".jpg", ".jpeg", ".png"))
        )
        if not files:
            die("目录里没有图片: " + args.frames)
        for f in files:
            img = np.array(Image.open(f).convert("RGB"))
            yield os.path.basename(f), img, img.shape[1], img.shape[0]
        return

    try:
        import cv2
    except ImportError:
        die(
            "视频模式需要 opencv。装一次：\n"
            "    pip install opencv-python mediapipe\n"
            "或者把视频先抽成图片，用 --frames 跑。"
        )

    for path in args.video:
        cap = cv2.VideoCapture(path)
        if not cap.isOpened():
            print("[!] 打不开: " + path)
            continue
        fps = cap.get(cv2.CAP_PROP_FPS) or 30
        step = max(1, int(round(fps * args.interval)))
        w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        idx = 0
        while True:
            ok = cap.grab()
            if not ok:
                break
            if idx % step == 0:
                ok, frame = cap.retrieve()
                if not ok:
                    break
                rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
                yield f"{os.path.basename(path)}#{idx}", rgb, w, h
            idx += 1
        cap.release()


def probe(args):
    mp = load_mediapipe()
    os.makedirs(OUT_DIR, exist_ok=True)
    rows = []

    with mp.solutions.hands.Hands(
        static_image_mode=True,
        max_num_hands=2,
        model_complexity=1,
        min_detection_confidence=args.min_conf,
    ) as hands:
        for name, rgb, w, h in iter_frames(args):
            res = hands.process(rgb)
            if not res.multi_hand_landmarks:
                rows.append({"frame": name, "w": w, "h": h, "hands": 0,
                             "bbox_px": 0, "thumb_x": "", "thumb_y": "",
                             "wrist_x": "", "wrist_y": ""})
                print("  - %-28s 无手" % name)
                continue

            # 取面积最大的那只手（另一只可能是拨弦手或误检）
            best = None
            for lm in res.multi_hand_landmarks:
                xs = [p.x for p in lm.landmark]
                ys = [p.y for p in lm.landmark]
                box_w = (max(xs) - min(xs)) * w
                box_h = (max(ys) - min(ys)) * h
                area = box_w * box_h
                if best is None or area > best[0]:
                    best = (area, lm, box_w, box_h)

            _area, lm, box_w, _box_h = best
            thumb = lm.landmark[mp.solutions.hands.HandLandmark.THUMB_TIP]
            wrist = lm.landmark[mp.solutions.hands.HandLandmark.WRIST]
            rows.append({
                "frame": name, "w": w, "h": h, "hands": len(res.multi_hand_landmarks),
                "bbox_px": round(box_w, 1),
                "thumb_x": round(thumb.x * w, 1), "thumb_y": round(thumb.y * h, 1),
                "wrist_x": round(wrist.x * w, 1), "wrist_y": round(wrist.y * h, 1),
            })
            print("  - %-28s 手宽 %5.0fpx  拇指(%4.0f,%4.0f)" %
                  (name, box_w, thumb.x * w, thumb.y * h))

    csv_path = os.path.join(OUT_DIR, "keypoints.csv")
    with open(csv_path, "w", newline="", encoding="utf-8-sig") as f:
        wr = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        wr.writeheader()
        wr.writerows(rows)

    summary = build_summary(rows)
    with open(os.path.join(OUT_DIR, "summary.txt"), "w", encoding="utf-8") as f:
        f.write(summary)
    print("\n" + summary)
    print("明细: " + csv_path)


def pct(values, q):
    if not values:
        return 0.0
    s = sorted(values)
    i = min(len(s) - 1, max(0, int(round(q * (len(s) - 1)))))
    return float(s[i])


def build_summary(rows):
    total = len(rows)
    hit = [r for r in rows if r["hands"] > 0]
    rate = len(hit) / total if total else 0.0
    widths = [r["bbox_px"] for r in hit]
    p50 = pct(widths, 0.5)
    p10 = pct(widths, 0.1)

    if not widths:
        verdict = "无法判定：所有帧都没有检测到手，先确认机位与光线。"
    elif rate < THRESH_DETECT_RATE:
        verdict = "检测率只有 %.0f%%，低于 %.0f%%，先改拍摄条件（机位/光线/距离）再谈算法。" % (
            rate * 100, THRESH_DETECT_RATE * 100)
    elif p50 >= THRESH_FINE:
        verdict = "手部宽度中位数 %.0fpx（≥%d），可判细粒度（指腹/按弦位置），路线 Y 成立。" % (
            p50, THRESH_FINE)
    elif p50 >= THRESH_COARSE:
        verdict = "手部宽度中位数 %.0fpx（%d–%d），只够判粗粒度（手腕是否塌陷、拇指是否离开琴颈），指腹判断放弃。" % (
            p50, THRESH_COARSE, THRESH_FINE)
    else:
        verdict = "手部宽度中位数 %.0fpx（<%d），连粗粒度都不稳，路线 Y 放弃，回到多模态模型。" % (
            p50, THRESH_COARSE)

    # 稳定性：拇指坐标的抖动
    txs = [r["thumb_x"] for r in hit if r["thumb_x"] != ""]
    jitter = ""
    if len(txs) >= 3:
        diffs = [abs(txs[i] - txs[i - 1]) for i in range(1, len(txs))]
        jitter = "拇指 x 方向相邻帧抖动中位数 %.1fpx（越小越稳；>30px 视为不稳）" % pct(diffs, 0.5)

    lines = [
        "关键点探针结论",
        "=" * 40,
        "总帧数        : %d" % total,
        "检测到手      : %d（%.0f%%）" % (len(hit), rate * 100),
        "手宽 p10 / 中位: %.0fpx / %.0fpx" % (p10, p50),
        jitter if jitter else "抖动          : 样本不足，无法评估",
        "",
        "判定：" + verdict,
        "",
        "阈值说明：<60px 放弃；60–120px 只判粗粒度；>120px 可判细粒度；检测率 <70% 先改拍摄。",
    ]
    return "\n".join(lines)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--video", nargs="*", default=[], help="视频文件；可给多个")
    ap.add_argument("--frames", default="", help="图片目录（无需 opencv）")
    ap.add_argument("--interval", type=float, default=0.5, help="抽帧间隔秒，默认 0.5")
    ap.add_argument("--min-conf", type=float, default=0.5, help="检测阈值")
    args = ap.parse_args()

    if not args.video and not args.frames:
        die("至少给一个 --video 或 --frames")
    probe(args)


if __name__ == "__main__":
    main()
