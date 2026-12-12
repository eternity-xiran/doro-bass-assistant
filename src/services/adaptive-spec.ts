/**
 * 难度自适应：从最近几次练习的错音分布，决定这次生成什么练习。
 *
 * ============================================================
 * 它到底在决定什么
 * ============================================================
 * 生成一条练习需要四个参数：根音（练哪个调）、把位（手放哪）、长度（几小节）、
 * 速度。这四个数没有"正确答案"，但可以按用户的最近表现给出**有理由的选择**：
 *
 *   · 最常弹错的音级 → 拿它当根音，让这条线围绕薄弱音展开
 *   · 命中率很高     → 把位上移、加长、提速（够得着才算练）
 *   · 命中率很低     → 把位下移、缩短、降速（练不动就是无效练习）
 *   · 样本太少       → 什么都不改，承认"说不准"
 *
 * ============================================================
 * 为什么不直接用 accuracyScore
 * ============================================================
 * 那个分数混合了音准、节奏、甚至缺失维度，拿它做阈值会把"节奏没测到"
 * 也当成"弹得差"。这里只用**命中数 / 总音符数**这一个可解释的比例，
 * 并且要求样本量足够（<8 个音不参与判断）。
 *
 * 返回的 `reason` 是给人看的：界面上要能说明"为什么这次出这条"，
 * 否则用户会觉得练习内容是随机的。
 */
import type { NoteResult } from '../types/bass';

/** 只取判断需要的字段，避免把整条记录搬来搬去 */
export type SessionLike = {
  targetBpm?: number;
  noteHits?: number;
  noteTotal?: number;
  noteResults?: NoteResult[];
};

export type AdaptedSpec = {
  rootPc: number;
  bars: number;
  startFret: number;
  spanFret: number;
  bpm: number;
  /** 人话解释，逐条说明这次为什么这么出 */
  reason: string[];
  /**
   * 最近几次的整体命中率 0..1（没有可用样本时为 0）。
   *
   * 【为什么要带出来】风格倾向要用它做门槛：命中率不够时不该套风格，
   * 先打基础。算口径只留一份，比让调用方自己再算一遍可靠。
   */
  hitRate: number;
};

export const DEFAULT_SPEC: AdaptedSpec = {
  rootPc: 9,
  bars: 1,
  startFret: 0,
  spanFret: 7,
  bpm: 60,
  reason: ['还没有可用的练习记录，从 A 调、0 品、一小节开始'],
  hitRate: 0,
};

/** 参与统计的最近次数 */
const LOOK_BACK = 5;
/** 少于这么多音符的记录不参与判断（样本太小，比例没意义） */
const MIN_NOTES = 8;
/** 命中率分界 */
const HIGH = 0.85;
const LOW = 0.5;
/** 一个音级至少要错这么多次，才值得当根音 */
const MIN_WEAK_ERRORS = 2;

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

type Weights = {
  hits: number;
  total: number;
  /** 音级 → 失败次数 */
  failsByPc: Map<number, number>;
};

function collect(recent: SessionLike[]): Weights {
  const w: Weights = { hits: 0, total: 0, failsByPc: new Map() };

  for (const s of recent.slice(0, LOOK_BACK)) {
    const total = s.noteTotal ?? 0;
    if (total < MIN_NOTES) continue;
    w.hits += Math.max(0, Math.min(total, s.noteHits ?? 0));
    w.total += total;

    for (const n of s.noteResults ?? []) {
      if (n.verdict === 'hit') continue;
      const pc = ((Math.round(n.expectedMidi) % 12) + 12) % 12;
      w.failsByPc.set(pc, (w.failsByPc.get(pc) ?? 0) + 1);
    }
  }
  return w;
}

/**
 * 主入口。
 *
 * @param recent 最近的练习记录，新的在前
 * @param prev   上一次用的参数（没有就用默认值）
 */
export function adaptSpecFromHistory(
  recent: SessionLike[],
  prev: Pick<AdaptedSpec, 'rootPc' | 'startFret' | 'bpm' | 'bars'> = {
    rootPc: DEFAULT_SPEC.rootPc,
    startFret: DEFAULT_SPEC.startFret,
    bpm: DEFAULT_SPEC.bpm,
    bars: DEFAULT_SPEC.bars,
  },
): AdaptedSpec {
  const reason: string[] = [];
  const w = collect(recent ?? []);

  if (w.total === 0) {
    return {
      ...DEFAULT_SPEC,
      rootPc: prev.rootPc,
      startFret: prev.startFret,
      bpm: prev.bpm,
      bars: prev.bars,
      reason: [`最近没有足够完整的练习（每条至少 ${MIN_NOTES} 个音），先不动难度`],
      hitRate: 0,
    };
  }

  const hitRate = w.hits / w.total;

  // ① 根音：挑最常错的音级
  let rootPc = prev.rootPc;
  let weakest: [number, number] | null = null;
  for (const [pc, n] of w.failsByPc) {
    if (!weakest || n > weakest[1] || (n === weakest[1] && pc < weakest[0])) weakest = [pc, n];
  }
  if (weakest && weakest[1] >= MIN_WEAK_ERRORS) {
    rootPc = weakest[0];
    reason.push(`最近最常错的音在音级 ${rootPc}（错了 ${weakest[1]} 次），这次围绕它出题`);
  } else {
    reason.push('最近没有明显集中的错音，沿用上一次的调');
  }

  // ② 把位 / 长度 / 速度：按命中率
  let startFret = prev.startFret;
  let bars = prev.bars;
  let bpm = prev.bpm;

  if (hitRate >= HIGH) {
    startFret = clamp(prev.startFret + 5, 0, 12);
    bars = 2;
    bpm = clamp(prev.bpm + 5, 40, 160);
    reason.push(`命中率 ${(hitRate * 100).toFixed(0)}%，比上次难一点：把位上移、两小节、提速 5`);
  } else if (hitRate <= LOW) {
    startFret = clamp(prev.startFret - 2, 0, 12);
    bars = 1;
    bpm = clamp(prev.bpm - 10, 40, 160);
    reason.push(`命中率 ${(hitRate * 100).toFixed(0)}%，先降难度：把位下移、回到一小节、降速 10`);
  } else {
    reason.push(`命中率 ${(hitRate * 100).toFixed(0)}%，难度保持，先把这条弹稳`);
  }

  return {
    rootPc,
    bars,
    startFret,
    spanFret: 7,
    bpm,
    reason,
    hitRate,
  };
}

/** 给界面用的一句话摘要（详情仍保留在 reason 里） */
export function summarize(spec: AdaptedSpec): string {
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  return `${names[((spec.rootPc % 12) + 12) % 12]} 调 · ${spec.startFret} 品起 · ${spec.bars} 小节 · ${spec.bpm} BPM`;
}
