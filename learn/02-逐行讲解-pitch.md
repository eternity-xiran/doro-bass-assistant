# 02 · 逐行讲解 `src/utils/pitch.ts`

> 这个文件 338 行，是全 App 最底层的一块。
> 下面把它切成 9 段，每段都按「在干什么 → 逐行 → 为什么 → 你能改什么」讲。

## 读法

```
第一遍：只看每段的【这段在干什么】，跳过代码
第二遍：看【逐行】，一行一行对
第三遍：看【为什么这么写】，理解设计决策
最后：做文末的两个找茬练习
```

**别一次读完。** 一天读 3 段，四天读完。

---

## 段 1（第 1–30 行）：文件头注释

### 这段在干什么

一段说明，告诉你：一句话原理、为什么是 YIN 而不是自相关、为什么贝斯难、现在还有什么局限。

### 关键信息

```
· 原理：波形挪一个周期后和自己重合
· 实现：YIN（不是自相关）
· 历史：最初用自相关，低音区整八度误判（误差上千音分），换成 YIN
· 贝斯难点：41Hz 一个周期 1080 个点，窗口至少 2200 点
· 局限：窗口太短测不出；和弦/噪声会被判"没听清"（刻意为之）
```

### 为什么这段重要

**它是你答辩时最好用的素材**。评委问"为什么选这个算法"，答案就在第 10–16 行：先跑影子对照证明了自相关不准，才换的。

### 你能改什么

不用改。但**建议你读完后，用自己的话把这四条写一遍**——写得出就是真懂了。

---

## 段 2（第 31–55 行）：音名表 + 频率与 MIDI 互转

### 这段在干什么

把"频率"和"音高编号（MIDI）"互相换算，并给音起名字。

### 逐行

```ts
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
```

- 一个数组，12 个音名。`'C#'` 就是"升 C"。
- **为什么正好 12 个**：一个八度有 12 个半音，这是十二平均律的定义。

```ts
export function freqToMidi(freq: number): number {
  return 69 + 12 * Math.log2(freq / 440);
}
```

- `export function` = 这个函数可以被别的文件引用。
- `freq: number` = 参数叫 freq，类型是数字。**TypeScript 的语法，冒号后面是类型**。
- `: number` 在括号后 = 返回值是数字。
- **核心公式**：`69 + 12 × log₂(freq / 440)`
  - 69 是 A4 的 MIDI 编号（A4 = 440Hz，国际标准音）
  - 频率翻倍 → log₂ 加 1 → MIDI 加 12 → 正好一个八度
- 例子：41.2Hz → 69 + 12×log₂(41.2/440) = 69 + 12×(−3.417) ≈ **28**（E1）

```ts
export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}
```

- 上面那个公式的逆运算。
- `Math.pow(2, x)` = 2 的 x 次方（`2 ** x` 也行）。

### 为什么用对数

人耳感知音高是**比例**关系：220→440 和 440→880 听起来都是"高八度"，但频率差分别是 220 和 440。取对数后两种都变成 +12，刻度才均匀。

### 你能改什么

试着算：`freqToMidi(82.41)` 是多少？答案应该是 40（E2）。如果算成 28，说明你把八度搞错了——**这正是项目历史上真实犯过的错**（见段 8 的注释）。

---

## 段 3（第 57–71 行）：MIDI → 音名

### 这段在干什么

`28 → "E1"`，给用户看的名字。

### 逐行

```ts
export function midiToName(midi: number): string {
  const rounded = Math.round(midi);        // 四舍五入成整数
  return `${NOTE_NAMES[((rounded % 12) + 12) % 12]}${Math.floor(rounded / 12) - 1}`;
}
```

- `` `${...}${...}` `` = 模板字符串，把两个值拼成一个字符串。
- `rounded % 12` = 取余数，得到 0–11，用来查音名表。
- `Math.floor(rounded / 12) - 1` = 算八度编号。
  - MIDI 60 = C4，60/12 = 5，减 1 得 4 ✅
  - **这个 −1 是 MIDI 规范定的**，不是随便减的。
