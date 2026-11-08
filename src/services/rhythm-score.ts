/**
 * 节奏分：**只由真实测得的 `offsetMs` 计算**。
 *
 * 之前的实现用 `clarity`（自相关清晰度）折算成毫秒——清晰度是"听没听清"，
 * 与"弹得准不准时"无关，等于编了一个毫秒数。这里改掉，并立一条规矩：
 *
 *   没有样本就返回 null，界面显示"未测量"，绝不显示 0。
 *
 * 口径说明：
 *   - 只统计 `verdict !== 'missed'` 且 `offsetMs` 是有限数的音符；
 *   - 连续监听模式下每命中一个音就有一条 offsetMs；按拍窗口模式不产出该字段，
 *     所以那种模式下节奏分必然是 null —— 这是如实反映，不是回归。
 *   - 用指数衰减把平均绝对偏移映射到 0–100：120ms 约 37 分，
 *     宽松但不至于"偏半拍还及格"。
 */
import type { NoteResult } from '../types/bass';

/** 少于这么多个样本就不给分（一两个音的偏移说明不了稳定度） */
export const MIN_RHYTHM_SAMPLES = 8;
/** 平均绝对偏移的衰减尺度（毫秒） */
export const OFFSET_DECAY_MS = 120;

export type RhythmResult = {
  /** 0–100；样本不足为 null */
  score: number | null;
  /** 平均绝对偏移（毫秒）；样本不足为 null */
  avgOffsetMs: number | null;
  /** 参与计算的样本数 */
  sampleCount: number;
};

export function computeRhythm(results: NoteResult[]): RhythmResult {
  const offsets: number[] = [];
  for (const r of results) {
    if (r.verdict === 'missed') continue;
    const raw = r.offsetMs;
    if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
    offsets.push(Math.abs(raw));
  }

  if (offsets.length < MIN_RHYTHM_SAMPLES) {
    return { score: null, avgOffsetMs: null, sampleCount: offsets.length };
  }

  const avg = offsets.reduce((a, b) => a + b, 0) / offsets.length;
  const score = Math.round(100 * Math.exp(-avg / OFFSET_DECAY_MS));
  return {
    score: Math.max(0, Math.min(100, score)),
    avgOffsetMs: Math.round(avg),
    sampleCount: offsets.length,
  };
}

/**
 * 平均音高偏差（音分，绝对值）。没有样本返回 null —— 和节奏分同一条规矩，
 * 避免报告上出现一个"±0 音分"的假精度。
 */
export function computeAvgCents(results: NoteResult[]): number | null {
  const values: number[] = [];
  for (const r of results) {
    if (typeof r.cents !== 'number' || !Number.isFinite(r.cents)) continue;
    values.push(Math.abs(r.cents));
  }
  if (values.length === 0) return null;
  return Math.round(values.reduce((a, b) => a + b, 0) / values.length);
}

/**
 * 综合分：节奏缺失时只用音准，不拿 0 顶替。
 * 返回 null 表示连音准都没有样本。
 */
export function computeOverall(accuracy: number | null, rhythm: number | null): number | null {
  if (accuracy == null) return null;
  if (rhythm == null) return Math.round(accuracy);
  return Math.round(accuracy * 0.6 + rhythm * 0.4);
}
