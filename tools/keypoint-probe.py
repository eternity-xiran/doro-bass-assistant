# -*- coding: utf-8 -*-
"""关键点可行性探针（S1 任务 5）· Tasks API 版

回答一个问题：**在真实拍摄条件下，MediaPipe 能不能稳定定位到拇指与手腕？**

为什么先问这个：
  路线 X（现在）：抽帧 → 多模态模型看 → 出标签         每次几分钱
  路线 Y（更省）：抽帧 → 关键点 → 几何规则算标签        零成本、可解释
  Y 成立的前提是关键点稳；不稳就整条放弃，省掉后面几周的建模。

为什么要自己下模型：
  mediapipe 0.10.35 / 1.2.3 都已移除 `mp.solutions`，只剩 Tasks API；
  而 Tasks API 不打包模型，必须单独放一个 hand_landmarker.task。
  国产镜像没找到现成的，但 storage.googleapis.com 可达，脚本会自动下。

用法：
  python tools/keypoint-probe.py --video a.mp4 b.mp4
  python tools/keypoint-probe.py --frames tmp/frames      # 已抽好的图
  python tools/keypoint-probe.py --video a.mp4 --model D:/models/hand_landmarker.task

判定阈值（改这里要同步改 keypoint-probe-colab.md）：
  · 手宽中位数 < 60px   → 判指腹无望，路线 Y 放弃
  · 60–120px            → 只判粗粒度（手腕是否塌陷、拇指是否离开琴颈）
  · > 120px             → 可判细粒度（指腹/按弦位置）
  · 检测率 < 70%        → 先改拍摄条件，再谈算法
"""

import argparse
import csv
import glob
import os
import sys
import urllib.request

OUT_DIR = "report"
MODEL_URL = (
    "https://storage.googleapis.com/mediapipe-models/hand_landmarker/"
    "hand_landmarker/float16/1/hand_landmarker.task"
)
MODEL_PATH = os.path.join(os.path.expanduser("~"), ".cache", "doro", "hand_landmarker.task")

THRESH_FINE = 120
THRESH_COARSE = 60
THRESH_DETECT_RATE = 0.70

# 手部 21 个关键点的下标（Tasks API 与旧 solutions 一致）
THUMB_TIP = 4
WRIST = 0


def die(msg):
    print("[x] " + msg)
    sys.exit(1)


def ensure_model(path):
    if os.path.exists(path) and os.path.getsize(path) > 1_000_000:
        return path
    os.makedirs(os.path.dirname(path), exist_ok=True)
    print("[i] 下载手部模型 -> " + path)
    try:
        urllib.request.urlretrieve(MODEL_URL, path)
    except Exception as e:
        die("模型下载失败（%s）。可以手动下载后加 --model 指定路径：\n    %s" % (e, MODEL_URL))
    return path


def iter_frames(args):
    """产出 (帧名, RGB ndarray, 宽, 高)。图片目录模式不依赖 opencv。"""
    if args.frames:
        from PIL import Image
        import numpy as np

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

    import cv2

    for path in args.video:
        cap = cv2.VideoCapture(path)
        if not cap.isOpened():
            print("[!] 打不开: " + path)
            continue
        fps = cap.get(cv2.CAP_PROP_FPS) or 30
        step = max(1, int(round(fps * args.interval)))
        w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        print("[i] %s  %dx%d  %.1ffps  每 %d 帧取一帧" % (os.path.basename(path), w, h, fps, step))
        idx = 0
        while True:
            if not cap.grab():
                break
            if idx % step == 0:
                ok, frame = cap.retrieve()
                if not ok:
                    break
                yield "%s#%d" % (os.path.basename(path), idx), cv2.cvtColor(frame, cv2.COLOR_BGR2RGB), w, h
            idx += 1
        cap.release()


