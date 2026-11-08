/**
 * 端侧音高检测：自相关法（YIN 简化版）
 * 贝斯低频（E1 ≈ 41Hz）需要较长窗口才能稳定测周期。
 */

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function freqToMidi(freq: number): number {
  return 69 + 12 * Math.log2(freq / 440);
}

export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function midiToName(midi: number): string {
  const rounded = Math.round(midi);
  return `${NOTE_NAMES[((rounded % 12) + 12) % 12]}${Math.floor(rounded / 12) - 1}`;
}

export function centsDiff(midiA: number, midiB: number): number {
  return (midiA - midiB) * 100;
}

/** 计算 RMS 音量（0..1） */
export function rms(frame: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
  return Math.sqrt(sum / frame.length);
}

export interface PitchResult {
  /** 检测到的频率，null 表示无有效音高 */
  freq: number | null;
  clarity: number;
}

/**
 * 自相关求基频。
 * @param sampleRate 采样率
 * @param minFreq 最低可接受频率（贝斯 B0≈30.87Hz）
 * @param maxFreq 最高可接受频率（约 G5≈784Hz）
 */
export function detectPitch(
  frame: Float32Array,
  sampleRate: number,
  minFreq = 30,
  maxFreq = 800,
): PitchResult {
  const size = frame.length;
  if (size < 128) return { freq: null, clarity: 0 };

  // 去直流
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
  if (energy < 1e-7) return { freq: null, clarity: 0 };

  const minLag = Math.max(2, Math.floor(sampleRate / maxFreq));
  const maxLag = Math.min(Math.floor(size / 2), Math.floor(sampleRate / minFreq));
  if (maxLag <= minLag) return { freq: null, clarity: 0 };

  let bestLag = -1;
  let bestCorr = -Infinity;
  // 归一化自相关，避免长 lag 天然能量低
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

  if (bestLag < 0 || bestCorr < 0.6) return { freq: null, clarity: Math.max(0, bestCorr) };

  // 抛物线插值提升精度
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
    const refinedLag = lag + Math.max(-0.5, Math.min(0.5, shift));
    return { freq: sampleRate / refinedLag, clarity: bestCorr };
  }

  return { freq: sampleRate / lag, clarity: bestCorr };
}
