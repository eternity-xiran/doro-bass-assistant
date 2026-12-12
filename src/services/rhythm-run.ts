/**
 * 节奏层的一条龙：PCM → 起音 → 网格判定。
 *
 * ============================================================
 * 为什么单独一层
 * ============================================================
 * `onset-detect.ts` 只管"哪里有起音"，`rhythm-grid.ts` 只管"起音在不在格子上"。
 * 把两者接起来要做三件容易做错的事：
 *   ① 期望事件（拍的小数）换算成毫秒；
 *   ② 系统延迟先估再扣（不估的话十六分必然全漏，见 rhythm-grid 的注释）；
 *   ③ 音高层：时值够不够测音高，不够就**标未测量**，不能记成弹错。
 *
 * 这一层是纯函数，不碰麦克风。tracker 拿到 PCM 后调它即可，
 * 这样音频链路的改动不会污染判定逻辑，也方便用合成信号做回归。
 */
import type { PatternNote } from '../types/bass';
import { detectOnsets, onsetsToMs, type OnsetOptions } from './onset-detect';
import {
  beatToMs,
  describeSubdivision,
  eventsFromPattern,
  estimateOffsetMs,
  judgeOnsets,
  pitchMeasurable,
  smallestSubdivision,
  toleranceMsFor,
  type GridJudgement,
  type RhythmEvent,
} from './rhythm-grid';

export type TakeInput = {
  samples: Float32Array;
  sampleRate: number;
  /** 期望事件；只给 pattern 时用 pattern 转 */
  events?: RhythmEvent[];
  pattern?: PatternNote[];
  bpm: number;
  /** 已知的系统延迟（毫秒）。给了就不估；没给就用起音自行估计 */
  latencyMs?: number;
  onsetOptions?: OnsetOptions;
};

export type TakeResult = {
  judgement: GridJudgement;
  /** 实际检出的起音（相对练习开头，毫秒） */
  onsetsMs: number[];
  /** 这次用的容差（毫秒） */
  toleranceMs: number;
  /**
   * 实际用的延迟补偿（毫秒）。
   *
   * 注意：它**不等于声卡延迟**，而是「整条检测链路的等效延迟」——
   * 起音检测本身有约 15ms 的固定滞后（帧中心与平滑造成），会被一并吸收。
   * 判对错不受影响，但别拿这个数字去对外宣称设备延迟。
   */
  usedLatencyMs: number;
  /** 哪个细分（用于界面提示与排查） */
  subdivision: string;
  /** 音高层能测的事件数 / 总数 —— 未测量的不参与音高评分 */
  measurableCount: number;
  totalEvents: number;
};

/** 期望事件 → 毫秒 */
export function eventsToMs(events: RhythmEvent[], bpm: number): number[] {
  return events.map((e) => beatToMs(e.at, bpm));
}

/**
 * 判一次演奏片段。
 *
 * @returns 判定结果；如果音频太短或没有期望事件，返回 total=0 的结果而不是抛错
 */
export function judgeTake(input: TakeInput): TakeResult {
  const events = input.events ?? (input.pattern ? eventsFromPattern(input.pattern) : []);
  const sub = smallestSubdivision(events);
  const tol = toleranceMsFor(input.bpm, sub);

  if (events.length === 0) {
    return {
      judgement: judgeOnsets([], [], tol),
      onsetsMs: [],
      toleranceMs: tol,
      usedLatencyMs: 0,
      subdivision: describeSubdivision(events),
      measurableCount: 0,
      totalEvents: 0,
    };
  }

  const rawOnsets = detectOnsets(input.samples, input.sampleRate, input.onsetOptions);
  const onsetsMs = onsetsToMs(rawOnsets);
  const expectedMs = eventsToMs(events, input.bpm);

  /*
   * 延迟补偿：没显式给就自己估。
   * 粗匹配窗口取「最小间隔的一半」——这是 rhythm-grid.estimateOffsetMs 内部
   * 也会再封顶一次，这里先传一个宽松值即可。
   */
  const coarse = beatToMs(sub, input.bpm) * 0.75;
  const usedLatencyMs =
    typeof input.latencyMs === 'number'
      ? input.latencyMs
      : estimateOffsetMs(expectedMs, onsetsMs, coarse) ?? 0;

  const judgement = judgeOnsets(expectedMs, onsetsMs, tol, usedLatencyMs);

  let measurable = 0;
  for (const e of events) if (pitchMeasurable(e, input.bpm)) measurable += 1;

  return {
    judgement,
    onsetsMs,
    toleranceMs: tol,
    usedLatencyMs,
    subdivision: describeSubdivision(events),
    measurableCount: measurable,
    totalEvents: events.length,
  };
}
