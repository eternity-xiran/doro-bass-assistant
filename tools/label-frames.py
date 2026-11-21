# -*- coding: utf-8 -*-
"""伪标签：把抽好的帧送多模态模型打标，产出可复核的 CSV。

用途（S1 任务 4）：
  评测集不需要人工从零标。先让模型把 200 帧打完，人工只复核其中 20–30%，
  再按 140 训 / 60 测 切开。这样标注成本降一个数量级，同时保留人工把关。

设计上的两条纪律：
  ① 提示词从 App 源码里读（`FRAME_SYSTEM_PROMPT`），保证与线上判定口径一致；
     脚本里不另写一份，避免"标的时候一套、跑的时候另一套"。
  ② 结果落 CSV，一行一帧，带 model / prompt_version / labeled_at，
     复核时能追溯到"这批标是谁、什么时候、用哪版提示词打的"。

用法：
  python tools/label-frames.py --frames tmp/frames --out data/annotations.csv \
      --url https://xxx.fcapp.run --token <APP_TOKEN> --limit 200
  python tools/label-frames.py --review 20 --out data/annotations.csv
"""

import argparse
import base64
import csv
import io
import json
import os
import random
import re
import sys
import time
import urllib.request
from datetime import datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PROMPTS_TS = os.path.join(ROOT, "src", "services", "ai", "prompts.ts")

FIELDS = ["frame", "wrist", "thumb", "shoulder", "torso", "confidence", "note"]
META = ["model", "prompt_version", "labeled_at"]

DEFAULT_PROMPT = (
    "你是贝斯演奏姿势评估助手。看图，只判断左手四项状态：\n"
    "wrist（手腕）、thumb（拇指）、shoulder（肩）、torso（躯干）。\n"
    "每项取值：neutral / small / large / unknown。\n"
    "看不清就给 unknown，不要猜。只输出 JSON：\n"
    '{"wrist":"...","thumb":"...","shoulder":"...","torso":"...","confidence":0到1,"note":"一句话"}'
)


def load_prompt():
    """从 App 源码里取出 FRAME_SYSTEM_PROMPT，保证口径一致。"""
    try:
        raw = io.open(PROMPTS_TS, encoding="utf-8").read()
    except OSError:
        return DEFAULT_PROMPT, "builtin"
    m = re.search(
        r"export const FRAME_SYSTEM_PROMPT\s*=\s*[`'\"](.*?)[`'\"]\s*;",
        raw,
        re.S,
    )
    if not m:
        return DEFAULT_PROMPT, "builtin"
    text = m.group(1)
    # 处理模板字符串里的转义
    text = text.encode("utf-8").decode("unicode_escape") if "\\n" in text else text
    return text.strip(), "src/services/ai/prompts.ts"


def encode_image(path):
    with open(path, "rb") as f:
        return base64.b64encode(f.read()).decode("ascii")


def extract_json(text):
    """模型可能套 ```json 围栏或加前后废话，这里只找第一个完整对象。"""
    if not text:
        return None
    text = re.sub(r"```(?:json)?", "", text)
    start = text.find("{")
    if start < 0:
        return None
    depth = 0
    for i in range(start, len(text)):
        if text[i] == "{":
            depth += 1
        elif text[i] == "}":
            depth -= 1
            if depth == 0:
                try:
                    return json.loads(text[start:i + 1])
                except json.JSONDecodeError:
                    return None
    return None


