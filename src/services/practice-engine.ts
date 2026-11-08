/**
 * 陪练会话引擎：节拍引导 + 逐音符音准检测 + 录音留档。
 *
 * 能力口径（重要）：
 *   - 音准：优先使用端侧实时 PCM（expo-audio AudioStream）做逐音符基频检测，
 *     与课程 pattern 的目标 MIDI 逐个比对，得到 hit / off_pitch / wrong_note / missed；
 *     仅当实时采集不可用时才退回「跟拍命中」估算，并在快照里以 pitchSource 标注口径。
 *   - 节奏：有真实音频时按「检出音头时刻 vs 节拍网格」计算偏差；无音频时用跟拍点击估算。
 *
 * 姿势不在这里处理：抓拍复核已下线。姿势改为「录一段完整视频 → 报告里按时间轴标注」，
 * 见 services/recording/。陪练过程中不抓拍、不拍人、不弹任何姿势结论。
 */
import * as Haptics from 'expo-haptics';
import type { JudgmentMode, Lesson, NoteResult, PostureLogEntry, PracticeIssue } from '../types/bass';
import type { PitchTracker, TargetSpec, WindowSpec } from './pitch-tracker';
import { loadJudgmentMode } from './pitch-tuning';
import { storage, STORAGE_KEYS } from '../utils/storage';
import type { UserSettings } from '../types/bass';
import { computeAvgCents, computeRhythm } from './rhythm-score';

export interface EngineSnapshot {
  running: boolean;
  elapsedSec: number;
  beatIndex: number;
  lastBeatAt: number;
  /**
   * 旧版扣分制姿势分。新版不再产出（恒为 null），仅为兼容历史快照保留字段。
   * 姿势表现改由 postureLog / postureIssuesFound / postureMajorCount 描述。
   */
  postureScore: number | null;
  /** 本次姿势观察严重度时间线（替代分数） */
  postureLog: PostureLogEntry[];
  /** 有效完成的 AI 姿势观察次数 */
  postureChecks: number;
  /** 发现的问题条数（minor + major） */
  postureIssuesFound: number;
  /** 其中需立即纠正（major）的条数 */
  postureMajorCount: number;
  accuracyScore: number;
  rhythmScore: number | null;
  noteHits: number;
  noteTotal: number;
  issues: PracticeIssue[];
  /** 是否已建立实时 PCM 采集通道 */
  pitchListening: boolean;
  /** 当前音准评分口径：acoustic 为逐音符检测，tap 为跟拍估算 */
  pitchSource: 'acoustic' | 'tap';
  /** 本次使用的判定模式（仅 acoustic 口径有意义） */
  judgmentMode: JudgmentMode;
  /** 最近一次检出的音符结果（用于实时反馈） */
  lastNoteResult: NoteResult | null;
  /** 当前连击数（持续监听模式） */
  streak: number;
  /** 本次最佳连击 */
  bestStreak: number;
  /** 完美命中数 */
  perfectCount: number;
}

/** 清晰度低于此值视为「麦克风没听清」，而不是「用户没弹」 */
const NOISE_CLARITY_THRESHOLD = 0.35;

/** 连续多少次低清晰度漏音后，才提示环境噪音（避免一次偶发就打扰） */
const NOISE_MISS_THRESHOLD = 3;

export type EngineListener = (snap: EngineSnapshot) => void;

/**
 * 取景自检间隔允许范围（拍）。
 * 自检只做端侧画面突变比对（不联网、不调模型），但抓拍越频繁手机越烫、
 * 电量掉得越快，所以下限是 4 拍；32 拍约半分钟一次，足够发现镜头被挪动。
 */
const POSTURE_BEATS_RANGE: [number, number] = [4, 32];

const DEFAULT_SETTINGS: UserSettings = {
  alertLevel: 'key',
  voiceOn: true,
  defaultBpm: 60,
  dailyMinutes: 15,
  cameraGuideOn: true,
  postureCheckBeats: 8,
  reminderOn: false,
  reminderHour: 19,
};

/**
 * 读取设置并补齐新增字段。
 * localStorage 里可能是旧版本的四字段快照，直接返回会让 cameraGuideOn /
 * postureCheckBeats 变成 undefined（布尔判断与取模都会出问题）。
 */
