/**
 * 录音时同步判定音准：按目标音窗口逐个分析 PCM，产出逐音符判定。
 *
 * 与姿势那条链路**完全独立**：
 *   - 这里只碰麦克风，不碰相机、不碰画面；
 *   - 姿势在录像结束后由 analyze.ts 抽帧分析，两者只在报告页用同一个时间轴对齐。
 *
 * 判定口径直接复用陪练的 `usePitchTracker.analyzeWindow`（同一套 tuning、同一套
 * 滑窗测频），避免出现「陪练说准、复盘说偏」两套标准。
 *
 * 麦克风是共享资源：录音器已经占着麦克风，这里再开一路 PCM 采集在部分机型上会失败。
 * 失败时**不拖累录制**——本次只标注「音准不判」，录像与姿势分析照常。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { usePitchTracker } from '../services/pitch-tracker';
import type { JudgedNote } from '../services/recording/audio-events';
import type { Lesson } from '../types/bass';

/** 轮询间隔：判定不赶时间，120ms 足够 */
const TICK_MS = 120;
/** 一个窗口结束后再等这么久才分析，保证窗口内的 PCM 已经进了缓冲 */
const SETTLE_MS = 220;
/** 一次录像最多判这么多个音，超出就不再加 */
const MAX_JUDGED_NOTES = 240;

export type NoteWindow = {
  index: number;
  loop: number;
  step: number;
  midi: number;
  name: string;
  /** 相对录音开头（音频时间轴） */
  startMs: number;
  endMs: number;
};

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * 把曲目的音型按 BPM 展开成一个个音符窗口（每个音占一拍）。
 * 不在这里做节奏摇摆、附点等细分：宁可少判，也不要拿错的网格去判人家。
 */
export function planNoteWindows(lesson: Lesson, bpm: number): NoteWindow[] {
  const pattern = Array.isArray(lesson.pattern) ? lesson.pattern : [];
  if (pattern.length === 0) return [];

  const beatMs = 60_000 / Math.max(30, bpm);
  const loops = Math.min(Math.max(1, Math.round(lesson.loops || 1)), 16);
  const windows: NoteWindow[] = [];

  for (let loop = 0; loop < loops; loop += 1) {
    for (let step = 0; step < pattern.length; step += 1) {
      if (windows.length >= MAX_JUDGED_NOTES) return windows;
      const index = windows.length;
      windows.push({
        index,
        loop,
        step,
        midi: pattern[step].midi,
        name: pattern[step].name,
        startMs: index * beatMs,
        endMs: (index + 1) * beatMs,
      });
    }
  }
  return windows;
}

export type RecordingJudgeResult = {
  notes: JudgedNote[];
  unavailableReason: string | null;
};

export function useRecordingJudge() {
  const tracker = usePitchTracker();
  const windowsRef = useRef<NoteWindow[]>([]);
  const judgedRef = useRef<JudgedNote[]>([]);
  const nextRef = useRef(0);
  /** 音频起点 → 追踪器起点的差值，换算成音频时间轴用 */
  const deltaRef = useRef(0);
  const trackerStartAtRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const reasonRef = useRef<string | null>(null);
  const [listening, setListening] = useState(false);
  const [unavailableReason, setUnavailableReason] = useState<string | null>(null);

  const clearTimer = () => {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
  };

  /** 把已经结束、且缓冲里数据足够的窗口判掉 */
  const judgeDue = useCallback(
    (trackerElapsedMs: number) => {
      const windows = windowsRef.current;
      while (nextRef.current < windows.length) {
        const win = windows[nextRef.current];
        if (win.endMs + SETTLE_MS > trackerElapsedMs) break;
        nextRef.current += 1;

        const result = tracker.analyzeWindow({
          loop: win.loop,
          step: win.step,
          expectedMidi: win.midi,
          expectedName: win.name,
          startSec: win.startMs / 1000,
          durationSec: (win.endMs - win.startMs) / 1000,
        });

        judgedRef.current.push({
          startMs: win.startMs + deltaRef.current,
          endMs: win.endMs + deltaRef.current,
          targetHz: midiToHz(win.midi),
          targetName: win.name,
          verdict: result.verdict,
          cents: result.cents,
          clarity: result.clarity,
        });
      }
    },
    [tracker],
  );

  /**
   * 开始判定。audioStartMs 是录音器开始录音的系统时刻，
   * 用来把追踪器自己的时间轴换算回音频时间轴。
   */
  const start = useCallback(
    async (lesson: Lesson | null, bpm: number, audioStartMs: number): Promise<boolean> => {
      clearTimer();
      judgedRef.current = [];
      nextRef.current = 0;
      reasonRef.current = null;
      setUnavailableReason(null);
      windowsRef.current = lesson ? planNoteWindows(lesson, bpm) : [];

      if (windowsRef.current.length === 0) {
        const reason = '没有选曲目，这次不判音准，只分析姿势。';
        reasonRef.current = reason;
        setUnavailableReason(reason);
        setListening(false);
        return false;
      }

      tracker.reset();
      const ok = await tracker.start();
      if (!ok) {
        const reason = '麦克风同时在录音，拿不到分析用的音频帧。这次只分析姿势，音准不判。';
        reasonRef.current = reason;
        setUnavailableReason(reason);
        setListening(false);
        return false;
      }

      trackerStartAtRef.current = Date.now();
      deltaRef.current = Math.max(0, trackerStartAtRef.current - audioStartMs);
      setListening(true);

      timerRef.current = setInterval(() => {
        judgeDue(Date.now() - trackerStartAtRef.current);
      }, TICK_MS);
      return true;
    },
    [judgeDue, tracker],
  );

  /** 停止判定，返回这次攒下的逐音符结果（时间已换算到音频时间轴） */
  const stop = useCallback((): RecordingJudgeResult => {
    clearTimer();
    if (trackerStartAtRef.current > 0) {
      judgeDue(Date.now() - trackerStartAtRef.current);
    }
    tracker.stop();
    setListening(false);
    return { notes: judgedRef.current.slice(), unavailableReason: reasonRef.current };
  }, [judgeDue, tracker]);

  /** 页面卸载时必须把音频流停掉，否则麦克风一直被占着 */
  useEffect(() => {
    return () => {
      clearTimer();
      try {
        tracker.stop();
      } catch {
        // 已经停了
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { start, stop, listening, unavailableReason };
}