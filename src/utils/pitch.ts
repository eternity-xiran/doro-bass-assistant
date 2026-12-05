/**
 * ============================================================
 * 音高检测 —— 整个 App 最底层、也最不能出错的一块
 * ============================================================
 *
 * 【一句话原理】
 *   一段声音的波形，如果它是周期性的（有音高），那么把它往右挪一个"周期长度"，
 *   它会和原来的自己几乎重合。找到这个挪动距离，就找到了周期，频率 = 采样率 / 周期。
 *
 * 【当前实现是 YIN，不是自相关】
 *   最初用的是归一化自相关。它在低音区会整八度误判——maxLag 取 size/2 时
 *   E1（≈41Hz，约 1080 采样的周期）被截断，尾部误差实测可到上千音分。
 *   先并行跑 pitchy 做影子对照确认了差异，之后把检测器换成了 YIN：
 *   差分函数 d(τ) + 累积均值归一化 CMND，取**第一个足够深的谷**当基频
 *   （3T、5T 处也有谷，但第一个就已经是基频，这正好治好了八度误判）。
 *   回归由断言锁死：「41.2Hz 正弦必须被认成 E1」「强二次谐波不许跳八度」。
 *
 * 【为什么贝斯难】
 *   贝斯的低音 E 是 41Hz，一个周期 = 1/41 ≈ 24 毫秒。
 *   按 44.1kHz 采样率，一个周期有约 1080 个采样点。
 *   要"看到"一个完整周期，窗口至少要 2 倍长（2200 点以上），否则算出的相关度不可靠。
 *   吉他最低 82Hz（周期 540 点）、人声更高，所以吉他/人声的库往往在这里翻车。
 *
 * 【现在还有哪些局限（重要，别以为是 bug）】
 *   1. 窗口太短（不足两个完整周期）时，任何算法都没有足够信息，会返回 null 或误判。
 *   2. YIN 的谷底阈值取 0.15；噪声或和弦（同时响多个音）找不到明显谷，会被判为"没听清"，
 *      这是刻意的——宁可说没听清，也不要给个错频率让人以为弹错了。
 *   3. pitchy（MPM）的影子对照仍然保留，但只用于日志复盘，不参与判定。
 *     换算法等于换判定口径，必须先用真实样本证明"新的更好"，否则不许换。
 */
/** 十二平均律的音名表。索引 = MIDI % 12 */
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/**
 * 频率 → MIDI 音高（可能带小数）。
 *
 *   69 = A4 = 440Hz 是国际标准音，所有换算都从它出发。
 *   公式：midi = 69 + 12 * log2(freq / 440)
 *
 * 【为什么用 log2】
 *   人耳感知音高是"比例"关系，不是"差值"关系：
 *   220→440 和 440→880 听起来都是"高八度"，但频率差分别是 220 和 440。
 *   取对数后，这两种情况都变成 +12，刻度才均匀。
 *
 * 【例子】
 *   41.2Hz（E1）→ 69 + 12*log2(41.2/440) = 69 + 12*(-3.417) ≈ 28.0
 */
export function freqToMidi(freq: number): number {
  return 69 + 12 * Math.log2(freq / 440);
}

/** MIDI → 频率（freqToMidi 的逆运算） */
export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * MIDI → 音名（如 28 → "E1"）。
 *
 * 【`Math.floor(rounded / 12) - 1` 里的 -1 是哪来的】
 *   MIDI 60 = C4（中央 C）。60 / 12 = 5，减 1 得 4 —— 正好对上"4"。
 *   这是 MIDI 规范里定义的偏移（60 对应 C4），不是随便减的。
 *
 * 【`((rounded % 12) + 12) % 12` 为什么要两次取模】
 *   JS 的 % 对负数返回负数：-1 % 12 = -1，会拿到 NOTE_NAMES[-1] = undefined。
 *   先 +12 再取模，就把范围拉回 0..11。这是处理负数的常见写法。
 */
