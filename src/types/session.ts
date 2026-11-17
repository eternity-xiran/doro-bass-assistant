/**
 * 双轨录像复盘的数据契约。
 *
 * 一条录像会产生两份互相独立的结果：音频可复盘点、姿势可复盘点。
 * 两者在同一个视频时间轴上各占一条标记轨，但**永远不合并成一条结论**——
 * 音频问题只在音频列表里，姿势问题只在姿势列表里。
 *
 * 时间一律用「相对视频开头的毫秒」(ms)，不用秒，避免 0.5 秒误差被取整吃掉。
 */

/** 单次录像上限：3 分钟，和录制页的自动停止时间一致 */
export const MAX_RECORDING_MS = 180_000;
/** 音视频同步容差：超过这个值就判同步失败，必须在界面上明说 */
export const SYNC_TOLERANCE_MS = 500;
/** 练习卡循环段的最短/最长时长 */
export const DRILL_MIN_MS = 3_000;
export const DRILL_MAX_MS = 5_000;
/** 练习卡默认循环遍数 */
export const DRILL_REPS = 3;

export type AudioEventType = 'pitch_low' | 'pitch_high' | 'miss' | 'onset_early' | 'onset_late';

export type AudioEvent = {
  id: string;
  startMs: number;
  endMs: number;
  type: AudioEventType;
  detail: string;
  confidence: number;
};

export type PosturePart = 'left_hand' | 'right_hand' | 'body';

/**
 * 这一段画面是怎么被抽出来的：
 *   event    = 对着某个音频可复盘点前后各一秒取的，用来回答「弹错那一下手在干什么」；
 *   baseline = 全片均匀铺底的几张，用来发现「一直存在」的姿势问题，与某一次错误无关。
 * 两者在报告页分开展示，绝不合并成同一条结论。
 */
export type PostureWindow = 'event' | 'baseline';

export type PostureEvent = {
  id: string;
  startMs: number;
  endMs: number;
  part: PosturePart;
  /** 机器可读的动作标签，例如 wrist_angle_small / thumb_over_neck */
  label: string;
  confidence: number;
  /** 这一结论建立在几帧连续观察上（1 = 单帧，最弱）；报告页要如实写出来 */
  frameCount?: number;
  /** 看不清时置 true，不要硬判；必须给出原因 */
  unclear: boolean;
  unclearReason?: string;
  thumbnailUrl?: string;
  /**
   * posture = 真的姿势问题；frame = 画面本身的问题（手不在框里等）。
   * 两者在报告页分开展示，画面问题不算「你哪里做错了」。
   */
  kind?: 'posture' | 'frame';
  /** 这一段对齐到哪个音频可复盘点；baseline 段没有 */
  relatedAudioEventId?: string;
  /** 抽帧来源；缺省视为 baseline（历史数据） */
  window?: PostureWindow;
};

/* ---------------- 逐帧视觉标签（MediaPipe 形状，先由视觉模型填） ---------------- */

/** 左/右手腕角度：small = 塌陷，large = 过度外翻 */
export type WristState = 'small' | 'neutral' | 'large' | 'unknown';
/** 拇指位置：over_neck = 扣住琴颈，behind_neck = 贴琴颈背面（正确） */
export type ThumbState = 'over_neck' | 'behind_neck' | 'neutral' | 'unknown';
export type ShoulderState = 'shrugged' | 'relaxed' | 'unknown';
export type TorsoState = 'leaning' | 'upright' | 'unknown';

/**
 * 一帧画面的姿势标签。
 * 字段结构刻意照着关键点语义来命名，将来换成端侧/服务端 MediaPipe 时，
 * 只要把关键点映射成同一个结构，上层合段逻辑与 UI 都不用改。
 */
export type FramePostureLabel = {
  /** 这一帧对应的视频时刻（ms） */
  tMs: number;
  /** 两只手是否都在画面里；false 时下面的手部字段一律视为未知 */
  handsInFrame: boolean;
  rightHand: { wrist: WristState; thumb: ThumbState };
  leftHand: { wrist: WristState; thumb: ThumbState };
  body: { shoulder: ShoulderState; torso: TorsoState };
  /** 0..1，模型自评；低于阈值不单独成段 */
  confidence: number;
  unclear: boolean;
  unclearReason?: string;
};

/** 一帧的完整分析产物（含缩略图地址） */
export type PostureFrame = {
  index: number;
  tMs: number;
  thumbnailUrl?: string;
  /** null 表示这一帧没拿到可用标签（超时/解析失败），不能当成「没问题」 */
  label: FramePostureLabel | null;
  /** 这一帧是为哪个音频可复盘点取的；baseline 帧没有 */
  audioEventId?: string;
  /** 抽帧来源；缺省视为 baseline */
  window?: PostureWindow;
};

export type Drill = {
  id: string;
  eventId: string;
  startMs: number;
  endMs: number;
  bpm: number;
  instruction: string;
  reps: number;
};

/** mock = 示例数据（服务端分析未接入）；real = 真实分析产物 */
export type ReportSource = 'mock' | 'real';

