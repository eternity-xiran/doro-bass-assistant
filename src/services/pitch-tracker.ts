/**
 * 端侧实时音准检测：基于 expo-audio 的 AudioStream（原生 PCM 帧回调）+ 自相关基频估计。
 *
 * 两条使用路径共用同一套采集与测频逻辑：
 *   1. usePitchTracker —— 陪练用。PCM 累积成环形缓冲，每个目标音符窗口结束后
 *      取窗口中后段（避开拨弦瞬态与上一音残留）分段测频，判定 hit / off_pitch / wrong_note / missed；
 *      同时按固定节拍输出逐帧读数，供实时曲线显示「听没听到、准不准」。
 *   2. useLivePitch —— 调音器用。持续输出以参考音为中心的偏差读数，灵敏度取调音专用值。
 *
 * ⚠️ Web 预览兼容：expo-audio 的 Web 实现里 useAudioStream 直接返回
 * `{ stream: null, isStreaming: false }`（见 build/AudioStream.web.js），
 * 因此这里必须做空值保护并额外尝试 getUserMedia 兜底；两路都不可用时
 * start() 返回 false，上层自动退回「跟拍估算」口径并在复盘里如实标注。
 */
import { useEffect, useRef, useState } from 'react';
import { useAudioStream } from 'expo-audio';
import type { AudioStreamBuffer } from 'expo-audio';
import { centsDiff, detectPitch, freqToMidi, midiToName } from '../utils/pitch';
import { chordName, detectChord } from './chord-detect';
import { TUNER_TUNING, loadJudgmentMode, loadTuning } from './pitch-tuning';
import { compareFrame } from './pitch-shadow';
import type { JudgmentMode, NoteResult } from '../types/bass';

const RING_SECONDS = 6;
/** 实时读数节流间隔（毫秒），约每秒 10 次，够画曲线又不至于频繁重渲染 */
const LIVE_TICK_MS = 100;
/** 实时读数的滑动窗长度（秒） */
const LIVE_WINDOW_SEC = 0.25;

/** 逐帧实时测频读数 */
export interface LiveReading {
  /** 检出频率，null 表示这一段时间没听到有效音 */
  freq: number | null;
  /** 相对参考音的偏差音分（正=偏高） */
  cents: number | null;
  /** 自相关清晰度 0..1 */
  clarity: number;
  /** 是否检出了音高 */
  voiced: boolean;
}

interface FrameOptions {
  /** 单帧长度（毫秒） */
  frameMs: number;
  /** 相邻帧重叠率，缺省 0.5 */
  hopRatio?: number;
  /** 静音门限 RMS */
  minRms: number;
  /** 清晰度下限，低于此值视为未检出 */
  minClarity: number;
  /** 有效帧占比低于此值视为没听到，缺省 0.2 */
  missRatio?: number;
  /** 参考 MIDI，用于换算音分 */
  referenceMidi: number;
}

/**
 * 对一段 PCM 做滑窗分段测频并汇总为一次读数。
 * 逐音符窗口分析与调音器共用，保证两处口径一致。
 */
function analyzeFrames(samples: Float32Array, rate: number, o: FrameOptions): LiveReading {
  const analysisLen = Math.min(samples.length, Math.floor(rate * (o.frameMs / 1000)));
  if (analysisLen < 512) return { freq: null, cents: null, clarity: 0, voiced: false };

  const hop = Math.max(1, Math.floor(analysisLen * (o.hopRatio ?? 0.5)));
  let frames = 0;
  let voiced = 0;
  const freqs: number[] = [];
  const clarities: number[] = [];

  for (let pos = 0; pos + analysisLen <= samples.length; pos += hop) {
    const frame = samples.subarray(pos, pos + analysisLen);
    frames += 1;
    let sumSq = 0;
    for (let i = 0; i < frame.length; i++) sumSq += frame[i] * frame[i];
    if (Math.sqrt(sumSq / frame.length) < o.minRms) continue;
    const r = detectPitch(frame, rate, 28, 900);
    // 影子对照：同一帧再跑一遍 pitchy，只记账，不影响下面的判定与分数
    compareFrame(frame, rate, r.freq);
    if (!r.freq || r.clarity < o.minClarity) continue;
    voiced += 1;
    freqs.push(r.freq);
    clarities.push(r.clarity);
  }

  const clarity = clarities.length > 0 ? clarities.reduce((a, b) => a + b, 0) / clarities.length : 0;
  if (frames === 0 || voiced / frames < (o.missRatio ?? 0.2)) {
    return { freq: null, cents: null, clarity, voiced: false };
  }

  // 取中位数：偶尔一帧被八度误判不会污染结果
  const sorted = [...freqs].sort((a, b) => a - b);
  const medianFreq = sorted[Math.floor(sorted.length / 2)];
  return {
    freq: medianFreq,
    cents: Math.round(centsDiff(freqToMidi(medianFreq), o.referenceMidi)),
    clarity,
    voiced: true,
  };
}

