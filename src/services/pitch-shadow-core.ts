/**
 * 影子对照的纯计算层：不依赖 React / 存储 / 原生模块，便于在 Node 里直接测。
 * 上层 `pitch-shadow.ts` 只负责取帧、调 pitchy、落存储与日志。
 */

export interface PitchShadowStats {
  /** 参与对照的帧数 */
  frames: number;
  /** 两套算法都检出音高的帧数（差值统计的分母） */
  both: number;
  /** 只有旧算法检出 */
  legacyOnly: number;
  /** 只有 pitchy 检出 */
  shadowOnly: number;
  /** 差值超过 600 音分，视为整八度/倍周期分歧 */
  octaveGaps: number;
  /** 差值在 ±10 音分内，视为一致 */
  nearAgree: number;
  /** 平均绝对差值（音分） */
  meanAbsCents: number;
  /** 绝对差值 p95（音分） */
  p95AbsCents: number;
  /** 最近若干条绝对差值，用于重算分位数 */
  recent: number[];
  updatedAt: number;
}

export const MAX_SHADOW_RECENT = 200;

export const EMPTY_PITCH_SHADOW_STATS: PitchShadowStats = {
  frames: 0,
  both: 0,
  legacyOnly: 0,
  shadowOnly: 0,
  octaveGaps: 0,
  nearAgree: 0,
  meanAbsCents: 0,
  p95AbsCents: 0,
  recent: [],
  updatedAt: 0,
};

/** 取不超过 n 的最大 2 的幂：pitchy 的 FFT 只接受 2 的幂长度 */
export function pow2AtMost(n: number): number {
  if (!(n >= 2)) return 0;
  let len = 1;
  while (len * 2 <= n) len *= 2;
  return len;
}

/** 线性插值分位数（p ∈ 0..1），空数组返回 0 */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx];
}

const round1 = (v: number): number => Math.round(v * 10) / 10;

/**
 * 记一帧对照结果。纯函数：返回新账本，不改入参。
 * legacyFreq / shadowFreq 为 null 表示该算法这一帧没检出。
 */
export function accumulateShadow(
  stats: PitchShadowStats,
  legacyFreq: number | null,
  shadowFreq: number | null,
): PitchShadowStats {
  const next: PitchShadowStats = { ...stats, recent: stats.recent.slice() };
  next.frames = stats.frames + 1;

  if (legacyFreq && shadowFreq) {
    const cents = Math.abs(1200 * Math.log2(shadowFreq / legacyFreq));
    next.both = stats.both + 1;
    if (cents > 600) next.octaveGaps = stats.octaveGaps + 1;
    if (cents <= 10) next.nearAgree = stats.nearAgree + 1;
    next.recent.push(round1(cents));
    if (next.recent.length > MAX_SHADOW_RECENT) next.recent = next.recent.slice(-MAX_SHADOW_RECENT);
  } else if (legacyFreq) {
    next.legacyOnly = stats.legacyOnly + 1;
  } else if (shadowFreq) {
    next.shadowOnly = stats.shadowOnly + 1;
  }

  return next;
}

/** 结算均值与 p95（落盘前调用，避免每帧重算） */
export function finalizeShadow(stats: PitchShadowStats, now: number): PitchShadowStats {
  const recent = stats.recent;
  const mean = recent.length > 0 ? recent.reduce((a, b) => a + b, 0) / recent.length : 0;
  return {
    ...stats,
    meanAbsCents: round1(mean),
    p95AbsCents: round1(percentile(recent, 0.95)),
    updatedAt: now,
  };
}

/** 面板/日志用的一句话结论 */
export function pitchShadowSummary(stats: PitchShadowStats): string {
  if (stats.both === 0 && stats.frames === 0) return '还没有样本：开一次练习、拨几个音就有数据了。';
  const agree = stats.both > 0 ? Math.round((stats.nearAgree / stats.both) * 100) : 0;
  const gapRate = stats.both > 0 ? Math.round((stats.octaveGaps / stats.both) * 100) : 0;
  return `已对照 ${stats.frames} 帧：一致率 ${agree}%，整八度分歧 ${gapRate}%（${stats.octaveGaps} 帧），平均差 ${stats.meanAbsCents}¢，p95 ${stats.p95AbsCents}¢。`;
}