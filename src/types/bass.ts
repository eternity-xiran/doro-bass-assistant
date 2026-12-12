/**
 * ============================================================
 * 业务数据契约（这个 App 里所有"数据长什么样"都在这里定义）
 * ============================================================
 *
 * 【为什么要单独一个文件】
 *   页面、服务、数据库三层都要用同一套结构。如果每个页面自己定义一遍，
 *   改一个字段就要改十几处，而且容易出现"页面以为是 number、库里存的是 string"这种 bug。
 *   集中定义 = 只有一个真相来源（single source of truth）。
 *
 * 【读这个文件的顺序建议】
 *   1. 先看 NoteResult —— 一个音符的判定结果，是整条链路的原子单位
 *   2. 再看 PracticeMetrics —— 一次练习汇总了哪些指标
 *   3. 再看 Lesson / PatternNote —— 用户练的"内容"是什么
 *
 * 【贯穿全文件的一条设计原则：宁可 null，不要假数】
 *   rhythmScore、avgOffsetMs、avgCentsError 这些字段都是 `number | null`。
 *   null 的含义是"这次没测量到"，而不是 0。
 *   为什么？因为 0 分和"没测"在界面上长得完全不一样 —— 前者是"你很差"，
 *   后者是"我不知道"。把没测到的显示成 0，就是在骗用户。
 */
import type { PostureCheckRecord } from './posture';

/**
 * 问题的类型。
 *
 * 【为什么用这种"字符串联合类型"而不是 enum】
 *   1. 序列化友好：存 JSON、存数据库、传 URL 参数时，它就是普通字符串，
 *      不用像 enum 那样额外做 数字↔字符串 的映射。
 *   2. 运行时零成本：enum 会编译出一个真实存在的对象，联合类型编译后什么都不剩。
 *   3. 类型检查一样严格：写成 'left_hnd'（拼错）编译期就报错。
 *
 * 【每一类的语义边界】
 *   前三类是"动作/姿势"层面的，后几类是"声音"层面的，还有两类是"不是用户的错"。
 *   这个区分很重要：报告里不能把"镜头没拍到"算成用户姿势错。
 */
export type IssueType =
  | 'left_hand'
  | 'right_hand'
  /** 需要两手一起看的问题（左手闷音 + 右手没拨到） */
  | 'both_hands'
  | 'body'
  | 'wrong_note'
  /** rush = 抢拍（比节拍早），drag = 拖拍（比节拍晚）。分开记是因为纠正方法相反 */
  | 'rush'
  | 'drag'
  | 'silence'
  /** 取景/镜头问题（AI 看不清、镜头被挪动），不属于姿势缺陷 */
  | 'camera'
  /** 环境噪音导致「没听清」：归因到环境，不算用户弹错 */
  | 'environment';

/**
 * 提醒的积极程度。
 *   severe —— 只在严重问题时出声（新手容易被打断，保守）
 *   key    —— 关键问题才提醒（默认）
 *   eager  —— 稍有偏差就提醒（适合想快速纠正的人）
 */
export type AlertLevel = 'severe' | 'key' | 'eager';

/**
 * 音准判定模式 —— 两种完全不同的"什么时候算弹对"。
 *
 *   continuous（持续监听，默认）
 *       麦克风一直在听，只要当前听到的音名等于目标音，就算命中。
 *       优点：跟着用户走，用户可以慢一点。
 *       代价：**不产出 offsetMs**（因为不知道"该在第几毫秒弹"）。
 *
 *   window（按拍窗口，旧口径）
 *       节拍器每拍打一下，只在那一拍附近的窗口里判定。
 *       优点：能算出"早了多少毫秒/晚了多少毫秒"。
 *       代价：用户不能自由节奏。
 *
 * 【为什么两种都留着】
 *   换判定口径等于换了一整套判定标准，历史分数不能直接比。
 *   保留 window 模式是为了能对照回退，也是为了那些需要测节奏的场景。
 */
export type JudgmentMode = 'continuous' | 'window';

