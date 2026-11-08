/**
 * 第 1 步验收脚本（只跑纯逻辑，不需要真机）。
 *
 * 对应任务书第 1 步的三条验收：
 *   1) 2 分钟视频能录/传/播            —— 本地只能验证到「能构建 + 代码路径齐全」，真机项标注为未验证
 *   2) mock 5 个音频事件 + 3 个姿势事件 —— 完全可验
 *   3) 点 02:13 跳到 02:13，误差 ≤0.5s —— 逻辑可验（seek 目标值），播放器实际误差需真机
 */
import assert from 'node:assert/strict';
import {
  DRILL_MAX_MS,
  DRILL_MIN_MS,
  DRILL_REPS,
  SYNC_TOLERANCE_MS,
  validateReport,
} from '../src/types/session';
import {
  buildMockReport,
  MOCK_AUDIO_EVENTS,
  MOCK_DURATION_MS,
  MOCK_POSTURE_EVENTS,
  MOCK_SYNC_OFFSET_MS,
} from '../src/services/recording/mock-report';
import {
  advanceDrillLoop,
  buildDrillWindow,
  computeSyncOffset,
  isSyncFailed,
  nextSeekTarget,
  startDrillLoop,
  toVideoMs,
} from '../src/services/recording/timeline';
import {
  EVENT_LEAD_MS,
  EVENT_TAIL_MS,
  FRAMES_PER_EVENT,
  MAX_BASELINE_FRAMES,
  MAX_EVENT_FRAMES,
  MAX_FRAMES,
  planEventFrameTimes,
} from '../src/services/recording/frame-extract';
import { buildPostureEvents } from '../src/services/recording/posture-labels';
import type { FramePostureLabel } from '../src/types/session';

let pass = 0;
let fail = 0;
const failures: string[] = [];

function check(name: string, fn: () => void): void {
  try {
    fn();
    pass += 1;
    console.log(`✓ ${name}`);
  } catch (e) {
    fail += 1;
    const msg = e instanceof Error ? e.message : String(e);
    failures.push(`${name} -> ${msg}`);
    console.log(`✗ ${name}\n    ${msg}`);
  }
}

/* ---------- 验收 2：mock 事件数量 ---------- */

const report = buildMockReport({ sessionId: 'demo-session', videoUrl: 'demo' });

check('mock 报告：音频可复盘点 5 个', () => {
  assert.equal(MOCK_AUDIO_EVENTS.length, 5);
  assert.equal(report.audioEvents.length, 5, `实际 ${report.audioEvents.length}`);
});

check('mock 报告：姿势可复盘点 3 个', () => {
  assert.equal(MOCK_POSTURE_EVENTS.length, 3);
  assert.equal(report.postureEvents.length, 3, `实际 ${report.postureEvents.length}`);
});

check('mock 报告：标了 source=mock，不冒充真实分析', () => {
  assert.equal(report.source, 'mock');
});

check('mock 报告：两条轨的数据在数据层就没有交集（id 不重叠）', () => {
  const a = new Set(report.audioEvents.map((e) => e.id));
  for (const p of report.postureEvents) assert.ok(!a.has(p.id), `id 冲突：${p.id}`);
});

/* ---------- 验收 3：点 02:13 跳到 02:13 ---------- */

const EVENT_0213_MS = 133_000; // 02:13

check('02:13 这个点确实存在（133000ms）', () => {
  const hit = report.audioEvents.find((e) => e.startMs === EVENT_0213_MS);
  assert.ok(hit, '没有落在 133000ms 的音频事件');
  assert.equal(hit?.type, 'pitch_high');
});

check('seek 目标计算精确等于 133000ms（不做任何取整/偏移）', () => {
  const target = nextSeekTarget(EVENT_0213_MS, report.durationMs);
  assert.equal(target, EVENT_0213_MS);
  assert.ok(Math.abs(target - EVENT_0213_MS) <= 500);
});

