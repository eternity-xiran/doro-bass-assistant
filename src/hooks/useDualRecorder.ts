/**
 * 双路录制：静音录像 + 独立录音，两路各自启动、各自停止。
 *
 * 关键约束（来自任务书）：
 *   - 视频静音：走 `CameraView mute` 属性，录像不带音轨；
 *   - 录音独立：先开录音再开相机，让麦克风先拿到资源；
 *   - 不倒计时完就悄悄降级：录不出来就报错，不改成「录带音频的视频」；
 *   - 到点自动停：以 MAX_RECORDING_MS 为上限，同时交给 recordAsync 的 maxDuration 兜底。
 *
 * 麦克风冲突检测是**真实可观测**的：每 500ms 看一次录音时长是否还在增长，
 * 连续约 3 秒不增长就判定录音被打断，直接停并按失败处理。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { CameraView } from 'expo-camera';
import * as Haptics from 'expo-haptics';
import {
  RecordingPresets,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
} from 'expo-audio';
import { MAX_RECORDING_MS } from '../types/session';
import { computeSyncOffset } from '../services/recording/timeline';

export type DualRecorderPhase = 'idle' | 'countdown' | 'recording' | 'ready' | 'error';

export type DualRecording = {
  videoUri: string;
  audioUri: string;
  videoStartMs: number;
  audioStartMs: number;
  syncOffsetMs: number;
  durationMs: number;
};

const COUNTDOWN_STEPS = 3;
/** 录音时长连续多少个采样不增长就判定被打断（500ms 一采样，约 3 秒） */
const STALL_TICKS = 6;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function useDualRecorder(cameraRef: RefObject<CameraView | null>) {
  const recorder = useAudioRecorder({ ...RecordingPresets.HIGH_QUALITY });
  const recorderState = useAudioRecorderState(recorder);

  const [phase, setPhase] = useState<DualRecorderPhase>('idle');
  const [countdown, setCountdown] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [result, setResult] = useState<DualRecording | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [micStalled, setMicStalled] = useState(false);

  const aliveRef = useRef(true);
  const activeRef = useRef(false);
  const audioStartRef = useRef(0);
  const videoStartRef = useRef(0);
  const startAtRef = useRef(0);
  const videoUriRef = useRef<string | null>(null);
  const videoErrorRef = useRef<string | null>(null);
  const lastDurationRef = useRef(0);
  const stalledTicksRef = useRef(0);
  /** recordAsync 的 Promise：finish 时直接 await，不再靠猜时间轮询 */
  const recordPromiseRef = useRef<Promise<unknown> | null>(null);

  /** 卸载时也要能停到两路：finish 定义在后面，用 ref 指过去 */
  const finishRef = useRef<() => void>(() => {});

  useEffect(
    () => () => {
      aliveRef.current = false;
      // 之前这里只置 aliveRef=false，相机与录音会继续占着：
      // 录制中按返回键 → 再进页面报"相机没有准备好"，只能重启 App。
      try {
        finishRef.current();
      } catch (e) {
        console.warn('[recording] 卸载时停止录制失败', e);
      }
    },
    [],
  );

  /** 停两路、收文件。任何一路拿不到都按失败处理，不静默降级 */
  const finish = useCallback(async () => {
    if (!activeRef.current) return;
    activeRef.current = false;
    const durationMs = Math.max(0, Math.min(MAX_RECORDING_MS, Date.now() - startAtRef.current));

    try {
      await cameraRef.current?.stopRecording();
    } catch (e) {
      console.warn('[recording] 停止录像异常', e);
    }

    // 等 recordAsync 的返回落地。
    // 之前只轮询 3 秒：大文件写索引（moov）超过 3 秒就会被判成「没有拿到视频」，
    // 而录像其实是好的。现在直接 await 那个 Promise，给 15 秒上限。
    const pending = recordPromiseRef.current;
    if (pending) {
      await Promise.race([pending.catch(() => undefined), sleep(15_000)]);
    }
    // 兜底：万一 Promise 已被丢弃，再短轮询一次
    for (let i = 0; i < 10 && !videoUriRef.current && !videoErrorRef.current; i += 1) {
      await sleep(100);
    }

    let audioUri: string | null = null;
    try {
      await recorder.stop();
      audioUri = recorder.uri ?? null;
    } catch (e) {
      console.warn('[recording] 停止录音异常', e);
    }

    // 卸载中：两路已经停了，不要再 setState（会把已卸载组件写脏）
    if (!aliveRef.current) return;

    setElapsedMs(durationMs);
    const videoUri = videoUriRef.current;
    if (!videoUri) {
      setPhase('error');
      setError(videoErrorRef.current ?? '没有拿到视频文件，可能录像被系统中断。');
      return;
    }
    if (!audioUri) {
      setPhase('error');
      setError('没有拿到录音文件。可能是录像占用了麦克风：请先关掉相机，单独试一次录音确认麦克风正常。');
      return;
    }

    setResult({
      videoUri,
      audioUri,
      videoStartMs: videoStartRef.current,
      audioStartMs: audioStartRef.current,
      syncOffsetMs: computeSyncOffset(audioStartRef.current, videoStartRef.current),
      durationMs,
    });
    setError(null);
    setPhase('ready');
  }, [cameraRef, recorder]);

  // 让卸载 effect 能调到最新的 finish
  finishRef.current = () => {
    void finish();
  };

  /** 倒计时结束 → 同一时刻启动两路 */
  const start = useCallback(async (onAudioStart?: (audioStartMs: number) => void) => {
    if (activeRef.current) return;
    aliveRef.current = true;
    setError(null);
    setMicStalled(false);
    setResult(null);
    setElapsedMs(0);
    videoUriRef.current = null;
    videoErrorRef.current = null;
    lastDurationRef.current = 0;
    stalledTicksRef.current = 0;
    setPhase('countdown');

    for (let step = COUNTDOWN_STEPS; step >= 1; step -= 1) {
      if (!aliveRef.current) return;
      setCountdown(step);
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
      await sleep(1000);
    }
    if (!aliveRef.current) return;
    setCountdown(0);

    try {
      await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: true });
      await recorder.prepareToRecordAsync();
    } catch (e) {
      setPhase('error');
      setError(`麦克风没有准备好：${e instanceof Error ? e.message : String(e)}`);
      return;
    }

    // 先开录音：让麦克风先拿资源，再让相机进录像
    audioStartRef.current = Date.now();
    recorder.record();
    // 音频已经真正开录，把起点交出去：音准判定要用它把时间轴对齐到录音而不是页面点击时刻
    onAudioStart?.(audioStartRef.current);

    const camera = cameraRef.current;
    if (!camera) {
      try {
        await recorder.stop();
      } catch (e) {
        console.warn('[recording] 回滚录音失败', e);
      }
      setPhase('error');
      setError('相机没有准备好，请返回后重新进入。');
      return;
    }

    videoStartRef.current = Date.now();
    startAtRef.current = Date.now();
    activeRef.current = true;
    setPhase('recording');

    recordPromiseRef.current = camera
      .recordAsync({ maxDuration: Math.round(MAX_RECORDING_MS / 1000) })
      .then((res) => {
        if (res?.uri) videoUriRef.current = res.uri;
        return res;
      })
      .catch((e: unknown) => {
        videoErrorRef.current = `录像中断：${e instanceof Error ? e.message : String(e)}`;
        console.warn('[recording] recordAsync 异常', e);
        return undefined;
      });
  }, [cameraRef, recorder]);

  /** 计时 + 到点自动停 */
  useEffect(() => {
    if (phase !== 'recording') return;
    const timer = setInterval(() => {
      const elapsed = Date.now() - startAtRef.current;
      setElapsedMs(Math.min(elapsed, MAX_RECORDING_MS));
      if (elapsed >= MAX_RECORDING_MS) void finish();
    }, 200);
    return () => clearInterval(timer);
  }, [phase, finish]);

  /** 麦克风冲突检测：录音时长不涨 = 录音被打断 */
  useEffect(() => {
    if (phase !== 'recording') return;
    const duration = recorderState.durationMillis;
    if (recorderState.isRecording && duration > lastDurationRef.current + 100) {
      lastDurationRef.current = duration;
      stalledTicksRef.current = 0;
      return;
    }
    stalledTicksRef.current += 1;
    if (stalledTicksRef.current >= STALL_TICKS) {
      stalledTicksRef.current = 0;
      setMicStalled(true);
      setError(
        '录音时长停止增长，麦克风很可能被录像占用。已停止录制：请先关掉相机，单独录一次确认麦克风正常，再回来重试。',
      );
      void finish();
    }
  }, [phase, recorderState.durationMillis, recorderState.isRecording, finish]);

  const reset = useCallback(() => {
    activeRef.current = false;
    videoUriRef.current = null;
    videoErrorRef.current = null;
    lastDurationRef.current = 0;
    stalledTicksRef.current = 0;
    setResult(null);
    setError(null);
    setMicStalled(false);
    setElapsedMs(0);
    setCountdown(0);
    setPhase('idle');
  }, []);

  return {
    phase,
    countdown,
    elapsedMs,
    result,
    error,
    micStalled,
    start,
    finish,
    reset,
    maxDurationMs: MAX_RECORDING_MS,
  };
}