export type SessionReport = {
  sessionId: string;
  /**
   * 视频地址。**签名 URL 只有 1 小时有效期**，所以它只适合"刚生成就打开"这一条路径；
   * 落库后必须靠 `videoPath` 重新签发，不能把这个字段当长期地址用。
   */
  videoUrl: string;
  /** 私有桶里的对象路径（`{userId}/{sessionId}/video.mp4`）。有它就能随时重新签名 */
  videoPath?: string;
  durationMs: number;
  /** 音频时间轴相对视频时间轴的偏移（audioStart - videoStart） */
  syncOffsetMs: number;
  audioEvents: AudioEvent[];
  postureEvents: PostureEvent[];
  drills: Drill[];
  /** 报告页据此显示「示例数据」横幅，mock 绝不冒充真实结果 */
  source: ReportSource;
  /** |syncOffsetMs| > 500 时为 true */
  syncFailed: boolean;
  /**
   * 音频到底有没有被判过。
   * unavailable 时必须写明原因（例如麦克风被录像占用），
   * 绝不能画成「没有音频问题」。
   */
  audioStatus: 'judged' | 'unavailable';
  audioStatusReason?: string;
  /** 抽出来的帧及其标签；报告页用它画胶片条和「画面问题」区 */
  frames?: PostureFrame[];
};

export type JobStatus = 'queued' | 'processing' | 'done' | 'failed';

export type RecordingJob = {
  id: string;
  status: JobStatus;
  source: ReportSource;
  createdAt: number;
  videoPath?: string;
  audioPath?: string;
  errorMessage?: string;
  /** 已分析帧数 / 计划总帧数；totalFrames 为 0 表示还没开始抽帧 */
  analyzedFrames?: number;
  totalFrames?: number;
  /** 失败卡在哪一步，用来给出可行动的重试建议，而不是一句「失败了」 */
  failureStage?: 'extract' | 'upload' | 'analyze' | 'unknown';
};

function checkTrack(
  name: string,
  events: { id: string; startMs: number; endMs: number }[],
  durationMs: number,
): string[] {
  const problems: string[] = [];
  for (let i = 0; i < events.length; i += 1) {
    const e = events[i];
    if (!Number.isFinite(e.startMs) || !Number.isFinite(e.endMs)) {
      problems.push(`${name} ${e.id} 时间不是有效数字`);
      continue;
    }
    if (e.startMs < 0) problems.push(`${name} ${e.id} 起点为负`);
    if (e.endMs <= e.startMs) problems.push(`${name} ${e.id} 结束时间不晚于开始时间`);
    if (durationMs > 0 && e.endMs > durationMs) problems.push(`${name} ${e.id} 超出视频时长`);
    if (i > 0 && e.startMs < events[i - 1].startMs) problems.push(`${name} 未按时间排序`);
  }
  return problems;
}

/**
 * 报告自检。返回空数组才算合格——不合格的报告宁可不展示，也不要画出错位的时间轴。
 */
export function validateReport(report: SessionReport): string[] {
  const problems: string[] = [];
  if (!report.videoUrl) problems.push('缺少视频地址');
  if (!(report.durationMs > 0)) problems.push('视频时长无效');
  if (report.audioStatus === 'unavailable' && !report.audioStatusReason) {
    problems.push('音频未判定但没有写明原因');
  }
  if (report.frames) {
    for (const f of report.frames) {
      if (!Number.isFinite(f.tMs) || f.tMs < 0) problems.push(`抽帧 f${f.index} 时间无效`);
      if (report.durationMs > 0 && f.tMs > report.durationMs) problems.push(`抽帧 f${f.index} 超出视频时长`);
    }
  }
  problems.push(...checkTrack('音频事件', report.audioEvents, report.durationMs));
  problems.push(...checkTrack('姿势事件', report.postureEvents, report.durationMs));

  const events = new Map<string, { startMs: number; endMs: number }>();
  for (const e of report.audioEvents) events.set(e.id, e);
  for (const e of report.postureEvents) events.set(e.id, e);

  for (const d of report.drills) {
    const ev = events.get(d.eventId);
    if (!ev) {
      problems.push(`练习卡 ${d.id} 指向不存在的事件 ${d.eventId}`);
      continue;
    }
    const len = d.endMs - d.startMs;
    if (len < DRILL_MIN_MS - 1 || len > DRILL_MAX_MS + 1) {
      problems.push(`练习卡 ${d.id} 时长 ${len}ms 不在 3–5 秒内`);
    }
    if (d.startMs < 0 || (report.durationMs > 0 && d.endMs > report.durationMs)) {
      problems.push(`练习卡 ${d.id} 超出视频时长`);
    }
    if (d.endMs <= d.startMs) problems.push(`练习卡 ${d.id} 结束时间不晚于开始时间`);
    // 允许因为夹到视频边界而收窄，但必须与事件有交集
    if (d.startMs >= ev.endMs || d.endMs <= ev.startMs) {
      problems.push(`练习卡 ${d.id} 与事件 ${d.eventId} 没有交集`);
    }
    if (d.reps < 1) problems.push(`练习卡 ${d.id} 循环次数无效`);
  }
  return problems;
}