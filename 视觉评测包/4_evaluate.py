"""算「模型 vs 人」的一致率。这是整个评测的核心产出。

用法：
    python 4_evaluate.py --human annotations.csv --model model_labels.csv

输出每个维度的：
  - 一致率（accuracy）
  - Cohen's kappa（扣掉「碰巧一致」后的真实一致性）
  - 混淆矩阵
  - unknown 占比（人标、模型分别）

判读见脚本末尾打印的说明。
"""
import argparse
import csv
import sys
from collections import Counter, defaultdict
from pathlib import Path

# Windows 控制台默认 GBK，中文会变乱码；先切到 UTF-8 再打印
try:
    sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
except Exception:  # noqa: BLE001 老版本 Python 没有这个接口
    pass

AXES = [
    ("right_wrist", ["small", "neutral", "large", "unknown"]),
    ("right_thumb", ["over_neck", "behind_neck", "neutral", "unknown"]),
    ("left_wrist", ["small", "neutral", "large", "unknown"]),
    ("left_thumb", ["over_neck", "behind_neck", "neutral", "unknown"]),
    ("shoulder", ["shrugged", "relaxed", "unknown"]),
    ("torso", ["leaning", "upright", "unknown"]),
]


def read_csv(path: Path, key: str) -> dict[str, dict]:
    if not path.exists():
        raise SystemExit(f"找不到 {path}")
    with path.open(encoding="utf-8-sig") as f:
        return {row[key]: row for row in csv.DictReader(f) if row.get(key)}


def kappa(pairs: list[tuple[str, str]]) -> float | None:
    """Cohen's kappa：p_o 观测一致率，p_e 随机一致率。

    样本里所有值都相同时 p_e = 1，kappa 在数学上就没有定义——
    这时返回 None，而不是 0。返回 0 会被误读成"完全不一致"。
    """
    if not pairs:
        return None
    n = len(pairs)
    agree = sum(1 for a, b in pairs if a == b) / n
    ca = Counter(a for a, _ in pairs)
    cb = Counter(b for _, b in pairs)
    expected = sum((ca[k] / n) * (cb[k] / n) for k in set(ca) | set(cb))
    if expected >= 1.0:
        return None
    return (agree - expected) / (1 - expected)


def main() -> None:
    ap = argparse.ArgumentParser(description="算一致率")
    ap.add_argument("--human", default="annotations.csv")
    ap.add_argument("--model", default="model_labels.csv")
    args = ap.parse_args()

    human = read_csv(Path(args.human), "file")
    model = read_csv(Path(args.model), "file")
    if not human:
        raise SystemExit("annotations.csv 是空的——先标完再评估")
    if not model:
        raise SystemExit("model_labels.csv 是空的——先跑 3_label_with_model.py")

    common = sorted(set(human) & set(model))
    if not common:
        raise SystemExit("两份 CSV 没有共同的 file 列，检查是不是同一批帧")

    print(f"可比的帧：{len(common)}（人标 {len(human)} / 模型 {len(model)}）\n")
    print(f"{'维度':<14}{'一致率':>8}{'kappa':>9}{'人unknown':>11}{'模型unknown':>12}  判读")
    print("-" * 78)

    verdicts = []
    for axis, _values in AXES:
        pairs: list[tuple[str, str]] = []
        for key in common:
            h = (human[key].get(axis) or "").strip().lower()
            m = (model[key].get(axis) or "").strip().lower()
            if not h or not m:
                continue
            pairs.append((h, m))
        if not pairs:
            print(f"{axis:<14}{'—':>8}   （没有可用数据）")
            continue

        n = len(pairs)
        agree = sum(1 for a, b in pairs if a == b) / n
        k = kappa(pairs)
        h_unknown = sum(1 for h, _ in pairs if h == "unknown") / n
        m_unknown = sum(1 for _, m in pairs if m == "unknown") / n

        if k is None:
            verdict = "样本无变化：这一维度全是最常见的那个值，评不出可信度"
            shown = "n/a"
        elif k >= 0.6:
            verdict = "可用：可以写进产品结论"
            shown = f"{k:.2f}"
        elif k >= 0.4:
            verdict = "勉强：只做提示，不下结论"
            shown = f"{k:.2f}"
        else:
            verdict = "不可用：产品里不要报这一项"
            shown = f"{k:.2f}"
        verdicts.append((axis, k if k is not None else -1.0, verdict))

        print(
            f"{axis:<14}{agree:>7.0%}{shown:>9}{h_unknown:>10.0%}{m_unknown:>11.0%}  {verdict}"
        )

        confusion: dict[str, Counter] = defaultdict(Counter)
        for h, m in pairs:
            confusion[h][m] += 1
        for h in sorted(confusion):
            cells = ", ".join(f"{m}={c}" for m, c in confusion[h].most_common())
            print(f"      人标 {h:<11} → {cells}")

    print("\n" + "=" * 78)
    print("怎么读这张表：")
    print("  kappa ≥ 0.6  模型和人的判断高度一致 → 可以写进产品结论、可以直接答辩")
    print("  0.4 ≤ k < 0.6 方向大致对但不能下结论 → 只说『可能』，不给判定")
    print("  kappa < 0.4  基本是各自瞎猜 → 这类问题要从产品里删掉，别硬报")
    print("")
    print("unknown 占比高说明的是『看不清』，不是模型烂：")
    print("  模型 unknown 高 + 人 unknown 低 → 拍摄质量/裁剪有问题，改取景引导")
    print("  两边 unknown 都高 → 这批素材本身不可用，换机位重拍")
    print("")
    if verdicts:
        worst = min(verdicts, key=lambda x: x[1])
        best = max(verdicts, key=lambda x: x[1])
        print(f"结论草案：最可信的是 {best[0]}（kappa {best[1]:.2f}），"
              f"最不可信的是 {worst[0]}（kappa {worst[1]:.2f}）。")
        print("把这句连同上面的表一起交给主线，会直接进大创中期报告。")


if __name__ == "__main__":
    main()