interface RingMeta {
  writeAt: number;
  total: number;
  rate: number;
  cap: number;
}

type WebCapture = { ctx: AudioContext | null; stream: MediaStream | null; node: ScriptProcessorNode | null };

/** 从环形缓冲尾部取最近 n 个采样点（线性化，便于交给测频函数） */
function tail(ring: Float32Array, meta: RingMeta, n: number): Float32Array {
  const win = Math.min(meta.total, n);
  const out = new Float32Array(win);
  const from = meta.writeAt - win;
  for (let i = 0; i < win; i++) out[i] = ring[((from + i) % meta.cap + meta.cap) % meta.cap];
  return out;
}

function teardownWeb(w: WebCapture): void {
  try {
    w.node?.disconnect();
  } catch {}
  try {
    w.stream?.getTracks().forEach((t) => t.stop());
  } catch {}
  try {
    void w.ctx?.close();
  } catch {}
}

/**
 * 调音器用的持续测频 hook：自建采集通道，每 100ms 输出一次读数。
 * 与陪练的逐音符检测互斥使用（同一时间只有一处在采集麦克风）。
 */
export function useLivePitch(referenceMidi: number, enabled: boolean) {
  const ringRef = useRef<Float32Array>(new Float32Array(48000 * 2));
  const metaRef = useRef<RingMeta>({ writeAt: 0, total: 0, rate: 48000, cap: 48000 * 2 });
  const webRef = useRef<WebCapture>({ ctx: null, stream: null, node: null });
  const [reading, setReading] = useState<LiveReading>({ freq: null, cents: null, clarity: 0, voiced: false });
  const [listening, setListening] = useState(false);

  const push = (buffer: AudioStreamBuffer) => {
    const view = new Float32Array(buffer.data);
    const ch = Math.max(1, buffer.channels || 1);
    const meta = metaRef.current;
    if (buffer.sampleRate && buffer.sampleRate !== meta.rate) {
      meta.rate = buffer.sampleRate;
      meta.cap = Math.max(2048, Math.floor(meta.rate * 2));
      ringRef.current = new Float32Array(meta.cap);
      meta.writeAt = 0;
      meta.total = 0;
    }
    const ring = ringRef.current;
    for (let i = 0; i < view.length; i += ch) {
      ring[meta.writeAt] = view[i];
      meta.writeAt = (meta.writeAt + 1) % meta.cap;
      meta.total += 1;
    }
  };

  const native = useAudioStream({ sampleRate: 48000, channels: 1, encoding: 'float32', onBuffer: push });
  const stream = native.stream as unknown as { start?: () => Promise<void>; stop?: () => void } | null;

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    let startedNative = false;

    const boot = async () => {
      let ok = false;
      if (stream?.start) {
        try {
          await stream.start();
          startedNative = true;
          ok = true;
        } catch (e) {
          console.warn('[tuner] 原生音频流启动失败，尝试 Web 采集', e);
        }
      }
      if (!ok) {
        const gvc = (globalThis as { navigator?: { mediaDevices?: unknown } }).navigator?.mediaDevices as
          | { getUserMedia?: (c: MediaStreamConstraints) => Promise<MediaStream> }
          | undefined;
        const AudioCtxCtor = (globalThis as { AudioContext?: typeof AudioContext }).AudioContext;
        if (gvc?.getUserMedia && AudioCtxCtor) {
          try {
            const ms = await gvc.getUserMedia({ audio: true });
            if (cancelled) {
              ms.getTracks().forEach((t) => t.stop());
              return;
            }
            const ctx = new AudioCtxCtor();
            const source = ctx.createMediaStreamSource(ms);
            const node = ctx.createScriptProcessor(2048, 1, 1);
            node.onaudioprocess = (e: AudioProcessingEvent) => {
              const input = e.inputBuffer.getChannelData(0);
              const meta = metaRef.current;
              meta.rate = ctx.sampleRate;
              const cap = Math.max(2048, Math.floor(ctx.sampleRate * 2));
              if (meta.cap !== cap) {
                meta.cap = cap;
                ringRef.current = new Float32Array(cap);
                meta.writeAt = 0;
                meta.total = 0;
              }
              const ring = ringRef.current;
              for (let i = 0; i < input.length; i++) {
                ring[meta.writeAt] = input[i];
                meta.writeAt = (meta.writeAt + 1) % cap;
                meta.total += 1;
              }
            };
            source.connect(node);
            node.connect(ctx.destination);
            webRef.current = { ctx, stream: ms, node };
            ok = true;
          } catch (e) {
            console.warn('[tuner] Web 音频采集失败', e);
          }
        }
      }
      if (cancelled) return;
      setListening(ok);
      if (!ok) return;

      timer = setInterval(() => {
        const meta = metaRef.current;
        const samples = tail(ringRef.current, meta, Math.floor(meta.rate * LIVE_WINDOW_SEC));
        if (samples.length < 512) return;
        setReading(
          analyzeFrames(samples, meta.rate, {
            frameMs: TUNER_TUNING.frameMs,
            hopRatio: TUNER_TUNING.hopRatio,
            minRms: TUNER_TUNING.minRms,
            minClarity: TUNER_TUNING.minClarity,
            missRatio: TUNER_TUNING.missRatio,
            referenceMidi,
          }),
        );
      }, LIVE_TICK_MS);
    };

    if (enabled) void boot();
    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
      if (startedNative) {
        try {
          stream?.stop?.();
        } catch {}
      }
      teardownWeb(webRef.current);
      webRef.current = { ctx: null, stream: null, node: null };
      setListening(false);
      setReading({ freq: null, cents: null, clarity: 0, voiced: false });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, referenceMidi, stream]);

  return { reading, listening };
}

