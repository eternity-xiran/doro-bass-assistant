/** 业务类型契约 */
import type { PostureCheckRecord } from './posture';

export type IssueType =
  | 'left_hand'
  | 'right_hand'
  /** 需要两手一起看的问题（左手闷音 + 右手没拨到） */
  | 'both_hands'
  | 'body'
  | 'wrong_note'
  | 'rush'
  | 'drag'
  | 'silence'
  /** 取景/镜头问题（AI 看不清、镜头被挪动），不属于姿势缺陷 */
  | 'camera'
  /** 环境噪音导致「没听清」：归因到环境，不算用户弹错 */
  | 'environment';

export type AlertLevel = 'severe' | 'key' | 'eager';

/**
 * 音准判定模式：
 *   continuous —— 持续监听，当前音名与目标一致即命中（默认）
 *   window     —— 按拍窗口，只在每拍的取样窗内判定（旧口径，保留用于对比回退）
 */
export type JudgmentMode = 'continuous' | 'window';

export interface PracticeIssue {
  /** 距练习开始的秒数 */
  t: number;
  type: IssueType;
  /** 严重度，用于决定是否打断 */
  severity: 'minor' | 'major';
  label: string;
  /** 抓拍图本地 uri（上传成功后替换为 CDN url） */
  frameUri?: string;
  frameUrl?: string;
  uploaded?: boolean;
}

/** 姿势观察的部位（AI 视觉点评归类结果；both_hands 用于「两手一起看」的复核结论） */
export type PosturePart = 'left_hand' | 'right_hand' | 'both_hands' | 'body';

/** 姿势严重程度：不再折算分数，仅保留便于事后矫正的定性记录 */
export type PostureSeverity = 'none' | 'minor' | 'major';

/** 一次有效 AI 姿势观察产出的严重度记录 */
export interface PostureLogEntry {
  /** 距练习开始的秒数 */
  t: number;
  part: PosturePart;
  severity: PostureSeverity;
  /** AI 原话建议（可执行动作描述） */
  label: string;
  /** 该次观察对应的抓拍图（本地 uri，同步后替换为 CDN url） */
  frameUri?: string;
}

/**
 * 实时手型推断命中的规则。
 * 这些判断全部来自端侧音频（音分偏移 / 漏音 / 起拍偏移），不经过网络与视觉模型。
 */
export type InferredRule =
  | 'press_edge'
  | 'press_power'
  | 'string_change'
  | 'neck_grip'
  | 'attack_late'
  | 'wrist_stiff';

/** 实时提示里数值字段的单位：音分 / 毫秒 / 次数 */
export type InferUnit = 'cents' | 'ms' | 'count';

/** 一条实时纠正提示：毫秒级产出，带音频证据，可直接照着改 */
export interface LivePostureHint {
  /** 距练习开始的秒数 */
  at: number;
  part: PosturePart;
  severity: 'minor' | 'major';
  /** 一句能照着做的话 */
  action: string;
  /** 触发这条判断的音频证据 */
  evidence: string;
  rule: InferredRule;
  /**
   * 触发时的实测值（语义由 unit 决定）。
   * 和 evidence 的区别：这是可计算的数字，调试面板靠它反推「阈值该卡在哪」。
   */
  measured?: number;
  /** 当时的判定线，与 measured 同单位 */
  line?: number;
  unit?: InferUnit;
}

export interface PracticeMetrics {
  durationSec: number;
  targetBpm: number;
  noteHits: number;
  noteTotal: number;
  /** 平均节拍偏差（毫秒）。只有真实测到 `offsetMs` 才有值；无样本为 null */
  avgOffsetMs: number | null;
  offsetStdMs: number;
  /**
   * 旧版「扣分制」姿势分（100 起、每次 major 扣 12）。
   * 新版不再产出该字段，仅历史记录仍带值；新记录为 null。
   */
  postureScore?: number | null;
  /** 新版姿势观察时间线（替代 postureScore） */
  postureLog?: PostureLogEntry[];
  /** 本次有效完成的 AI 姿势观察次数 */
  postureChecks?: number;
  /** 本次发现的问题条数（minor + major） */
  postureIssuesFound?: number;
  /** 其中需立即纠正（major）的条数 */
  postureMajorCount?: number;
  /** 用户主动跳过、或上一帧仍在回看而被跳过的检查次数 */
  postureSkipped?: number;
  /**
   * 逐次视觉复核明细（不含图片）：支持/不支持/看不清、时延、裁剪是否失败。
   * 只存本机，云端同步沿用既有字段，不额外加列。
   */
  postureChecksLog?: PostureCheckRecord[];
  /** 「拍照→裁剪→上传→返回」实测时延 p50（毫秒），没有样本时为 0 */
  verifyLatencyP50?: number;
  /** 同上，p95 */
  verifyLatencyP95?: number;
  accuracyScore: number;
  /** 节奏分。只有真实测到 offsetMs 才有值；无样本为 null（界面显示"未测量"） */
  rhythmScore: number | null;
  /** 综合分。音准有样本才有值 */
  overallScore: number | null;
  issues: PracticeIssue[];
  cameraAvailable: boolean;
  /** 音准数据来源：'acoustic' 为逐音符声学检测，'tap' 为跟拍估算 */
  pitchSource: 'acoustic' | 'tap';
  /** 本次使用的判定模式；历史记录缺省视为 'window' */
  judgmentMode?: JudgmentMode;
  /** 逐音符检测结果明细（仅 pitchSource='acoustic' 时有值） */
  noteResults?: NoteResult[];
  /** 平均音高偏差（音分），绝对值越小越准；无样本为 null */
  avgCentsError?: number | null;
  /** 完美命中数（偏差在收紧阈值内） */
  perfectCount?: number;
  /** 本次最佳连击（连续命中数） */
  bestStreak?: number;
}