- `((rounded % 12) + 12) % 12` = **两次取模**。
  - 为什么要两次：JS 里 `-1 % 12 = -1`（负数取模还是负数），会拿到 `NOTE_NAMES[-1] = undefined`。
  - 先 +12 拉回正数，再取模，就是 11。

### 你能改什么

试试 `midiToName(28)` → 应该是 `"E1"`。`midiToName(40)` → `"E2"`。
**注意 28 和 40 差 12，正好一个八度**——这是本项目最容易搞错的地方。

---

## 段 4（第 73–80 行）：音分差

### 这段在干什么

算两个音差多少"音分"（cent）。

```ts
export function centsDiff(midiA: number, midiB: number): number {
  return (midiA - midiB) * 100;
}
```

- 1 个半音 = 100 音分，所以 MIDI 差 × 100。
- 正数 = A 比 B 高（偏高）。判定"偏高/偏低"就用它。

### 为什么用音分而不是 Hz

因为人对音高的感知是对数的。41Hz 差 1Hz 是很大的偏差，880Hz 差 1Hz 几乎听不出。用音分就统一了。

---

## 段 5（第 82–96 行）：音量 RMS

### 这段在干什么

算这一帧有多响，用来判断"用户是不是在弹"。

```ts
export function rms(frame: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
  return Math.sqrt(sum / frame.length);
}
```

- `Float32Array` = 专门存小数的数组（比普通数组省内存，音频常用）。
- `for (let i = 0; i < frame.length; i++)` = 从 0 循环到最后一个。
- 平方 → 求和 → 除以个数 → 开根号 = **均方根**。

### 为什么不用"最大振幅"

最大振幅只要有一个尖峰就很大，噪声一响就误判"有声音"。RMS 相当于"平均能量"，更接近人耳感受的响度。

---

## 段 6（第 98–107 行）：返回值类型

```ts
export interface PitchResult {
  freq: number | null;   // 频率，null 表示没测到
  clarity: number;       // 清晰度 0..1
}
```

- `interface` = 描述"一个对象长什么样"。
- `number | null` = 要么是数字，要么是 null（"或"的意思）。

### 关键理解

**`clarity` 不是音准分数**，只表示"这次的声音有多像周期信号"。

```
清晰度 0.9 → 很规则，是个干净单音
清晰度 0.2 → 像噪声或多音混合，不能据此判用户弹错
```

判断音准是上层（`pitch-tracker.ts`）的事：它拿 `freq` 和目标音比，**`clarity` 只用来决定"这次结果可不可信"**。

---

## 段 7（第 109–131 行）：降采样

### 这段在干什么

把 44100Hz 的音频降到 16000Hz，减少后面所有计算量。

### 逐行

```ts
function decimate(frame: Float32Array, sampleRate: number, targetRate = 16000) {
```

- `targetRate = 16000` = **默认参数**，调用时不传就用 16000。

```ts
  const k = Math.max(1, Math.floor(sampleRate / targetRate));
```

- k = 要降几倍。44100/16000 = 2.75 → 向下取整 = 2。**所以实际是降 2 倍**。

```ts
  if (k <= 1) return { buf: frame, sr: sampleRate };
```

- 如果采样率本来就低，不用降，原样返回。

```ts
  const n = Math.floor(frame.length / k);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    let sum = 0;
    const base = i * k;
    for (let j = 0; j < k; j += 1) sum += frame[base + j];
    out[i] = sum / k;
  }
  return { buf: out, sr: sampleRate / k };
```

- 每 k 个点取平均，合成一个新点。
- **采样率也要跟着除以 k**（`sr: sampleRate / k` = 22050），否则后面算频率会全错。

### 为什么可以降采样

贝斯基频 < 200Hz，泛音主要能量 < 1kHz。16kHz 采样率能表示到 8kHz，**远远够用**。