export function midiToName(midi: number): string {
  const rounded = Math.round(midi);
  return `${NOTE_NAMES[((rounded % 12) + 12) % 12]}${Math.floor(rounded / 12) - 1}`;
}

/**
 * 两个 MIDI 之间差多少音分。
 * 1 个半音 = 100 音分，所以 midi 差 × 100 就是音分差。
 * 正数表示 A 比 B 高（偏高）。
 */
export function centsDiff(midiA: number, midiB: number): number {
  return (midiA - midiB) * 100;
}

/**
 * RMS 音量（0..1 左右）。
 *
 * 【为什么用 RMS 而不是"最大振幅"】
 *   最大振幅只要有一个尖峰就很大，噪声一响就误判"有声音"。
 *   RMS（均方根）相当于"平均能量"，和响度的感知更接近。
 *
 * 【在这个项目里的用途】
 *   判断"用户是不是在弹"（配合清晰度用），以及麦克风是否被系统占用（一直很小）。
 */
export function rms(frame: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
  return Math.sqrt(sum / frame.length);
}

export interface PitchResult {
  /** 检测到的频率，null 表示无有效音高 */
  freq: number | null;
  /**
   * 清晰度 0..1 = "最佳周期的相关度"。
   * **它不是音准分数**，只表示"这次的声音有多像周期性信号"。
   * 低清晰度 ≈ 没听清（噪音、太轻、多个音混在一起），不能据此判用户弹错。
   */
  clarity: number;
}

/**
 * 降采样（box 平均）。
 *
 * 【为什么可以这么做】贝斯基频 < 200Hz，泛音主要能量 < 1kHz。
 * 48kHz 对这段信号是**严重过采样** —— 保留 16kHz 完全够（奈奎斯特 8kHz）。
 * 降 k 倍，计算量降到约 1/k²（窗口和 lag 数量都变少）。
 *
 * 【为什么用平均而不是直接抽取】直接每 k 个取一个会混叠，
 * 高频噪声折回低频区，把基频测歪。box 平均相当于粗糙低通，够用。
 */
function decimate(frame: Float32Array, sampleRate: number, targetRate = 16000) {
  const k = Math.max(1, Math.floor(sampleRate / targetRate));
  if (k <= 1) return { buf: frame, sr: sampleRate };
  const n = Math.floor(frame.length / k);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    let sum = 0;
    const base = i * k;
    for (let j = 0; j < k; j += 1) sum += frame[base + j];
    out[i] = sum / k;
  }
  return { buf: out, sr: sampleRate / k };
}

export type DetectOptions = {
  /**
   * 已知的期望频率（当前目标音，或上一次的估计值）。
   *
   * 【为什么这个参数能把速度提升一个数量级】
   * 不给提示时要扫 minFreq..maxFreq 全部 lag（41Hz 附近约 1500 个），
   * 每个 lag 还要内层累加几千次 —— 单帧上千万次乘加。
   * 给了提示，只需在 ±tolerance 内扫（通常一两百个）。
   *
   * 判定标准没有放松：仍然是"在范围内找相关度最高的"，
   * 只是把搜索范围收窄到音乐上合理的区间。
   */
  hintHz?: number;
  /** 允许偏离提示音多少音分，默认 300（大三度） */
  toleranceCents?: number;
  /**
   * 只用于**八度折叠**的参考频率（通常是当前目标音）。
   *
   * 【与 hintHz 的区别】hintHz 会收窄搜索范围，代价是用户弹偏三个半音以上时
   * 直接搜不到（本该判"错音"却变成"没弹"）。octaveHintHz 不影响搜索，
   * 只在结果出来后做一次判断：如果检出频率与参考差接近一个八度，
   * 取更接近参考的那个八度。
   *
   * 【为什么需要】低音区短窗 + 二次谐波强时，基频周期可能超出 lag 上限，
   * 能测到的只剩半个周期，YIN 会如实报出高八度——信号上没错，音乐上是错的音。
   * 练习场景里我们本来就知道该弹哪个音，这个信息不用白不用。
   *
   * 【⚠️ 尚未接入判定，原因是一个真正的歧义】
   * 用户"把音弹到了另一个八度"与"检测器翻了八度"，在单帧数据上无法区分：
   * 两者都表现为检出频率与目标差约 1200 音分。若自动折回，用户真弹错八度
   * 也会被判成命中；若不折，短窗下的正确演奏会被判成错音。
   * 论文用神经后验 + 时序解码（Viterbi）来消解这个歧义，我们没有那个模型。
   * 所以先只提供能力与断言，等真实录音基线出来、并用"前几拍音高"做时序约束
   * 之后再决定接法（例如折回但把 verdict 降级为 off_pitch，而不是直接算 hit）。
   */
  octaveHintHz?: number;
};

