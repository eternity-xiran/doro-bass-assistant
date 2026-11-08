"""量「画面到底够不够清楚」：手部在画面里占多少像素。

用法（支持一次比较多组，正好对应任务 2 的「普通 vs 特写」对比）：

    python 5_hand_pixels.py --frames raw/普通 raw/特写 --out hand_pixels.csv

需要 mediapipe（对 Python 版本敏感，3.11 最稳）。跑不了就说明情况，别硬装。

产出：
  hand_pixels.csv   每帧的手部框宽高，带 group 列（组名取自目录名）
  终端打印每组的中位像素尺度，以及组间对比

为什么要这个：
  已知 720p 下裁到手部区域后，指尖接触区约 36px，而判断「指尖还是指腹」
  需要 60–80px。这个脚本把「到底多少像素」从猜测变成测量。
"""
import argparse
import csv
import statistics
import sys
from collections import defaultdict
from pathlib import Path


def main() -> None:
    ap = argparse.ArgumentParser(description="量手部像素尺度（支持多组对比）")
    ap.add_argument(
        "--frames",
        nargs="+",
        default=["frames"],
        help="一个或多个帧目录，每组一个（组名 = 目录名）",
    )
    ap.add_argument("--out", default="hand_pixels.csv")
    ap.add_argument("--max", type=int, default=200, help="每组最多处理多少帧")
    args = ap.parse_args()

    try:
        import cv2
        import mediapipe as mp
    except ImportError as e:
        sys.exit(
            f"缺依赖：{e}\n"
            "  pip install opencv-python mediapipe\n"
            "如果 mediapipe 装不上，用 Python 3.11 建虚拟环境：py -3.11 -m venv .venv"
        )

    hands = mp.solutions.hands.Hands(
        static_image_mode=True,
        max_num_hands=2,
        min_detection_confidence=0.3,
    )

    out_rows = []
    # group -> 该组的拇指-食指跨度列表
    by_group: dict[str, list[int]] = defaultdict(list)
    group_files: dict[str, int] = defaultdict(int)

    for frames_arg in args.frames:
        frames_dir = Path(frames_arg)
        group = frames_dir.resolve().name  # 组名取自目录名（普通 / 特写 ...）
        index_path = frames_dir / "index.csv"
        if not index_path.exists():
            print(f"  [跳过] {frames_dir} 没有 index.csv，先跑 1_extract_frames.py")
            continue

        with index_path.open(encoding="utf-8") as f:
            rows = list(csv.DictReader(f))[: args.max]
        group_files[group] += len(rows)

        for row in rows:
            path = frames_dir / row["file"]
            image = cv2.imread(str(path))
            if image is None:
                continue
            h, w = image.shape[:2]
            result = hands.process(cv2.cvtColor(image, cv2.COLOR_BGR2RGB))

            box_w = box_h = 0
            detected = 0
            landmark_span = 0  # 拇指尖到食指尖的像素距离，最接近"指尖可用度"
            if result.multi_hand_landmarks:
                detected = len(result.multi_hand_landmarks)
                xs_all, ys_all = [], []
                for hand in result.multi_hand_landmarks:
                    xs = [p.x * w for p in hand.landmark]
                    ys = [p.y * h for p in hand.landmark]
                    xs_all += xs
                    ys_all += ys
                    # 8 = index_finger_tip, 4 = thumb_tip
                    dx = (hand.landmark[8].x - hand.landmark[4].x) * w
                    dy = (hand.landmark[8].y - hand.landmark[4].y) * h
                    span = (dx * dx + dy * dy) ** 0.5
                    landmark_span = max(landmark_span, round(span))
                box_w = round(max(xs_all) - min(xs_all))
                box_h = round(max(ys_all) - min(ys_all))
                by_group[group].append(landmark_span)

            out_rows.append(
                {
                    "group": group,
                    "video": row["video"],
                    "file": row["file"],
                    "time_sec": row["time_sec"],
                    "frame_width": w,
                    "frame_height": h,
                    "hands_detected": detected,
                    "hand_box_w": box_w,
                    "hand_box_h": box_h,
                    "thumb_index_span": landmark_span,
                }
            )

    with Path(args.out).open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(
            f,
            fieldnames=[
                "group", "video", "file", "time_sec", "frame_width", "frame_height",
                "hands_detected", "hand_box_w", "hand_box_h", "thumb_index_span",
            ],
        )
        writer.writeheader()
        writer.writerows(out_rows)

    print(f"处理 {len(out_rows)} 帧 -> {args.out}\n")
    print(f"{'组':<16}{'输入帧':>8}{'检出帧':>8}{'跨度中位数':>12}{'P10':>8}{'P90':>8}")
    print("-" * 66)
    medians: dict[str, float] = {}
    for group in sorted(by_group) or sorted(group_files):
        spans = sorted(by_group.get(group, []))
        if not spans:
            print(f"{group:<16}{group_files.get(group, 0):>8}{0:>8}{'—':>12}")
            continue
        med = statistics.median(spans)
        medians[group] = med
        p10 = spans[max(0, int(len(spans) * 0.1) - 1)]
        p90 = spans[min(len(spans) - 1, int(len(spans) * 0.9))]
        print(
            f"{group:<16}{group_files.get(group, 0):>8}{len(spans):>8}"
            f"{med:>12.0f}{p10:>8}{p90:>8}"
        )

    if medians:
        print("\n" + "=" * 66)
        print("判据（经验值）：判断按弦位置需要 60–80 px。")
        for group, med in sorted(medians.items()):
            mark = "够" if med >= 60 else "不够"
            print(f"  {group}：中位 {med:.0f}px → {mark}")
        if len(medians) >= 2:
            lo, hi = min(medians.values()), max(medians.values())
            if hi > 0:
                print(f"\n组间差距：最好的一组是最差的 {hi / lo:.1f} 倍。")
                print("如果这个倍数很大，说明「机位」比「模型」更决定判断上限——")
                print("产品应该优先做取景引导，而不是继续调模型。")
    else:
        print("\n一帧手部都没检出来：检查是不是手不在画面里、光线太暗、或者视频方向不对。")


if __name__ == "__main__":
    main()