### 为什么用平均而不是"每 k 个取一个"

直接抽取会让高频噪声"折回"低频区（这叫混叠），把基频测歪。取平均相当于一个粗糙的低通滤波器，把高频先压掉。

### 计算量

降 2 倍，窗口长度和 lag 数量都减半，**总计算量降到约 1/4**。

---

## 段 8（第 133–148 行）：可选参数

```ts
export type DetectOptions = {
  hintHz?: number;          // 提示频率
  toleranceCents?: number;  // 允许偏离多少音分，默认 300
};
```

- `hintHz?: number` 里的 `?` = **可选**，传不传都行。

### 为什么这个参数能提速十倍

```
不给提示：lag 从 55 扫到 1470，约 1400 个值
给提示： 只扫提示音附近 ±300 音分（约 ±19%），约 100 多个值
```

**判定标准没有放松**，只是把搜索范围收窄到音乐上合理的区间。

### 你会在哪里用到

`pitch-tracker.ts` 判某个音符时，会把"目标音频率"当 `hintHz` 传进来——因为用户大概率就在这个音附近。

---

## 段 9（第 150–322 行）：`detectPitch` 主体

这是最核心的一段，拆成 8 小步。

### 第 0 步：函数签名（159–165 行）

```ts
export function detectPitch(
  frame: Float32Array,
  sampleRate: number,
  minFreq = 30,        // 贝斯 5 弦 B0 ≈ 30.87Hz
  maxFreq = 800,       // 到 G5 ≈ 784Hz
  opts: DetectOptions = {},
): PitchResult
```

- `minFreq = 30`：最低频率。贝斯 5 弦空弦 B0 是 30.87Hz，所以取 30。
- `maxFreq = 800`：最高频率。G5 是 784Hz，留点余量。
- 这两个值决定了后面 lag 的扫描范围。

### 第 1 步：降采样 + 长度检查（166–170 行）

```ts
const { buf: src, sr } = decimate(frame, sampleRate);
const size = src.length;
if (size < 128) return { freq: null, clarity: 0 };
```

- `const { buf: src, sr }` = 解构赋值：从返回对象里取出 `buf` 改名叫 `src`，取出 `sr`。
- 太短的窗口直接认输——**给 null 比给错值强**。

### 第 2 步：去直流（172–191 行）

```ts
let mean = 0;
for (let i = 0; i < size; i++) mean += frame[i];   // ⚠️ 这里有瑕疵，见文末找茬 2
mean /= size;

const buf = new Float32Array(size);
let energy = 0;
for (let i = 0; i < size; i++) {
  const v = src[i] - mean;
  buf[i] = v;
  energy += v * v;
}
if (energy < 1e-7) return { freq: null, clarity: 0 };
```

- `mean` = 平均值。为什么减它：麦克风录到的波形可能整体偏移（比如全在 +0.05 附近），这个偏移不携带音高信息，却会制造"假重合"。
- `energy` = 能量。太小 = 静音，返回 null。
- `1e-7` = 科学计数法，0.0000001。

### 第 3 步：定 lag 范围（193–214 行）

```ts
let minLag = Math.max(2, Math.floor(sr / maxFreq));
let maxLag = Math.min(Math.floor(size / 2), Math.floor(sr / minFreq));
```

- `sr / maxFreq` = 最高频率对应的最小周期。22050/800 ≈ 27 个点。
- `sr / minFreq` = 最低频率对应的最大周期。22050/30 = 735 个点。
- **`Math.floor(size / 2)` 是关键限制**：挪动距离不能超过窗口一半，否则参与比较的样本太少。

```ts
if (opts.hintHz && opts.hintHz > 0) {
  const tol = opts.toleranceCents ?? 300;
  const ratio = Math.pow(2, tol / 1200);
  const centerLag = sr / opts.hintHz;
  minLag = Math.max(minLag, Math.floor(centerLag / ratio));
  maxLag = Math.min(maxLag, Math.ceil(centerLag * ratio));
}
if (maxLag <= minLag) return { freq: null, clarity: 0 };
```