export function loadSettings(): UserSettings {
  const raw = storage.get<Partial<UserSettings>>(STORAGE_KEYS.settings, DEFAULT_SETTINGS);
  const beats = Number(raw?.postureCheckBeats);
  const hour = Number(raw?.reminderHour);
  return {
    ...DEFAULT_SETTINGS,
    ...raw,
    cameraGuideOn: raw?.cameraGuideOn !== false,
    // 旧版本存的是 1~8 拍的「AI 观察间隔」，语义已改为「取景自检间隔」；
    // 旧值低于新下限时统一回到默认值，避免每次练习疯狂抓拍把手机拍烫
    postureCheckBeats:
      Number.isFinite(beats) && beats >= POSTURE_BEATS_RANGE[0]
        ? Math.min(POSTURE_BEATS_RANGE[1], Math.round(beats))
        : DEFAULT_SETTINGS.postureCheckBeats,
    reminderOn: raw?.reminderOn === true,
    reminderHour: Number.isFinite(hour)
      ? Math.min(23, Math.max(6, Math.round(hour)))
      : DEFAULT_SETTINGS.reminderHour,
  };
}

export function saveSettings(s: UserSettings): void {
  storage.set(STORAGE_KEYS.settings, s);
}

/**
 * 创建一次陪练会话控制器。页面持有它，负责 start/stop 与订阅快照。
 */
export class PracticeController {
  private lesson: Lesson;
  private bpm: number;
  private tracker: PitchTracker | null;
  private listeners = new Set<EngineListener>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private startedAt = 0;
  private snap: EngineSnapshot;
  private beatEvents: number[] = []; // 每次节拍的单调时间戳
  private tapEvents: number[] = []; // 用户跟拍点击的时间戳
  private alertLevel = loadSettings().alertLevel;
  /** 环境噪音归因：连续低清晰度漏音计数 */
  private lowClarityMiss = 0;
  /** 上一次环境噪音提示的时刻（秒） */
  private noiseWarnedAt = -999;
  /** 已分析到的窗口序号（按拍窗口模式） */
  private windowCursor = 0;
  /** 已喂给持续监听队列的音符序号 */
  private targetCursor = 0;
  private judgmentMode: JudgmentMode = loadJudgmentMode();

  constructor(
    lesson: Lesson,
    bpm: number,
    tracker?: PitchTracker,
  ) {
    this.lesson = lesson;
    this.bpm = Math.max(40, Math.min(180, Math.round(bpm)));
    this.tracker = tracker ?? null;
    const totalNotes = lesson.pattern.length * Math.max(1, lesson.loops);
    this.snap = {
      running: false,
      elapsedSec: 0,
      beatIndex: 0,
      lastBeatAt: 0,
      postureScore: null,
      postureLog: [],
      postureChecks: 0,
      postureIssuesFound: 0,
      postureMajorCount: 0,
      accuracyScore: 0,
      rhythmScore: null,
      noteHits: 0,
      noteTotal: totalNotes,
      issues: [],
      pitchListening: false,
      pitchSource: 'tap',
      judgmentMode: this.judgmentMode,
      lastNoteResult: null,
      streak: 0,
      bestStreak: 0,
      perfectCount: 0,
    };
  }

  subscribe(fn: EngineListener): () => void {
    this.listeners.add(fn);
    fn(this.snap);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    for (const fn of this.listeners) fn({ ...this.snap, issues: [...this.snap.issues] });
  }

  /** 记录一次用户跟拍点击（无实时音频时作为节奏/音准的辅助信号） */
  registerTap() {
    if (!this.snap.running) return;
    this.tapEvents.push(Date.now());
  }

  /** 实时 PCM 采集是否可用（由页面在启动追踪器后调用） */
  markPitchListening(on: boolean) {
    this.snap.pitchListening = on;
    this.snap.pitchSource = on ? 'acoustic' : 'tap';
    this.emit();
  }

