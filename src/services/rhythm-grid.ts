/**
 * 节奏网格：把"第几拍"变成"第几毫秒"，并判断用户弹的起点落在不在格子上。
 *
 * ============================================================
 * 为什么需要它
 * ============================================================
 * 现在的引擎是「一拍一个音」：pattern 数组的下标就是拍号。
 * 于是八分、十六分、三连音、切分、休止**全都表达不了**——
 * 不是渲染问题，是数据模型里根本没有"半拍"这个概念。
 *
 * 这个模块只做一件事：把「拍的小数位置」翻译成时间，再和用户实际起音时间比对。
 * **它不判音高**。音高由 detectPitch 负责，两者分开是因为物理限制不同：
 *   · 起音（onset）靠能量突变，不受音符长短限制；
 *   · 音高需要至少 2 个完整周期，音符太短就测不准。
 * 分开之后，短音符至少还能判节奏——而不是整条练习都判不了。
 *
 * ============================================================
 * 判定口径（写死在代码里，便于复核）
 * ============================================================
 * ① 一个"事件"= 一次应该发出的音；`at` 是第几拍，允许小数（0.5 = 反拍）。
 * ② 容差默认取「该细分的一半 × 0.6」，并夹在 30–90ms：
 *    八分 @120BPM（250ms）→ 75ms；十六分（125ms）→ 37ms。
 *    取一半的 0.6 而不是 1.0，是因为超过半个格子就属于"弹到隔壁音上"了。
 * ③ 一个实际起音只能匹配一个期望事件（不许一个音顶两个）。
 * ④ 落在格子外的起音记为"多余"（比如该休止的地方弹了），不计入命中率，
 *    但会单独计数——休止符弹错了必须能被看见。
 */
import type { PatternNote } from '../types/bass';

/** 一个应该发出的音 */
export type RhythmEvent = {
  /** 第几拍，从 0 开始，允许小数（0.5 = 反拍，1/3 = 三连音第二音） */
  at: number;
  midi: number;
  /** 时值（拍），用于判断"这个音有没有长到能测音高" */
  durBeats: number;
};

export type OnsetStatus = 'hit' | 'early' | 'late' | 'missed';

export type OnsetResult = {
  /** 对应第几个期望事件 */
  index: number;
  expectedMs: number;
  /** 实际起音时间；missed 时为 null */
  actualMs: number | null;
  /** 偏差（实际 − 期望），毫秒；正数=偏晚 */
  errorMs: number | null;
  status: OnsetStatus;
};

export type GridJudgement = {
  results: OnsetResult[];
  /** 没匹配上任何期望事件的起音数（该休止却弹了） */
  extraOnsets: number;
  /** 落在容差内的事件数（含 hit / early / late）——这才是「命中率」的分子 */
  onGridCount: number;
  /** 其中「很准」的数量（偏差 ≤ 容差 25%）。精度指标，不是命中率 */
  hitCount: number;
  total: number;
  /** 命中事件的平均绝对偏差（毫秒）；没有命中时为 null */
  meanAbsErrorMs: number | null;
  /** 最大绝对偏差（毫秒）；没有命中时为 null */
  maxAbsErrorMs: number | null;
};

/** 默认容差：该细分的一半的 0.6，夹在 30–90ms */
export function toleranceMsFor(bpm: number, subdivisionBeats: number): number {
  const beatMs = 60_000 / Math.max(1, bpm);
  const half = (beatMs * Math.max(0.01, subdivisionBeats)) / 2;
  return Math.min(90, Math.max(30, Math.round(half * 0.6)));
}

/** 拍 → 毫秒 */
export function beatToMs(beat: number, bpm: number): number {
  return (beat * 60_000) / Math.max(1, bpm);
}

/**
 * 老数据适配：把「一拍一个音」的 pattern 转成事件。
 *
 * 这是为了让 97 节现有课程不用改数据就能走新判定——
 * 转换出来的 at 就是 0、1、2…，与旧引擎完全等价。
 */
export function eventsFromPattern(pattern: PatternNote[]): RhythmEvent[] {
  return pattern.map((p, i) => ({ at: i, midi: p.midi, durBeats: 1 }));
}

/** 最小时值（拍）：用来算这次该用多大容差 */
export function smallestSubdivision(events: RhythmEvent[]): number {
  if (events.length < 2) return 1;
  let min = Infinity;
  for (let i = 1; i < events.length; i += 1) {
    const d = events[i].at - events[i - 1].at;
    if (d > 1e-6 && d < min) min = d;
  }
  return Number.isFinite(min) ? min : 1;
}

/**
 * 判断实际起音是否落在期望网格上。
 *
 * @param expectedMs 期望起音时间（毫秒，升序）
 * @param actualMs   实际起音时间（毫秒，任意顺序）
 * @param tolMs      容差（毫秒）
 */