check('seek 目标永不越界（负值与超时长都夹住）', () => {
  assert.equal(nextSeekTarget(-1000, report.durationMs), 0);
  assert.equal(nextSeekTarget(report.durationMs + 5000, report.durationMs), report.durationMs);
});

check('音频时间轴 → 视频时间轴按 syncOffset 换算（不留 0.5s 级误差）', () => {
  const offset = computeSyncOffset(1000, 958); // 音频比视频早 42ms
  assert.equal(offset, 42);
  assert.equal(toVideoMs(133_000 + 42, offset), 133_000);
});

check('同步偏移超过容差会置 syncFailed（不会被静默忽略）', () => {
  assert.equal(isSyncFailed(MOCK_SYNC_OFFSET_MS), false);
  assert.equal(isSyncFailed(SYNC_TOLERANCE_MS + 1), true);
  assert.equal(isSyncFailed(-(SYNC_TOLERANCE_MS + 1)), true);
});

/* ---------- 练习卡：3–5 秒 × 3 遍 ---------- */

check('每个可复盘点都有一张练习卡，且时长在 3–5 秒', () => {
  assert.equal(report.drills.length, report.audioEvents.length + report.postureEvents.length);
  for (const d of report.drills) {
    const len = d.endMs - d.startMs;
    assert.ok(len >= DRILL_MIN_MS - 1 && len <= DRILL_MAX_MS + 1, `${d.id} 时长 ${len}ms`);
    assert.equal(d.reps, DRILL_REPS);
  }
});

check('练习卡循环满 3 遍就结束，不会无限循环', () => {
  let loop = startDrillLoop(10_000, 13_000);
  const ticks = [13_100, 13_100, 13_100].map((t) => advanceDrillLoop(loop, t));
  // 每次 tick 都要基于上一轮的 loop 状态推进
  loop = ticks[0].loop;
  const t2 = advanceDrillLoop(loop, 13_100);
  loop = t2.loop;
  const t3 = advanceDrillLoop(loop, 13_100);
  assert.equal(t3.finished, true);
  assert.equal(t3.loop.done, true);
  assert.equal(t3.loop.repsDone, 3);
  assert.equal(t3.seekToMs, null);
});

check('练习卡窗口在视频边界处会收窄而不是越界', () => {
  const win = buildDrillWindow(0, 2000, 120_000);
  assert.ok(win.startMs >= 0);
  assert.ok(win.endMs - win.startMs >= DRILL_MIN_MS - 1);
  const tail = buildDrillWindow(118_500, 120_000, 120_000);
  assert.equal(tail.endMs, 120_000);
  assert.ok(tail.startMs > 0);
});

/* ---------- 报告自检 ---------- */

check('mock 报告能通过 validateReport（时间轴不会画错位）', () => {
  const problems = validateReport(report);
  assert.deepEqual(problems, []);
});

check('姿势事件带 label / confidence / unclear，看不清必须给原因', () => {
  for (const p of report.postureEvents) {
    assert.ok(typeof p.label === 'string' && p.label.length > 0, `${p.id} 缺 label`);
    assert.ok(p.confidence >= 0 && p.confidence <= 1, `${p.id} confidence 越界`);
    if (p.unclear) assert.ok(p.unclearReason && p.unclearReason.length > 0, `${p.id} 看不清但没给原因`);
  }
  assert.ok(report.postureEvents.some((p) => p.unclear), 'mock 里应当有「看不清」样本');
});

/* ---------- 风险项：真实 2 分钟录像时 mock 还剩几个 ---------- */

const twoMin = buildMockReport({ sessionId: 's', videoUrl: 'v', durationMs: 120_000 });

check('【风险项】2 分钟真实录像下，超出时长的 mock 事件会被过滤', () => {
  assert.equal(twoMin.audioEvents.length, 3, `音频剩 ${twoMin.audioEvents.length} 个`);
  const has0213 = twoMin.audioEvents.some((e) => e.startMs === EVENT_0213_MS);
  assert.equal(has0213, false, '136000ms 结束的事件在 120s 片长里应当被过滤');
});

/* ---------- 事件对齐抽帧（本轮新增） ---------- */

