/**
 * 示例报告（第 1 步专用）。
 *
 * 服务端分析尚未接入，这里用**确定性**的固定数据把整条交互链路跑通：
 * 5 条音频可复盘点 + 3 条姿势可复盘点，其中一条正好落在 02:13（133000ms），
 * 用来验证「点标记是否真的跳到 02:13」。
 *
 * 硬性要求：
 *   - 不打乱、不随机：每次生成的 id / 时间 / 文案完全一致，便于复现与测试；
 *   - `source: 'mock'`，报告页必须显示「示例数据」横幅，绝不让它冒充真实分析；
 *   - 不编造缩略图地址（thumbnailUrl 留空，界面显示占位），也不编造准确率。
 */
import { type AudioEvent, type PostureEvent, type SessionReport } from '../../types/session';
import { drillForEvent, isSyncFailed } from './timeline';

/** 示例视频时长 2 分 30 秒，确保 02:13 这个点存在 */
export const MOCK_DURATION_MS = 150_000;
/** 示例同步偏差：42ms，属于正常范围（真实值必须由录制页实测得出） */
export const MOCK_SYNC_OFFSET_MS = 42;

export const MOCK_AUDIO_EVENTS: AudioEvent[] = [
  {
    id: 'a1',
    startMs: 12_000,
    endMs: 15_000,
    type: 'pitch_low',
    detail: 'E 弦空弦偏低约 18 音分，可能按弦压得过松。',
    confidence: 0.71,
  },
  {
    id: 'a2',
    startMs: 46_500,
    endMs: 48_000,
    type: 'miss',
    detail: '这一拍没有听到有效音高，供参考。',
    confidence: 0.64,
  },
  {
    id: 'a3',
    startMs: 78_000,
    endMs: 81_000,
    type: 'onset_early',
    detail: '起音比节拍早约 90ms，几拍连续出现。',
    confidence: 0.68,
  },
  {
    id: 'a4',
    startMs: 133_000,
    endMs: 136_000,
    type: 'pitch_high',
    detail: 'A 弦按音偏高约 22 音分，供参考。',
    confidence: 0.75,
  },
  {
    id: 'a5',
    startMs: 145_000,
    endMs: 148_000,
    type: 'onset_late',
    detail: '起音比节拍晚约 110ms。',
    confidence: 0.62,
  },
];

export const MOCK_POSTURE_EVENTS: PostureEvent[] = [
  {
    id: 'p1',
    startMs: 27_000,
    endMs: 31_000,
    part: 'right_hand',
    label: 'wrist_angle_small',
    confidence: 0.57,
    unclear: false,
  },
  {
    id: 'p2',
    startMs: 90_000,
    endMs: 94_000,
    part: 'left_hand',
    label: 'thumb_over_neck',
    confidence: 0.44,
    unclear: true,
    unclearReason: '这一段手部被琴体挡住，关键点不完整，只作提示。',
  },
  {
    id: 'p3',
    startMs: 117_000,
    endMs: 121_000,
    part: 'body',
    label: 'shoulder_shrug',
    confidence: 0.38,
    unclear: true,
    unclearReason: '坐姿上半身出画，肩线不可见。',
  },
];

const AUDIO_INSTRUCTION: Record<AudioEvent['type'], string> = {
  pitch_low: '慢速重复这一句，每一下都听到音高落地再拨下一下。',
  pitch_high: '按下去之后停半拍，确认音高站稳再进入下一下。',
  miss: '先把这一段拆成单音，确认每一下都能出声。',
  onset_early: '跟着节拍器数「一 二 三 四」，把起音放回拍点上。',
  onset_late: '把这句放到节拍器后半拍的位置，先慢后快。',
};

const POSTURE_INSTRUCTION: Record<string, string> = {
  wrist_angle_small: '把手腕抬到与前臂接近平直的位置，再重复这一段。',
  thumb_over_neck: '拇指回到琴颈后方中线，指尖立起后再重复这一段。',
  shoulder_shrug: '先呼一口气把肩放下，保持坐姿再重复这一段。',
};

/** 分部到不了就给通用文案，不做「诊断」式的结论 */
function postureInstruction(event: PostureEvent): string {
  return POSTURE_INSTRUCTION[event.label] ?? '保持当前姿势，慢速重复这一段并观察是否稳定。';
}

export function buildMockReport(params: {
  sessionId: string;
  videoUrl: string;
  durationMs?: number;
  syncOffsetMs?: number;
}): SessionReport {
  const durationMs = params.durationMs && params.durationMs > 0 ? params.durationMs : MOCK_DURATION_MS;
  const syncOffsetMs = params.syncOffsetMs ?? MOCK_SYNC_OFFSET_MS;

  // 示例事件按 2:30 设计；录得更短时只保留落在视频时长内的事件，
  // 不把标记画到视频之外，也不改事件本身的数值。
  const audioEvents = MOCK_AUDIO_EVENTS.filter((e) => e.endMs <= durationMs);
  const postureEvents = MOCK_POSTURE_EVENTS.filter((e) => e.endMs <= durationMs);

  const drills = [
    ...audioEvents.map((e) =>
      drillForEvent({
        id: `d-${e.id}`,
        eventId: e.id,
        startMs: e.startMs,
        endMs: e.endMs,
        durationMs,
        bpm: 60,
        instruction: AUDIO_INSTRUCTION[e.type],
      }),
    ),
    ...postureEvents.map((e) =>
      drillForEvent({
        id: `d-${e.id}`,
        eventId: e.id,
        startMs: e.startMs,
        endMs: e.endMs,
        durationMs,
        bpm: 66,
        instruction: postureInstruction(e),
      }),
    ),
  ];

  return {
    sessionId: params.sessionId,
    videoUrl: params.videoUrl,
    durationMs,
    syncOffsetMs,
    audioEvents,
    postureEvents,
    drills,
    source: 'mock',
    syncFailed: isSyncFailed(syncOffsetMs),
    audioStatus: 'judged',
  };
}