- `??` = 空值合并：如果左边是 null/undefined 就用右边。
- `tol / 1200`：1200 音分 = 一个八度（频率×2），所以 `2^(音分/1200)` 就是频率倍率。
- 有提示就收窄范围，没提示就全扫。

### 第 4 步：差分函数 d(τ)（216–231 行）

```ts
const diff = new Float32Array(maxLag + 1);
for (let tau = 1; tau <= maxLag; tau += 1) {
  let sum = 0;
  for (let i = 0; i + tau < size; i += 1) {
    const v = buf[i] - buf[i + tau];
    sum += v * v;
  }
  diff[tau] = sum;
}
```

- 两层循环：外层 τ（挪多少），内层 i（逐点比较）。
- `buf[i] - buf[i + tau]` = 相隔 τ 的两个点相减。
- 平方后累加 = 差距的平方和。**越小越像**。
- 计算量：τ 有 700 多个，每个内层算 2000 多次 → 约 150 万次运算/帧。

### 第 5 步：CMND 归一化（233–244 行）

```ts
const cmnd = new Float32Array(maxLag + 1);
cmnd[0] = 1;
let running = 0;
for (let tau = 1; tau <= maxLag; tau += 1) {
  running += diff[tau];
  cmnd[tau] = running > 1e-12 ? (diff[tau] * tau) / running : 1;
}
```

- `running` = 从 τ=1 累加到现在的总和。
- 公式：`d(τ) × τ / 累计和`。
- **作用**：抹掉"τ 越大，参与比较的点越少，值天然越小"的偏差。

### 第 6 步：找第一个深谷（246–267 行）

```ts
const YIN_THRESHOLD = 0.15;
let bestLag = -1;
let bestVal = 1;
for (let tau = Math.max(1, minLag); tau <= maxLag; tau += 1) {
  if (cmnd[tau] < YIN_THRESHOLD) {
    while (tau + 1 <= maxLag && cmnd[tau + 1] < cmnd[tau]) tau += 1;
    bestLag = tau;
    bestVal = cmnd[tau];
    break;
  }
}
```

- 从最小 lag 往右扫，**遇到第一个小于 0.15 的就开始下降**。
- `while` = 只要右边更低就继续往右走，直到谷底。
- `break` = 找到就停（**这就是抗八度的关键**：不等后面的谷）。
- 0.15 是 YIN 论文的经验值。

```ts
if (bestLag < 0) {
  for (let tau = Math.max(1, minLag); tau <= maxLag; tau += 1) {
    if (cmnd[tau] < bestVal) { bestVal = cmnd[tau]; bestLag = tau; }
  }
}
```

- 一个谷都没有（噪声/和弦）→ 退化成取最小值。

### 第 7 步：可信度门槛（269–279 行）

```ts
if (bestLag < 0 || bestVal > 0.4) {
  return { freq: null, clarity: Math.max(0, Math.min(1, 1 - bestVal)) };
}
const bestCorr = 1 - bestVal;
```

- 谷底 > 0.4（清晰度 < 0.6）→ 认为不可信，返回 null。
- `Math.max(0, Math.min(1, x))` = 把值夹在 0–1 之间，防止越界。

**这个门槛是产品决策**：宁可说"没听清"，也不要给错频率让人误判。

### 第 8 步：抛物线插值（281–321 行）

```ts
const corrAt = (l: number): number => { ... };   // 算某个 lag 的归一化相关度
if (lag > minLag && lag < maxLag) {
  const a = corrAt(lag - 1);
  const b = bestCorr;
  const c = corrAt(lag + 1);
  const denom = a - 2 * b + c;
  const shift = Math.abs(denom) > 1e-9 ? (0.5 * (a - c)) / denom : 0;
  const refinedLag = lag + Math.max(-0.5, Math.min(0.5, shift));
  return { freq: sr / refinedLag, clarity: bestCorr };
}
return { freq: sr / lag, clarity: bestCorr };
```