/**
 * 一条问题记录（一次练习里可能有很多条）。
 *
 * t 用"距练习开始的秒数"而不是绝对时间戳：
 *   - 转成 `02:13` 这种界面显示很直接
 *   - 不受设备时区影响
 *   - 录像报告里可以直接对应到视频的第几秒
 */
export interface PracticeIssue {
  /** 距练习开始的秒数 */
  t: number;
  type: IssueType;
  /** 严重度，用于决定是否打断 */
  severity: 'minor' | 'major';
  /** 给用户看的一句话（不要写"检测失败"这种工程术语） */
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
 * 实时手型推断命中的规则名。
 *
 * 【重要：这些判断全部来自音频，不来自摄像头】
 *   比如 press_edge（按弦按在边缘）是从"音分偏低且抖动"推出来的；
 *   attack_late（起音晚）是从"命中时刻比节拍晚"推出来的。
 *   视觉只用于事后复核，不能用于实时 —— 拍照+上传+模型往返要几秒钟。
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
  /** 触发这条判断的音频证据（给用户看"我为什么这么说"） */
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

/**
 * 一次练习的全部量化指标。
 *
 * 【结构上的一个关键设计：它只管"有多少"，不管"是哪一次"】
 *   PracticeMetrics 描述"这一次练习的表现"，
 *   PracticeSessionRecord（下面）在它基础上加上 id / 时间 / 用户。
 *   这样拆分的好处：统计逻辑只依赖 Metrics，跟存储细节解耦。
 */
export interface PracticeMetrics {
  durationSec: number;
  targetBpm: number;
  noteHits: number;
  noteTotal: number;
  /**
   * 平均节拍偏差（毫秒）。
   * `| null` 的意思是：这次没有真实测到 offsetMs。
   * 只有 continuous 模式才会产出 offsetMs，所以 window 模式下这里必然是 null。
   */
  avgOffsetMs: number | null;
  offsetStdMs: number;
  /**
   * 旧版「扣分制」姿势分（100 起、每次 major 扣 12）。
   * 新版不再产出该字段，仅历史记录仍带值；新记录为 null。
   * 保留它的唯一原因是：老数据回显时不要报错。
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
  /** 弹对了多少比例。这个永远有值（分母是音符总数，不是"测到几个"） */
  accuracyScore: number;
  /** 节奏分。只有真实测到 offsetMs 才有值；无样本为 null（界面显示"未测量"） */
  rhythmScore: number | null;
  /** 综合分。音准有样本才有值（由 computeOverall 计算：节奏缺失时只用音准） */
  overallScore: number | null;
  issues: PracticeIssue[];
  cameraAvailable: boolean;
  /**
   * 音准数据来源 —— 这句注释是给以后接手的人看的，也是给用户看的免责说明：
   *   acoustic = 麦克风逐音听出来的（可信）
   *   tap      = 用户跟着节拍点击估出来的（不可信，别当精确值用）
   */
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

/**
 * 单个目标音符的声学检测结果 —— 整个判定链路的"原子"。
 *
 * 【MIDI 是什么】
 *   一个整数代表一个音高：69 = A4 = 440Hz，每 +1 就是高一个半音（乘 2^(1/12)）。
 *   用整数而不是频率，因为比较和存储都更简单：音高 = midi，音高差 = midi 差。
 *
 * 【cents（音分）是什么】
 *   一个半音 = 100 音分。它是**对数**刻度：+100 cents 永远是"高一个半音"，
 *   不管在低音区还是高音区。用人耳能感知的精度描述"差多少"。
 */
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
  /** 相对标准音高的偏差（音分），保留符号：正=偏高。null 表示没测到 */
  cents: number | null;
  /** 检测清晰度 0..1，低于阈值视为不可信（不是"弹错了"，是"没听清"） */
  clarity: number;
  /**
   * 四态判定 —— 这四种的区别决定了界面怎么显示，也决定了报告怎么写：
   *   hit        —— 音名正确，且音分在容差内            → 绿
   *   off_pitch  —— 音名正确，但音分偏了（按弦位置问题）→ 不上红，交给报告
   *   wrong_note —— 弹成了别的音                        → 红（真错）
   *   missed     —— 该弹没弹                            → 红（真错）
   *
   * 【为什么 off_pitch 不算错】
   *   "音名对、只是偏了几十音分"通常是按弦没按实、力度不够，属于**技巧细节**，
   *   不是"弹错了"。实时界面标红会让用户以为弹错了音，反而干扰。
   */
  verdict: 'hit' | 'off_pitch' | 'wrong_note' | 'missed';
  /**
   * 这一拍识别到的和弦（可选）。
   *
   * 与 verdict 是两条独立证据：verdict 由单音检测给出，决定这一拍的成败；
   * chord 由音级能量模板给出，只说明"这一拍听起来是什么和弦"。
   * 识别不出（窗太短、噪声、不是和弦）时就是 undefined —— 不写猜测值。
   */
  chord?: {
    name: string;
    rootPc: number;
    quality: 'maj' | 'min' | 'power';
    confidence: number;
  };
  /** 命中质量档位：持续监听模式下区分完美/不错/偏了；按拍窗口模式不产出 */
  grade?: 'perfect' | 'good' | 'loose';
  /**
   * 命中时刻相对该音符起点的偏移（毫秒），持续监听模式才有。
   * **只有它有值，节奏分才算得出来** —— 这是节奏分的唯一数据来源。
   */
  offsetMs?: number;
}

/**
 * 落库的一条练习记录 = 指标 + 身份 + 状态。
 *
 * 用 `extends` 而不是重新列一遍字段：以后给 Metrics 加字段，
 * 记录类型自动就有，不会出现"指标加了、表结构没加"的漏改。
 */
export interface PracticeSessionRecord extends PracticeMetrics {
  id: string;
  /** null = 游客（没登录时的数据隔离作用域） */
  userId: string | null;
  lessonId: string | null;
  taskTitle: string;
  /** Unix 毫秒时间戳 */
  startedAt: number;
  aiAdvice: string | null;
  /**
   * AI 点评的三态。
   * 注意它**不叫 success/fail**：pending 是"还没请求"，
   * failed 是"请求了但没成"，两者在界面上要给不同的按钮（重试 vs 等待）。
   */
  adviceStatus: 'pending' | 'done' | 'failed';
  /** 是否已同步到云端。本机永远先写，云同步是尽力而为 */
  synced: boolean;
}

/** 练习音型里的一个音（不含弦/品信息，用于生成练习卡） */
export interface DrillNote {
  /** MIDI 音高 */
  midi: number;
  name: string;
  /** 在拍序列中的位置（0-based 八分音符索引） */
  step: number;
}

/**
 * 音型中的一个音：音高 + 可选的弦号/品位。
 *
 * 为什么要带弦号和品位？
 *   同一个音高在贝斯上可能有好几个位置（比如 A2 可以在 4 弦 7 品，也可以 3 弦 2 品）。
 *   教学上必须指定位置，否则用户会按"另一个位置的 A2"，
 *   虽然音对了但手型完全不同，姿势分析会全部失效。
 */
export interface PatternNote {
  midi: number;
  name: string;
  /** 弦号：4=最粗的 E 弦 … 1=最细的 G 弦 */
  string?: number;
  /** 品位，0 为空弦 */
  fret?: number;
  /**
   * 同一拍里**同时**发声的其它音（和弦）。
   *
   * 【为什么放在 PatternNote 上，而不是把 pattern 改成二维数组】
   *   pattern 是被引擎、TAB、练习页、课程数据共同使用的扁平结构。
   *   改成 `PatternNote[][]` 会同时打断这四处，而且老课程数据全部要迁移。
   *   用可选字段表达"这一拍还有几个音一起响"：
   *     · 不写 = 单音，一行代码都不用改（现有 22 组断言照常通过）；
   *     · 写了 = 这一拍是和弦，由 chord-steps 负责展开与判定。
   *   代价是"和弦"这个概念分散在两处表达，由 services/chord-steps.ts 统一收口。
   */
  sounds?: PatternNote[];
}

/**
 * 一节课 = 讲解 + 目标 + 要练的音型。
 * 注意它是**纯数据**，不含任何逻辑 —— 所以课程内容可以整体搬到云端热更新，
 * App 只要会"读这个结构"就行。
 */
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
  /** 目标 BPM 区间（渲染成 "60–80 BPM"） */
  bpmRange: [number, number];
  /** 建议时长（分钟） */
  minutes: number;
  /** 练习音型：按拍展开的音高序列 */
  pattern: PatternNote[];
  /** 循环小节数 */
  loops: number;
  /** 曲目库条目（真实 riff 曲目），用于课程列表打标记 */
  isDrill?: boolean;
  /**
   * 主线阶段：0 上手 / 1 一把位 / 2 调性网格 / 3 节奏型 / 4 把位扩展 / 5 曲目。
   * 缺省表示尚未归类的老课，不影响渲染。
   */
  stage?: 0 | 1 | 2 | 3 | 4 | 5;
  /** main = 主线；style = 风格分支（不计入主线进度） */
  track?: 'main' | 'style';
  /** 内容出处（书名 + 页码）：备课时记的依据；缺省表示没有教材依据，是我们自己写的 */
  sourceRef?: string;
  /**
   * 这节课的调（音级 0–11，C = 0）。
   *
   * 【为什么需要】伴奏音轨是按调生成的（根音 + 五度）。以前课程基本在 A 调附近，
   * 伴奏根音就直接写死成 A；现在有 C/G/F 六个调的课，写死就会配错伴奏。
   */
  keyPc?: number;
}

