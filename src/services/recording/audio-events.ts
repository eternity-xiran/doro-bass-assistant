/**
 * 逐音符判定结果 → 音频事件（落到视频时间轴上）。
 *
 * 判定是在**录音时同步做**的：录音同时用端侧 PCM 做音高检测，
 * 每个目标音窗口结束时取一段做滑窗测频（复用陪练同一套 tuning 口径，
 * 见 services/pitch-tracker.ts）。这里只负责三件事：
 *   1. 把判定结果翻成「一处」可跳转的事件；
 *   2. 把音频时间换算到视频时间轴（用同步偏移）；
 *   3. 措辞只描述现象和可以怎么调，不写「你错了」。
 *
 * 说明：onset_early / onset_late 目前**不产出**——端侧只按音符窗口判定，
 * 拿不到可靠的起音时刻，硬判就是在编数据。
 */
import type { AudioEvent, AudioEventType } from '../../types/session';
import { toVideoMs } from './timeline';

/** 一处问题最少标这么久，否则时间轴上点不到 */
export const MIN_EVENT_WINDOW_MS = 600;
/** 同一现象间隔很短就连成一段，避免报告里刷出一长串 */
export const MERGE_GAP_MS = 500;
/** 报告里最多列这么多处，剩下的用「还有 N 处」提示，不塞满界面 */
export const MAX_AUDIO_EVENTS = 24;

/** 一次目标音窗口的判定结果（时间在**音频时间轴**上） */
export type JudgedNote = {
  startMs: number;
  endMs: number;
  /** 目标音频率，用于判断偏高/偏低 */
  targetHz: number;
  targetName: string;
  verdict: 'hit' | 'off_pitch' | 'wrong_note' | 'missed';
  /** 相对目标音的偏差音分，正=偏高；没听到时为 null */
  cents: number | null;
  /** 检测清晰度 0..1 */
  clarity: number;
};

type Verdict = { type: AudioEventType; detail: string; confidence: number } | null;

function verdictOf(note: JudgedNote): Verdict {
  const name = note.targetName;
  switch (note.verdict) {
    case 'hit':
      return null;
    case 'off_pitch': {
      const cents = note.cents ?? 0;
      return cents >= 0
        ? { type: 'pitch_high', detail: `比 ${name} 高了一点，手指松一档试试`, confidence: 0.8 }
        : { type: 'pitch_low', detail: `比 ${name} 低了一点，手指再压紧一点`, confidence: 0.8 };
    }
    case 'wrong_note':
      return { type: 'miss', detail: `这里出来的不是 ${name}，对一下指法再走一遍`, confidence: 0.7 };
    case 'missed':
    default:
      return {
        type: 'miss',
        detail: '这一段没收到能用的音，可能是没弹响，也可能是麦克风没收到，回头听一下就知道',
        confidence: 0.5,
      };
  }
}

function clampMs(ms: number, durationMs: number): number {
  const upper = durationMs > 0 ? durationMs : ms;
  if (ms < 0) return 0;
  if (ms > upper) return upper;
  return ms;
}

/**
 * 逐音符判定 → 视频时间轴上的音频事件。
 * 音频事件与姿势事件在数据结构上就没有交集，这里产出的东西只会进音频轨。
 */
export function buildAudioEvents(params: {
  notes: JudgedNote[];
  /** 音频时间轴相对视频时间轴的偏移（audioStart - videoStart） */
  syncOffsetMs: number;
  durationMs: number;
}): AudioEvent[] {
  const { notes, durationMs } = params;
  const offset = Number.isFinite(params.syncOffsetMs) ? params.syncOffsetMs : 0;
  const ordered = [...notes].sort((a, b) => a.startMs - b.startMs);

  const raw: AudioEvent[] = [];
  for (const note of ordered) {
    const issue = verdictOf(note);
    if (!issue) continue;

    const audioStart = Math.max(0, note.startMs);
    const audioEnd = Math.max(note.endMs, audioStart + MIN_EVENT_WINDOW_MS);
    const startMs = clampMs(toVideoMs(audioStart, offset), durationMs);
    const endMs = clampMs(toVideoMs(audioEnd, offset), durationMs);
    if (!(endMs > startMs)) continue;

    raw.push({
      id: '',
      startMs: Math.round(startMs),
      endMs: Math.round(endMs),
      type: issue.type,
      detail: issue.detail,
      confidence: issue.confidence,
    });
  }

  // 相邻同类问题连起来，否则报告里会刷出一堆 0.6 秒的碎片
  const merged: AudioEvent[] = [];
  for (const event of raw) {
    const prev = merged[merged.length - 1];
    if (prev && prev.type === event.type && event.startMs - prev.endMs <= MERGE_GAP_MS) {
      prev.endMs = Math.max(prev.endMs, event.endMs);
      prev.confidence = Math.max(prev.confidence, event.confidence);
      continue;
    }
    merged.push({ ...event });
  }

  return merged.slice(0, MAX_AUDIO_EVENTS).map((e, i) => ({ ...e, id: `a${i + 1}` }));
}

/** 音频事件的措辞，和姿势事件一样只描述现象，不做评判 */
export const AUDIO_EVENT_TEXT: Record<AudioEventType, string> = {
  pitch_low: '偏低',
  pitch_high: '偏高',
  miss: '没接上',
  onset_early: '抢拍',
  onset_late: '拖拍',
};

export function describeAudioEvent(event: AudioEvent): string {
  return AUDIO_EVENT_TEXT[event.type] ?? '待复盘';
}