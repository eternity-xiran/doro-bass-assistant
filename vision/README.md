# 视觉评测工具（给 CV 方向的同学）

**不需要 App 能跑，也不需要会写 App 代码。** 全部在电脑上用 Python 完成。

产出三样东西，主线直接拿去用：

1. 一份人工标注集（谁也没标过）
2. 一张「模型 vs 人」的一致率表 → 决定产品里哪些结论敢报
3. 一条「拍摄距离 → 指尖像素数」曲线 → 决定取景引导怎么写

---

## 0. 环境准备（10 分钟）

```powershell
cd D:\xixi\测试\meoo_zip_1794123189838\vision
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

> 你机器上是 Python 3.14（alpha），`mediapipe` 可能还没有对应轮子。
> 装不上就装 3.11：`py -3.11 -m venv .venv`。**第 1、3、4 步不需要 mediapipe**，只有第 5 步要。

---

## 1. 采视频（这周就要做）

找 8–10 位同学，每人 1–2 段，共 **15–20 段**：

- 手机横放，固定住（别手持），拍**右手 + 琴颈**
- 每段 2–3 分钟，能看清手指
- 覆盖：正手位、低把位、换把、跨弦
- 文件名用 `p01_张三_低把位.mp4` 这种，放 `vision/raw/`

## 2. 抽帧

```powershell
python 1_extract_frames.py --raw raw --out frames --every 5
```

每 5 秒抽一帧，输出 `frames/p01_0000s.jpg`，同时生成 `frames/index.csv`。

## 3. 人工标注

```powershell
python 2_make_annotation_sheet.py --index frames/index.csv --out annotations.csv
```

生成一份带表头的空表，**用 Excel 打开逐行填**。列的含义见下面的「标注规范」。

## 4. 让模型给同样的帧打标

```powershell
$env:FUNC_URL = "https://<项目ref>.supabase.co/functions/v1/bass-motion-analyze"
python 3_label_with_model.py --frames frames --out model_labels.csv
```

（函数还没部署时，可以先跳过这一步，只做标注和画面测量。）

## 5. 算一致率

```powershell
python 4_evaluate.py --human annotations.csv --model model_labels.csv
```

输出每个维度的：**一致率、Cohen's kappa、混淆矩阵、unknown 占比**。

## 6. 量画面质量

```powershell
python 5_hand_pixels.py --frames frames --out hand_pixels.csv
```

用 MediaPipe 找手部关键点，算出手部框的像素宽高。最后给一条结论：
「拍摄距离 X cm 时，指尖到弦的距离约 Y 像素」——判断按弦位置需要 60–80px。

---

# 标注规范（必须和模型说同一套话）

⚠️ **关键：模型的输出词表是固定的，标注必须用同一套**，否则没法比对。

| 维度 | 允许的值 | 含义 |
|---|---|---|
| `right_wrist` / `left_wrist` | `small` / `neutral` / `large` / `unknown` | small = 手腕塌陷或过度弯曲；neutral = 自然；large = 手腕翘起或过度外翻 |
| `right_thumb` / `left_thumb` | `over_neck` / `behind_neck` / `neutral` / `unknown` | over_neck = 拇指扣在琴颈外侧；behind_neck = 拇指在琴颈背面 |
| `shoulder` | `shrugged` / `relaxed` / `unknown` | shrugged = 明显耸肩 |
| `torso` | `leaning` / `upright` / `unknown` | leaning = 身体明显前倾或歪斜 |
| `hands_in_frame` | `1` / `0` | 两只手是否都在画面里 |

**`unknown` 不是偷懒**，是「看不清/拿不准」。模型被要求拿不准就填 unknown，
人也必须遵守同一条规则，否则一致率没有意义。

## 不要标的维度

下面这些**模型根本不输出**，标了也没法比：

- 指尖按弦 vs 指腹按弦
- 肘部角度
- 右手拨弦位置

这三类目前产品的视觉链路不做判断。如果以后要做，先单独验证可行性（第 6 步的像素数据是依据）。

---

# 三个必须先知道的事实

1. **模型只在 4 个维度上说话**（手腕、拇指、肩、躯干），不是「能看出所有手型问题」。
2. **`unknown` 的比例本身就是重要结论**。如果 60% 的帧都是 unknown，说明拍摄引导有问题，不是模型不行。
3. **一致率低不代表模型没用，但代表产品不能报这类结论。** 一致率高才是能写进答辩的数字。

---

# 交付

做完在 `vision/` 下留这些东西，主线会直接把数字放进大创中期报告：

```
vision/
  raw/                 原始视频（不入库，太大）
  frames/              抽出来的帧（不入库）
  annotations.csv      人工标注 ← 核心产出
  model_labels.csv     模型标注
  4_evaluate.py 的终端输出存成 eval_report.txt ← 核心产出
  hand_pixels.csv + 一句结论
```
