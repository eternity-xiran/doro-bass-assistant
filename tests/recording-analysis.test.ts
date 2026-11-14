/**
 * 录像分析：纯逻辑单测（真跑，不用 mock 框架）。
 *
 * 覆盖这次新增的判定口径，全部可以脱离真机验证：
 *   - 抽帧计划（跳过开头、间隔、上限、极短视频兜底）；
 *   - 逐音判定 → 音频事件的换轨、合并、上限、措辞口径；
 *   - 逐帧标签 → 姿势事件（连续帧成段、单帧低置信丢弃、未知帧断段、画面问题归类）；
 *   - 没分析成时的空报告必须写明「未判定」，不能被当成「没问题」。
 */
import assert from 'node:assert/strict';
import {
  FRAME_INTERVAL_MS,
  SKIP_HEAD_MS,
  chunkItems,
  frameObjectPath,
  planFrameTimes,
} from '../src/services/recording/frame-extract';
import { buildAudioEvents, describeAudioEvent } from '../src/services/recording/audio-events';
import type { JudgedNote } from '../src/services/recording/audio-events';
import { buildLocalAudioReport } from '../src/services/recording/local-report';
import { buildPostureEvents, isFrameIssue } from '../src/services/recording/posture-labels';
import { buildEmptyReport } from '../src/services/recording/empty-report';
import { validateReport } from '../src/types/session';
import type { FramePostureLabel, PostureFrame } from '../src/types/session';

let passed = 0;
let failed = 0;

