# 视觉评测包 —— 从这里开始

> 这是一份**自包含**的活：只用电脑、只用 Python，不需要 App 能跑、不需要会写 App 代码。
> 整个文件夹可以直接压缩发给我，我解压就能开工。

---

## 我们要解决的问题

这个 App 会在用户练琴时录一段视频，然后让视觉模型看几帧，说出「手腕塌了没」「拇指是不是扣在琴颈外」之类的话。

**问题是：没人验证过它说得准不准。**

产品现在有 6 个维度的判断，但一个准确率数字都没有。如果模型基本靠猜，那这些结论就是在误导用户——
所以需要你把它测出来：**哪些维度可信，哪些必须从产品里删掉。**

这件事只有你能做，因为它需要人工标注，而人工标注是最花时间的部分。

---

## 三步走

### 第 1 步：装环境

```powershell
cd 视觉评测包
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

> 你机器上是 Python 3.14（alpha），`mediapipe` 可能没有对应轮子。
> 装不上就用 `py -3.11 -m venv .venv`。
> **注意：第 1、2、4 步不需要 mediapipe，只有第 5 步要。** 先把标注做起来，别卡在装包上。

### 第 2 步：从网上找素材 + 抽帧 + 标注

**不用自己拍。** 找 15–20 段公开的贝斯视频即可，网上素材画质通常还更好（多为 1080p）。

```powershell
pip install yt-dlp
yt-dlp -f "bv*[height<=1080]" -o "raw/%(title)s.%(ext)s" "<视频地址>"

python 1_extract_frames.py --raw raw --out frames --every 5
python 2_make_annotation_sheet.py --index frames/index.csv --out annotations.csv
```

**挑视频的硬标准**（比来源重要）：

| 要 | 不要 |
|---|---|
| 连续未剪辑，一个镜头 ≥ 30 秒 | 多机位快剪、MV |
| 手在画面里，能看清手指与弦接触 | 字幕/水印挡住手 |
| 横屏、≥ 720p | 竖屏短视频 |
| 教学类，有正确/错误对照 | 纯指板俯拍 |

去哪找：B 站搜「贝斯 手型」「贝斯 右手 教学」；YouTube 搜 `bass technique lesson right hand`
（BassBuzz、Scott's Bass Lessons、TalkingBass 这类长视频课机位最稳）。

**版权三条铁律**：只做内部评测、视频不进仓库（`raw/` 已忽略）、绝不重新分发；
标注的 `note` 列记来源链接，答辩只展示截图并注明出处。

用 Excel 打开 `annotations.csv` 逐行填。**填写规则见 `任务说明.md` 的「标注规范」——必须用那套词表，不能自己发明。**

> 细节（含"错误姿势样本不够怎么办"）见 `任务说明.md` 第二节。

### 第 3 步：算出一致率

```powershell
python 4_evaluate.py --human annotations.csv --model model_labels.csv --report eval_report.txt
```

`--report` 会顺手写一份报告文件（UTF-8，Excel/记事本都能打开）。
**别用 `>` 重定向**——PowerShell 5.1 的 `>` 写的是 UTF-16，发出去经常打不开。

（`model_labels.csv` 由 `3_label_with_model.py` 生成，需要等主线把函数部署好。
在那之前，你可以先只做标注和下面第 5 步的像素测量，这两件事不依赖模型。）

**顺便把像素也量了**（任务 2 要对比「普通机位 vs 特写」）：

```powershell
# 两组素材分别放 raw/普通 和 raw/特写，各自抽帧后再一起量
python 5_hand_pixels.py --frames frames/普通 frames/特写 --out hand_pixels.csv
```

---

## 五个脚本

| 脚本 | 作用 | 依赖 |
|---|---|---|
| `1_extract_frames.py` | 视频 → 每 5 秒一帧 + 索引 | opencv |
| `2_make_annotation_sheet.py` | 生成标注空表（自带填写说明） | 无 |
| `3_label_with_model.py` | 同一批帧送模型打标 | 需要函数地址 |
| `4_evaluate.py` | 一致率 / Cohen's kappa / 混淆矩阵 | 无 |
| `5_hand_pixels.py` | MediaPipe 量手部像素尺度，**支持多组对比** | mediapipe |

每个脚本都有 `--help`。

---

## 交付什么

做完把这几样留在文件夹里，压成 zip 发回来：

```
annotations.csv        ← 人工标注（核心产出）
model_labels.csv       ← 模型标注
eval_report.txt        ← 4_evaluate.py 自动生成（加 --report，别用 > 重定向）
hand_pixels.csv        ← 手部像素测量
一句结论               ← 写进 README 末尾即可，见下面模板
```

### 结论模板（照这个写，我直接拿去用）

```
在 N 段视频（X 位演奏者）、M 帧样本上：
- 最可信的维度是 ___，一致率 __%，kappa ___ → 可以写进产品
- 最不可信的维度是 ___，一致率 __%，kappa ___ → 产品里应该删掉
- unknown 占比：人标 __%，模型 __% → 说明 ___
- 拇指尖到食指尖的中位跨度 ___ px（判据 60–80px）→ 拍摄建议 ___
- 适用边界：结论只在这批演奏者与拍摄条件下验证过，跨人群泛化未验证
```

**最后一行不要省。** 样本只有几个人是常态，如实写出来比被评委问穿要好——
"我们测了 12 位演奏者、240 帧，结论只在这个范围内成立" 是一句很硬的话。

---

## 三条硬规则

1. **看不清就填 `unknown`，不要猜。** 模型被要求这么做，人也必须遵守同一条规则，否则一致率没有意义。
2. **先采够 15–20 段再标。** 标 3 段得出的结论不可信。
3. **别标模型不输出的东西**（指尖 vs 指腹、肘部角度、右手拨点）。标了也算不出一致率，纯浪费。

---

## 为什么这件事重要

大创结题、挑战杯答辩，评委第一个问题一定是「你怎么证明它有用」。

现在答不出来。做完这件事之后，你可以说：

> 我们测过：手腕塌陷 kappa 0.62，可以报；指腹按弦 kappa 0.18，所以我们从产品里删掉了这一项。

**敢说自己哪里不准，比吹十个功能都有说服力。** 这份数据就是那句话的底气。