/** 一个课程单元 = 若干节课（课程列表按单元分组显示） */
export interface CourseUnit {
  id: string;
  title: string;
  blurb: string;
  lessons: Lesson[];
}

/** 一条教练对话消息（本地 SQLite + 云端各存一份） */
export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  imageUrl?: string | null;
  createdAt: number;
}

/** 用户设置（存在本机 KV，不落云端） */
/**
 * 学习风格偏好。
 *
 * 只是「倾向」，不是硬约束：命中率不达标时生成器不会套风格，
 * 免得用户为了像某个风格去弹超出能力的句子、把动作练歪。
 */
export type LearningStyle = 'blues' | 'rock' | 'pop';

export interface UserSettings {
  alertLevel: AlertLevel;
  voiceOn: boolean;
  defaultBpm: number;
  dailyMinutes: number;
  /** AI 姿势检查间隔（拍数），越小观察越连续、请求压力越大 */
  postureCheckBeats: number;
  /** 是否开启每日练习提醒（设备本地通知） */
  reminderOn: boolean;
  /** 每日提醒时间（0–23 点整） */
  reminderHour: number;
  /** 学习风格偏好；null / 缺省表示没选（不偏向任何风格） */
  learningStyle?: LearningStyle | null;
  /**
   * 伴奏开关（根音 + 五度 + 鼓点）。
   * 可选：老记录里没有这个字段，缺省按"开"处理。
   */
  backingOn?: boolean;
  /** 伴奏音量 0–1；缺省 0.9（与节拍器分开放，避免盖掉咔哒声） */
  backingVolume?: number;
}

/**
 * 中断恢复草稿：练到一半退出时保存，下次进来能接着上次的速度练。
 *
 * 只存"上次练到哪、速度多少"，不存判定结果 ——
 * 因为半截的数据没有统计意义，存了反而会污染进度统计。
 */
export interface PracticeDraft {
  lessonId: string;
  taskTitle: string;
  bpm: number;
  /** 已练秒数 */
  elapsedSec: number;
  updatedAt: number;
}

/**
 * 单节课的掌握状态。
 *
 * status 是被 bestScore 和 practiceCount 推出来的，不是用户手动设的：
 *   todo → 从没练过
 *   learning → 练过但没达标
 *   mastered → 达到 MASTER_THRESHOLD（见 constants/course-data.ts）
 */
export interface LessonProgress {
  lessonId: string;
  status: 'todo' | 'learning' | 'mastered';
  bestScore: number | null;
  practiceCount: number;
}
