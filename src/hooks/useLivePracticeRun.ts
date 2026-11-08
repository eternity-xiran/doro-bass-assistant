/**
 * 实时练习引擎：节拍器自由走，练习进度跟着用户走。
 *
 * 规则（对应需求）：
 *   - 弹对 → 绿，前进；
 *   - 弹成别的音 → 红，前进（这是唯一会被标红的实时结果）；
 *   - 弹对了但有音分偏差 → 不上色，前进（交给报告）；
 *   - 什么都不弹 → **暂停**，节拍器与计时都停，界面提示"开始弹即继续"，不记成错误；
 *   - 用户回退重弹 → 关掉当前尝试段，从指定音符重新开始，计入一次中断。
 *
 * 判定口径复用 `usePitchTracker.analyzeWindow`，与陪练/录像同一套滑窗测频，
 * 避免出现"实时说准、报告说偏"的两套标准。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Haptics from 'expo-haptics';
import { usePitchTracker } from '../services/pitch-tracker';
import { planNoteWindows } from './useRecordingJudge';
import {
  appendResult,
  classifyLiveVerdict,
  createAttempt,
  summarizeRun,
  type Attempt,
  type LiveVerdict,
  type NoteState,
  type RunSummary,
} from '../services/recording/live-run';
import type { Lesson, NoteResult } from '../types/bass';

export type LivePhase = 'idle' | 'running' | 'paused' | 'done';

export type LiveRunOptions = {
  lesson: Lesson | null;
  bpm: number;
  /** 一小节几拍，用于把轨道切成小节 */
  barBeats?: number;
};

const TICK_MS = 120;
/** 一个音符窗口结束后再等这么久才分析，保证 PCM 已经进缓冲（与录像判定一致） */
const SETTLE_MS = 220;
/** 连续多少个窗口没听到声音就判定用户停了 */
const PAUSE_AFTER_SILENT_WINDOWS = 3;
/** 判定"有声音"的最低清晰度，低于它与静音同义 */
const ONSET_CLARITY = 0.5;

export type LiveRunHandle = {
  phase: LivePhase;
  /** 当前等待用户弹的音符（绝对序号） */
  index: number;
  total: number;
  states: NoteState[];
  /** 最近一次判定结果，用于闪一下绿/红 */
  lastVerdict: LiveVerdict;
  /** 最近一次判定的音符序号；-1 表示还没有 */
  lastJudgedIndex: number;
  interruptions: number;
  attempts: Attempt[];
  summary: RunSummary;
  /** 当前所在小节（0-based） */
  currentBar: number;
  start: () => Promise<boolean>;
  stop: () => void;
  /** 回到某个音符重新弹（点轨道上的格子） */
  rewindTo: (index: number) => void;
};