export function judgeOnsets(
  expectedMs: number[],
  actualMs: number[],
  tolMs: number,
  offsetMs = 0,
): GridJudgement {
  const expected = expectedMs.map((t, i) => ({ t, i })).sort((a, b) => a.t - b.t);
  // 先扣掉系统延迟：麦克风采集 + 缓冲会让整条练习的起音整体后移
  const actual = actualMs.map((t) => t - offsetMs).sort((a, b) => a - b);
  const used = new Array(actual.length).fill(false);

  const results: OnsetResult[] = [];
  for (const e of expected) {
    let best = -1;
    let bestDiff = Infinity;
    for (let k = 0; k < actual.length; k += 1) {
      if (used[k]) continue;
      const diff = Math.abs(actual[k] - e.t);
      if (diff <= tolMs && diff < bestDiff) {
        best = k;
        bestDiff = diff;
      }
    }
    if (best < 0) {
      results.push({ index: e.i, expectedMs: e.t, actualMs: null, errorMs: null, status: 'missed' });
      continue;
    }
    used[best] = true;
    const err = Math.round(actual[best] - e.t);
    results.push({
      index: e.i,
      expectedMs: e.t,
      actualMs: actual[best],
      errorMs: err,
      status: Math.abs(err) <= Math.max(10, tolMs * 0.25) ? 'hit' : err > 0 ? 'late' : 'early',
    });
  }

  const matched = results.filter((r) => r.status !== 'missed');
  const abs = matched.map((r) => Math.abs(r.errorMs ?? 0));
  const extraOnsets = actual.filter((_, k) => !used[k]).length;

  return {
    results: results.sort((a, b) => a.index - b.index),
    extraOnsets,
    onGridCount: matched.length,
    hitCount: results.filter((r) => r.status === 'hit').length,
    total: results.length,
    meanAbsErrorMs: abs.length > 0 ? Math.round(abs.reduce((s, v) => s + v, 0) / abs.length) : null,
    maxAbsErrorMs: abs.length > 0 ? Math.max(...abs) : null,
  };
}

/**
 * 这个音长到能不能测出音高。
 *
 * 判据：音符时值 ≥ 3 个周期，且 ≥ 40ms。
 * 2 个周期是 YIN 的理论下限，但真实录音开头有起音噪声与拨弦瞬态，
 * 2.5 个周期实测常常落在「刚好能测但误差大」的区间，所以取 3 个周期留余量。
 * 注意这是**上界估计**：真实录音里还会有起音噪声，实际能测的比例更低。
 * 返回 false 时调用方应标「未测量」，不能记成"弹错"。
 */
export function pitchMeasurable(event: RhythmEvent, bpm: number, minPeriods = 3): boolean {
  const freq = 440 * Math.pow(2, (event.midi - 69) / 12);
  const periodMs = 1000 / freq;
  const durMs = beatToMs(event.durBeats, bpm);
  return durMs >= Math.max(40, periodMs * minPeriods);
}

/** 给人看的细分名字（用于课程标签与界面提示） */
export function describeSubdivision(events: RhythmEvent[]): string {
  const sub = smallestSubdivision(events);
  if (Math.abs(sub - 1) < 1e-3) return '四分音符';
  if (Math.abs(sub - 0.5) < 1e-3) return '八分音符';
  if (Math.abs(sub - 0.25) < 1e-3) return '十六分音符';
  if (Math.abs(sub - 1 / 3) < 1e-3) return '三连音';
  if (Math.abs(sub - 0.75) < 1e-3) return '附点八分';
  return `细分 ${sub.toFixed(3)} 拍`;
}

/**
 * 估计这次的系统延迟（毫秒）。
 *
 * 【为什么必须有这个】麦克风采集 + 音频缓冲会让整条练习的起音整体后移，
 * 常见几十毫秒。如果容差是 37ms（十六分 @120BPM）而延迟是 40ms，
 * 用户明明踩准了、却会被判成全部漏掉——这不是用户的问题，是链路的问题。
 *
 * 做法：先按粗窗口把起音配到最近的期望音上，取偏差的中位数。
 * 用中位数而不是平均值，是为了不被个别抢拍/拖拍的音带跑。
 *
 * @param coarseTolMs 粗匹配窗口，默认取该细分的 0.75 拍（比判定容差宽得多）
 */
export function estimateOffsetMs(
  expectedMs: number[],
  actualMs: number[],
  coarseTolMs: number,
): number | null {
  if (expectedMs.length === 0 || actualMs.length === 0) return null;
  const sortedExpected = [...expectedMs].sort((a, b) => a - b);
  const sortedActual = [...actualMs].sort((a, b) => a - b);

  /*
   * 粗窗口不能超过「最小间隔的一半」，否则会把第 i 个起音配到第 i+1 个期望音上，
   * 估出来的偏移是「一个格子」，反而把整条练习推得更歪。
   * 这个上限是自检时发现的：十六分音符 + 大抖动时，0.75 拍的窗口会跨到隔壁音。
   */
  let minGap = Infinity;
  for (let i = 1; i < sortedExpected.length; i += 1) {
    const d = sortedExpected[i] - sortedExpected[i - 1];
    if (d > 1e-6 && d < minGap) minGap = d;
  }
  const window = Number.isFinite(minGap) ? Math.min(coarseTolMs, minGap / 2) : coarseTolMs;
  const used = new Array(sortedActual.length).fill(false);
  const diffs: number[] = [];

  for (const e of sortedExpected) {
    let best = -1;
    let bestDiff = Infinity;
    for (let k = 0; k < sortedActual.length; k += 1) {
      if (used[k]) continue;
      const d = Math.abs(sortedActual[k] - e);
      if (d <= window && d < bestDiff) {
        best = k;
        bestDiff = d;
      }
    }
    if (best >= 0) {
      used[best] = true;
      diffs.push(sortedActual[best] - e);
    }
  }
  if (diffs.length < 3) return null; // 样本太少不可信
  diffs.sort((a, b) => a - b);
  const mid = Math.floor(diffs.length / 2);
  return Math.round(diffs.length % 2 === 0 ? (diffs[mid - 1] + diffs[mid]) / 2 : diffs[mid]);
}
