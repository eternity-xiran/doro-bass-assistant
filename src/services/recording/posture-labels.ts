/**
 * 逐帧视觉标签 → 姿势事件段。
 *
 * 这一层只做「合段」：把零散的逐帧判断收成报告页能点的一小段一小段。
 * 输入是 FramePostureLabel（当前由视觉模型填，将来换 MediaPipe 关键点也一样），
 * 输出是 PostureEvent[]。它整层不碰音频，音频那边由 audio-events.ts 单独算，
 * 两条轨道只在同一个视频时间轴上对齐，永远不会合并成一条结论。
 *
 * 阈值都是**初始值**，还没在真机上校准，调松紧只改下面这几个常量。
 */
import type { FramePostureLabel, PostureEvent, PostureFrame, PosturePart } from '../../types/session';

/** 连续多少帧才算一段稳定现象 */
export const MIN_SEGMENT_FRAMES = 2;
/** 单帧成段时，置信度低于这个值直接丢掉，不当结论 */
export const MIN_SINGLE_FRAME_CONFIDENCE = 0.6;
/** 铺底片段在首末帧两侧各留的余量（铺底帧间隔约 20–30 秒，两侧各 2 秒只是把段撑开一点） */
export const SEGMENT_PAD_MS = 2_000;
/**
 * 事件对齐片段的余量要小得多：
 * 抽帧本来就卡在「错误点前后各一秒」的窗口里，再往外各撑 2 秒，
 * 就会盖住相邻的另一次错误，两段标记在轨道上糊成一片。
 */
export const SEGMENT_PAD_EVENT_MS = 400;
/** 没有 audioEventId 的帧（历史数据与铺底帧）归到这个上下文 */
const BASELINE_CONTEXT = '__baseline__';

type ObsKind = 'posture' | 'frame';

type Observation = {
  /** 合段用的键，必须带部位，否则两只手的同一种问题会被并成一段 */
  key: string;
  part: PosturePart;
  /** 机器可读标签，落进 PostureEvent.label */
  label: string;
  kind: ObsKind;
};

function obs(part: PosturePart, label: string, kind: ObsKind): Observation {
  return { key: `${part}:${label}`, part, label, kind };
}

/** 合段键必须带上下文：同一个问题出现在两个不同的音频错误点上，是两段，不是一段 */
function runKey(context: string, observationKey: string): string {
  return `${context}|${observationKey}`;
}

/**
 * 一帧画面里出现了哪些「看着不太对」的现象。
 * 只判有明确对错的动作：右手拇指位置按拨弦习惯走，不做判断，免得给出假结论。
 */
function observationsOf(label: FramePostureLabel): Observation[] {
  // 看不清就只报「看不清」，不要再从看不清的画面里推出姿势结论
  if (label.unclear) return [obs('body', 'frame_unclear', 'frame')];
  // 手不在画面里属于画面问题，不算「你哪里做错了」
  if (!label.handsInFrame) return [obs('body', 'hand_out_of_frame', 'frame')];

  const out: Observation[] = [];
  const hands = [
    ['right_hand', label.rightHand],
    ['left_hand', label.leftHand],
  ] as const;
  for (const [part, hand] of hands) {
    if (hand.wrist === 'small') out.push(obs(part, 'wrist_collapsed', 'posture'));
    if (hand.wrist === 'large') out.push(obs(part, 'wrist_over_extended', 'posture'));
  }
  if (label.leftHand.thumb === 'over_neck') {
    out.push(obs('left_hand', 'thumb_gripping_neck', 'posture'));
  }
  if (label.body.shoulder === 'shrugged') out.push(obs('body', 'shoulder_shrugged', 'posture'));
  if (label.body.torso === 'leaning') out.push(obs('body', 'torso_leaning', 'posture'));
  return out;
}

type FrameEntry = {
  index: number;
  tMs: number;
  confidence: number;
  thumbnailUrl?: string;
  observations: Observation[];
  /** 这一段画面是为哪个音频可复盘点取的；铺底帧为 BASELINE_CONTEXT */
  context: string;
};

type Run = { observation: Observation; frames: FrameEntry[] };

/**
 * 合段规则：
 *   - 同一个键在**连续抽到的帧**上都出现 → 一段；中间断一帧就断段；
 *   - **键带音频事件上下文**：同一个问题落在两个不同的错误点上，是两段，绝不并成一段；
 *   - 单帧且置信度 < 0.6 → 丢弃（一帧的画面撑不起结论）；
 *   - label 为 null 的帧当成「未知」，它会把前后两段断开，绝不当成「没问题」。
 */
