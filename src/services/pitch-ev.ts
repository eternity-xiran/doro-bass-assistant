/**
 * YIN 的两种解码改进（影子实现，不影响现有判定）。
 *
 * ============================================================
 * 来自哪篇论文
 * ============================================================
 * Morrison, Hsieh, Pruyne, Pardo.
 * "Cross-domain Neural Pitch and Periodicity Estimation" (arXiv:2301.12258v3)
 *
 * 它提出的是神经音高估计器，**我们没法端侧跑 PyTorch**。但论文里有两条
 * 与"用哪种模型"无关的解码技巧，可以原样搬到 YIN 上：
 *
 * ① **局部期望值解码**（§III-B "Use local expected value decoding"）
 *    原文：argmax 之后再对邻近若干 bin 做归一化分布的期望值，比直接取
 *    峰值点更准，且能避开量化带来的"banding"（阶梯状误差）。
 *    在我们这里：CMND 的谷底只有一个采样点，抛物线插值只用了三个点；
 *    改成对谷底邻域按 (1 − CMND) 加权求期望 τ，用的是整段谷的形状。
 *
 * ② **熵作为周期性度量**（§IV Method two, entropy）
 *    原文：periodicity = 1 − H / ln P，其中 H 是各音高 bin 后验的熵。
 *    直观含义：能量越集中在一个周期上，熵越低，越像有音高。
 *    在我们这里：把 (1 − CMND) 归一化成 τ 上的分布 p(τ)，
 *    H 越大说明"哪个 lag 都差不多像"，也就是噪声/多音。
 *    这比现在的 clarity = 1 − cmnd[bestLag] 更有依据——它看的是整条曲线，
 *    不是单点深度。
 *
 * ============================================================
 * 为什么是影子实现
 * ============================================================
 * 项目已有先例：`pitch-shadow.ts` 拿 pitchy 做对照，只记账不改判定。
 * 换解码方式等于换判定口径，382 项断言全押在现有实现上，
 * 所以先把两种结果并排测出来，**用数据决定是否切换**，而不是直接替换。
 */
import { midiToName } from '../utils/pitch';

/** 与主实现一致的降采样目标 */
const TARGET_RATE = 16_000;
/** YIN 的谷底阈值，与主实现保持一致才好对比 */
const YIN_THRESHOLD = 0.15;
/** 期望值解码的邻域半径（采样点） */
const EV_RADIUS = 2;
/** 周期性下限：低于它就算「没听清」。先设 0 便于观测分布，测完再定 */
const MIN_PERIODICITY = 0;
/** softmax 温度：越小越苛求谷底尖锐 */
const ENTROPY_TEMP = 0.05;

export type PitchEvResult = {
  freq: number | null;
  /** 熵推导出的周期性 0..1，越高越像单音 */
  periodicity: number;
  /** 谷底 CMND 值，便于与主实现对照 */
  cmndAtBest: number;
  /** 期望值解码得到的（小数）lag，排查用 */
  lag: number | null;
};