  start() {
    if (this.snap.running) return;
    this.startedAt = Date.now();
    this.snap.running = true;
    this.snap.elapsedSec = 0;
    this.snap.beatIndex = 0;
    this.windowCursor = 0;
    this.targetCursor = 0;
    this.lowClarityMiss = 0;
    this.noiseWarnedAt = -999;
    this.alertLevel = loadSettings().alertLevel;
    this.judgmentMode = loadJudgmentMode();
    this.snap.judgmentMode = this.judgmentMode;
    this.snap.pitchSource = this.tracker?.listening ? 'acoustic' : 'tap';
    this.snap.pitchListening = !!this.tracker?.listening;
    this.emit();
    const beatMs = 60000 / this.bpm;
    this.timer = setInterval(() => {
      const now = Date.now();
      const elapsed = Math.floor((now - this.startedAt) / 1000);
      this.snap.elapsedSec = elapsed;
      this.snap.beatIndex += 1;
      this.snap.lastBeatAt = now;
      this.beatEvents.push(now);
      // 把当前拍的目标音作为实时曲线的参考音，让曲线纵轴始终表示「相对目标音的偏差」
      if (this.tracker?.listening) {
        const patternLen = Math.max(1, this.lesson.pattern.length);
        const beatIdx = Math.max(0, this.snap.beatIndex - 1);
        const target = this.lesson.pattern[beatIdx % patternLen];
        if (target) this.tracker.setReference(target.midi);
        // 运行中允许通过调试面板即时切换判定模式
        this.judgmentMode = loadJudgmentMode();
        this.snap.judgmentMode = this.judgmentMode;
        if (this.judgmentMode === 'continuous') this.feedContinuousTargets();
        else this.analyzeFinishedWindow();
      }
      // 每拍轻触觉提示（severe 级别只在强拍提示，减少打扰）
      const strongBeat = this.snap.beatIndex % 4 === 1;
      if (this.alertLevel !== 'severe' || strongBeat) {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      }
      this.syncStreak();
      this.emit();
    }, beatMs);
  }

  /** 持续监听模式：把已开始的拍对应目标音符喂给追踪器队列 */
  private feedContinuousTargets() {
    const tracker = this.tracker;
    if (!tracker?.listening) return;
    const patternLen = Math.max(1, this.lesson.pattern.length);
    const beatSec = 60 / this.bpm;
    // 当前拍已开始（beatIndex 拍已过），把序号 < beatIndex 的目标全部入队
    while (this.targetCursor < this.snap.beatIndex && this.targetCursor < this.snap.noteTotal) {
      const idx = this.targetCursor;
      const step = idx % patternLen;
      const target = this.lesson.pattern[step];
      if (!target) break;
      const spec: TargetSpec = {
        seq: idx,
        loop: Math.floor(idx / patternLen),
        step,
        midi: target.midi,
        name: target.name,
        startSec: idx * beatSec,
        durationSec: beatSec,
      };
      tracker.addTarget(spec);
      this.targetCursor += 1;
    }
  }

  /** 把追踪器的连击/完美数同步进快照 */
  private syncStreak() {
    const tracker = this.tracker;
    if (!tracker?.listening) return;
    const st = tracker.getStreak();
    this.snap.streak = st.current;
    this.snap.bestStreak = st.best;
    const last = tracker.getLastResult();
    if (last) this.snap.lastNoteResult = last;
    const results = tracker.getResults();
    this.snap.perfectCount = results.filter((r) => r.grade === 'perfect').length;
    this.snap.noteHits = results.filter((r) => r.verdict === 'hit' || r.verdict === 'off_pitch').length;
    this.snap.noteTotal = Math.max(results.length, this.snap.noteTotal > 0 ? results.length : this.snap.noteTotal);
    for (const r of results.slice(-6)) {
      if (r.verdict === 'wrong_note') {
        this.pushIssueOnce(`第 ${r.loop * this.lesson.pattern.length + r.step + 1} 个音弹成了 ${r.detectedName ?? '?'}，目标是 ${r.expectedName}`, 'wrong_note', r);
      } else if (r.verdict === 'missed') {
        // 先判断是不是「环境太吵没听清」：这类不记成用户漏音，避免冤枉人
        if (this.maybeFlagNoise(r)) continue;
        this.pushIssueOnce(`第 ${r.loop * this.lesson.pattern.length + r.step + 1} 个音没有听到`, 'silence', r);
      }
    }
    this.refreshLiveScores();
  }

  /** 同一音符只推一条问题记录，避免逐帧重复刷屏 */
  private issueKeys = new Set<string>();

  private pushIssueOnce(label: string, type: PracticeIssue['type'], r: NoteResult) {
    const key = `${r.loop}-${r.step}-${r.expectedMidi}`;
    if (this.issueKeys.has(key)) return;
    this.issueKeys.add(key);
    const t = Math.round(((r.loop * this.lesson.pattern.length + r.step) * 60) / this.bpm);
    this.pushIssue(t, type, label);
    if (type === 'wrong_note') {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
    }
  }