export function buildPostureEvents(frames: PostureFrame[], durationMs: number): PostureEvent[] {
  const ordered = [...frames].sort((a, b) => a.tMs - b.tMs);
  const entries: FrameEntry[] = ordered.map((f) => ({
    index: f.index,
    tMs: f.tMs,
    confidence: f.label ? clamp01(f.label.confidence) : 0,
    thumbnailUrl: f.thumbnailUrl,
    observations: f.label ? observationsOf(f.label) : [],
    context: f.audioEventId ?? BASELINE_CONTEXT,
  }));

  const open = new Map<string, Run>();
  const closed: Run[] = [];
  const flush = (key: string) => {
    const run = open.get(key);
    if (!run) return;
    open.delete(key);
    closed.push(run);
  };

  for (const entry of entries) {
    const present = new Set(entry.observations.map((o) => runKey(entry.context, o.key)));
    for (const key of Array.from(open.keys())) {
      if (!present.has(key)) flush(key);
    }
    for (const observation of entry.observations) {
      const key = runKey(entry.context, observation.key);
      const run = open.get(key);
      if (run) run.frames.push(entry);
      else open.set(key, { observation, frames: [entry] });
    }
  }
  for (const key of Array.from(open.keys())) flush(key);

  const limit = durationMs > 0 ? durationMs : Number.POSITIVE_INFINITY;
  const events: PostureEvent[] = [];

  for (const run of closed) {
    const { observation, frames: runFrames } = run;
    const confidence = runFrames.reduce((sum, f) => sum + f.confidence, 0) / runFrames.length;
    if (runFrames.length < MIN_SEGMENT_FRAMES && confidence < MIN_SINGLE_FRAME_CONFIDENCE) continue;
    if (confidence < MIN_SINGLE_FRAME_CONFIDENCE) continue;

    const context = runFrames[0].context;
    const isEvent = context !== BASELINE_CONTEXT;
    const pad = isEvent ? SEGMENT_PAD_EVENT_MS : SEGMENT_PAD_MS;

    const firstMs = runFrames[0].tMs;
    const lastMs = runFrames[runFrames.length - 1].tMs;
    const startMs = Math.max(0, firstMs - pad);
    const endMs = Math.min(limit, lastMs + pad);
    if (!(endMs > startMs)) continue;

    // 缩略图取这段中间那一帧，最接近「问题发生时」的画面
    const representative = runFrames[Math.floor((runFrames.length - 1) / 2)];

    events.push({
      id: '',
      startMs: Math.round(startMs),
      endMs: Math.round(endMs),
      part: observation.part,
      label: observation.label,
      confidence: Math.round(confidence * 100) / 100,
      // 记下这个结论建立在几帧上，报告页要如实写出来
      frameCount: runFrames.length,
      unclear: observation.label === 'frame_unclear',
      thumbnailUrl: representative.thumbnailUrl,
      kind: observation.kind,
      window: isEvent ? 'event' : 'baseline',
      ...(isEvent ? { relatedAudioEventId: context } : {}),
    });
  }

  events.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  // id 在排序后再发，保证同一份输入永远得到同一组 id（练习卡靠它回指事件）
  return events.map((e, i) => ({ ...e, id: `p${i + 1}` }));
}

/** 画面问题（手不在框里、画面看不清）单独归一类，报告页不和姿势问题混排 */
export function isFrameIssue(event: PostureEvent): boolean {
  return event.kind === 'frame' || event.label === 'hand_out_of_frame' || event.label === 'frame_unclear';
}

export function splitPostureEvents(events: PostureEvent[]): {
  posture: PostureEvent[];
  frame: PostureEvent[];
} {
  const posture: PostureEvent[] = [];
  const frame: PostureEvent[] = [];
  for (const e of events) {
    if (isFrameIssue(e)) frame.push(e);
    else posture.push(e);
  }
  return { posture, frame };
}

/**
 * 给用户看的措辞：只描述现象和可以怎么调，不写「你错了」。
 * mock 报告里的旧标签也走这里，匹配不到时给一句中性提示，不暴露机器标签。
 */
export const POSTURE_LABEL_TEXT: Record<string, string> = {
  wrist_collapsed: '手腕可以放平一点，撑住会更省力',
  wrist_over_extended: '手腕别翘太高，放低一点更放松',
  thumb_gripping_neck: '按弦手的拇指挪到琴颈后面会更稳',
  shoulder_shrugged: '肩膀松下来，别一直端着',
  torso_leaning: '坐直一点，两只手会更自由',
  hand_out_of_frame: '这段画面里看不到手，不是你的问题',
  frame_unclear: '这段画面没看清，可能是太暗或者晃了',
};

export const POSTURE_PART_TEXT: Record<PosturePart, string> = {
  left_hand: '左手（按弦）',
  right_hand: '右手（拨弦）',
  body: '坐姿与身体',
};

export function describePostureEvent(event: PostureEvent): string {
  return POSTURE_LABEL_TEXT[event.label] ?? '这一处可以再调整一下';
}

/**
 * 「这条结论是怎么来的」——报告页必须写清楚，否则用户会把它当成精确测量。
 *
 * 措辞守两条：
 *   1. 说清是几帧连续观察（单帧最弱，别拿它当定论）
 *   2. 说清置信度是模型自评，不是概率意义上的准确率
 * 不写「角度 15 度」这类数字：我们拿不到几何量，写了就是编。
 */
export function describePostureEvidence(event: PostureEvent): string {
  const pct = Math.round((event.confidence ?? 0) * 100);
  const frames = event.frameCount ?? 0;
  if (frames >= 2) return `连续 ${frames} 帧都这么看 · 模型自评置信度 ${pct}%`;
  if (frames === 1) return `只看了一帧 · 模型自评置信度 ${pct}%（参考价值有限）`;
  return `模型自评置信度 ${pct}%`;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}