function decimate(frame: Float32Array, sampleRate: number, targetRate = TARGET_RATE) {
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

/**
 * 检测一帧。
 *
 * 与 `detectPitch` 的差异只在两处：去直流用降采样后的缓冲算均值（主实现那里
 * 取的是原始帧前 1/k 段，是个 bug）；解码用期望值、周期性用熵。
 */
export function detectPitchEv(
  frame: Float32Array,
  sampleRate: number,
  minFreq = 30,
  maxFreq = 800,
): PitchEvResult {
  const empty: PitchEvResult = { freq: null, periodicity: 0, cmndAtBest: 1, lag: null };

  const { buf: src, sr } = decimate(frame, sampleRate);
  const size = src.length;
  if (size < 128) return empty;

  // 去直流：均值必须在**降采样后的缓冲**上算
  let mean = 0;
  for (let i = 0; i < size; i += 1) mean += src[i];
  mean /= size;

  const buf = new Float32Array(size);
  let energy = 0;
  for (let i = 0; i < size; i += 1) {
    const v = src[i] - mean;
    buf[i] = v;
    energy += v * v;
  }
  if (energy < 1e-7) return empty;

  const minLag = Math.max(2, Math.floor(sr / maxFreq));
  const maxLag = Math.min(Math.floor(size / 2), Math.floor(sr / minFreq));
  if (maxLag <= minLag) return empty;

  // 差分函数
  const diff = new Float32Array(maxLag + 1);
  for (let tau = 1; tau <= maxLag; tau += 1) {
    let sum = 0;
    for (let i = 0; i + tau < size; i += 1) {
      const v = buf[i] - buf[i + tau];
      sum += v * v;
    }
    diff[tau] = sum;
  }

  // CMND
  const cmnd = new Float32Array(maxLag + 1);
  cmnd[0] = 1;
  let running = 0;
  for (let tau = 1; tau <= maxLag; tau += 1) {
    running += diff[tau];
    cmnd[tau] = running > 1e-12 ? (diff[tau] * tau) / running : 1;
  }

  // 第一个足够深的谷（与主实现同口径，八度误判就是靠这条解决的）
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
  if (bestLag < 0) return { freq: null, periodicity: 0, cmndAtBest: bestVal, lag: null };

  /*
   * ① 局部期望值解码。
   * 权重取 (1 − CMND)：谷底附近越像周期，权重越大。
   * 注意只取谷底邻域，不取整段——整段会被远处的次谷（2T、3T）拉走。
   */
  let wsum = 0;
  let tsum = 0;
  for (let tau = Math.max(minLag, bestLag - EV_RADIUS); tau <= Math.min(maxLag, bestLag + EV_RADIUS); tau += 1) {
    const w = Math.max(0, 1 - cmnd[tau]);
    wsum += w;
    tsum += w * tau;
  }
  const refinedLag = wsum > 1e-9 ? tsum / wsum : bestLag;

  /*
   * ② 熵推导的周期性（softmax over −CMND）。
   *
   * 【第一版错在哪】原以为可以用 p(τ) ∝ (1 − CMND) 直接当后验。
   * 实测发现它对纯净单音也只有 0.13–0.18，会把所有结果都否掉：
   * CMND 在真实周期附近是一条**缓降缓升的曲线**，不是一个尖峰分布，
   * (1 − CMND) 在整个 τ 轴上都有可观的权重，熵自然高。
   *
   * 【改法】按温度 T 做 softmax：p(τ) ∝ exp(−CMND[τ] / T)。
   * 干净单音在谷底 CMND≈0、别处≈1，取小温度后质量几乎全压在谷里，熵低；
   * 噪声则处处接近 1，质量摊平，熵高。这才是论文那个"后验分布"的类比。
   */
  const n = maxLag - minLag + 1;
  let z = 0;
  const weights = new Float32Array(maxLag + 1);
  for (let tau = minLag; tau <= maxLag; tau += 1) {
    const w = Math.exp(-cmnd[tau] / ENTROPY_TEMP);
    weights[tau] = w;
    z += w;
  }
  let periodicity = 0;
  if (z > 1e-12 && n > 1) {
    let h = 0;
    for (let tau = minLag; tau <= maxLag; tau += 1) {
      const p = weights[tau] / z;
      if (p > 1e-12) h -= p * Math.log(p);
    }
    periodicity = Math.max(0, Math.min(1, 1 - h / Math.log(n)));
  }

  if (periodicity < MIN_PERIODICITY || bestVal > 0.4) {
    return { freq: null, periodicity, cmndAtBest: bestVal, lag: refinedLag };
  }

  const freq = sr / refinedLag;
  if (!Number.isFinite(freq) || freq < minFreq || freq > maxFreq) {
    return { freq: null, periodicity, cmndAtBest: bestVal, lag: refinedLag };
  }
  return { freq, periodicity, cmndAtBest: bestVal, lag: refinedLag };
}

/** 频率 → 最近的音名与偏差音分，便于看结果 */
export function describeFreq(freq: number | null): string {
  if (freq == null) return '未检出';
  const midi = 69 + 12 * Math.log2(freq / 440);
  const rounded = Math.round(midi);
  const cents = Math.round((midi - rounded) * 100);
  return `${midiToName(rounded)} ${cents >= 0 ? '+' : ''}${cents}音分`;
}
