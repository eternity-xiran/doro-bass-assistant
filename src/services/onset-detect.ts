/**
 * 起音检测（onset detection）：从一小段 PCM 里找出"手是什么时候拨下去的"。
 *
 * ============================================================
 * 它解决什么
 * ============================================================
 * 判音高要知道"这个音是什么"；判节奏只需要知道"这个音什么时候开始"。
 * 后者不需要音高，所以八分、十六分、三连音、切分、休止**全部可用**——
 * 即使低音区短音符的音高测不准，节奏仍然能判。
 *
 * ============================================================
 * 算法：自适应阈值 + 迟滞（hysteresis）
 * ============================================================
 * 第一版用「全局底噪 × 倍数」当阈值，一测就崩了两处：
 *   ① 连续演奏（十六分连拨）时几乎不存在"安静段"，10ms 段里算出的底噪
 *      被抬到 0.3，阈值变成 0.75，结果一个起音都检不出；
 *   ② 单次拨弦时 10ms 窗里不足一个周期，RMS 本身在抖，
 *      一次拨弦被报成 4 次。
 *
 * 改法是两条工程上常用的招：
 *   · **阈值跟着"最近 200ms 的平均能量"走**，而不是全局底噪——
 *     连拨时平均值就是当前音量，起音只要比它高 25% 就算；
 *   · **迟滞**：报出一次起音后进入"已触发"状态，必须等能量跌到峰值的 60%
 *     以下才重新布防。这样衰减过程中的抖动不会重复报，
 *     而真正的新拨弦（能量重新冲高）会在跌落后被接住。
 *
 * 窗长取 20ms：低音 E1 一个周期 24ms，20ms 窗至少覆盖大半周期，
 * 比 10ms 稳定得多（10ms 里不足半周期，RMS 抖得厉害）。
 *
 * ============================================================
 * 已知局限（不要在别处假装没有）
 * ============================================================
 * · 连音（legato，没有能量上升）会被漏掉；
 * · 同一根弦上快速重复同一个音，若前一个音还没衰减到 60% 以下，
 *   后一个可能被并进同一个起音；
 * · 闷音（ghost note）是打击声，能量上升明显，反而更容易检出——
 *   但它没有稳定音高，音高层必须标「未测量」。
 */
export type OnsetOptions = {
  /** 分析窗长（毫秒），默认 20 */
  frameMs?: number;
  /** 步长（毫秒），默认 5 */
  hopMs?: number;
  /** 阈值 = 最近一段的平均能量 × 这个倍数，默认 1.25 */
  thresholdMultiplier?: number;
  /** 平均能量的窗口（毫秒），默认 200 */
  envelopeMs?: number;
  /** 迟滞：跌到峰值的这个比例以下才重新布防，默认 0.6 */
  rearmRatio?: number;
  /** 两个起音之间的最小间隔（毫秒），默认 60 */
  minGapMs?: number;
  /** 绝对下限：比这更安静的能量一律不当起音，默认 0.004 */
  floorRms?: number;
};

export type Onset = {
  /** 起音时间（毫秒，相对这段音频的开头） */
  atMs: number;
  /** 起音处的 RMS，用于排查"为什么它被判成起音" */
  rms: number;
};

/** 算一条 RMS 曲线 */
function rmsCurve(samples: Float32Array, frameSize: number, hop: number): Float32Array {
  const count = Math.max(0, Math.floor((samples.length - frameSize) / hop) + 1);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    let sum = 0;
    const base = i * hop;
    for (let j = 0; j < frameSize; j += 1) {
      const v = samples[base + j];
      sum += v * v;
    }
    out[i] = Math.sqrt(sum / frameSize);
  }
  return out;
}

/** 以 index 为中心、半宽 radius 的滑动平均（端点截断） */
function movingAverage(values: Float32Array, radius: number): Float32Array {
  const out = new Float32Array(values.length);
  for (let i = 0; i < values.length; i += 1) {
    let sum = 0;
    let n = 0;
    for (let k = Math.max(0, i - radius); k <= Math.min(values.length - 1, i + radius); k += 1) {
      sum += values[k];
      n += 1;
    }
    out[i] = n > 0 ? sum / n : 0;
  }
  return out;
}

/**
 * 从一段 PCM 里检出起音。
 *
 * @returns 按时间升序的起音列表；没有就返回空数组（不返回 null——
 *          "没听见"是正常结果，不是错误）
 */
export function detectOnsets(
  samples: Float32Array,
  sampleRate: number,
  options: OnsetOptions = {},
): Onset[] {
  const frameMs = options.frameMs ?? 20;
  const hopMs = options.hopMs ?? 5;
  const mult = options.thresholdMultiplier ?? 1.25;
  const envelopeMs = options.envelopeMs ?? 200;
  const rearmRatio = options.rearmRatio ?? 0.6;
  const minGapMs = options.minGapMs ?? 60;
  const floorRms = options.floorRms ?? 0.004;

  const frameSize = Math.max(16, Math.round((sampleRate * frameMs) / 1000));
  const hop = Math.max(1, Math.round((sampleRate * hopMs) / 1000));
  if (samples.length < frameSize * 2) return [];

  const rms = rmsCurve(samples, frameSize, hop);
  // 先轻度平滑：去掉 RMS 自身的高频抖动，避免同一个音被拆成多段
  const smoothed = movingAverage(rms, 1);
  const envelope = movingAverage(smoothed, Math.max(1, Math.round(envelopeMs / hopMs)));

  const onsets: Onset[] = [];
  let armed = true;
  let peak = 0;
  let lastMs = -Infinity;

  for (let i = 0; i < smoothed.length; i += 1) {
    const cur = smoothed[i];
    const thr = Math.max(floorRms, envelope[i] * mult);
    const tMs = (i * hop * 1000) / sampleRate;

    if (armed) {
      const prev = smoothed[i - 1] ?? 0;
      // 既要比"近期平均"高，也要比上一帧有上升——两个条件缺一个就会误报
      if (cur >= thr && cur > prev) {
        /*
         * 触发点比真实起音晚：阈值是在能量升起来之后才被越过的。
         * 自检时测到这段滞后约 20ms，若直接用 tMs，整条练习会被判成"偏晚"，
         * 延迟估计也会多估 20ms。
         * 做法：在最近 10 帧里找「上升最陡」的那一帧——那才是拨弦的物理起点。
         */
        let best = i;
        let bestRise = -Infinity;
        for (let k = Math.max(1, i - 10); k <= i; k += 1) {
          const rise = smoothed[k] - smoothed[k - 1];
          if (rise > bestRise) {
            bestRise = rise;
            best = k;
          }
        }
        const onsetMs = Math.max(0, Math.round((best * hop * 1000) / sampleRate));
        if (onsetMs - lastMs >= minGapMs) {
          onsets.push({ atMs: onsetMs, rms: Number(cur.toFixed(4)) });
          lastMs = onsetMs;
        }
        peak = cur;
        armed = false;
      }
    } else {
      peak = Math.max(peak, cur);
      // 跌到峰值 60% 以下才重新布防：衰减过程中的抖动不会重复触发
      if (cur < peak * rearmRatio) armed = true;
    }
  }
  return onsets;
}

/**
 * 把起音时间换算成"相对练习开始"的毫秒并按时间排序。
 *
 * 这是节奏层与音高层的接缝：真正的判定在 rhythm-grid.ts，
 * 这里只做一件容易做错的事——减去起始偏移。
 */
export function onsetsToMs(onsets: Onset[], startOffsetMs = 0): number[] {
  return onsets.map((o) => o.atMs - startOffsetMs).sort((a, b) => a - b);
}