function check(name: string, fn: () => void): void {
  try {
    fn();
    passed += 1;
    console.log(`✓ ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`✗ ${name}`);
    console.log(`  ${error instanceof Error ? error.message : String(error)}`);
  }
}

/* ---------------- 抽帧计划 ---------------- */

check('planFrameTimes: 2 分钟录像正好 30 帧且从第 2 秒开始', () => {
  const times = planFrameTimes(120_000);
  assert.equal(times.length, 30);
  assert.equal(times[0], SKIP_HEAD_MS);
  assert.equal(times[1], SKIP_HEAD_MS + FRAME_INTERVAL_MS);
  assert.ok(times[times.length - 1] <= 120_000);
});

check('planFrameTimes: 时长非法返回空数组（不瞎猜时间点）', () => {
  assert.deepEqual(planFrameTimes(0), []);
  assert.deepEqual(planFrameTimes(Number.NaN), []);
});

check('planFrameTimes: 太短的录像取中间一帧', () => {
  assert.deepEqual(planFrameTimes(1_500), [750]);
});

check('chunkItems: 7 项按 6 切分', () => {
  const chunks = chunkItems([1, 2, 3, 4, 5, 6, 7]);
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0].length, 6);
  assert.equal(chunks[1].length, 1);
});

check('frameObjectPath: 按 session 分目录、序号补零', () => {
  assert.equal(frameObjectPath('u1', 's1', 3), 'u1/s1/frames/f003.jpg');
});

/* ---------------- 音频事件 ---------------- */

function note(partial: Partial<JudgedNote>): JudgedNote {
  return {
    startMs: 1_000,
    endMs: 1_600,
    targetHz: 41.2,
    targetName: 'E1',
    verdict: 'hit',
    cents: 0,
    clarity: 0.9,
    ...partial,
  };
}

check('音频：命中的音不产出可复盘点', () => {
  const events = buildAudioEvents({ notes: [note({ verdict: 'hit' })], syncOffsetMs: 0, durationMs: 60_000 });
  assert.equal(events.length, 0);
});

check('音频：偏高/偏低/没接上分别落到正确类型，且措辞不出现「错」', () => {
  const events = buildAudioEvents({
    notes: [
      note({ startMs: 1_000, endMs: 1_600, verdict: 'off_pitch', cents: 40 }),
      note({ startMs: 5_000, endMs: 5_600, verdict: 'off_pitch', cents: -40 }),
      note({ startMs: 9_000, endMs: 9_600, verdict: 'wrong_note', cents: 0 }),
    ],
    syncOffsetMs: 0,
    durationMs: 60_000,
  });
  assert.equal(events.length, 3);
  assert.equal(events[0].type, 'pitch_high');
  assert.equal(events[1].type, 'pitch_low');
  assert.equal(events[2].type, 'miss');
  for (const event of events) {
    assert.ok(!event.detail.includes('你错'), `措辞里不应该出现评判：${event.detail}`);
  }
  assert.equal(describeAudioEvent(events[0]), '偏高');
});

check('音频：同一现象间隔很近会合并成一段', () => {
  const events = buildAudioEvents({
    notes: [
      note({ startMs: 1_000, endMs: 1_600, verdict: 'off_pitch', cents: 40 }),
      note({ startMs: 1_800, endMs: 2_400, verdict: 'off_pitch', cents: 45 }),
    ],
    syncOffsetMs: 0,
    durationMs: 60_000,
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].endMs, 2_400);
});

check('音频：起点按 syncOffset 换算到视频时间轴', () => {
  const events = buildAudioEvents({
    notes: [note({ startMs: 3_000, endMs: 3_600, verdict: 'wrong_note' })],
    syncOffsetMs: 1_000,
    durationMs: 60_000,
  });
  assert.equal(events[0].startMs, 2_000);
  assert.equal(events[0].endMs, 2_600);
});

check('音频：越界的窗口会被裁进视频时长内，不会出现超出片长的事件', () => {
  const events = buildAudioEvents({
    notes: [note({ startMs: 9_000, endMs: 9_600, verdict: 'wrong_note' })],
    syncOffsetMs: 0,
    durationMs: 9_300,
  });
  assert.equal(events.length, 1);
  assert.ok(events[0].endMs <= 9_300);
});

check('音频：最多 24 处，id 连续', () => {
  const notes: JudgedNote[] = [];
  for (let i = 0; i < 40; i += 1) {
    notes.push(note({ startMs: i * 3_000, endMs: i * 3_000 + 600, verdict: 'wrong_note' }));
  }
  const events = buildAudioEvents({ notes, syncOffsetMs: 0, durationMs: 200_000 });
  assert.equal(events.length, 24);
  assert.equal(events[0].id, 'a1');
  assert.equal(events[23].id, 'a24');
});

/* ---------------- 姿势事件 ---------------- */

function frame(index: number, tMs: number, label: Partial<FramePostureLabel> | null): PostureFrame {
  if (label === null) return { index, tMs, label: null };
  return {
    index,
    tMs,
    thumbnailUrl: `thumb-${index}`,
    label: {
      tMs,
      handsInFrame: true,
      rightHand: { wrist: 'neutral', thumb: 'neutral' },
      leftHand: { wrist: 'neutral', thumb: 'behind_neck' },
      body: { shoulder: 'relaxed', torso: 'upright' },
      confidence: 0.9,
      unclear: false,
      ...label,
    },
  };
}

check('姿势：连续两帧同一问题合成一段，前后各留 2 秒', () => {
  const events = buildPostureEvents(
    [
      frame(0, 6_000, { leftHand: { wrist: 'large', thumb: 'behind_neck' } }),
      frame(1, 10_000, { leftHand: { wrist: 'large', thumb: 'behind_neck' } }),
    ],
    60_000,
  );
  assert.equal(events.length, 1);
  assert.equal(events[0].label, 'wrist_over_extended');
  assert.equal(events[0].part, 'left_hand');
  assert.equal(events[0].startMs, 4_000);
  assert.equal(events[0].endMs, 12_000);
  assert.equal(events[0].thumbnailUrl, 'thumb-0');
});

check('姿势：只有一帧且置信度不足就丢掉，不当结论', () => {
  const events = buildPostureEvents(
    [frame(0, 6_000, { confidence: 0.4, body: { shoulder: 'shrugged', torso: 'upright' } })],
    60_000,
  );
  assert.equal(events.length, 0);
});

check('姿势：中间断一帧（label 为 null）就分成两段，绝不并成一段', () => {
  const label = { body: { shoulder: 'shrugged', torso: 'upright' } } as const;
  const events = buildPostureEvents(
    [frame(0, 6_000, label), frame(1, 10_000, null), frame(2, 14_000, label)],
    60_000,
  );
  assert.equal(events.length, 2);
});

check('姿势：看不清的帧只报「画面问题」，不推姿势结论', () => {
  const events = buildPostureEvents(
    [
      frame(0, 6_000, { unclear: true, unclearReason: '画面太暗' }),
      frame(1, 10_000, { unclear: true, unclearReason: '画面太暗' }),
    ],
    60_000,
  );
  assert.equal(events.length, 1);
  assert.equal(events[0].label, 'frame_unclear');
  assert.equal(isFrameIssue(events[0]), true);
});

check('姿势：手不在画面里被归为画面问题，不算动作问题', () => {
  const events = buildPostureEvents(
    [frame(0, 6_000, { handsInFrame: false }), frame(1, 10_000, { handsInFrame: false })],
    60_000,
  );
  assert.equal(events.length, 1);
  assert.equal(events[0].label, 'hand_out_of_frame');
  assert.equal(isFrameIssue(events[0]), true);
});

/* ---------------- 空报告与自检 ---------------- */

check('空报告：音频状态是「未判定」并写明原因，两条轨都是空的', () => {
  const report = buildEmptyReport({
    sessionId: 's1',
    videoUrl: 'file://clip.mp4',
    durationMs: 60_000,
    syncOffsetMs: 0,
    reason: '抽帧失败',
  });
  assert.equal(report.audioStatus, 'unavailable');
  assert.equal(report.audioStatusReason, '抽帧失败');
  assert.equal(report.audioEvents.length, 0);
  assert.equal(report.postureEvents.length, 0);
  assert.equal(report.source, 'real');
});

check('自检：未判定却没有原因必须被拦下', () => {
  const report = buildEmptyReport({
    sessionId: 's1',
    videoUrl: 'file://clip.mp4',
    durationMs: 60_000,
    syncOffsetMs: 0,
    reason: 'x',
  });
  const bad = { ...report, audioStatusReason: undefined };
  const problems = validateReport(bad);
  assert.ok(problems.some((p) => p.includes('音频未判定')), `应当报出缺失原因：${problems.join('; ')}`);
});

check('自检：写了原因的空报告可以通过校验', () => {
  const report = buildEmptyReport({
    sessionId: 's1',
    videoUrl: 'file://clip.mp4',
    durationMs: 60_000,
    syncOffsetMs: 0,
    reason: '麦克风被录像占用，这次不判音准。',
  });
  assert.deepEqual(validateReport(report), []);
});


/* ---------- 本地降级报告：无网络时只出音频轨 ---------- */

function localReport(overrides: Partial<Parameters<typeof buildLocalAudioReport>[0]> = {}) {
  return buildLocalAudioReport({
    sessionId: 's-local',
    videoUri: 'file:///cache/clip.mp4',
    durationMs: 60_000,
    syncOffsetMs: 0,
    judgedNotes: [
      note({ startMs: 1_000, endMs: 1_600, verdict: 'wrong_note' }),
      note({ startMs: 2_000, endMs: 2_600, verdict: 'hit' }),
    ],
    bpm: 80,
    ...overrides,
  });
}

check('本地报告：音频轨照常产出，姿势轨必须为空', () => {
  const r = localReport();
  assert.ok(r.audioEvents.length > 0, '音频事件不该为空');
  assert.deepEqual(r.postureEvents, []);
  assert.deepEqual(r.frames, []);
});

check('本地报告：能通过 validateReport（报告页才敢画）', () => {
  assert.deepEqual(validateReport(localReport()), []);
});

check('本地报告：视频地址用本机文件，不走签名 URL', () => {
  const r = localReport();
  assert.equal(r.videoUrl, 'file:///cache/clip.mp4');
  assert.equal(r.videoPath, undefined);
});

check('本地报告：每个音频事件都有对应的练习卡', () => {
  const r = localReport();
  assert.equal(r.drills.length, r.audioEvents.length);
  for (const e of r.audioEvents) {
    assert.ok(r.drills.some((d) => d.eventId === e.id), `${e.id} 没有练习卡`);
  }
});

check('本地报告：录制时没判成 → 音频轨标 unavailable 且必须带原因', () => {
  const r = localReport({
    judgedNotes: [],
    audioUnavailableReason: '麦克风被录像占用，这次不判音准。',
  });
  assert.equal(r.audioStatus, 'unavailable');
  assert.equal(r.audioStatusReason, '麦克风被录像占用，这次不判音准。');
  assert.deepEqual(r.audioEvents, []);
  assert.deepEqual(validateReport(r), []);
});

check('本地报告：syncFailed 按真实偏移算，不写死 false', () => {
  assert.equal(localReport({ syncOffsetMs: 0 }).syncFailed, false);
  assert.equal(localReport({ syncOffsetMs: 900 }).syncFailed, true);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);