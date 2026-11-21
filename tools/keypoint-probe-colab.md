# 关键点探针 · Colab 零安装跑法

> 本地缺 `mediapipe` / `opencv` 时用这条路。Colab 免费版已预装 mediapipe、opencv、ffmpeg，
> 打开浏览器就能跑，不需要在电脑上装任何东西。
>
> 用途见 `tools/keypoint-probe.py` 顶部注释：判断"关键点稳不稳"，决定走哪条判定路线。

---

## 一、准备视频

三个角度各录一段，每段 **30 秒**足够（15 秒也行）：

| 段落 | 机位 | 目的 |
|---|---|---|
| A | 右前方 45°（与 App 提示的机位一致） | 这是产品真实拍摄条件，结论以它为准 |
| B | 正前方 | 对照组，看角度对检测的影响 |
| C | 更近一些（手占画面 1/2） | 看"手大一点能不能判指腹" |

**要求**：1080p、光线正常、弹几个不同的音（不要一直按同一个音）。

---

## 二、打开 Colab

1. 浏览器打开 <https://colab.research.google.com/>
2. 新建笔记本
3. 依次粘贴下面三段代码，每段跑完再跑下一段

### 第 1 格：上传视频

```python
from google.colab import files
up = files.upload()          # 选你的 1–3 个 mp4
print(list(up.keys()))
```

### 第 2 格：确认依赖（Colab 自带，一般直接过）

```python
import importlib
for m in ("cv2", "mediapipe"):
    try:
        mod = importlib.import_module(m)
        print("OK", m, getattr(mod, "__version__", ""))
    except Exception as e:
        print("MISSING", m, e)
        # 只有缺了才需要装：!pip install -q mediapipe opencv-python
```

### 第 3 格：跑探针

```python
# 把仓库里的 tools/keypoint-probe.py 传到 Colab，或直接粘贴其内容保存成本文件
!mkdir -p tools
# 方式一：上传脚本
from google.colab import files
files.upload()               # 选 keypoint-probe.py
!python tools/keypoint-probe.py --video *.mp4 --interval 0.5
```

**跑完会打印结论并生成两个文件**：

```
report/keypoints.csv    每帧的手宽、拇指/手腕像素坐标
report/summary.txt      人话结论
```

下载：

```python
from google.colab import files
files.download("report/summary.txt")
files.download("report/keypoints.csv")
```

---

## 三、怎么读结论

脚本已经把判定写成人话，重点看三行：

```
手宽 p10 / 中位   → 手在画面里到底多大
检测到手          → 检测率，<70% 说明机位/光线先要改
判定：            → 直接给结论
```

| 手宽中位数 | 结论 | 下一步 |
|---|---|---|
| **> 120px** | 可判指腹、按弦位置 | 路线 Y 成立，写几何规则 |
| **60–120px** | 只能判粗粒度（手腕塌陷、拇指是否离开琴颈） | 路线 Y 只做粗粒度，细粒度仍交模型 |
| **< 60px** | 连粗粒度都不稳 | 放弃路线 Y，回到多模态模型 |

---

## 四、如果检测率很低（< 70%）

先别怀疑算法，按顺序查：

1. **手是不是太小** —— 手机放太远。挪近，让手占到画面 1/3 以上；
2. **光线** —— 逆光、单侧阴影会让手部轮廓糊掉；
3. **遮挡** —— 手指被琴颈挡住时检测会失败，这是物理限制，换机位（右前上方）能改善；
4. **画面里是不是有两只手** —— 拨弦手也会被检测，脚本取面积最大的那只，若拨弦手更靠近镜头会被误选。

**只有四项都排查过仍然低，才说明"这个场景不适合关键点"。**

---

## 五、结论写到哪里

跑完把 `summary.txt` 的内容贴回对话，或直接写进：

```
docs/开发笔记.md → 待补模块 → "关键点可行性"
```

**记录格式**：

```
日期 / 视频来源 / 分辨率
手宽 p50：___px
检测率：___%
结论：路线 Y 成立 / 只做粗粒度 / 放弃
下一步：___
```

---

## 六、本机跑法（推荐，2026-11-21 更新）

Colab 在国内需要代理。更稳的是本地跑，装一次就一直能用：

```powershell
# 1) 装 Python 3.12（mediapipe 只到 cp312，3.13/3.14 装不上）
winget install -e --id Python.Python.3.12

# 2) 建独立环境并装依赖（清华源）
C:\Users\28597\AppData\Local\Programs\Python\Python312\python.exe -m venv D:\venv\kp
D:\venv\kp\Scripts\pip.exe install -i https://pypi.tuna.tsinghua.edu.cn/simple mediapipe opencv-python

# 3) 跑（模型会自动下到 ~/.cache/doro/）
D:\venv\kp\Scripts\python.exe tools\keypoint-probe.py --video C:\path\to\clip.mp4
```

### 两个必踩的坑（都已踩过）

**① mediapipe 已经删掉 `mp.solutions` 旧 API。**
  0.10.35 和 1.2.3 都没有 `solutions`，只剩 Tasks API，而 Tasks API **不打包模型**，
  必须单独放一个 `hand_landmarker.task`。脚本会自动从
  `storage.googleapis.com` 下载（该域名可达，约 7.5MB）。

**② 路径不能含中文。**
  mediapipe 的 C++ 层打不开含中文的路径，会报
  `FileNotFoundError: Unable to open file at D:\xixi\测试\models\...`。
  模型和视频都放到纯英文目录，例如 `C:\Users\<你>\.cache\doro\`。

### 控制台中文乱码

PowerShell 默认 GBK，Python 输出 UTF-8 会花屏。跑之前先执行：

```powershell
$env:PYTHONIOENCODING='utf-8'; chcp 65001 | Out-Null
```

或者不看控制台，直接读 `report/summary.txt`（UTF-8，内容完整）。