const EVENTS = [
  { id: 'a1', startMs: 12_000, endMs: 13_000, confidence: 0.71 },
  { id: 'a2', startMs: 133_000, endMs: 136_000, confidence: 0.75 },
  { id: 'a3', startMs: 46_500, endMs: 47_000, confidence: 0.64 },
];

const planned = planEventFrameTimes(EVENTS, 180_000);

check('事件对齐：每个音频问题点前后各取 1 秒，各 5 帧', () => {
  for (const e of EVENTS) {
    const mine = planned.filter((f) => f.audioEventId === e.id);
    assert.equal(mine.length, FRAMES_PER_EVENT, `${e.id} 取了 ${mine.length} 帧`);
    const lo = Math.max(0, e.startMs - EVENT_LEAD_MS);
    const hi = Math.min(180_000 - 500, e.endMs + EVENT_TAIL_MS);
    for (const f of mine) {
      assert.ok(f.tMs >= lo && f.tMs <= hi, `${e.id} 的帧 ${f.tMs} 落在 [${lo}, ${hi}] 之外`);
    }
    assert.equal(mine[0].tMs, lo, '第一帧应落在「前 1 秒」的边界上');
    assert.equal(mine[mine.length - 1].tMs, hi, '最后一帧应落在「后 1 秒」的边界上');
  }
});

check('事件对齐：帧升序、不重复、都在视频范围内', () => {
  for (let i = 1; i < planned.length; i += 1) {
    assert.ok(planned[i].tMs > planned[i - 1].tMs, '帧没有按时间升序');
  }
  const seen = new Set<number>();
  for (const f of planned) {
    assert.ok(f.tMs >= 0 && f.tMs <= 180_000, `帧 ${f.tMs} 越界`);
    assert.ok(!seen.has(f.tMs), `帧 ${f.tMs} 重复`);
    seen.add(f.tMs);
  }
});

check('事件对齐：事件点太多时只挑置信度最高的几个，不超预算', () => {
  const many = Array.from({ length: 24 }, (_, i) => ({
    id: `x${i}`,
    startMs: 5_000 + i * 5_000,
    endMs: 5_500 + i * 5_000,
    confidence: 0.5 + (i % 7) / 20,
  }));
  const out = planEventFrameTimes(many, 180_000);
  const eventFrames = out.filter((f) => f.window === 'event').length;
  assert.ok(eventFrames <= MAX_EVENT_FRAMES, `事件帧 ${eventFrames} 超过预算 ${MAX_EVENT_FRAMES}`);
  assert.ok(eventFrames > 0);
});

check('事件对齐：没有任何音频事件时只铺底，且铺底覆盖后半段', () => {
  const out = planEventFrameTimes([], 180_000);
  assert.ok(out.length > 0, '零事件时不该一帧都不抽');
  assert.ok(out.length <= MAX_BASELINE_FRAMES);
  assert.ok(out.every((f) => f.window === 'baseline'));
  const last = out[out.length - 1].tMs;
  assert.ok(last > 120_000, `铺底最后一帧只到 ${last}ms，后半段没覆盖`);
});

check('事件对齐：视频时长为 0 时返回空数组（不瞎猜）', () => {
  assert.deepEqual(planEventFrameTimes(EVENTS, 0), []);
});

/* ---------- 全程覆盖：不能只有事件点被看见 ---------- */

check('全程覆盖：3 分钟零事件时，铺底不少于 15 帧', () => {
  // 弹得越准事件越少，如果铺底也少，"弹得很好但全程手型错"就完全不可见
  const out = planEventFrameTimes([], 180_000);
  assert.ok(out.length >= 15, `只有 ${out.length} 帧，盲区太大`);
});

check('全程覆盖：铺底帧之间的空隙不超过 15 秒', () => {
  const out = planEventFrameTimes([], 180_000).filter((f) => f.window === 'baseline');
  for (let i = 1; i < out.length; i += 1) {
    const gap = out[i].tMs - out[i - 1].tMs;
    assert.ok(gap <= 15_000, `第 ${i} 段空了 ${gap}ms`);
  }
});