export function useLivePracticeRun({
  lesson,
  bpm,
  barBeats = 4,
}: LiveRunOptions): LiveRunHandle {
  const tracker = usePitchTracker();

  const windows = useMemo(
    () => (lesson ? planNoteWindows(lesson, bpm) : []),
    [lesson, bpm],
  );
  const total = windows.length;

  const beatMs = 60_000 / Math.max(30, bpm);
  const windowMs = beatMs;

  const [phase, setPhase] = useState<LivePhase>('idle');
  const [index, setIndex] = useState(0);
  const [states, setStates] = useState<NoteState[]>(() => new Array(total).fill('pending'));
  const [lastVerdict, setLastVerdict] = useState<LiveVerdict>('none');
  const [lastJudgedIndex, setLastJudgedIndex] = useState(-1);
  const [attempts, setAttempts] = useState<Attempt[]>([]);

  const indexRef = useRef(0);
  const attemptsRef = useRef<Attempt[]>([]);
  const currentAttemptRef = useRef<Attempt | null>(null);
  const windowStartRef = useRef(0);
  const silentRef = useRef(0);
  const phaseRef = useRef<LivePhase>('idle');
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const aliveRef = useRef(true);

  const summary = useMemo(() => summarizeRun(attempts), [attempts]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      if (timerRef.current) clearInterval(timerRef.current);
      try {
        tracker.stop();
      } catch {
        // 已经停了
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setPhaseSafe = (next: LivePhase) => {
    phaseRef.current = next;
    if (aliveRef.current) setPhase(next);
  };

  const closeAttempt = (reason: Attempt['endReason'], atIndex?: number) => {
    const attempt = currentAttemptRef.current;
    if (!attempt) return;
    const closed: Attempt = {
      ...attempt,
      endReason: reason,
      ...(atIndex != null ? { endedAtIndex: atIndex } : {}),
    };
    if (closed.noteCount > 0) {
      attemptsRef.current = [...attemptsRef.current, closed];
      if (aliveRef.current) setAttempts(attemptsRef.current);
    }
    currentAttemptRef.current = null;
  };

  const openAttempt = (startIndex: number) => {
    currentAttemptRef.current = createAttempt(attemptsRef.current.length, startIndex);
  };

  /** 判定当前音符；返回是否推进了游标 */
  const judgeCurrent = useCallback(
    (nowMs: number) => {
      const current = indexRef.current;
      if (current >= total) return false;
      const win = windows[current];
      if (!win) return false;
      // 窗口还没走完，继续等
      if (nowMs - windowStartRef.current < windowMs + SETTLE_MS) return false;

      const result: NoteResult = tracker.analyzeWindow({
        loop: win.loop,
        step: win.step,
        expectedMidi: win.midi,
        expectedName: win.name,
        startSec: windowStartRef.current / 1000,
        durationSec: windowMs / 1000,
      });

      // 没弹：不记错，累计静音；达到阈值就暂停
      if (result.verdict === 'missed') {
        silentRef.current += 1;
        if (silentRef.current >= PAUSE_AFTER_SILENT_WINDOWS) {
          closeAttempt('interrupted', current);
          setPhaseSafe('paused');
        } else {
          // 还在等同一个音，重置窗口继续听
          windowStartRef.current = nowMs;
        }
        return false;
      }

      silentRef.current = 0;
      const verdict = classifyLiveVerdict(result);
      if (!currentAttemptRef.current) openAttempt(current);
      currentAttemptRef.current = appendResult(
        currentAttemptRef.current as Attempt,
        current,
        result,
      );

      if (aliveRef.current) {
        setLastVerdict(verdict);
        setLastJudgedIndex(current);
        setStates((prev) => {
          const next = [...prev];
          next[current] = verdict === 'green' ? 'hit' : verdict === 'red' ? 'wrong' : 'ignored';
          return next;
        });
      }

      const nextIndex = current + 1;
      indexRef.current = nextIndex;
      windowStartRef.current = nowMs;
      if (aliveRef.current) setIndex(nextIndex);

      if (nextIndex >= total) {
        closeAttempt('completed');
        setPhaseSafe('done');
        return true;
      }
      return true;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [total, windows, windowMs, tracker],
  );

  /** 暂停中：一旦听到稳定的起音就继续 */
  const tryResume = useCallback(() => {
    const reading = tracker.getLiveReading();
    if (!reading.voiced || reading.clarity < ONSET_CLARITY) return;
    openAttempt(indexRef.current);
    silentRef.current = 0;
    windowStartRef.current = Date.now();
    setPhaseSafe('running');
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tracker]);

  const start = useCallback(async (): Promise<boolean> => {
    if (total === 0) return false;
    indexRef.current = 0;
    attemptsRef.current = [];
    currentAttemptRef.current = null;
    silentRef.current = 0;
    if (aliveRef.current) {
      setAttempts([]);
      setIndex(0);
      setStates(new Array(total).fill('pending'));
      setLastVerdict('none');
      setLastJudgedIndex(-1);
    }
    tracker.reset();
    const ok = await tracker.start();
    if (!ok) {
      setPhaseSafe('idle');
      return false;
    }
    openAttempt(0);
    windowStartRef.current = Date.now();
    setPhaseSafe('running');

    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = setInterval(() => {
      if (!aliveRef.current) return;
      if (phaseRef.current === 'running') judgeCurrent(Date.now());
      else if (phaseRef.current === 'paused') tryResume();
    }, TICK_MS);
    return true;
  }, [total, tracker, judgeCurrent, tryResume]);

  const stop = useCallback(() => {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
    closeAttempt('stopped');
    try {
      tracker.stop();
    } catch {
      // 已停
    }
    setPhaseSafe('done');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tracker]);

  const rewindTo = useCallback(
    (target: number) => {
      const next = Math.max(0, Math.min(total - 1, Math.round(target)));
      closeAttempt('rewound', next);
      indexRef.current = next;
      silentRef.current = 0;
      windowStartRef.current = Date.now();
      openAttempt(next);
      if (aliveRef.current) {
        setIndex(next);
        setStates((prev) => {
          const out = [...prev];
          // 回到这里：后面全部重置成未判定，但历史仍留在 attempts 里（报告以最后一次为准）
          for (let i = next; i < out.length; i += 1) out[i] = 'pending';
          return out;
        });
        setLastVerdict('none');
      }
      if (phaseRef.current === 'done') setPhaseSafe('running');
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [total],
  );

  const currentBar = total > 0 ? Math.floor(Math.min(index, total - 1) / barBeats) : 0;

  return {
    phase,
    index,
    total,
    states,
    lastVerdict,
    lastJudgedIndex,
    interruptions: summary.interruptions,
    attempts,
    summary,
    currentBar,
    start,
    stop,
    rewindTo,
  };
}
