/**
 * 实时练习的运行模型（纯逻辑，不碰 React / 原生）。
 *
 * 与"跟拍模式"的区别：练习进度跟着用户走。
 *   - 节拍器按 BPM 自由走（只当参考声）；
 *   - 用户停下来 → 进入 PAUSED，节拍器与计时都停；
 *   - 用户重新起音 → 从当前音符重新起拍，开始新的一次 Attempt；
 *   - 每段连续演奏（Attempt）内部有自己的固定节拍网格，所以节奏分仍然成立；
 *   - 段与段之间的中断**不计入**节奏分，但**计入中断次数**。
 *
 * 两条硬规则：
 *   1. 只有"明显弹错"才标红：wrong_note（弹成别的音）、missed（该弹没弹）。
 *      off_pitch（音名对但音分偏了）不上红，交给报告里的音分说明。
 *   2. 实时显示可以被后来的一遍覆盖，但**报告以最后一次为准**，
 *      并且如实记录"哪一次错过、后来又改对了"。两者互不影响。
 */

import type { NoteResult } from '../../types/bass';

/** 播放位置的状态。pending = 还没走到；ignored = 音名对但偏差，不上红也不上绿 */
export type NoteState = 'pending' | 'hit' | 'wrong' | 'ignored';

/** 只在实时界面里决定颜色：red 仅代表"明显错" */
export type LiveVerdict = 'green' | 'red' | 'none';

export function classifyLiveVerdict(result: NoteResult): LiveVerdict {
  if (result.verdict === 'hit') return 'green';
  if (result.verdict === 'wrong_note' || result.verdict === 'missed') return 'red';
  // off_pitch：音名对了只是偏了，属于音准/姿势层面的问题，实时不判错
  return 'none';
}

export function stateOfLiveVerdict(verdict: LiveVerdict): NoteState {
  if (verdict === 'green') return 'hit';
  if (verdict === 'red') return 'wrong';
  return 'ignored';
}

/** 一次连续演奏：从某个音符开始，到用户中断或整段弹完 */
export type Attempt = {
  /** 0-based 序号，按时间先后 */
  seq: number;
  /** 这次从第几个音符开始（0-based，含 loop 展开后的绝对序号） */
  startIndex: number;
  /** 这次一共推进了几个音符 */
  noteCount: number;
  /** 命中的音符数（只算 hit） */
  hits: number;
  /** 明显错的音符数（wrong_note + missed） */
  wrongs: number;
  /** 每个被判定音符的结果，位置为绝对序号 */
  results: NoteResult[];
  /** 这次结束的原因 */
  endReason: 'completed' | 'interrupted' | 'rewound' | 'stopped';
  /** 中断发生在第几个音符（endReason = interrupted 时有值） */
  endedAtIndex?: number;
};

export type RunSummary = {
  attempts: Attempt[];
  /** 中断次数 = 尝试段数 - 1（没有中断就是 0） */
  interruptions: number;
  /** 最后一次尝试；一次都没弹过则为 null */
  lastAttempt: Attempt | null;
  /** 位置 → 累计明显错次数（绝对序号） */
  errorCounts: Map<number, number>;
  /** 位置 → 累计被判次数（用于区分"偶尔错"和"一直错"） */
  judgedCounts: Map<number, number>;
  /** 命中率，只取最后一次；没有尝试则为 null */
  lastAccuracy: number | null;
};

/** 新建一个空的尝试段 */
export function createAttempt(seq: number, startIndex: number): Attempt {
  return {
    seq,
    startIndex,
    noteCount: 0,
    hits: 0,
    wrongs: 0,
    results: [],
    endReason: 'stopped',
  };
}

/**
 * 把一次判定结果并入尝试段。
 * 返回新的 Attempt（不改原对象，便于 React 比较与测试断言）。
 */
export function appendResult(
  attempt: Attempt,
  absoluteIndex: number,
  result: NoteResult,
): Attempt {
  const verdict = classifyLiveVerdict(result);
  const next: Attempt = {
    ...attempt,
    noteCount: attempt.noteCount + 1,
    hits: attempt.hits + (verdict === 'green' ? 1 : 0),
    wrongs: attempt.wrongs + (verdict === 'red' ? 1 : 0),
    results: [...attempt.results, { ...result, loop: Math.max(0, absoluteIndex) }],
  };
  return next;
}

/**
 * 统计整场练习。
 *
 * - 中断次数只由"尝试段之间的断开"决定，回退重弹也算一次中断（用户也想知道自己回退了几次）；
 * - 错误计数按**绝对位置**累加，跨所有尝试，用来发现"这一段反复错"；
 * - 命中率只取最后一次：用户改了姿势/放慢速度那次才代表现在的能力。
 */
export function summarizeRun(attempts: Attempt[]): RunSummary {
  const list = attempts.filter((a) => a.noteCount > 0);
  const errorCounts = new Map<number, number>();
  const judgedCounts = new Map<number, number>();

  for (const attempt of list) {
    for (let i = 0; i < attempt.results.length; i += 1) {
      const index = attempt.startIndex + i;
      const verdict = classifyLiveVerdict(attempt.results[i]);
      if (verdict === 'none') continue;
      judgedCounts.set(index, (judgedCounts.get(index) ?? 0) + 1);
      if (verdict === 'red') errorCounts.set(index, (errorCounts.get(index) ?? 0) + 1);
    }
  }

  const lastAttempt = list.length > 0 ? list[list.length - 1] : null;
  const lastJudged = lastAttempt
    ? lastAttempt.results.filter((r) => classifyLiveVerdict(r) !== 'none').length
    : 0;

  return {
    attempts: list,
    interruptions: Math.max(0, list.length - 1),
    lastAttempt,
    errorCounts,
    judgedCounts,
    lastAccuracy:
      lastAttempt && lastJudged > 0
        ? Math.round((lastAttempt.hits / lastJudged) * 100)
        : lastAttempt && lastAttempt.noteCount > 0
          ? 0
          : null,
  };
}

