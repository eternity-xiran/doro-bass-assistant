/**
 * 音准检测可调参数：真机练习后按实际拾音效果微调，持久化到本地。
 * 面板入口在「我的」页底部（仅本机生效，不影响云端数据）。
 */
import { useEffect, useState } from 'react';
import { storage, STORAGE_KEYS } from '../utils/storage';
import type { JudgmentMode } from '../types/bass';

export interface PitchTuning {
  /** 基频自相关清晰度阈值：低于此值的帧视为不可信 */
  minClarity: number;
  /** 窗口内有效帧占比低于此值判为 missed */
  missRatio: number;
  /** 同半音且 |cents| ≤ 此值记 hit，超出记 off_pitch（仅按拍窗口模式使用） */
  hitCents: number;
  /** 分析窗起点在窗口内的偏移比例（跳过拨弦攻击瞬态，仅按拍窗口模式使用） */
  windowSkipRatio: number;
  /** 单帧长度（毫秒），贝斯低频建议 ≥120ms */
  frameMs: number;
  /** 相邻帧重叠率 */
  hopRatio: number;
  /** 静音门限 RMS */
  minRms: number;
  /** 持续监听模式：|cents| ≤ 此值记「完美」 */
  perfectCents: number;
  /** 持续监听模式：|cents| ≤ 此值记「不错」，再大只算「偏了」 */
  goodCents: number;
}

export const DEFAULT_TUNING: PitchTuning = {
  minClarity: 0.55,
  missRatio: 0.25,
  hitCents: 35,
  windowSkipRatio: 0.35,
  frameMs: 140,
  hopRatio: 0.5,
  minRms: 0.012,
  perfectCents: 5,
  goodCents: 15,
};

const BOUNDS: Record<keyof PitchTuning, [number, number]> = {
  minClarity: [0.2, 0.95],
  missRatio: [0.05, 0.8],
  hitCents: [10, 100],
  windowSkipRatio: [0, 0.7],
  frameMs: [60, 400],
  hopRatio: [0.25, 0.9],
  minRms: [0.002, 0.1],
  perfectCents: [2, 30],
  goodCents: [5, 60],
};

export function clampTuningValue(key: keyof PitchTuning, v: number): number {
  const [lo, hi] = BOUNDS[key];
  if (!Number.isFinite(v)) return DEFAULT_TUNING[key];
  return Math.min(hi, Math.max(lo, v));
}

/** 场景预设：真机拾音条件差异很大，一键套用一组经过取向设计的参数 */
export interface TuningPreset {
  key: string;
  label: string;
  hint: string;
  values: PitchTuning;
}

export const TUNING_PRESETS: TuningPreset[] = [
  {
    key: 'default',
    label: '默认',
    hint: '出厂取值，安静环境、手机离琴头 40cm 左右',
    values: { ...DEFAULT_TUNING },
  },
  {
    key: 'quiet',
    label: '安静房间',
    hint: '背景干净，收紧容差与阈值，让判定更严格',
    values: { ...DEFAULT_TUNING, minClarity: 0.68, missRatio: 0.35, hitCents: 25, windowSkipRatio: 0.3, frameMs: 160, minRms: 0.014, perfectCents: 4, goodCents: 12 },
  },
  {
    key: 'noisy',
    label: '外放嘈杂',
    hint: '开着伴奏练：抬高清晰度与静音门限，避免把伴奏当成有效音',
    values: { ...DEFAULT_TUNING, minClarity: 0.8, missRatio: 0.45, hitCents: 45, windowSkipRatio: 0.45, frameMs: 180, hopRatio: 0.45, minRms: 0.035, perfectCents: 8, goodCents: 22 },
  },
  {
    key: 'far',
    label: '离麦较远',
    hint: '手机放得远或音量小：降低门限、放宽漏音比例',
    values: { ...DEFAULT_TUNING, minClarity: 0.5, missRatio: 0.15, hitCents: 40, windowSkipRatio: 0.3, frameMs: 220, minRms: 0.004, perfectCents: 8, goodCents: 25 },
  },
];

