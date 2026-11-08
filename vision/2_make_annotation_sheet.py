"""生成人工标注表（空表，用 Excel 打开逐行填）。

用法：
    python 2_make_annotation_sheet.py --index frames/index.csv --out annotations.csv

列的含义见 README 的「标注规范」。取值必须用模型那套词表，否则没法比对。
"""
import argparse
import csv
from pathlib import Path

COLUMNS = [
    "video",
    "file",
    "time_sec",
    "right_wrist",
    "right_thumb",
    "left_wrist",
    "left_thumb",
    "shoulder",
    "torso",
    "hands_in_frame",
    "note",
]

HELP = """\
填写说明（每一格只能填下面这些值，小写）：
  right_wrist / left_wrist : small | neutral | large | unknown
      small   = 手腕塌陷或过度弯曲
      neutral = 自然
      large   = 手腕翘起或过度外翻
  right_thumb / left_thumb : over_neck | behind_neck | neutral | unknown
      over_neck   = 拇指扣在琴颈外侧
      behind_neck = 拇指在琴颈背面
  shoulder                 : shrugged | relaxed | unknown   （shrugged = 明显耸肩）
  torso                    : leaning | upright | unknown    （leaning = 明显前倾或歪斜）
  hands_in_frame           : 1 | 0                          （两只手是否都在画面里）
  note                     : 随便写，不参与统计

规则：
  - 看不清/拿不准就填 unknown，不要猜。模型也被要求这么做。
  - hands_in_frame = 0 时，动作列一律填 unknown。
"""


def main() -> None:
    ap = argparse.ArgumentParser(description="生成标注表")
    ap.add_argument("--index", default="frames/index.csv")
    ap.add_argument("--out", default="annotations.csv")
    args = ap.parse_args()

    index_path = Path(args.index)
    if not index_path.exists():
        raise SystemExit(f"找不到 {index_path}，先跑 1_extract_frames.py")

    with index_path.open(encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    if not rows:
        raise SystemExit(f"{index_path} 是空的")

    out = Path(args.out)
    if out.exists():
        raise SystemExit(f"{out} 已存在。要重来请先备份或删掉它，避免覆盖已标注的数据。")

    with out.open("w", newline="", encoding="utf-8-sig") as f:
        writer = csv.DictWriter(f, fieldnames=COLUMNS)
        writer.writeheader()
        for row in rows:
            writer.writerow(
                {
                    "video": row.get("video", ""),
                    "file": row.get("file", ""),
                    "time_sec": row.get("time_sec", ""),
                    "right_wrist": "",
                    "right_thumb": "",
                    "left_wrist": "",
                    "left_thumb": "",
                    "shoulder": "",
                    "torso": "",
                    "hands_in_frame": "",
                    "note": "",
                }
            )

    print(HELP)
    print(f"已生成 {out}（{len(rows)} 行）。用 Excel 打开填，填完存回 CSV。")


if __name__ == "__main__":
    main()