export interface WindowSpec {
  loop: number;
  step: number;
  expectedMidi: number;
  expectedName: string;
  /** 窗口起点（相对追踪器启动的秒数） */
  startSec: number;
  /** 窗口时长（秒） */
  durationSec: number;
}

/** 持续监听模式待判定队列中的一个目标音符 */
interface PendingNote {
  seq: number;
  loop: number;
  step: number;
  expectedMidi: number;
  expectedName: string;
  /** 该音符在节拍网格上的起点（秒） */
  startSec: number;
  /** 该音符的时值上限（秒），超过仍未匹配即判漏 */
  deadlineSec: number;
}

/** 引擎每拍喂给追踪器的目标音符信息 */
export interface TargetSpec {
  seq: number;
  loop: number;
  step: number;
  midi: number;
  name: string;
  /** 该音符起点（相对追踪器启动的秒数） */
  startSec: number;
  /** 该音符时值（秒） */
  durationSec: number;
}

/** 持续监听模式的连击统计 */
export interface StreakState {
  current: number;
  best: number;
}

/** 陪练页实时曲线的一个采样点 */
export interface LivePoint {
  /** 相对追踪器启动的秒数 */
  t: number;
  /** 相对当前目标音的偏差音分，null 表示没听到 */
  cents: number | null;
  clarity: number;
  voiced: boolean;
}

const EMPTY_LIVE: LiveReading = { freq: null, cents: null, clarity: 0, voiced: false };

/**
 * 陪练用追踪器：建立一次 PCM 采集，之后由引擎按拍驱动窗口分析与实时读数。
 */
