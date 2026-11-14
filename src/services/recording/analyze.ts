/**
 * 录像分析编排：抽帧 → 上传缩略图 → 逐批送视觉模型 → 合段成可跳转的事件段。
 *
 * 三条边界，写死在代码里，不许越线：
 *   1. **音频不在这里判**。音频事件来自录音时的端侧实时检测（见 audio-events.ts），
 *      这一层只把它换算到视频时间轴；两条轨道各自独立，报告页也分开列。
 *   2. 视觉只描述画面上看得到的动作，不参与音准结论，也不会覆盖音频结论。
 *   3. 每一帧的调用结果都可能缺失（超时/解析失败）。缺帧记为 label = null，
 *      表示「这一帧没判」，绝不当成「这一帧没问题」。
 */
import { Platform } from 'react-native';
import { createVideoPlayer, type VideoPlayer } from 'expo-video';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { supabase } from '../../supabase/client';
import { getCurrentUserId } from '../cloud';
import type { FramePostureLabel, PostureFrame, SessionReport } from '../../types/session';
import { RECORDING_BUCKET } from './upload';
import {
  chunkItems,
  frameObjectPath,
  planEventFrameTimes,
  THUMBNAIL_MAX_WIDTH,
  THUMBNAIL_QUALITY,
} from './frame-extract';
import { buildPostureEvents, describePostureEvent } from './posture-labels';
import { buildAudioEvents, describeAudioEvent, type JudgedNote } from './audio-events';
import { drillForEvent, isSyncFailed } from './timeline';
import { aiChat, extractJsonObject } from '../ai/client';
import { buildFrameUserText, FRAME_SYSTEM_PROMPT } from '../ai/prompts';
import { hasAiKey } from '../ai/config';

const SIGNED_URL_TTL_SEC = 3600;
// 画面分析已改为直连模型（见 services/ai），不再经过 Edge Function
const FRAME_TIMEOUT_MS = 90_000;

export type AnalyzeStage = 'extract' | 'upload' | 'analyze';

export type AnalyzeProgress = { stage: AnalyzeStage; done: number; total: number };

export type AnalyzeInput = {
  sessionId: string;
  /** 本机视频文件 uri，用来抽帧（不上传也能抽） */
  videoUri: string;
  /** 播放用地址：签名地址或本机 uri */
  videoUrl: string;
  /** 私有桶对象路径：报告落库后靠它重新签名（签名 URL 只有 1 小时） */
  videoPath?: string;
  durationMs: number;
  syncOffsetMs: number;
  /** 录音过程中逐音判定的结果（音频时间轴）；没有就传空数组并给出 audioUnavailableReason */
  judgedNotes: JudgedNote[];
  audioUnavailableReason?: string;
  /** 本次练习的目标速度，练习卡按 0.75 倍速给 */
  bpm: number;
  onProgress?: (progress: AnalyzeProgress) => void;
};

export type AnalyzeResult =
  | { ok: true; report: SessionReport }
  | { ok: false; stage: AnalyzeStage; message: string };

type ExtractedFrame = { index: number; tMs: number; uri: string; base64: string };

type RawLabel = Omit<FramePostureLabel, 'tMs'>;

/** 等视频加载到可以抽帧的状态；超时返回 false，交给上层报错，不静默继续 */
function waitForReady(player: VideoPlayer, timeoutMs = 12_000): Promise<boolean> {
  if (String(player.status) === 'readyToPlay') return Promise.resolve(true);

  return new Promise<boolean>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let subscription: { remove: () => void } | undefined;

    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        subscription?.remove();
      } catch {
        // 已经释放时忽略
      }
      resolve(ok);
    };

    subscription = player.addListener('statusChange', (payload) => {
      const status = String(payload.status);
      if (status === 'readyToPlay') finish(true);
      else if (status === 'error') finish(false);
    });
    timer = setTimeout(() => finish(false), timeoutMs);
  });
}

/** 从本机视频按计划时刻抽帧，压成 JPEG 并拿到 base64（送模型用） */
async function extractFrames(
  videoUri: string,
  times: number[],
  onProgress?: (done: number) => void,
): Promise<ExtractedFrame[]> {
  const player = createVideoPlayer(videoUri);
  try {
    const ready = await waitForReady(player);
    if (!ready) throw new Error('视频还没准备好，抽不了帧');

    const thumbnails = await player.generateThumbnailsAsync(
      times.map((t) => t / 1000),
      { maxWidth: THUMBNAIL_MAX_WIDTH },
    );
    if (!Array.isArray(thumbnails) || thumbnails.length === 0) throw new Error('没有抽到任何画面');

    const frames: ExtractedFrame[] = [];
    for (let i = 0; i < Math.min(thumbnails.length, times.length); i += 1) {
      const rendered = await ImageManipulator.manipulate(thumbnails[i]).renderAsync();
      const saved = await rendered.saveAsync({
        format: SaveFormat.JPEG,
        compress: THUMBNAIL_QUALITY,
        base64: true,
      });
      if (!saved.base64) throw new Error('画面压缩失败');
      frames.push({ index: i, tMs: times[i], uri: saved.uri, base64: saved.base64 });
      onProgress?.(frames.length);
    }
    return frames;
  } finally {
    try {
      player.release();
    } catch {
      // 释放失败不影响结果
    }
  }
}