check('全程覆盖：有事件时总帧数不超过 MAX_FRAMES 预算', () => {
  const out = planEventFrameTimes(EVENTS, 180_000);
  assert.ok(out.length <= MAX_FRAMES, `总帧数 ${out.length} 超过预算 ${MAX_FRAMES}`);
  assert.ok(out.filter((f) => f.window === 'event').length <= MAX_EVENT_FRAMES);
});

check('全程覆盖：事件只有 1 个时，剩余预算全部给铺底', () => {
  const one = planEventFrameTimes([EVENTS[0]], 180_000);
  const baseline = one.filter((f) => f.window === 'baseline').length;
  const event = one.filter((f) => f.window === 'event').length;
  assert.equal(event, FRAMES_PER_EVENT);
  assert.ok(baseline >= 18, `只有 ${baseline} 帧铺底，预算没给到位`);
});

/* ---------- 按事件分组合段（本轮新增） ---------- */

function label(wrist: 'small' | 'neutral' = 'small'): FramePostureLabel {
  return {
    tMs: 0,
    handsInFrame: true,
    rightHand: { wrist: 'neutral', thumb: 'neutral' },
    leftHand: { wrist, thumb: 'neutral' },
    body: { shoulder: 'relaxed', torso: 'upright' },
    confidence: 0.9,
    unclear: false,
  };
}

check('合段：同一个问题落在两个不同音频事件上，必须是两段', () => {
  const frames = [
    { index: 0, tMs: 1_000, label: label(), audioEventId: 'a1' as string | undefined, window: 'event' as const },
    { index: 1, tMs: 1_200, label: label(), audioEventId: 'a1' as string | undefined, window: 'event' as const },
    { index: 2, tMs: 5_000, label: label(), audioEventId: 'a2' as string | undefined, window: 'event' as const },
    { index: 3, tMs: 5_200, label: label(), audioEventId: 'a2' as string | undefined, window: 'event' as const },
  ];
  const events = buildPostureEvents(frames, 60_000);
  assert.equal(events.length, 2, `实际 ${events.length} 段（跨事件被合并了）`);
  assert.deepEqual(
    events.map((e) => e.relatedAudioEventId).sort(),
    ['a1', 'a2'],
  );
  assert.ok(events.every((e) => e.window === 'event'));
});

check('合段：事件段用 0.4s 余量、铺底段仍用 2s 余量', () => {
  const eventFrames = [
    { index: 0, tMs: 1_000, label: label(), audioEventId: 'a1', window: 'event' as const },
    { index: 1, tMs: 1_200, label: label(), audioEventId: 'a1', window: 'event' as const },
  ];
  const ev = buildPostureEvents(eventFrames, 60_000);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].startMs, 600);
  assert.equal(ev[0].endMs, 1_600);

  const baseFrames = [
    { index: 0, tMs: 1_000, label: label(), window: 'baseline' as const },
    { index: 1, tMs: 1_200, label: label(), window: 'baseline' as const },
  ];
  const base = buildPostureEvents(baseFrames, 60_000);
  assert.equal(base.length, 1);
  assert.equal(base[0].startMs, 0); // 1000 - 2000 夹到 0
  assert.equal(base[0].endMs, 3_200);
  assert.equal(base[0].relatedAudioEventId, undefined);
  assert.equal(base[0].window, 'baseline');
});

check('合段：没有 audioEventId 的旧数据仍然按铺底处理（向后兼容）', () => {
  const legacy = [
    { index: 0, tMs: 3_000, label: label() },
    { index: 1, tMs: 3_200, label: label() },
  ];
  const events = buildPostureEvents(legacy, 60_000);
  assert.equal(events.length, 1);
  assert.equal(events[0].window, 'baseline');
  assert.equal(events[0].relatedAudioEventId, undefined);
});

/* ---------- 汇总 ---------- */

console.log('');
if (fail === 0) {
  console.log(`全部通过：${pass} 项`);
} else {
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