def probe(args):
    import mediapipe as mp
    from mediapipe.tasks import python as mp_python
    from mediapipe.tasks.python import vision

    model = ensure_model(args.model)
    base = mp_python.BaseOptions(model_asset_path=model)
    options = vision.HandLandmarkerOptions(
        base_options=base,
        running_mode=vision.RunningMode.IMAGE,
        num_hands=2,
        min_hand_detection_confidence=args.min_conf,
    )

    os.makedirs(OUT_DIR, exist_ok=True)
    rows = []

    last_wrist = None  # 最近邻跟踪的锚点（换视频时重置）

    with vision.HandLandmarker.create_from_options(options) as lm:
        for name, rgb, w, h in iter_frames(args):
            if name.endswith("#0"):
                last_wrist = None

            mp_img = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
            res = lm.detect(mp_img)

            if not res.hand_landmarks:
                rows.append(dict(frame=name, w=w, h=h, hands=0, bbox_px=0,
                                 thumb_x="", thumb_y="", wrist_x="", wrist_y=""))
                print("  - %-26s 无手" % name)
                continue

            # 选哪只手：最近邻跟踪，而不是每帧取面积最大的那只。
            #
            # 踩过的坑：按面积选会在左右手之间来回跳（拨弦手靠近镜头时就抢过去），
            # 帧间位移立刻涨到上千像素——那不是抖动，是换了个人。
            # 这里沿用「离上一帧手腕最近」的那只，保证整段跟的是同一只手。
            best = None
            for hand in res.hand_landmarks:
                xs = [p.x for p in hand]
                ys = [p.y for p in hand]
                bw = (max(xs) - min(xs)) * w
                bh = (max(ys) - min(ys)) * h
                wx, wy = hand[WRIST].x * w, hand[WRIST].y * h
                if last_wrist is None:
                    score = bw * bh            # 第一帧没有参照，先按面积
                else:
                    score = -((wx - last_wrist[0]) ** 2 + (wy - last_wrist[1]) ** 2)
                if best is None or score > best[0]:
                    best = (score, hand, bw, (wx, wy))

            _, hand, bw, last_wrist = best
            th = hand[THUMB_TIP]
            wr = hand[WRIST]
            rows.append(dict(frame=name, w=w, h=h, hands=len(res.hand_landmarks),
                             bbox_px=round(bw, 1),
                             thumb_x=round(th.x * w, 1), thumb_y=round(th.y * h, 1),
                             wrist_x=round(wr.x * w, 1), wrist_y=round(wr.y * h, 1)))
            print("  - %-26s 手宽 %5.0fpx  拇指(%4.0f,%4.0f)" % (name, bw, th.x * w, th.y * h))

    if not rows:
        die("一帧都没处理到")

    csv_path = os.path.join(OUT_DIR, "keypoints.csv")
    with open(csv_path, "w", newline="", encoding="utf-8-sig") as f:
        wr = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        wr.writeheader()
        wr.writerows(rows)

    summary = build_summary(rows)
    with open(os.path.join(OUT_DIR, "summary.txt"), "w", encoding="utf-8") as f:
        f.write(summary)
    print("\n" + summary)
    print("\n明细: " + csv_path)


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
    p10, p50 = pct(widths, 0.1), pct(widths, 0.5)

    if not widths:
        verdict = "无法判定：所有帧都没有检测到手，先确认机位与光线。"
    elif rate < THRESH_DETECT_RATE:
        verdict = "检测率只有 %.0f%%，低于 %.0f%%，先改拍摄条件再谈算法。" % (rate * 100, THRESH_DETECT_RATE * 100)
    elif p50 >= THRESH_FINE:
        verdict = "手部宽度中位数 %.0fpx（>=%d），可判细粒度，路线 Y 成立。" % (p50, THRESH_FINE)
    elif p50 >= THRESH_COARSE:
        verdict = ("手部宽度中位数 %.0fpx（%d–%d），只够判粗粒度；指腹判断放弃。"
                   % (p50, THRESH_COARSE, THRESH_FINE))
    else:
        verdict = "手部宽度中位数 %.0fpx（<%d），连粗粒度都不稳，路线 Y 放弃。" % (p50, THRESH_COARSE)

    txs = [r["thumb_x"] for r in hit if r["thumb_x"] != ""]
    jitter = "抖动          : 样本不足，无法评估"
    if len(txs) >= 3:
        d = [abs(txs[i] - txs[i - 1]) for i in range(1, len(txs))]
        jitter = "拇指 x 抖动   : 相邻帧中位 %.1fpx（>30px 视为不稳）" % pct(d, 0.5)

    return "\n".join([
        "关键点探针结论",
        "=" * 40,
        "总帧数        : %d" % total,
        "检测到手      : %d（%.0f%%）" % (len(hit), rate * 100),
        "手宽 p10 / 中位: %.0fpx / %.0fpx" % (p10, p50),
        jitter,
        "",
        "判定：" + verdict,
        "",
        "阈值：<60px 放弃；60–120px 只判粗粒度；>120px 可判细粒度；检测率 <70% 先改拍摄。",
    ])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--video", nargs="*", default=[])
    ap.add_argument("--frames", default="")
    ap.add_argument("--interval", type=float, default=0.5)
    ap.add_argument("--min-conf", type=float, default=0.5)
    ap.add_argument("--model", default=MODEL_PATH)
    args = ap.parse_args()
    if not args.video and not args.frames:
        die("至少给一个 --video 或 --frames")
    probe(args)


if __name__ == "__main__":
    main()