def call_model(url, token, prompt, b64):
    payload = {
        "type": "ai",
        "messages": [
            {"role": "system", "content": prompt},
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": "按 system 要求输出 JSON。"},
                    {
                        "type": "image_url",
                        "image_url": {"url": "data:image/jpeg;base64," + b64},
                    },
                ],
            },
        ],
    }
    req = urllib.request.Request(
        url.rstrip("/") + "/ai",
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            **({"X-App-Token": token} if token else {}),
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        body = json.loads(resp.read().decode("utf-8", "replace"))

    # 兼容三种返回：OpenAI 形状 / 代理自己的形状 / 纯文本
    if isinstance(body, dict):
        if "choices" in body:
            return body["choices"][0]["message"]["content"]
        for key in ("content", "text", "reply", "message"):
            if isinstance(body.get(key), str):
                return body[key]
    return json.dumps(body, ensure_ascii=False)


def read_existing(path):
    """断点续跑：已有行不重复打标。"""
    done = {}
    if not os.path.exists(path):
        return done
    with io.open(path, encoding="utf-8-sig", newline="") as f:
        for row in csv.DictReader(f):
            done[row.get("frame", "")] = row
    return done


def cmd_label(args):
    prompt, prompt_src = load_prompt()
    print("提示词来源:", prompt_src, f"（{len(prompt)} 字）")

    files = sorted(
        f for f in os.listdir(args.frames)
        if f.lower().endswith((".jpg", ".jpeg", ".png"))
    )
    if not files:
        print("目录里没有图片:", args.frames)
        return 1
    done = read_existing(args.out)
    todo = [f for f in files if f not in done][: args.limit or len(files)]
    print(f"共 {len(files)} 帧，已有 {len(done)} 帧，本次处理 {len(todo)} 帧")

    stamp = datetime.now().strftime("%Y-%m-%d %H:%M")
    write_header = not os.path.exists(args.out)
    os.makedirs(os.path.dirname(args.out) or ".", exist_ok=True)

    ok = bad = 0
    with io.open(args.out, "a", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=FIELDS + META)
        if write_header:
            w.writeheader()
        for i, name in enumerate(todo, 1):
            try:
                text = call_model(args.url, args.token, prompt, encode_image(os.path.join(args.frames, name)))
                obj = extract_json(text)
                if not obj:
                    bad += 1
                    print(f"  [{i}/{len(todo)}] {name} 解析失败")
                    continue
                row = {k: str(obj.get(k, "unknown")) for k in FIELDS}
                row["frame"] = name
                row["model"] = args.model
                row["prompt_version"] = args.prompt_version
                row["labeled_at"] = stamp
                w.writerow(row)
                ok += 1
                print(f"  [{i}/{len(todo)}] {name}  {row['wrist']}/{row['thumb']}/{row['shoulder']}/{row['torso']}")
                time.sleep(args.sleep)
            except Exception as e:  # 网络/额度问题不让整批挂掉
                bad += 1
                print(f"  [{i}/{len(todo)}] {name} 失败: {e}")

    print(f"完成：成功 {ok}，失败 {bad}，写入 {args.out}")
    return 0


def cmd_review(args):
    rows = list(read_existing(args.out).values())
    if not rows:
        print("还没有标注结果:", args.out)
        return 1
    pick = random.sample(rows, min(args.review, len(rows)))
    out = args.out.replace(".csv", "-review.csv")
    with io.open(out, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=FIELDS + META + ["checked", "correct"])
        w.writeheader()
        for r in pick:
            r = dict(r)
            r["checked"] = ""
            r["correct"] = ""
            w.writerow(r)
    print(f"已抽 {len(pick)} 帧到 {out}")
    print("复核方式：看图，把 correct 填 y / n；错的在对应维度改成正确值。")
    return 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--frames", default="tmp/frames")
    ap.add_argument("--out", default="data/annotations.csv")
    ap.add_argument("--url", default=os.environ.get("AI_PROXY_URL", ""))
    ap.add_argument("--token", default=os.environ.get("APP_TOKEN", ""))
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--model", default="qwen3-vl-plus")
    ap.add_argument("--prompt-version", default="2026-11-17.1")
    ap.add_argument("--sleep", type=float, default=0.6)
    ap.add_argument("--review", type=int, default=0, help="抽查 N 帧到 -review.csv")
    args = ap.parse_args()

    if args.review:
        return cmd_review(args)
    if not args.url:
        print("缺少 --url（函数地址）或环境变量 AI_PROXY_URL")
        return 2
    return cmd_label(args)


if __name__ == "__main__":
    sys.exit(main())
