"""从录像里按固定间隔抽帧，供人工标注与模型评测使用。

用法：
    python 1_extract_frames.py --raw raw --out frames --every 5
"""
import argparse
import csv
import sys
from pathlib import Path

VIDEO_EXTS = {".mp4", ".mov", ".m4v", ".avi", ".mkv"}


def main() -> None:
    ap = argparse.ArgumentParser(description="按固定间隔抽帧")
    ap.add_argument("--raw", default="raw", help="原始视频目录")
    ap.add_argument("--out", default="frames", help="帧输出目录")
    ap.add_argument("--every", type=float, default=5.0, help="每隔多少秒抽一帧")
    ap.add_argument("--max-per-video", type=int, default=60, help="单段最多抽多少帧")
    args = ap.parse_args()

    try:
        import cv2  # noqa: F401
    except ImportError:
        sys.exit("缺少 opencv-python，先跑：pip install -r requirements.txt")

    import cv2

    raw = Path(args.raw)
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    videos = sorted(p for p in raw.iterdir() if p.suffix.lower() in VIDEO_EXTS) if raw.is_dir() else []
    if not videos:
        sys.exit(f"{raw} 里没有视频文件（支持 {', '.join(sorted(VIDEO_EXTS))}）")

    rows = []
    for video in videos:
        cap = cv2.VideoCapture(str(video))
        if not cap.isOpened():
            print(f"  [跳过] 打不开 {video.name}")
            continue
        fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
        total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        duration = total / fps if fps > 0 else 0.0
        if duration <= 0:
            print(f"  [跳过] 读不到时长 {video.name}")
            cap.release()
            continue

        step = max(1, int(round(args.every * fps)))
        saved = 0
        t = 0.0
        while t < duration and saved < args.max_per_video:
            cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000)
            ok, frame = cap.read()
            if not ok:
                break
            name = f"{video.stem}_{int(t):04d}s.jpg"
            cv2.imwrite(str(out / name), frame, [int(cv2.IMWRITE_JPEG_QUALITY), 90])
            rows.append({"video": video.name, "file": name, "time_sec": f"{t:.1f}"})
            saved += 1
            t += args.every
        cap.release()
        print(f"  {video.name}: {saved} 帧 / {duration:.0f} 秒")

    index_path = out / "index.csv"
    with index_path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=["video", "file", "time_sec"])
        writer.writeheader()
        writer.writerows(rows)

    print(f"\n共 {len(rows)} 帧 -> {out}")
    print(f"索引 -> {index_path}")
    print("下一步：python 2_make_annotation_sheet.py --index frames/index.csv --out annotations.csv")


if __name__ == "__main__":
    main()