export function usePitchTracker() {
  const ringRef = useRef<Float32Array>(new Float32Array(48000 * RING_SECONDS));
  const metaRef = useRef<RingMeta>({ writeAt: 0, total: 0, rate: 48000, cap: 48000 * RING_SECONDS });
  const resultsRef = useRef<NoteResult[]>([]);
  const activeRef = useRef(false);
  const originRef = useRef(0);
  const lastTickRef = useRef(0);
  const refMidiRef = useRef(0);
  const pointsRef = useRef<LivePoint[]>([]);
  const liveRef = useRef<LiveReading>(EMPTY_LIVE);
  const webRef = useRef<WebCapture>({ ctx: null, stream: null, node: null });
  /** 持续监听模式：待判定队列 + 连击计数 */
  const pendingRef = useRef<PendingNote[]>([]);
  const streakRef = useRef<StreakState>({ current: 0, best: 0 });
  const modeRef = useRef<JudgmentMode>(loadJudgmentMode());
  const lastResultRef = useRef<NoteResult | null>(null);

  const push = (buffer: AudioStreamBuffer) => {
    const view = new Float32Array(buffer.data);
    const ch = Math.max(1, buffer.channels || 1);
    const meta = metaRef.current;
    // 实际采样率以硬件回传为准，变化时重建环形缓冲
    if (buffer.sampleRate && buffer.sampleRate !== meta.rate) {
      meta.rate = buffer.sampleRate;
      meta.cap = Math.max(2048, Math.floor(meta.rate * RING_SECONDS));
      ringRef.current = new Float32Array(meta.cap);
      meta.writeAt = 0;
      meta.total = 0;
    }
    const ring = ringRef.current;
    for (let i = 0; i < view.length; i += ch) {
      ring[meta.writeAt] = view[i];
      meta.writeAt = (meta.writeAt + 1) % meta.cap;
      meta.total += 1;
    }
    // 随帧节流出实时读数：不依赖页面定时器，采集到多少算多少
    if (!activeRef.current) return;
    const nowSec = (Date.now() - originRef.current) / 1000;
    if (nowSec - lastTickRef.current < LIVE_TICK_MS / 1000) return;
    lastTickRef.current = nowSec;
    const tuning = loadTuning();
    const samples = tail(ring, meta, Math.floor(meta.rate * LIVE_WINDOW_SEC));
    if (samples.length < 512) return;
    const reading = analyzeFrames(samples, meta.rate, {
      frameMs: tuning.frameMs,
      hopRatio: tuning.hopRatio,
      minRms: tuning.minRms,
      minClarity: tuning.minClarity,
      missRatio: tuning.missRatio,
      referenceMidi: refMidiRef.current,
    });
    liveRef.current = reading;
    pointsRef.current.push({ t: nowSec, cents: reading.cents, clarity: reading.clarity, voiced: reading.voiced });
    if (pointsRef.current.length > 120) pointsRef.current.shift();
    // 持续监听模式：拿到稳定音高后立刻与队首目标比对，命中即消耗该音符
    if (modeRef.current === 'continuous') matchContinuous(nowSec, reading);
  };

  /**
   * 持续监听判定（移植网页版口径）：只要当前听到的音名 == 目标音名就立即命中，
   * 按偏差分三档（≤perfectCents 完美 / ≤goodCents 不错 / 更大记「音名对但偏了」）。
   * 超出该音符时值仍未匹配 → missed 且连击清零。
   */
  const matchContinuous = (nowSec: number, reading: LiveReading) => {
    // 先清理已超时未匹配的音符
    let expired = pendingRef.current.filter((p) => nowSec > p.deadlineSec);
    if (expired.length > 0) {
      pendingRef.current = pendingRef.current.filter((p) => nowSec <= p.deadlineSec);
      for (const p of expired) {
        streakRef.current.current = 0;
        recordResult({
          loop: p.loop,
          step: p.step,
          expectedMidi: p.expectedMidi,
          expectedName: p.expectedName,
          detectedMidi: null,
          detectedName: null,
          cents: null,
          clarity: reading.clarity,
          verdict: 'missed',
        });
      }
    }
    if (!reading.voiced || reading.freq == null || pendingRef.current.length === 0) return;

    const medianMidi = freqToMidi(reading.freq);
    const rounded = Math.round(medianMidi);
    const target = pendingRef.current[0];
    const cents = Math.round(centsDiff(medianMidi, target.expectedMidi));
    const gap = Math.abs(rounded - target.expectedMidi);
    const tuning = loadTuning();

    if (gap !== 0) {
      // 弹成了别的音名：记 wrong_note，该音符消耗掉，连击清零
      pendingRef.current.shift();
      streakRef.current.current = 0;
      recordResult({
        loop: target.loop,
        step: target.step,
        expectedMidi: target.expectedMidi,
        expectedName: target.expectedName,
        detectedMidi: rounded,
        detectedName: midiToName(rounded),
        cents,
        clarity: reading.clarity,
        verdict: 'wrong_note',
        offsetMs: Math.round((nowSec - target.startSec) * 1000),
      });
      return;
    }

    const absCents = Math.abs(cents);
    const grade: NoteResult['grade'] =
      absCents <= tuning.perfectCents ? 'perfect' : absCents <= tuning.goodCents ? 'good' : 'loose';
    pendingRef.current.shift();
    streakRef.current.current += 1;
    if (streakRef.current.current > streakRef.current.best) streakRef.current.best = streakRef.current.current;
    recordResult({
      loop: target.loop,
      step: target.step,
      expectedMidi: target.expectedMidi,
      expectedName: target.expectedName,
      detectedMidi: rounded,
      detectedName: midiToName(rounded),
      cents,
      clarity: reading.clarity,
      verdict: 'hit',
      grade,
      offsetMs: Math.round((nowSec - target.startSec) * 1000),
    });
  };

  const recordResult = (r: NoteResult) => {
    resultsRef.current.push(r);
    if (resultsRef.current.length > 400) resultsRef.current.shift();
    lastResultRef.current = r;
  };

  const native = useAudioStream({ sampleRate: 48000, channels: 1, encoding: 'float32', onBuffer: push });
  const stream = native.stream as unknown as { start?: () => Promise<void>; stop?: () => void } | null;

  useEffect(() => {
    return () => {
      teardownWeb(webRef.current);
      webRef.current = { ctx: null, stream: null, node: null };
    };
  }, []);

  const slice = (startSample: number, endSample: number): Float32Array => {
    const meta = metaRef.current;
    const from = Math.max(0, Math.floor(startSample));
    const to = Math.min(meta.total, Math.floor(endSample));
    const n = Math.max(0, to - from);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = ringRef.current[(from + i) % meta.cap];
    return out;
  };

  /** Web 兜底：用 getUserMedia + ScriptProcessor 采单声道 PCM 写入同一环形缓冲 */
  const startWebFallback = async (): Promise<boolean> => {
    const gvc = (globalThis as { navigator?: { mediaDevices?: unknown } }).navigator?.mediaDevices as
      | { getUserMedia?: (c: MediaStreamConstraints) => Promise<MediaStream> }
      | undefined;
    if (!gvc?.getUserMedia) return false;
    const AudioCtxCtor = (globalThis as { AudioContext?: typeof AudioContext }).AudioContext;
    if (!AudioCtxCtor) return false;
    try {
      const ms = await gvc.getUserMedia({ audio: true });
      const ctx = new AudioCtxCtor();
      const source = ctx.createMediaStreamSource(ms);
      const node = ctx.createScriptProcessor(2048, 1, 1);
      node.onaudioprocess = (e: AudioProcessingEvent) => {
        const input = e.inputBuffer.getChannelData(0);
        const meta = metaRef.current;
        meta.rate = ctx.sampleRate;
        if (meta.cap !== Math.max(2048, Math.floor(ctx.sampleRate * RING_SECONDS))) {
          meta.cap = Math.max(2048, Math.floor(ctx.sampleRate * RING_SECONDS));
          ringRef.current = new Float32Array(meta.cap);
          meta.writeAt = 0;
          meta.total = 0;
        }
        const ring = ringRef.current;
        for (let i = 0; i < input.length; i++) {
          ring[meta.writeAt] = input[i];
          meta.writeAt = (meta.writeAt + 1) % meta.cap;
          meta.total += 1;
        }
      };
      source.connect(node);
      node.connect(ctx.destination);
      webRef.current = { ctx, stream: ms, node };
      return true;
    } catch (e) {
      console.warn('[pitch] Web 音频采集兜底失败', e);
      return false;
    }
  };

  /** 分析一个目标音符窗口并记录结果（按拍窗口模式 / 持续监听模式的超时兜底） */
  const analyzeWindow = (spec: WindowSpec): NoteResult => {
    const base = {
      loop: spec.loop,
      step: spec.step,
      expectedMidi: spec.expectedMidi,
      expectedName: spec.expectedName,
    };
    const meta = metaRef.current;
    // 每次分析都重读，保证面板改参后立即生效（storage 有快照缓存，开销可忽略）
    const tuning = loadTuning();
    const mk = (
      detectedMidi: number | null,
      cents: number | null,
      clarity: number,
      verdict: NoteResult['verdict'],
    ): NoteResult => ({
      ...base,
      detectedMidi,
      detectedName: detectedMidi == null ? null : midiToName(detectedMidi),
      cents,
      clarity,
      verdict,
    });

    if (!activeRef.current || meta.total < 512) return mk(null, null, 0, 'missed');

    const startSample = Math.floor(spec.startSec * meta.rate);
    const endSample = Math.floor((spec.startSec + spec.durationSec) * meta.rate);
    // 跳过窗口前段（拨弦攻击 + 上一音余振），最多取 450ms
    const winFrom = startSample + Math.floor((endSample - startSample) * tuning.windowSkipRatio);
    const winTo = Math.min(endSample, winFrom + Math.floor(meta.rate * 0.45));
    const samples = slice(winFrom, winTo);

    /*
     * 顺手判一次和弦。
     *
     * 音频就在手边，不需要为它单独开一条采集链路。两点纪律：
     *   ① 判不出来就是 undefined —— 窗短于 300ms、静音、不是和弦，都不写猜测值；
     *   ② 它只作为附加信息挂在结果上，**不参与 verdict**，
     *      所以单音判定口径一个字都没变。
     */
    const chordHit = detectChord(samples, meta.rate);
    const reading = analyzeFrames(samples, meta.rate, {
      frameMs: tuning.frameMs,
      hopRatio: tuning.hopRatio,
      minRms: tuning.minRms,
      minClarity: tuning.minClarity,
      missRatio: tuning.missRatio,
      referenceMidi: spec.expectedMidi,
    });

    const withChord = (r: NoteResult): NoteResult =>
      chordHit
        ? {
            ...r,
            chord: {
              name: chordName(chordHit),
              rootPc: chordHit.rootPc,
              quality: chordHit.quality,
              confidence: chordHit.confidence,
            },
          }
        : r;

    if (!reading.voiced || reading.freq == null) return withChord(mk(null, null, reading.clarity, 'missed'));

    const medianMidi = freqToMidi(reading.freq);
    const rounded = Math.round(medianMidi);
    const cents = Math.round(centsDiff(medianMidi, spec.expectedMidi));
    const gap = Math.abs(rounded - spec.expectedMidi);
    const verdict: NoteResult['verdict'] =
      gap === 0 && Math.abs(cents) <= tuning.hitCents ? 'hit' : gap === 0 ? 'off_pitch' : 'wrong_note';
    return withChord(mk(rounded, cents, reading.clarity, verdict));
  };

  /**
   * 引擎每拍调用一次：把该拍的目标音符加入待判定队列（持续监听模式）。
   * 队列里同一目标只保留一份，一拍内弹两个音时第一个匹配即消耗，第二个不会重复计分。
   */
  const addTarget = (t: TargetSpec) => {
    modeRef.current = loadJudgmentMode();
    if (modeRef.current !== 'continuous') return;
    if (pendingRef.current.some((p) => p.seq === t.seq)) return;
    pendingRef.current.push({
      seq: t.seq,
      loop: t.loop,
      step: t.step,
      expectedMidi: t.midi,
      expectedName: t.name,
      startSec: t.startSec,
      deadlineSec: t.startSec + t.durationSec,
    });
    if (pendingRef.current.length > 16) pendingRef.current.shift();
  };

  /**
   * 收尾/超时兜底：对仍未被持续监听命中的音符做一次窗口分析，
   * 保证「确实弹了但识别稍慢」的音符不会被直接记成漏音。
   */
  const settlePending = (): NoteResult[] => {
    const out: NoteResult[] = [];
    for (const p of pendingRef.current) {
      const r = analyzeWindow({
        loop: p.loop,
        step: p.step,
        expectedMidi: p.expectedMidi,
        expectedName: p.expectedName,
        startSec: p.startSec,
        durationSec: p.deadlineSec - p.startSec,
      });
      recordResult(r);
      if (r.verdict === 'hit' || r.verdict === 'off_pitch') {
        streakRef.current.current += 1;
        if (streakRef.current.current > streakRef.current.best) streakRef.current.best = streakRef.current.current;
      } else {
        streakRef.current.current = 0;
      }
      out.push(r);
    }
    pendingRef.current = [];
    return out;
  };

  return {
    /** 是否已建立真实 PCM 采集通道 */
    get listening(): boolean {
      return activeRef.current;
    },
    /** 当前判定模式（每次读取重取，面板切换后即时生效） */
    get mode(): JudgmentMode {
      return loadJudgmentMode();
    },
    /**
     * 已写入环形缓冲的样本总数。
     *
     * 用途：`start()` 返回 true 只说明"底层流起来",不代表真有数据进来。
     * 某些机型上流能启动但一帧都不回调，这时判定会全是 missed，
     * 界面上却没有任何提示——比启动失败更难排查。调用方据此在启动后
     * 过一会儿回读一次，仍是 0 就说明"接上了但没水"。
     */
    capturedSamples: (): number => metaRef.current.total,
        start: async (): Promise<boolean> => {
      if (activeRef.current) return true;
      let ok = false;
      if (stream?.start) {
        try {
          await stream.start();
          ok = true;
        } catch (e) {
          console.warn('[pitch] 原生音频流启动失败，尝试 Web 采集', e);
        }
      }
      if (!ok) ok = await startWebFallback();
      activeRef.current = ok;
      if (ok) {
        originRef.current = Date.now();
        lastTickRef.current = 0;
      } else {
        console.warn('[pitch] 实时音准采集不可用，本次练习将退回跟拍估算');
      }
      return ok;
    },
    stop: () => {
      try {
        stream?.stop?.();
      } catch (e) {
        console.warn('[pitch] 停止音频流失败', e);
      }
      teardownWeb(webRef.current);
      webRef.current = { ctx: null, stream: null, node: null };
      activeRef.current = false;
    },
    analyzeWindow,
    addTarget,
    settlePending,
    record: (r: NoteResult) => {
      resultsRef.current.push(r);
      if (resultsRef.current.length > 400) resultsRef.current.shift();
      lastResultRef.current = r;
    },
    getResults: (): NoteResult[] => resultsRef.current,
    /** 最近一次产出的判定结果（持续监听模式下由命中/错音/漏音即时更新） */
    getLastResult: (): NoteResult | null => lastResultRef.current,
    /** 连击状态：current 供陪练页显示，best 供复盘记录 */
    getStreak: (): StreakState => ({ ...streakRef.current }),
    /** 引擎每拍调用一次，更新实时读数的参考音 */
    setReference: (midi: number) => {
      refMidiRef.current = midi;
    },
    /** 最近若干秒的实时读数序列，供曲线绘制 */
    getLivePoints: (): LivePoint[] => pointsRef.current,
    /** 最新一次实时读数 */
    getLiveReading: (): LiveReading => liveRef.current,
    reset: () => {
      resultsRef.current = [];
      pointsRef.current = [];
      liveRef.current = EMPTY_LIVE;
      refMidiRef.current = 0;
      pendingRef.current = [];
      streakRef.current = { current: 0, best: 0 };
      lastResultRef.current = null;
      modeRef.current = loadJudgmentMode();
      metaRef.current.writeAt = 0;
      metaRef.current.total = 0;
      originRef.current = Date.now();
      lastTickRef.current = 0;
    },
  };
}

export type PitchTracker = ReturnType<typeof usePitchTracker>;
