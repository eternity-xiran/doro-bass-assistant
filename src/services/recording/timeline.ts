/**
 * 时间轴纯逻辑：同步偏移、标记位置、练习卡循环状态机。
 *
 * 这里全部是纯函数，不碰 React、不碰播放器、不碰存储，
 * 目的是让「点 02:13 是否真的跳到 02:13」这种判断能在 Node 里被测出来，
 * 而不是靠肉眼在真机上看。
 */
import {
  DRILL_MAX_MS,
  DRILL_MIN_MS,
  DRILL_REPS,
  SYNC_TOLERANCE_MS,
  type Drill,
} from '../../types/session';

/** 两条音轨各自启动，offset = 音频起点 - 视频起点。正值表示音频比视频早开始 */
export function computeSyncOffset(audioStartMs: number, videoStartMs: number): number {
  if (!Number.isFinite(audioStartMs) || !Number.isFinite(videoStartMs)) return 0;
  return Math.round(audioStartMs - videoStartMs);
}

export function isSyncFailed(offsetMs: number): boolean {
  return Math.abs(offsetMs) > SYNC_TOLERANCE_MS;
}

/** 把音频时间轴上的时刻换算到视频时间轴（事件最终都要落在视频时间轴上） */
export function toVideoMs(audioMs: number, offsetMs: number): number {
  if (!Number.isFinite(audioMs)) return 0;
  return Math.max(0, Math.round(audioMs - offsetMs));
}

export function clampMs(ms: number, durationMs: number): number {
  if (!Number.isFinite(ms) || ms < 0) return 0;
  if (durationMs > 0 && ms > durationMs) return Math.round(durationMs);
  return Math.round(ms);
}

/** 标记在轨道上的横向位置（0–100），越界一律夹住，绝不产生负宽度 */
export function markerPercent(ms: number, durationMs: number): number {
  if (!(durationMs > 0) || !Number.isFinite(ms)) return 0;
  const p = (ms / durationMs) * 100;
  if (!Number.isFinite(p)) return 0;
  return Math.min(100, Math.max(0, p));
}

/** 标记宽度（0–100），最短给 0.3% 以免细到看不见；单点事件用 0.3% */
export function markerWidthPercent(startMs: number, endMs: number, durationMs: number): number {
  if (!(durationMs > 0)) return 0.3;
  const w = ((endMs - startMs) / durationMs) * 100;
  if (!Number.isFinite(w) || w <= 0) return 0.3;
  return Math.min(100 - markerPercent(startMs, durationMs), Math.max(0.3, w));
}

/** 点标记要跳到哪里：保留原值（这就是验收里「误差」的来源），只夹到合法区间 */
export function nextSeekTarget(eventStartMs: number, durationMs: number): number {
  return clampMs(eventStartMs, durationMs);
}

/**
 * 练习卡循环段：以事件为中心取 3–5 秒，并夹在视频范围内。
 * 事件本身超过 5 秒时按 5 秒取，事件不足 3 秒时向两侧补到 3 秒。
 */
export function buildDrillWindow(
  startMs: number,
  endMs: number,
  durationMs: number,
): { startMs: number; endMs: number } {
  const raw = Math.max(0, endMs - startMs);
  const targetLen = Math.min(DRILL_MAX_MS, Math.max(DRILL_MIN_MS, raw));
  const center = (startMs + endMs) / 2;
  let s = Math.round(center - targetLen / 2);
  let e = s + targetLen;
  if (s < 0) {
    s = 0;
    e = targetLen;
  }
  if (durationMs > 0 && e > durationMs) {
    e = Math.round(durationMs);
    s = Math.max(0, e - targetLen);
  }
  return { startMs: s, endMs: e };
}

export type DrillLoop = {
  startMs: number;
  endMs: number;
  totalReps: number;
  repsDone: number;
  done: boolean;
};

export type DrillTick = {
  loop: DrillLoop;
  /** 需要回跳到的位置；null 表示不需要动播放器 */
  seekToMs: number | null;
  finished: boolean;
};

export function startDrillLoop(startMs: number, endMs: number, reps: number = DRILL_REPS): DrillLoop {
  return {
    startMs,
    endMs,
    totalReps: Math.max(1, Math.round(reps)),
    repsDone: 0,
    done: false,
  };
}

/**
 * 每次播放器时间更新时喂当前时间，判断这一段是否播完、要不要回到起点。
 * 第三遍播完即结束，不会无限循环。
 */
export function advanceDrillLoop(loop: DrillLoop, currentMs: number): DrillTick {
  if (loop.done) return { loop, seekToMs: null, finished: true };
  if (!Number.isFinite(currentMs) || currentMs < loop.endMs) {
    return { loop, seekToMs: null, finished: false };
  }
  const repsDone = loop.repsDone + 1;
  if (repsDone >= loop.totalReps) {
    return { loop: { ...loop, repsDone, done: true }, seekToMs: null, finished: true };
  }
  return { loop: { ...loop, repsDone }, seekToMs: loop.startMs, finished: false };
}

/** 给事件生成一张练习卡：窗口夹在 3–5 秒，遍数固定 3 */
export function drillForEvent(params: {
  id: string;
  eventId: string;
  startMs: number;
  endMs: number;
  durationMs: number;
  bpm: number;
  instruction: string;
  reps?: number;
}): Drill {
  const win = buildDrillWindow(params.startMs, params.endMs, params.durationMs);
  return {
    id: params.id,
    eventId: params.eventId,
    startMs: win.startMs,
    endMs: win.endMs,
    bpm: params.bpm,
    instruction: params.instruction,
    reps: params.reps ?? DRILL_REPS,
  };
}