/**
 * 哪些位置值得单独加练：明显错 ≥ 2 次。
 * 只出错一次的位置不生成加练卡——一次可能只是手滑，反复错才是真问题。
 */
export const REPEAT_ERROR_THRESHOLD = 2;

export function pickRepeatErrorPositions(summary: RunSummary): number[] {
  const out: number[] = [];
  for (const [index, count] of summary.errorCounts) {
    if (count >= REPEAT_ERROR_THRESHOLD) out.push(index);
  }
  return out.sort((a, b) => a - b);
}

/**
 * 报告里那句"如实写"的文案。
 *
 * 规则：
 *   - 这个位置最后一次是绿的、之前红过 → 「错过 N 次，最后一次改对了」
 *   - 最后一次仍是红的 → 「最后一次仍然没弹对」
 *   - 只红过一次 → 「错过一次」
 *   - 没有红过 → null（不生成这一行）
 */
export function describePositionHistory(
  index: number,
  attempts: Attempt[],
): string | null {
  const reds: number[] = [];
  let lastVerdict: LiveVerdict | null = null;

  for (const attempt of attempts) {
    for (let i = 0; i < attempt.results.length; i += 1) {
      if (attempt.startIndex + i !== index) continue;
      const verdict = classifyLiveVerdict(attempt.results[i]);
      if (verdict === 'none') continue;
      lastVerdict = verdict;
      if (verdict === 'red') reds.push(attempt.seq);
    }
  }

  if (reds.length === 0 || lastVerdict === null) return null;
  if (lastVerdict === 'green') {
    return reds.length === 1 ? '错过一次，最后一次改对了' : `错过 ${reds.length} 次，最后一次改对了`;
  }
  return reds.length === 1 ? '最后一次仍然没弹对' : `连续 ${reds.length} 次没弹对`;
}

/**
 * 一小节一小节练习时的分段：按 pattern 长度切小节。
 * barBeats = 每小节几拍（4/4 默认 4 拍）；pattern 长度不是整数倍时，最后一小节按实际长度。
 */
export function planBars(totalNotes: number, barBeats = 4): { start: number; end: number }[] {
  const size = Math.max(1, Math.round(barBeats));
  const total = Math.max(0, Math.floor(totalNotes));
  const bars: { start: number; end: number }[] = [];
  for (let start = 0; start < total; start += size) {
    bars.push({ start, end: Math.min(total, start + size) });
  }
  return bars;
}

/** 绝对序号 → 所在小节（0-based）；越界返回 -1 */
export function barIndexOf(index: number, totalNotes: number, barBeats = 4): number {
  if (index < 0 || index >= totalNotes) return -1;
  return Math.floor(index / Math.max(1, Math.round(barBeats)));
}

/* ============================================================
 * 双模式反馈：跟弹（即时） vs 评估（按小节）
 *
 * 依据：Blanco 的 RCT 显示，实时反馈在练习期改善动作但**损害音质**，
 * 保留期音质反而更好；Pardue 也发现部分初学被实时反馈分散注意。
 * 所以「每个音立刻变红变绿」不该是唯一选择。
 *
 *   - 跟弹模式 live：判完就上色，适合生疏段、找手感；
 *   - 评估模式 bar：判定照常进行，但颜色要等到整小节弹完才一起亮，
 *     把注意力从「刚才那一下」拉回「这一小节整体」。
 *
 * 注意：模式只影响**实时显示**，不影响判定、尝试记录与报告。
 * ============================================================ */

export type FeedbackMode = 'live' | 'bar';

/**
 * 按模式计算「现在该给用户看什么颜色」。
 *
 * - live：原样返回（判完立刻可见）；
 * - bar ：只公开**已经弹完的小节**，当前小节一律显示 pending，
 *         于是用户在弹的过程中看不到逐音对错，跨过小节边界才一次性亮出来。
 */
export function maskStatesForMode(
  states: NoteState[],
  currentIndex: number,
  mode: FeedbackMode,
  barBeats = 4,
): NoteState[] {
  if (mode === 'live') return states;
  const perBar = Math.max(1, Math.round(barBeats));
  const boundary = Math.floor(Math.max(0, currentIndex) / perBar) * perBar;
  return states.map((state, i) => (i < boundary ? state : 'pending'));
}

export type BarSummary = {
  /** 0-based 小节序号 */
  bar: number;
  hits: number;
  wrongs: number;
  ignored: number;
  /** 被判定的音数（hits + wrongs + ignored） */
  judged: number;
};

/** 统计某一小节的结果，用于「这一小节：对 3 / 错 1」的汇总提示 */
export function summarizeBar(
  states: NoteState[],
  bar: number,
  barBeats = 4,
): BarSummary {
  const perBar = Math.max(1, Math.round(barBeats));
  const start = Math.max(0, Math.round(bar)) * perBar;
  const end = Math.min(states.length, start + perBar);
  const out: BarSummary = { bar, hits: 0, wrongs: 0, ignored: 0, judged: 0 };
  for (let i = start; i < end; i += 1) {
    const s = states[i];
    if (s === 'hit') out.hits += 1;
    else if (s === 'wrong') out.wrongs += 1;
    else if (s === 'ignored') out.ignored += 1;
    else continue;
    out.judged += 1;
  }
  return out;
}
