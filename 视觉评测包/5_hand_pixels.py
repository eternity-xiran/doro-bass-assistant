"""量「画面到底够不够清楚」：手部在画面里占多少像素。

用法：
    python 5_hand_pixels.py --frames frames --out hand_pixels.csv

需要 mediapipe（对 Python 版本敏感，3.11 最稳）。跑不了就说明情况，别硬装。

产出：
  hand_pixels.csv   每帧的手部框宽高
  终端打印按视频汇总的像素尺度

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
    ap = argparse.ArgumentParser(description="量手部像素尺度")
    ap.add_argument("--frames", default="frames")
    ap.add_argument("--out", default="hand_pixels.csv")
    ap.add_argument("--max", type=int, default=200, help="最多处理多少帧")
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

    frames_dir = Path(args.frames)
    index_path = frames_dir / "index.csv"
    if not index_path.exists():
        raise SystemExit(f"找不到 {index_path}，先跑 1_extract_frames.py")

    with index_path.open(encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    rows = rows[: args.max]

    hands = mp.solutions.hands.Hands(
        static_image_mode=True,
        max_num_hands=2,
        min_detection_confidence=0.3,
    )

    out_rows = []
    by_video: dict[str, list[int]] = defaultdict(list)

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
            by_video[row["video"]].append(landmark_span)

        out_rows.append(
            {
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
                "video", "file", "time_sec", "frame_width", "frame_height",
                "hands_detected", "hand_box_w", "hand_box_h", "thumb_index_span",
            ],
        )
        writer.writeheader()
        writer.writerows(out_rows)

    print(f"处理 {len(out_rows)} 帧 -> {args.out}\n")
    print(f"{'视频':<28}{'检出帧':>8}{'拇指-食指跨度(px) 中位数':>26}{'最小':>8}{'最大':>8}")
    print("-" * 80)
    for video, spans in sorted(by_video.items()):
        if not spans:
            print(f"{video:<28}{0:>8}{'—':>26}")
            continue
        print(
            f"{video:<28}{len(spans):>8}{statistics.median(spans):>26.0f}"
            f"{min(spans):>8}{max(spans):>8}"
        )

    all_spans = [s for spans in by_video.values() for s in spans]
    if all_spans:
        med = statistics.median(all_spans)
        print("\n" + "=" * 80)
        print(f"全局：拇指尖到食指尖的中位跨度 ≈ {med:.0f} px")
        print("判据（经验值）：判断按弦位置需要 60–80 px。")
        if med < 60:
            print("→ 不够。要么手机靠近些，要么提高录像分辨率，要么把画面裁到手部再送模型。")
            print("  这条结论可以直接写进产品的「取景引导」文案。")
        else:
            print("→ 够用。可以把当前拍摄规格写进取景引导，作为推荐机位。")
    else:
        print("\n一帧手部都没检出来：检查是不是手不在画面里、光线太暗、或者视频方向不对。")


if __name__ == "__main__":
    main()