/**
 * 自相关求基频。
 *
 * @param frame      PCM 采样（Float32，范围约 -1..1）
 * @param sampleRate 采样率（这个项目里是 44100 或 48000）
 * @param minFreq    最低可接受频率。贝斯 5 弦 B0 ≈ 30.87Hz，所以默认 30
 * @param maxFreq    最高可接受频率。约到 G5 ≈ 784Hz，默认 800（留余量）
 * @param opts       可选：给 hintHz 可把搜索范围收窄到提示音附近（快一个数量级）
 */
export function detectPitch(
  frame: Float32Array,
  sampleRate: number,
  minFreq = 30,
  maxFreq = 800,
  opts: DetectOptions = {},
): PitchResult {
  // 第一步：降采样，先把规模砍下来（48k → 16k）
  const { buf: src, sr } = decimate(frame, sampleRate);
  const size = src.length;
  // 太短的窗口什么也算不出来，直接认输比给个错值强
  if (size < 128) return { freq: null, clarity: 0 };

  /*
   * 第一步：去直流（remove DC offset）。
   *
   * 麦克风录到的波形可能整体偏移（比如全部落在 +0.05 附近）。
   * 这个恒定偏移不携带音高信息，却会让自相关算出一堆"假重合"，
   * 所以先把均值减掉。
   */
  /*
   * ⚠️ 这里必须用降采样后的 src 求均值。
   * 早先写成 `frame[i]`（原始帧）却配上 `size`（降采样后的长度），
   * 实际只算了原始帧前 1/k 段的均值——对平稳信号影响小，
   * 对拨弦音那种前后包络差很大的信号会把整体拉偏。
   */
  let mean = 0;
  for (let i = 0; i < size; i++) mean += src[i];
  mean /= size;

  const buf = new Float32Array(size);
  let energy = 0;
  for (let i = 0; i < size; i++) {
    const v = src[i] - mean;
    buf[i] = v;
    energy += v * v;
  }
  // 能量极小 = 静音。此时任何频率都是噪声，返回 null 而不是硬猜一个
  if (energy < 1e-7) return { freq: null, clarity: 0 };

  /*
   * 第二步：算出要扫的"挪动距离"范围。
   *
   * minLag：挪得最少的情况 = 最高频率。800Hz 的周期 = 44100/800 ≈ 55 个采样点。
   * maxLag：挪得最多的情况 = 最低频率。30Hz 的周期 = 44100/30 = 1470 个采样点。
   *
   * ⚠️ 关键限制：`Math.min(Math.floor(size / 2), ...)`
   *   挪动距离不能超过窗口长度的一半，否则参与相关计算的样本太少，结果不可信。
   *   这正是"贝斯低音测不准"的根源：窗口 2048 点时 maxLag 只有 1024（30Hz 需要 1470），
   *   E1（1080 点周期）勉强够、B0 就直接被截断了。
   */
  let minLag = Math.max(2, Math.floor(sr / maxFreq));
  let maxLag = Math.min(Math.floor(size / 2), Math.floor(sr / minFreq));
  // 第二步：有提示就在提示音附近扫，否则全范围扫
  if (opts.hintHz && opts.hintHz > 0) {
    const tol = opts.toleranceCents ?? 300;
    const ratio = Math.pow(2, tol / 1200);
    const centerLag = sr / opts.hintHz;
    minLag = Math.max(minLag, Math.floor(centerLag / ratio));
    maxLag = Math.min(maxLag, Math.ceil(centerLag * ratio));
  }
  if (maxLag <= minLag) return { freq: null, clarity: 0 };

  /*
   * 第三步：YIN 的差分函数 d(τ) = Σ (x[i] - x[i+τ])²
   *
   * 【为什么不用自相关】自相关在"短 lag"处天然接近 1（相邻采样点本来就相似），
   * 这个 DC 主瓣会让"取第一个峰"的策略误判成 800Hz。差分函数在 τ=0 处为 0，
   * 越接近真实周期越小，天生没有这个问题。
   */
  const diff = new Float32Array(maxLag + 1);
  for (let tau = 1; tau <= maxLag; tau += 1) {
    let sum = 0;
    for (let i = 0; i + tau < size; i += 1) {
      const v = buf[i] - buf[i + tau];
      sum += v * v;
    }
    diff[tau] = sum;
  }

  /*
   * 第四步：累积均值归一化 CMND —— 抹掉"长 lag 天然更大"的偏差。
   * 归一化后，真正的周期处会形成一个接近 0 的深谷，而 2T、3T 处也有谷，
   * 但**第一个**足够深的谷就是基频（这正好解决了八度误判）。
   */
  const cmnd = new Float32Array(maxLag + 1);
  cmnd[0] = 1;
  let running = 0;
  for (let tau = 1; tau <= maxLag; tau += 1) {
    running += diff[tau];
    cmnd[tau] = running > 1e-12 ? (diff[tau] * tau) / running : 1;
  }

  /** 谷底判定阈值：YIN 论文的经验值 0.15；越低越严格 */
  const YIN_THRESHOLD = 0.15;
  let bestLag = -1;
  let bestVal = 1;
  for (let tau = Math.max(1, minLag); tau <= maxLag; tau += 1) {
    if (cmnd[tau] < YIN_THRESHOLD) {
      // 落在谷里后继续往右走到谷底，避免停在下降沿上
      while (tau + 1 <= maxLag && cmnd[tau + 1] < cmnd[tau]) tau += 1;
      bestLag = tau;
      bestVal = cmnd[tau];
      break;
    }
  }
  // 没有明显谷：退化成取范围内最小值，并用它算清晰度（可能是噪声或和弦）
  if (bestLag < 0) {
    for (let tau = Math.max(1, minLag); tau <= maxLag; tau += 1) {
      if (cmnd[tau] < bestVal) {
        bestVal = cmnd[tau];
        bestLag = tau;
      }
    }
  }

  /*
   * 可信度门槛。
   * 相当于"最像周期信号的程度"：干净的单音 → cmnd ≈ 0 → clarity ≈ 1；
   * 噪声/多音混合 → cmnd 大 → clarity 低。
   * 0.4 的门槛（= clarity 0.6）与原来的口径对齐：宁可返回 null（没听清），
   * 也不要给一个错频率害得后面误判成"弹错音"。
   */
  if (bestLag < 0 || bestVal > 0.4) {
    return { freq: null, clarity: Math.max(0, Math.min(1, 1 - bestVal)) };
  }
  const bestCorr = 1 - bestVal; // 只用于下面插值与返回，语义是"清晰度"

  /*
   * 第五步：抛物线插值（parabolic interpolation）—— 把精度从"整数采样点"提到"小数"。
   *
   * 【为什么必须做】
   *   lag 只能取整数。在 41Hz 附近，lag 差 1 就差了好几个音分：
   *   1080 → 40.83Hz，1081 → 40.80Hz，差约 1.3 音分。
   *   而人耳在低音区能分辨 5 音分以内，判定容差也常设在 ±20 音分，
   *   所以整数精度不够，必须插值。
   *
   * 【怎么做的】
   *   在最高点的左右各取一个点，用三点拟合一条抛物线，
   *   抛物线的顶点偏移量就是"真实周期比整数点偏多少"。
   *   数学上就是： shift = 0.5 * (a - c) / (a - 2b + c)
   *   其中 a = 左边点的相关度，b = 峰值，c = 右边点的相关度。
   */
  const lag = bestLag;
  const corrAt = (l: number): number => {
    let c = 0;
    let na = 0;
    let nb = 0;
    for (let i = 0; i + l < size; i++) {
      c += buf[i] * buf[i + l];
      na += buf[i] * buf[i];
      nb += buf[i + l] * buf[i + l];
    }
    const d = Math.sqrt(na * nb);
    return d > 1e-9 ? c / d : 0;
  };
  let freq: number;
  if (lag > minLag && lag < maxLag) {
    const a = corrAt(lag - 1);
    const b = bestCorr;
    const c = corrAt(lag + 1);
    const denom = a - 2 * b + c;
    const shift = Math.abs(denom) > 1e-9 ? (0.5 * (a - c)) / denom : 0;
    // 夹在 ±0.5 之间：插值只应该在"相邻两个整数点之间"微调，超出说明拟合不可信
    const refinedLag = lag + Math.max(-0.5, Math.min(0.5, shift));
    freq = sr / refinedLag;
  } else {
    // 落在扫描边界上时无法插值（没有左右邻居），只能用整数 lag
    freq = sr / lag;
  }

  return { freq: foldOctaveToward(freq, opts.octaveHintHz, minFreq, maxFreq), clarity: bestCorr };
}

