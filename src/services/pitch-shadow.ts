/**
 * 音高算法影子 A/B（只记录，不参与判定）。
 *
 * 背景：现有 `utils/pitch.ts` 的归一化自相关在低音区会整八度错判——
 * `maxLag` 取到 `size/2`，E1(≈41Hz) 的周期被截断，中位数偶尔落到高八度。
 * 离线基准里，开源 `pitchy`（McLeod Pitch Method）在同一批信号上尾部稳定得多。
 *
 * 但换算法等于换判定口径：历史分数、音分阈值、手型推断都要重新校准。
 * 所以先做了「影子对照」——同一帧同时跑两套算法，判定沿用旧算法，只把差异累计下来。
 *
 * 【现状】对照确认差异之后，主线 `detectPitch` 已经换成 YIN（见 utils/pitch.ts）。
 * 这一层因此不再是"候选方案"的对照，而是保留成**回归基线**：
 * 如果哪天 YIN 的判定又被改动，这里的差值累计能立刻看出行为是否漂移。
 * 它仍然不参与判定，任何异常都不影响主流程。纯计算部分在 `pitch-shadow-core.ts`。
 *
 * 约束：
 *   - 这一层任何异常都不能影响主判定，整段 compare 用 try/catch 兜住；
 *   - 不写 SQLite、不上云，只落本机键值，且只留最近 200 个差值样本；
 *   - pitchy 要求输入长度为 2 的幂，这里取不超过帧长的最大幂次做对齐。
 */
import { useEffect, useState } from 'react';
import { PitchDetector } from 'pitchy';
import { storage, STORAGE_KEYS } from '../utils/storage';
import {
  EMPTY_PITCH_SHADOW_STATS,
  accumulateShadow,
  finalizeShadow,
  pitchShadowSummary,
  pow2AtMost,
  type PitchShadowStats,
} from './pitch-shadow-core';

export type { PitchShadowStats };
export { pitchShadowSummary };

export interface PitchShadowState {
  enabled: boolean;
  stats: PitchShadowStats;
}

/** 攒够这么多帧才落一次盘：面板刷新够快，又不至于每帧写存储 */
const FLUSH_EVERY = 8;
/** 48kHz 下 1024 点约 21ms，低于此长度不再对照 */
const MIN_LEN = 1024;

const detectors = new Map<number, PitchDetector<Float32Array>>();
let warned = false;
let sinceFlush = 0;

function num(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback;
}

function loadState(): PitchShadowState {
  const raw = storage.get<Partial<PitchShadowState>>(STORAGE_KEYS.pitchShadow, {
    enabled: true,
    stats: EMPTY_PITCH_SHADOW_STATS,
  });
  const s = (raw?.stats ?? {}) as Partial<PitchShadowStats>;
  return {
    enabled: raw?.enabled !== false,
    stats: {
      frames: num(s.frames),
      both: num(s.both),
      legacyOnly: num(s.legacyOnly),
      shadowOnly: num(s.shadowOnly),
      octaveGaps: num(s.octaveGaps),
      nearAgree: num(s.nearAgree),
      meanAbsCents: num(s.meanAbsCents),
      p95AbsCents: num(s.p95AbsCents),
      recent: Array.isArray(s.recent) ? s.recent.filter((v) => typeof v === 'number' && v >= 0) : [],
      updatedAt: num(s.updatedAt),
    },
  };
}

/** 内存里的当前账本：避免每帧都读一次 JSON */
let live: PitchShadowStats = loadState().stats;
let enabled = loadState().enabled;

storage.subscribe(STORAGE_KEYS.pitchShadow, () => {
  const next = loadState();
  enabled = next.enabled;
  live = next.stats;
});

export function loadPitchShadow(): PitchShadowState {
  return { enabled, stats: live };
}

export function setPitchShadowEnabled(next: boolean): void {
  enabled = next;
  storage.set(STORAGE_KEYS.pitchShadow, { enabled: next, stats: live } satisfies PitchShadowState);
}

export function clearPitchShadow(): void {
  live = { ...EMPTY_PITCH_SHADOW_STATS };
  storage.set(STORAGE_KEYS.pitchShadow, { enabled, stats: live } satisfies PitchShadowState);
}

function detectorFor(len: number): PitchDetector<Float32Array> {
  const cached = detectors.get(len);
  if (cached) return cached;
  const det = PitchDetector.forFloat32Array(len);
  det.clarityThreshold = 0.8;
  detectors.set(len, det);
  return det;
}

function flush(): void {
  live = finalizeShadow(live, Date.now());
  storage.set(STORAGE_KEYS.pitchShadow, { enabled, stats: live } satisfies PitchShadowState);
  const agree = live.both > 0 ? Math.round((live.nearAgree / live.both) * 100) : 0;
  console.info(
    `[pitch-shadow] 累计 ${live.frames} 帧 | 一致(±10¢) ${agree}% | 八度分歧 ${live.octaveGaps} 帧 | ` +
      `平均 ${live.meanAbsCents}¢ | p95 ${live.p95AbsCents}¢`,
  );
  sinceFlush = 0;
}

/**
 * 对照一帧。`legacyFreq` 是现有算法对同一帧的结果（null = 未检出）。
 * 只记账，不返回任何影响判定的值。
 */
export function compareFrame(frame: Float32Array, sampleRate: number, legacyFreq: number | null): void {
  if (!enabled || !(sampleRate > 0)) return;
  try {
    const len = pow2AtMost(frame.length);
    if (len < MIN_LEN) return;
    const [freq, clarity] = detectorFor(len).findPitch(frame.subarray(0, len), sampleRate);
    const shadowFreq = freq > 0 && clarity > 0 ? freq : null;
    live = accumulateShadow(live, legacyFreq && legacyFreq > 0 ? legacyFreq : null, shadowFreq);

    sinceFlush += 1;
    if (sinceFlush >= FLUSH_EVERY) flush();
  } catch (e) {
    // 影子层失败一律静默降级：主判定不能因为对照挂掉
    if (!warned) {
      warned = true;
      console.warn('[pitch-shadow] 对照不可用，已跳过（不影响判定）', e);
    }
  }
}

/** 面板订阅：影子统计发生变化时刷新 */
export function usePitchShadow(): PitchShadowState {
  const [state, setState] = useState<PitchShadowState>(() => loadPitchShadow());
  useEffect(
    () => storage.subscribe(STORAGE_KEYS.pitchShadow, () => setState(loadPitchShadow())),
    [],
  );
  return state;
}