  /** 每个目标音符占一拍；窗口结束后再延迟半拍取样，避开攻击瞬态（按拍窗口模式） */
  private analyzeFinishedWindow() {
    const tracker = this.tracker;
    if (!tracker?.listening) return;
    const patternLen = Math.max(1, this.lesson.pattern.length);
    const beatSec = 60 / this.bpm;
    // 已完成拍数 = beatIndex - 1（当前拍尚未结束）
    const finishedBeats = this.snap.beatIndex - 1;
    while (this.windowCursor < finishedBeats && this.windowCursor < this.snap.noteTotal) {
      const idx = this.windowCursor;
      const loop = Math.floor(idx / patternLen);
      const step = idx % patternLen;
      const target = this.lesson.pattern[step];
      const spec: WindowSpec = {
        loop,
        step,
        expectedMidi: target?.midi ?? 0,
        expectedName: target?.name ?? '--',
        startSec: idx * beatSec,
        durationSec: beatSec,
      };
      let r: NoteResult;
      try {
        r = tracker.analyzeWindow(spec);
      } catch (e) {
        console.warn('[engine] 音符窗口分析失败', e);
        break;
      }
      tracker.record(r);
      this.windowCursor += 1;
      this.snap.lastNoteResult = r;
      if (r.verdict === 'hit') this.snap.noteHits += 1;
      else if (r.verdict === 'wrong_note') {
        this.pushIssue(Math.round(idx * beatSec), 'wrong_note', `第 ${idx + 1} 个音弹成了 ${r.detectedName ?? '?'}，目标是 ${r.expectedName}`);
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
      } else if (r.verdict === 'missed') {
        if (!this.maybeFlagNoise(r)) {
          this.pushIssue(Math.round(idx * beatSec), 'silence', `第 ${idx + 1} 拍没有听到有效音`);
        }
      }
      this.refreshLiveScores();
    }
  }

  /** 练习过程中滚动更新分项分，保证 UI 实时反馈 */
  private refreshLiveScores() {
    const results = this.tracker?.getResults() ?? [];
    if (results.length > 0) {
      this.snap.accuracyScore = Math.round(this.accuracyRatio(results) * 100);
      this.snap.rhythmScore = this.acousticRhythmScore(results);
    }
  }

  /**
   * 音准命中率：
   *   持续监听模式 —— hit 全计（perfect/good 满分，loose 记「音名对但偏了」按 0.8 折算），off_pitch 0.5；
   *   按拍窗口模式 —— 沿用原口径 hit 1 / off_pitch 0.5。
   */
  private accuracyRatio(results: NoteResult[]): number {
    if (results.length === 0) return 0;
    let score = 0;
    for (const r of results) {
      if (r.verdict === 'hit') score += r.grade === 'loose' ? 0.8 : 1;
      else if (r.verdict === 'off_pitch') score += 0.5;
    }
    return Math.min(1, score / results.length);
  }

  /**
   * 节奏分：只用真实测得的 offsetMs。没有样本返回 null（界面显示"未测量"），
   * 不再用 clarity 折算成毫秒——那不是在测节奏。
   */
  private acousticRhythmScore(results: NoteResult[]): number | null {
    return computeRhythm(results).score;
  }


  private pushIssue(t: number, type: PracticeIssue['type'], label: string) {
    this.snap.issues.push({ t, type, severity: type === 'wrong_note' ? 'major' : 'minor', label });
    if (this.snap.issues.length > 40) this.snap.issues.shift();
  }

  /**
   * 环境噪音归因：麦克风清晰度持续很低时，漏音更可能是「没听清」而不是「没弹对」。
   * 连续 NOISE_MISS_THRESHOLD 次后推一条 environment 提示（明确不是用户的错），
   * 同一分钟内不重复提示，避免刷屏。
   * @returns true 表示本次漏音已归因到环境，调用方不要再记成用户漏音
   */
  private maybeFlagNoise(r: NoteResult): boolean {
    if (typeof r.clarity !== 'number' || r.clarity >= NOISE_CLARITY_THRESHOLD) {
      this.lowClarityMiss = 0;
      return false;
    }
    this.lowClarityMiss += 1;
    if (this.lowClarityMiss < NOISE_MISS_THRESHOLD) return false;
    const t = Math.round(((r.loop * this.lesson.pattern.length + r.step) * 60) / this.bpm);
    if (t - this.noiseWarnedAt < 20) return true;
    this.noiseWarnedAt = t;
    this.lowClarityMiss = 0;
    this.pushIssue(
      t,
      'environment',
      '这一段背景音太吵，麦克风没听清——不是你的问题。靠近手机、关掉外放或戴上耳机再试一次',
    );
    return true;
  }

