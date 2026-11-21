/**
 * 「一拍多音」（和弦）的展开与判定。
 *
 * ============================================================
 * 它解决的具体问题
 * ============================================================
 * 引擎原本一拍只认一个目标音：用户同时弹 A + C + E，检测到哪个都只算"一个音"，
 * 另外两个要么被当成噪声、要么在下一拍被判成错音。
 *
 * 这一层把"一拍"从「一个音」改成「一组音」，并且**不改变既有判定口径**：
 *   · 主音（pattern 里的那一个）仍然决定 hit / off_pitch / wrong_note；
 *   · 同拍的其它音（sounds）只统计"命中了几个"，作为新的附加维度；
 *   · 主音没中，这一拍就还是没中——不会因为"弹了其中两个"而算过。
 *
 * 这样老课程（没有 sounds）行为完全不变，新课程才有和弦维度。
 *
 * ============================================================
 * 为什么判定要"按集合"而不是"按顺序"
 * ============================================================
 * 和弦的三个音是同时发声的，谁先谁后取决于扫弦方向，不该影响对错。
 * 所以比较用集合包含，并且允许 ±1 半音的容差（低音区检测本身有约 5–10 音分抖动，
 * 但用户按偏一品是 100 音分，用 ±1 恰好区分"技术性抖动"与"真按错"）。
 */
import type { PatternNote } from '../types/bass';
import { chordName } from './chord-detect';
import type { ChordQuality } from './chord-detect';

/** 判和弦音是否命中时允许的半音容差 */
export const CHORD_TOLERANCE = 1;

export type StepJudge = {
  /** 主音是否命中（决定这一拍的成败，口径与原来一致） */
  mainHit: boolean;
  /** 和弦音命中数（含主音） */
  hits: number;
  /** 这一拍一共该响几个音 */
  total: number;
  /** 全部命中 */
  complete: boolean;
  /** 主音命中但和弦不全 —— 值得单独提示的一类问题 */
  partial: boolean;
};

/** 展开一拍：主音在前，其余同拍音按 pattern 顺序跟在后面 */
export function stepNotes(step: PatternNote): PatternNote[] {
  return [step, ...(step.sounds ?? [])];
}

/** 这一拍是不是和弦 */
export function isChordStep(step: PatternNote): boolean {
  return (step.sounds?.length ?? 0) > 0;
}

/** 这一拍一共几个音 */
export function stepSize(step: PatternNote): number {
  return 1 + (step.sounds?.length ?? 0);
}

/** 集合式判定：detected 是这一拍内检测到的所有音高 */
export function judgeStep(step: PatternNote, detectedMidis: number[]): StepJudge {
  const expected = stepNotes(step);
  const pool = detectedMidis.map((m) => Math.round(m));

  const matched = new Set<number>();
  for (const note of expected) {
    const idx = pool.findIndex(
      (m, i) => !matched.has(i) && Math.abs(m - note.midi) <= CHORD_TOLERANCE,
    );
    if (idx >= 0) matched.add(idx);
  }

  const hits = matched.size;
  // 主音单独判：容差同样 ±1，但必须真的出现过
  const mainHit = pool.some((m) => Math.abs(m - step.midi) <= CHORD_TOLERANCE);
  const total = expected.length;

  return {
    mainHit,
    hits,
    total,
    complete: hits === total,
    partial: mainHit && hits < total,
  };
}

/**
 * 这一拍的和弦名（如 "Am"）。不成和弦时返回 null。
 *
 * 只有在 sounds 确实构成大/小三度或纯五度时才给名字；
 * 单纯"两个音一起弹"不一定是和弦（可能是八度、可能是二度撞音）。
 */
export function stepChordName(step: PatternNote): string | null {
  if (!isChordStep(step)) return null;
  const pcs = Array.from(new Set(stepNotes(step).map((n) => ((n.midi % 12) + 12) % 12)));
  if (pcs.length < 2) return null;
  const rootPc = ((step.midi % 12) + 12) % 12;
  const intervals = new Set(pcs.map((pc) => ((pc - rootPc + 12) % 12)));

  let quality: ChordQuality | null = null;
  if (intervals.has(4) && intervals.has(7)) quality = 'maj';
  else if (intervals.has(3) && intervals.has(7)) quality = 'min';
  else if (intervals.has(7) && pcs.length === 2) quality = 'power';
  if (!quality) return null;

  return chordName({ rootPc, quality, confidence: 1 });
}

/** 一拍里的人话描述：单音给音名，和弦给和弦名 + 音数 */
export function stepLabel(step: PatternNote): string {
  const name = stepChordName(step);
  if (name) return `${name}（${stepSize(step)} 个音）`;
  if (isChordStep(step)) return `${step.name} 等 ${stepSize(step)} 个音`;
  return step.name;
}

/**
 * 校验一拍的结构是否合法。
 *
 * 拦住三类会让练习页出错的数据：
 *   ① sounds 里有和主音同音高的音（重复计数，判定永远不可能 complete）；
 *   ② sounds 里缺 string/fret（TAB 会静默空白，与之前 patternOf 那次事故同类）；
 *   ③ 一拍超过 4 个音（贝斯同时按四个音已经超出入门范围，多半是数据错了）。
 */
export type StepIssue =
  | { code: 'duplicate_midi'; message: string }
  | { code: 'missing_position'; message: string }
  | { code: 'too_many_sounds'; message: string };

export function validateStep(step: PatternNote): StepIssue[] {
  const issues: StepIssue[] = [];
  const all = stepNotes(step);

  const seen = new Set<number>();
  for (const n of all) {
    const key = ((n.midi % 12) + 12) % 12;
    if (seen.has(key) && n !== step) {
      issues.push({ code: 'duplicate_midi', message: `音级 ${key} 重复出现` });
    }
    seen.add(key);
  }

  for (const n of all) {
    if (typeof n.string !== 'number' || typeof n.fret !== 'number') {
      issues.push({ code: 'missing_position', message: `${n.name} 缺弦号或品位` });
    }
  }

  if (all.length > 4) {
    issues.push({ code: 'too_many_sounds', message: `一拍 ${all.length} 个音，超出可弹范围` });
  }

  return issues;
}

/**
 * 这一拍识别出的和弦名，是否与谱面要求一致。
 *
 * 用途：报告里标"这一拍该是 Am，听起来是 Am5"这类差异。
 * 单音拍（没有 sounds）一律返回 false——没有和弦要求，就谈不上和弦对不对。
 */
export function chordMatchesStep(step: PatternNote, detectedName: string | null | undefined): boolean {
  const want = stepChordName(step);
  if (!want || !detectedName) return false;
  return want.toLowerCase() === detectedName.trim().toLowerCase();
}