/** 单个目标音符的声学检测结果 */
export interface NoteResult {
  /** 第几遍循环（0-based） */
  loop: number;
  /** 在音型中的索引（0-based） */
  step: number;
  /** 目标 MIDI */
  expectedMidi: number;
  expectedName: string;
  /** 实际检出 MIDI，null 表示该窗口内没听到有效音 */
  detectedMidi: number | null;
  detectedName: string | null;
  /** 相对标准音高的偏差（音分），保留符号：正=偏高 */
  cents: number | null;
  /** 检测清晰度 0..1，低于阈值视为不可信 */
  clarity: number;
  /** 判定结果 */
  verdict: 'hit' | 'off_pitch' | 'wrong_note' | 'missed';
  /** 命中质量档位：持续监听模式下区分完美/不错/偏了；按拍窗口模式不产出 */
  grade?: 'perfect' | 'good' | 'loose';
  /** 命中时刻相对该音符起点的偏移（毫秒），持续监听模式才有 */
  offsetMs?: number;
}

export interface PracticeSessionRecord extends PracticeMetrics {
  id: string;
  userId: string | null;
  lessonId: string | null;
  taskTitle: string;
  startedAt: number;
  aiAdvice: string | null;
  adviceStatus: 'pending' | 'done' | 'failed';
  synced: boolean;
}

export interface DrillNote {
  /** MIDI 音高 */
  midi: number;
  name: string;
  /** 在拍序列中的位置（0-based 八分音符索引） */
  step: number;
}

/** 音型中的一个音：音高 + 可选的弦号/品位（曲目库用于显示「4 弦 7 品」） */
export interface PatternNote {
  midi: number;
  name: string;
  /** 弦号：4=最粗的 E 弦 … 1=最细的 G 弦 */
  string?: number;
  /** 品位，0 为空弦 */
  fret?: number;
}

export interface Lesson {
  id: string;
  unitId: string;
  title: string;
  summary: string;
  /** 讲解要点 */
  points: string[];
  /** 常见错误 */
  pitfalls: string[];
  /** 配套练习任务名 */
  taskTitle: string;
  /** 目标 BPM 区间 */
  bpmRange: [number, number];
  /** 建议时长（分钟） */
  minutes: number;
  /** 练习音型：按拍展开的音高序列 */
  pattern: PatternNote[];
  /** 循环小节数 */
  loops: number;
  /** 曲目库条目（真实 riff 曲目），用于课程列表打标记 */
  isDrill?: boolean;
}

export interface CourseUnit {
  id: string;
  title: string;
  blurb: string;
  lessons: Lesson[];
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  imageUrl?: string | null;
  createdAt: number;
}

export interface UserSettings {
  alertLevel: AlertLevel;
  voiceOn: boolean;
  defaultBpm: number;
  dailyMinutes: number;
  /** 每次打开摄像头前是否弹出摆放角度引导（关闭后仅首次授权时提示一次） */
  cameraGuideOn: boolean;
  /** AI 姿势检查间隔（拍数），越小观察越连续、请求压力越大 */
  postureCheckBeats: number;
  /** 是否开启每日练习提醒（设备本地通知） */
  reminderOn: boolean;
  /** 每日提醒时间（0–23 点整） */
  reminderHour: number;
}

/** 中断恢复草稿：练到一半退出时保存，下次进来能接着上次的速度练 */
export interface PracticeDraft {
  lessonId: string;
  taskTitle: string;
  bpm: number;
  /** 已练秒数 */
  elapsedSec: number;
  updatedAt: number;
}

export interface LessonProgress {
  lessonId: string;
  status: 'todo' | 'learning' | 'mastered';
  bestScore: number | null;
  practiceCount: number;
}
