/**
 * ⚠️ 实验代码（EXPERIMENTAL）：产品里没有消费者，只被 tools/pitch-ab.ts 引用。
 *
 * 【保留期限】2027-01-05。到期若仍未接入判定，删除本文件与其探针。
 *
 * 【为什么留着而不是删】
 *   它测出的事实还有用：期望值解码把八度错从 9 清到 0，但漏检从 14 涨到 64
 *   （41.2Hz 在 43ms 窗下基频超出 lag 上限，物理测不到时会如实返回 null）。
 *   这份对比数据是"为什么不换解码方式"的唯一证据，删了以后要重新做一遍。
 *
 * 【为什么不能直接接进判定】
 *   它在低音区短窗下的漏检率是现有实现的四倍。接进去等于把"能给个错答案"
 *   变成"啥也不给"，在练习场景里会让用户觉得"弹了没反应"，比判错更难解释。
 *
 * 【清理判断标准】
 *   ① 真实录音基线出来后，如果现有实现在低音区 p95 误差 > 30 音分，
 *      重新评估本模块作为替代方案；
 *   ② 若基线表明现有实现够用，直接删除，不留"以后可能用得上"的代码。
 *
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