  stop(): EngineSnapshot {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.snap.running = false;
    // 持续监听模式：把仍未命中的目标音符做一次窗口兜底；按拍窗口模式：分析剩余已结束窗口
    if (this.tracker?.listening) {
      if (this.judgmentMode === 'continuous') {
        this.tracker.settlePending();
        this.syncStreak();
      } else {
        this.analyzeFinishedWindow();
      }
    }
    this.computeScores();
    this.emit();
    return { ...this.snap, issues: [...this.snap.issues] };
  }

  /** 汇总评分：有真实检出则用声学口径，否则退回跟拍估算 */
  private computeScores() {
    const results = this.tracker?.getResults() ?? [];
    if (results.length > 0 && this.tracker?.listening) {
      this.snap.pitchSource = 'acoustic';
      this.snap.judgmentMode = this.judgmentMode;
      const hits = results.filter((r) => r.verdict === 'hit').length;
      this.snap.noteHits = hits + results.filter((r) => r.verdict === 'off_pitch').length;
      this.snap.noteTotal = results.length;
      this.snap.perfectCount = results.filter((r) => r.grade === 'perfect').length;
      const st = this.tracker.getStreak();
      this.snap.streak = st.current;
      this.snap.bestStreak = st.best;
      this.snap.accuracyScore = Math.round(Math.max(20, Math.min(100, this.accuracyRatio(results) * 100)));
      this.snap.rhythmScore = this.acousticRhythmScore(results);
      return;
    }

    // 退回跟拍估算口径
    this.snap.pitchSource = 'tap';
    const beats = this.beatEvents.length;
    const taps = this.tapEvents.length;
    let offsetSum = 0;
    let matched = 0;
    for (const tap of this.tapEvents) {
      let best = Infinity;
      for (const b of this.beatEvents) {
        const d = Math.abs(tap - b);
        if (d < best) best = d;
      }
      if (best < 400) {
        matched += 1;
        offsetSum += best;
      }
    }
    const coverage = beats > 0 ? Math.min(1, taps / beats) : 0;
    const avgOffset = matched > 0 ? offsetSum / matched : 500;
    const offsetFactor = Math.max(0, 1 - avgOffset / 400);
    this.snap.rhythmScore = Math.round(Math.max(30, Math.min(100, coverage * offsetFactor * 100)));
    this.snap.noteHits = Math.min(this.snap.noteTotal, matched);
    const accRatio = this.snap.noteTotal > 0 ? this.snap.noteHits / this.snap.noteTotal : 0;
    this.snap.accuracyScore = Math.round(Math.max(20, Math.min(100, accRatio * 100)));
  }

  getSnapshot(): EngineSnapshot {
    return { ...this.snap, issues: [...this.snap.issues] };
  }

  /** 逐音符检测明细（声学口径时有值） */
  get noteResults(): NoteResult[] {
    return this.tracker?.getResults() ?? [];
  }

  /** 平均音高偏差（音分）：无样本为 null，不显示假精度 */
  get avgCentsError(): number | null {
    return computeAvgCents(this.noteResults);
  }

  /** 平均节拍偏差（毫秒）：声学口径只取真实 offsetMs，跟拍口径取实际点击偏移；无样本为 null */
  get avgOffsetMs(): number | null {
    const results = this.tracker?.getResults() ?? [];
    if (results.length > 0 && this.snap.pitchSource === 'acoustic') {
      return computeRhythm(results).avgOffsetMs;
    }
    if (this.tapEvents.length === 0) return null;
    let sum = 0;
    let n = 0;
    for (const tap of this.tapEvents) {
      let best = Infinity;
      for (const b of this.beatEvents) {
        const d = Math.abs(tap - b);
        if (d < best) best = d;
      }
      if (best < 400) {
        sum += best;
        n += 1;
      }
    }
    return n > 0 ? Math.round(sum / n) : 0;
  }

  dispose() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.listeners.clear();
  }
}