/** 缩略图进私有桶，报告页用签名地址显示；失败只影响缩略图，不影响结论 */
async function uploadThumbnail(userId: string, sessionId: string, frame: ExtractedFrame): Promise<string | undefined> {
  try {
    const response = await fetch(frame.uri);
    if (!response.ok) return undefined;
    const buffer = await response.arrayBuffer();
    if (!buffer || buffer.byteLength === 0) return undefined;

    const path = frameObjectPath(userId, sessionId, frame.index);
    const upload = await supabase.storage.from(RECORDING_BUCKET).upload(path, buffer, {
      contentType: 'image/jpeg',
      upsert: true,
    });
    if (upload.error) {
      console.warn('[recording] 缩略图上传失败', upload.error.message);
      return undefined;
    }
    const signed = await supabase.storage.from(RECORDING_BUCKET).createSignedUrl(path, SIGNED_URL_TTL_SEC);
    return signed.error ? undefined : signed.data?.signedUrl ?? undefined;
  } catch (e) {
    console.warn('[recording] 缩略图处理异常', e);
    return undefined;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function pickState<T extends string>(value: unknown, allowed: readonly T[]): T | 'unknown' {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : 'unknown';
}

/** 云端返回的东西先按结构归一化再用，绝不直接断言（网络数据不可信） */
function normalizeLabel(raw: unknown, tMs: number): FramePostureLabel | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = asRecord(raw);
  const right = asRecord(obj.rightHand);
  const left = asRecord(obj.leftHand);
  const body = asRecord(obj.body);
  const handsInFrame = obj.handsInFrame !== false;
  const confidence = typeof obj.confidence === 'number' && Number.isFinite(obj.confidence) ? obj.confidence : 0.5;

  return {
    tMs,
    handsInFrame,
    rightHand: {
      wrist: pickState(right.wrist, ['small', 'neutral', 'large'] as const) as FramePostureLabel['rightHand']['wrist'],
      thumb: pickState(right.thumb, ['over_neck', 'behind_neck', 'neutral'] as const) as FramePostureLabel['rightHand']['thumb'],
    },
    leftHand: {
      wrist: pickState(left.wrist, ['small', 'neutral', 'large'] as const) as FramePostureLabel['leftHand']['wrist'],
      thumb: pickState(left.thumb, ['over_neck', 'behind_neck', 'neutral'] as const) as FramePostureLabel['leftHand']['thumb'],
    },
    body: {
      shoulder: pickState(body.shoulder, ['shrugged', 'relaxed'] as const) as FramePostureLabel['body']['shoulder'],
      torso: pickState(body.torso, ['leaning', 'upright'] as const) as FramePostureLabel['body']['torso'],
    },
    confidence: Math.min(1, Math.max(0, confidence)),
    unclear: obj.unclear === true || !handsInFrame,
    unclearReason: typeof obj.unclearReason === 'string' ? obj.unclearReason : undefined,
  };
}

/** 一批画面送一次模型；返回 index → 标签（拿不到就是 null） */
async function requestLabels(batch: ExtractedFrame[]): Promise<Map<number, RawLabel | null>> {
  const result = new Map<number, RawLabel | null>();
  for (const frame of batch) result.set(frame.index, null);

  try {
    // 直连模型：帧是 base64 直接发的，不经过任何对象存储，也就不需要后端
    const reply = await aiChat({
      system: FRAME_SYSTEM_PROMPT,
      userText: buildFrameUserText(batch.map((f) => ({ tMs: f.tMs }))),
      images: batch.map((f) => `data:image/jpeg;base64,${f.base64}`),
      timeoutMs: FRAME_TIMEOUT_MS,
    });

    if (!reply.ok) {
      console.warn('[recording] 逐帧分析失败', reply.kind, reply.error);
      return result;
    }

    const parsed = extractJsonObject(reply.text);
    const frames = parsed && Array.isArray(parsed.frames) ? parsed.frames : [];
    for (let i = 0; i < frames.length; i += 1) {
      const obj = asRecord(frames[i]);
      // index 以模型给的为准；没给就按顺序对位
      const index = typeof obj.index === 'number' ? obj.index : i;
      if (!result.has(index)) continue;
      const label = normalizeLabel(obj, 0);
      result.set(index, label ? { ...label } : null);
    }
  } catch (e) {
    // 超时不等于「没问题」：这一批全部留空，报告页会明说这段没看成
    console.warn('[recording] 逐帧分析异常', e);
  }
  return result;
}

function failure(stage: AnalyzeStage, e: unknown): AnalyzeResult {
  const message = e instanceof Error ? e.message : String(e);
  console.warn('[recording] 分析中断', stage, message);
  return { ok: false, stage, message };
}

/**
 * 跑完整条分析。任何一步失败都如实返回 stage，让界面能说清「卡在哪」。
 * 音频不可用时仍会完成姿势分析——两条轨道互不牵连。
 */
export async function analyzeRecording(input: AnalyzeInput): Promise<AnalyzeResult> {
  if (Platform.OS === 'web') {
    return { ok: false, stage: 'extract', message: '网页预览拿不到视频帧，抽帧与姿势分析只能在手机上跑。' };
  }

  const userId = await getCurrentUserId();
  // 画面分析直连模型，不再依赖登录；只有缩略图上传需要账号（未登录就跳过，报告里那块显示占位）
  if (!hasAiKey()) {
    return {
      ok: false,
      stage: 'upload',
      message: '还没有配置 AI key：先填一次，或这次只用纯本地音频报告。',
    };
  }

  // 0. 音频轨先算：抽帧要看哪几秒，由音频问题点决定，顺序不能反
  //    音频轨道独立：录制时没判成就明说，不画成「没有音频问题」
  const audioStatus: SessionReport['audioStatus'] = input.audioUnavailableReason ? 'unavailable' : 'judged';
  const audioEvents =
    audioStatus === 'judged'
      ? buildAudioEvents({
          notes: input.judgedNotes,
          syncOffsetMs: input.syncOffsetMs,
          durationMs: input.durationMs,
        })
      : [];

  // 1. 抽帧：每个音频可复盘点前后各一秒取 5 帧，剩余预算全片均匀铺底
  const planned = planEventFrameTimes(audioEvents, input.durationMs);
  if (planned.length === 0) {
    return { ok: false, stage: 'extract', message: '视频时长为 0，没法抽帧。' };
  }
  const times = planned.map((p) => p.tMs);

  let extracted: ExtractedFrame[];
  try {
    extracted = await extractFrames(input.videoUri, times, (done) =>
      input.onProgress?.({ stage: 'extract', done, total: times.length }),
    );
  } catch (e) {
    return failure('extract', e);
  }

  // 2. 缩略图上传（未登录或失败都不阻断，报告里那块显示占位）
  const thumbnails = new Map<number, string | undefined>();
  if (userId) {
    for (let i = 0; i < extracted.length; i += 1) {
      const url = await uploadThumbnail(userId, input.sessionId, extracted[i]);
      thumbnails.set(extracted[i].index, url);
      input.onProgress?.({ stage: 'upload', done: i + 1, total: extracted.length });
    }
  } else {
    input.onProgress?.({ stage: 'upload', done: extracted.length, total: extracted.length });
  }

  // 3. 逐批问模型
  const labels = new Map<number, RawLabel | null>();
  const batches = chunkItems(extracted);
  for (let i = 0; i < batches.length; i += 1) {
    const batchResult = await requestLabels(batches[i]);
    for (const [index, label] of batchResult) labels.set(index, label);
    input.onProgress?.({ stage: 'analyze', done: labels.size, total: extracted.length });
  }

  const postureFrames: PostureFrame[] = extracted.map((frame) => {
    const raw = labels.get(frame.index) ?? null;
    // 这一帧是为哪个音频可复盘点取的，合段时按它分组，绝不跨事件合并
    const source = planned[frame.index];
    return {
      index: frame.index,
      tMs: frame.tMs,
      thumbnailUrl: thumbnails.get(frame.index),
      label: raw ? { ...raw, tMs: frame.tMs } : null,
      audioEventId: source?.audioEventId,
      window: source?.window ?? 'baseline',
    };
  });

  const postureEvents = buildPostureEvents(postureFrames, input.durationMs);

  const drillBpm = Math.max(40, Math.round(input.bpm * 0.75));
  const drills = [
    ...audioEvents.map((e) =>
      drillForEvent({
        id: `d-${e.id}`,
        eventId: e.id,
        startMs: e.startMs,
        endMs: e.endMs,
        durationMs: input.durationMs,
        bpm: drillBpm,
        instruction: `${describeAudioEvent(e)}：放到 ${drillBpm} BPM，只过这一小节`,
      }),
    ),
    ...postureEvents
      .filter((e) => e.kind !== 'frame')
      .map((e) =>
        drillForEvent({
          id: `d-${e.id}`,
          eventId: e.id,
          startMs: e.startMs,
          endMs: e.endMs,
          durationMs: input.durationMs,
          bpm: drillBpm,
          instruction: `${describePostureEvent(e)}；用 ${drillBpm} BPM 对着镜子过 3 遍`,
        }),
      ),
  ];

  const report: SessionReport = {
    sessionId: input.sessionId,
    videoUrl: input.videoUrl,
    videoPath: input.videoPath,
    durationMs: input.durationMs,
    syncOffsetMs: input.syncOffsetMs,
    audioEvents,
    postureEvents,
    drills,
    source: 'real',
    syncFailed: isSyncFailed(input.syncOffsetMs),
    audioStatus,
    audioStatusReason: input.audioUnavailableReason,
    frames: postureFrames,
  };

  return { ok: true, report };
}

/** 这一批里有多少帧拿到了可用标签，界面用它显示「12/28 帧有结果」 */
export function countLabeledFrames(frames: PostureFrame[]): number {
  return frames.filter((f) => f.label != null).length;
}