/** 调音专用取值：需要比练习判定更高的灵敏度，且不随练习预设变动 */
/**
 * 调音器专用参数 —— 和练习模式的区别是"低频要更宽容"。
 *
 * 实测背景：41Hz 的基频在手机麦克风上能量很弱，200ms 窗口里只有 8 个周期，
 * 稍微有点环境噪声就判成"没听到"。所以这里：
 *   - frameMs 200 → 300：低频多几个周期，信噪比明显改善（代价是响应慢 100ms，调音时可以接受）
 *   - minRms 0.006 → 0.003：不要求弹得多响
 *   - minClarity 0.6 → 0.5：YIN 的 CMND 对含噪低音本来就更保守，放宽一点更实用
 *   - hitCents 保持 5：**精度不放宽**，调准了就是调准了
 */
export const TUNER_TUNING: PitchTuning = {
  minClarity: 0.5,
  missRatio: 0.2,
  hitCents: 5,
  windowSkipRatio: 0,
  frameMs: 300,
  hopRatio: 0.5,
  minRms: 0.003,
  perfectCents: 5,
  goodCents: 15,
};

export function findPreset(values: PitchTuning): TuningPreset | null {
  return (
    TUNING_PRESETS.find((p) =>
      (Object.keys(DEFAULT_TUNING) as Array<keyof PitchTuning>).every(
        (k) => Math.abs(p.values[k] - values[k]) < 1e-9,
      ),
    ) ?? null
  );
}

export function loadTuning(): PitchTuning {
  const raw = storage.get<Partial<PitchTuning>>(STORAGE_KEYS.pitchTuning, DEFAULT_TUNING);
  const out = { ...DEFAULT_TUNING };
  (Object.keys(DEFAULT_TUNING) as Array<keyof PitchTuning>).forEach((k) => {
    const v = raw?.[k];
    if (typeof v === 'number') out[k] = clampTuningValue(k, v);
  });
  return out;
}

export function saveTuning(t: PitchTuning): void {
  const clean = { ...t };
  (Object.keys(DEFAULT_TUNING) as Array<keyof PitchTuning>).forEach((k) => {
    clean[k] = clampTuningValue(k, clean[k]);
  });
  storage.set(STORAGE_KEYS.pitchTuning, clean);
}

/** 订阅当前调参配置：面板改参后使用它的界面立即重读 */
export function useTuning(): PitchTuning {
  const [tuning, setTuning] = useState<PitchTuning>(() => loadTuning());
  useEffect(() => storage.subscribe(STORAGE_KEYS.pitchTuning, () => setTuning(loadTuning())), []);
  return tuning;
}

/* ---------- 判定模式（独立于数值参数存储） ---------- */

export const JUDGMENT_MODES: Array<{ key: JudgmentMode; label: string; hint: string }> = [
  {
    key: 'continuous',
    label: '持续监听',
    hint: '麦克风一直听着，弹到的音名和目标一致就立刻算命中。提前弹、滞后弹都不会被误判成漏音。',
  },
  {
    key: 'window',
    label: '按拍窗口',
    hint: '只在每一拍的取样窗内判定。口径更严，用来和持续监听对比效果，或在新模式表现不佳时回退。',
  },
];

export function loadJudgmentMode(): JudgmentMode {
  const raw = storage.get<string>(STORAGE_KEYS.pitchJudgmentMode, 'continuous');
  return raw === 'window' ? 'window' : 'continuous';
}

export function saveJudgmentMode(mode: JudgmentMode): void {
  storage.set(STORAGE_KEYS.pitchJudgmentMode, mode);
}

export function useJudgmentMode(): [JudgmentMode, (m: JudgmentMode) => void] {
  const [mode, setMode] = useState<JudgmentMode>(() => loadJudgmentMode());
  useEffect(
    () => storage.subscribe(STORAGE_KEYS.pitchJudgmentMode, () => setMode(loadJudgmentMode())),
    [],
  );
  return [mode, setMode];
}