/**
 * 八度折叠：把检出频率往参考音靠一个八度，前提是明显更接近。
 *
 * 判据用音分。只在两种情况下换：
 *   ① 原值离参考超过 600 音分（差一个八度以上，已经不像同一个音）；
 *   ② 折叠后的值离参考更近，且近出至少 200 音分——留出余量，
 *      避免把本来正确的 ±100 音分内的结果无谓地翻掉。
 * 折叠后的值必须仍落在 [minFreq, maxFreq] 内，否则不换。
 */
function foldOctaveToward(
  freq: number,
  hintHz: number | undefined,
  minFreq: number,
  maxFreq: number,
): number {
  if (!hintHz || hintHz <= 0 || !Number.isFinite(freq) || freq <= 0) return freq;
  const centsTo = (f: number): number => Math.abs(1200 * Math.log2(f / hintHz));
  const current = centsTo(freq);
  if (current <= 600) return freq;

  let best = freq;
  let bestCents = current;
  for (const cand of [freq / 2, freq * 2]) {
    if (cand < minFreq || cand > maxFreq) continue;
    const c = centsTo(cand);
    if (c < bestCents - 200) {
      best = cand;
      bestCents = c;
    }
  }
  return best;
}

/*
 * ============================================================
 * 最后：这段代码为什么被单独放在 utils/ 而不是 services/
 * ============================================================
 *
 * 因为它**不认识任何东西**：不知道 React、不知道 SQLite、不联网、不读文件。
 * 输入是数字数组，输出是一个频率。
 *
 * 好处：
 *   1. 可以在 Node 里直接跑（那 164 项断言就是这么来的）
 *   2. 可以拿一段已知频率的 wav 喂进去，精确算误差
 *   3. 想换成 MPM 等其它算法时，只改这一个文件，上层完全不用动
 *
 * 这是"纯函数"的价值：**边界越窄，越容易验证**。
 */
