/**
 * ============================================================
 * 音高检测 —— 整个 App 最底层、也最不能出错的一块
 * ============================================================
 *
 * 【一句话原理】
 *   一段声音的波形，如果它是周期性的（有音高），那么把它往右挪一个"周期长度"，
 *   波形会和原来的自己高度重合。找到"重合度最高的挪动距离"，就找到了周期，
 *   频率 = 采样率 / 周期。这就是**自相关**（autocorrelation）。
 *
 * 【为什么贝斯难】
 *   贝斯的低音 E 是 41Hz，一个周期 = 1/41 ≈ 24 毫秒。
 *   按 44.1kHz 采样率，一个周期有约 1080 个采样点。
 *   要"看到"一个完整周期，窗口至少要 2 倍长（2200 点以上），否则算出的相关度不可靠。
 *   吉他最低 82Hz（周期 540 点）、人声更高，所以吉他/人声的库往往在这里翻车。
 *
 * 【这个实现的已知局限（重要，别以为是 bug）】
 *   1. 窗口不够长时，E1 附近容易测成"高八度"（因为周期减半时相关度也很高）。
 *   2. 泛音特别强的音（比如用力拨弦、有强烈二次谐波），可能测成高八度。
 *   → 所以项目里还有一个 pitchy（MPM 算法）在做"影子对照"，只记录差异不改判定。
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
 * 自相关求基频。
 *
 * @param frame      PCM 采样（Float32，范围约 -1..1）
 * @param sampleRate 采样率（这个项目里是 44100 或 48000）
 * @param minFreq    最低可接受频率。贝斯 5 弦 B0 ≈ 30.87Hz，所以默认 30
 * @param maxFreq    最高可接受频率。约到 G5 ≈ 784Hz，默认 800（留余量）
 */
export function detectPitch(
  frame: Float32Array,
  sampleRate: number,
  minFreq = 30,
  maxFreq = 800,
): PitchResult {
  const size = frame.length;
  // 太短的窗口什么也算不出来，直接认输比给个错值强
  if (size < 128) return { freq: null, clarity: 0 };

  /*
   * 第一步：去直流（remove DC offset）。
   *
   * 麦克风录到的波形可能整体偏移（比如全部落在 +0.05 附近）。
   * 这个恒定偏移不携带音高信息，却会让自相关算出一堆"假重合"，
   * 所以先把均值减掉。
   */
  let mean = 0;
  for (let i = 0; i < size; i++) mean += frame[i];
  mean /= size;

  const buf = new Float32Array(size);
  let energy = 0;
  for (let i = 0; i < size; i++) {
    const v = frame[i] - mean;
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
  const minLag = Math.max(2, Math.floor(sampleRate / maxFreq));
  const maxLag = Math.min(Math.floor(size / 2), Math.floor(sampleRate / minFreq));
  if (maxLag <= minLag) return { freq: null, clarity: 0 };

  /*
   * 第三步：逐个试每个 lag，找相关度最高的。
   *
   * 【为什么用「归一化」自相关】
   *   朴素的 `sum(a[i] * a[i+lag])` 在 lag 变大时会天然变小（重合的部分变少），
   *   结果永远偏向"最短周期"，也就是高八度。
   *   除以两段的能量 sqrt(normA * normB)，就把"相似度"和"能量大小"分开了，
   *   得到的值落在 -1..1，可以直接比较。
   */
  let bestLag = -1;
  let bestCorr = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let corr = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i + lag < size; i++) {
      corr += buf[i] * buf[i + lag];
      normA += buf[i] * buf[i];
      normB += buf[i + lag] * buf[i + lag];
    }
    const denom = Math.sqrt(normA * normB);
    const normalized = denom > 1e-9 ? corr / denom : 0;
    if (normalized > bestCorr) {
      bestCorr = normalized;
      bestLag = lag;
    }
  }

  /*
   * 第四步：可信度门槛。
   * 0.6 这个值不是随便定的 —— 低于它意味着"这段声音不太像单一音高"，
   * 此时宁可返回 null（= 没听清），也不要给一个错频率害得后面误判成"弹错音"。
   */
  if (bestLag < 0 || bestCorr < 0.6) return { freq: null, clarity: Math.max(0, bestCorr) };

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
  if (lag > minLag && lag < maxLag) {
    const a = corrAt(lag - 1);
    const b = bestCorr;
    const c = corrAt(lag + 1);
    const denom = a - 2 * b + c;
    const shift = Math.abs(denom) > 1e-9 ? (0.5 * (a - c)) / denom : 0;
    // 夹在 ±0.5 之间：插值只应该在"相邻两个整数点之间"微调，超出说明拟合不可信
    const refinedLag = lag + Math.max(-0.5, Math.min(0.5, shift));
    return { freq: sampleRate / refinedLag, clarity: bestCorr };
  }

  // 落在扫描边界上时无法插值（没有左右邻居），只能用整数 lag
  return { freq: sampleRate / lag, clarity: bestCorr };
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
 *   3. 想换成 MPM/YIN 等算法时，只改这一个文件，上层完全不用动
 *
 * 这是"纯函数"的价值：**边界越窄，越容易验证**。
 */
