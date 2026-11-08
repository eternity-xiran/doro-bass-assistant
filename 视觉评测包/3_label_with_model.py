"""把抽出来的帧送给 bass-motion-analyze，拿到模型的逐帧标签。

用法：
    $env:FUNC_URL = "https://<项目ref>.supabase.co/functions/v1/bass-motion-analyze"
    python 3_label_with_model.py --frames frames --out model_labels.csv

函数还没部署时可以先跳过这一步。脚本只依赖标准库。
"""
import argparse
import base64
import csv
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

BATCH = 6  # 和 App 端一致：6 帧一次请求（函数上限 8）


def post_frames(url: str, frames: list[dict], timeout: int = 120) -> dict:
    payload = json.dumps({"frames": frames}).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def main() -> None:
    ap = argparse.ArgumentParser(description="用模型给帧打标")
    ap.add_argument("--frames", default="frames", help="帧目录（含 index.csv）")
    ap.add_argument("--out", default="model_labels.csv")
    ap.add_argument("--batch", type=int, default=BATCH)
    args = ap.parse_args()

    url = os.environ.get("FUNC_URL", "").strip()
    if not url:
        sys.exit(
            '没设置 FUNC_URL。先部署函数，然后：\n'
            '  $env:FUNC_URL = "https://<项目ref>.supabase.co/functions/v1/bass-motion-analyze"'
        )

    frames_dir = Path(args.frames)
    index_path = frames_dir / "index.csv"
    if not index_path.exists():
        raise SystemExit(f"找不到 {index_path}，先跑 1_extract_frames.py")

    with index_path.open(encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    if not rows:
        raise SystemExit("index.csv 是空的")

    out_rows: list[dict] = []
    failures = 0

    for start in range(0, len(rows), args.batch):
        chunk = rows[start : start + args.batch]
        frames = []
        for i, row in enumerate(chunk):
            path = frames_dir / row["file"]
            if not path.exists():
                frames.append({"index": i, "tMs": 0, "image": ""})
                continue
            b64 = base64.b64encode(path.read_bytes()).decode("ascii")
            frames.append(
                {
                    "index": i,
                    "tMs": int(float(row["time_sec"]) * 1000),
                    "image": f"data:image/jpeg;base64,{b64}",
                }
            )

        try:
            data = post_frames(url, frames)
            results = data.get("results") or []
        except urllib.error.HTTPError as e:
            body = e.read().decode("utf-8", "replace")[:200]
            print(f"  [批次 {start // args.batch + 1}] HTTP {e.code}: {body}")
            results = []
            failures += 1
        except Exception as e:  # noqa: BLE001 网络异常不该中断整轮
            print(f"  [批次 {start // args.batch + 1}] 请求失败: {e}")
            results = []
            failures += 1

        for i, row in enumerate(chunk):
            label = None
            for item in results:
                if item.get("index") == i:
                    label = item.get("label")
                    break
            out_rows.append(flatten(row, label))

        print(f"  批次 {start // args.batch + 1}: {len(chunk)} 帧，"
              f"{sum(1 for r in out_rows[-len(chunk):] if r['right_wrist'] != '')} 帧拿到标签")
        time.sleep(1)  # 别把上游打太急

    fields = [
        "video", "file", "time_sec",
        "right_wrist", "right_thumb", "left_wrist", "left_thumb",
        "shoulder", "torso", "hands_in_frame",
    ]
    with Path(args.out).open("w", newline="", encoding="utf-8-sig") as f:
        writer = csv.DictWriter(f, fieldnames=fields)
        writer.writeheader()
        writer.writerows(out_rows)

    ok = sum(1 for r in out_rows if r["right_wrist"] != "")
    print(f"\n{ok}/{len(out_rows)} 帧拿到标签 -> {args.out}")
    if failures:
        print(f"有 {failures} 个批次失败，可重跑（已成功的帧会被覆盖）")


def flatten(row: dict, label: dict | None) -> dict:
    base = {
        "video": row.get("video", ""),
        "file": row.get("file", ""),
        "time_sec": row.get("time_sec", ""),
    }
    if not label:
        base.update(
            right_wrist="", right_thumb="", left_wrist="",
            left_thumb="", shoulder="", torso="", hands_in_frame="",
        )
        return base
    right = label.get("rightHand") or {}
    left = label.get("leftHand") or {}
    body = label.get("body") or {}
    base.update(
        right_wrist=right.get("wrist", "unknown"),
        right_thumb=right.get("thumb", "unknown"),
        left_wrist=left.get("wrist", "unknown"),
        left_thumb=left.get("thumb", "unknown"),
        shoulder=body.get("shoulder", "unknown"),
        torso=body.get("torso", "unknown"),
        hands_in_frame="1" if label.get("handsInFrame") else "0",
    )
    return base


if __name__ == "__main__":
    main()