- `const corrAt = (l: number): number => {...}` = **箭头函数**，写法是 `const 名字 = (参数) => { 函数体 }`。
- 取谷底左右各一个点（a、c）和谷底（b），三点拟合抛物线。
- `shift` = 顶点相对整数点的偏移，公式 `0.5(a-c)/(a-2b+c)`。
- **夹在 ±0.5**：插值只该在相邻整数点之间微调，超出说明拟合不可信。
- 落在边界（没有左右邻居）时不能插值，直接用整数 lag。

**为什么必须插值**：41Hz 附近，lag 差 1 就是 1.7 音分。人耳在低音区能分辨 5 音分以内，判定容差常设 ±20 音分，整数精度不够。

---

## 段 10（第 324–338 行）：结尾注释

解释为什么这个文件放在 `utils/` 而不是 `services/`：

```
它不认识任何东西：不知道 React、不连数据库、不读文件。
输入是数字数组，输出是一个频率。
```

**这是"纯函数"的价值**：边界越窄，越容易验证。那 250 多项断言能跑起来，就是因为它不依赖任何环境。

---

# 两个找茬练习（真的改代码）

> 下面两处是**我实际读出来的问题**，不是编的。改完跑全量断言，应该仍然全绿。

## 找茬 1：文档和实现对不上

**第 151 行**的函数说明写着：

```
* 自相关求基频。
```

**但这个函数实现的是 YIN**（差分函数 + CMND），文件头第 10 行也明确写了"当前实现是 YIN，不是自相关"。

**你要做的**：把第 151 行改成 `* 用 YIN 求基频（差分函数 + 累积均值归一化）。`

**为什么值得做**：这就是软著/答辩里"你是不是真懂"的证据——**你能发现文档与代码不一致**。

## 找茬 2：去直流用错了数组

**第 180 行**：

```ts
for (let i = 0; i < size; i++) mean += frame[i];
```

这里用的是 `frame`（**降采样之前**的原始数组），但循环上界 `size` 是**降采样之后**的长度。

```
frame.length = 4096（原始）
size        = 2048（降采样后）
→ 平均值只用了原始数组的前一半
```

**正确写法**：

```ts
for (let i = 0; i < size; i++) mean += src[i];
```

**影响**：直流偏移通常是常数，取前一半也能算出近似值，所以现有测试发现不了。但信号有低频漂移时就会偏。

**你要做的**：
1. 改这一行
2. 跑 `pnpm test`（或 `node tests/run-all.mjs`）
3. 确认全绿
4. 用 `learn/yin-lab.mjs` 里的思路，构造一个"前半段有偏移、后半段没有"的信号，对比改前改后的均值

**这就是你的第一个真实代码贡献。**

---

## 一个进阶观察（不用改）

第 310–312 行插值时：

```ts
const a = corrAt(lag - 1);      // 归一化互相关，范围 -1..1
const b = bestCorr;             // = 1 - cmnd 谷底，范围 0..1
const c = corrAt(lag + 1);
```

**a、c 来自"归一化互相关"，b 来自"CMND 的补数"，两者刻度不同**。严格说三点应该在同一把尺子上。

它现在能工作，是因为谷底附近两者高度相关（cmnd 越小 ≈ 相关度越高）。但如果你想做得更严谨，可以让 a、b、c 都用 `1 - cmnd[...]`。

⚠️ **改这个会影响输出数值**，必须跑全量回归对比新旧差异，差异 <2% 才能合。

---

## 一句话总结

```
整个文件只做一件事：
拿一帧采样点，找出"波形重复一次要多少个点"，然后用 采样率 ÷ 点数 得到频率。
```

其余所有代码（降采样、去直流、归一化、插值）都是在**让这个除法更准**。
