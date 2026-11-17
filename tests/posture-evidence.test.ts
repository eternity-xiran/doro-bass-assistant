/**
 * 姿势事件的「怎么得出的」措辞断言。
 *
 * 为什么单独测：报告页原先只写「置信度 72%」，读起来像测量结果。
 * 真实情况是"模型看了几帧之后的自评"。措辞一旦写成测量口径，
 * 用户就会以为系统真在量角度——那是我们没有的能力。
 */
import assert from 'node:assert/strict';
import { buildPostureEvents, describePostureEvidence } from '../src/services/recording/posture-labels';
import type { FramePostureLabel, PostureFrame } from '../src/types/session';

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

/** 造一帧：默认右手手腕塌陷，可覆盖字段 */
function frame(tMs: number, patch: Partial<FramePostureLabel> = {}, index = 0): PostureFrame {
  const label: FramePostureLabel = {
    tMs,
    handsInFrame: true,
    rightHand: { wrist: 'small', thumb: 'ok' },
    leftHand: { wrist: 'ok', thumb: 'ok' },
    body: { shoulder: 'ok', torso: 'ok' },
    confidence: 0.8,
    unclear: false,
    ...patch,
  } as FramePostureLabel;
  return { index, tMs, label, thumbnailUrl: `thumb-${tMs}` } as PostureFrame;
}

check('连续 3 帧同一现象 → frameCount = 3', () => {
  const events = buildPostureEvents([frame(1000), frame(2000), frame(3000)], 10_000);
  assert.ok(events.length > 0, '应该产出事件');
  const e = events[0];
  assert.equal(e.frameCount, 3);
});

check('单帧高置信也能成段，但 frameCount = 1', () => {
  const events = buildPostureEvents([frame(1000, { confidence: 0.95 })], 10_000);
  assert.ok(events.length > 0);
  assert.equal(events[0].frameCount, 1);
});

check('证据措辞：多帧说「连续 N 帧」，单帧明确写参考价值有限', () => {
  const many = buildPostureEvents([frame(1000), frame(2000)], 10_000)[0];
  const textMany = describePostureEvidence(many);
  assert.ok(textMany.includes('连续 2 帧'), textMany);
  assert.ok(textMany.includes('模型自评'), textMany);

  const one = buildPostureEvents([frame(1000, { confidence: 0.95 })], 10_000)[0];
  const textOne = describePostureEvidence(one);
  assert.ok(textOne.includes('只看了一帧'), textOne);
  assert.ok(textOne.includes('参考价值有限'), textOne);
});

check('证据措辞绝不出现「测量」口吻（角度 / ° / 厘米）', () => {
  const events = buildPostureEvents([frame(1000), frame(2000)], 10_000);
  for (const e of events) {
    const text = describePostureEvidence(e);
    // 不能简单用 /度/ 判断 —— 「置信度」里也有“度”
    assert.ok(!/角度|°|厘米|毫米/.test(text), `出现测量口吻：${text}`);
    assert.ok(!/\d+\s*度/.test(text), `出现度数：${text}`);
  }
});

check('置信度百分比取整，且上限就是 100%（不会出现 101%）', () => {
  const events = buildPostureEvents(
    [frame(1000, { confidence: 0.999 }), frame(2000, { confidence: 0.999 })],
    10_000,
  );
  const text = describePostureEvidence(events[0]);
  assert.ok(text.includes('100%'), text);
  assert.ok(!/1[0-9][1-9]%|[2-9][0-9]{2}%/.test(text), `超过 100%：${text}`);
});

check('没有 frameCount 的历史数据也能给出措辞（不崩）', () => {
  const text = describePostureEvidence({
    id: 'x',
    startMs: 0,
    endMs: 1000,
    part: 'right_hand',
    label: 'wrist_collapsed',
    confidence: 0.7,
    unclear: false,
  });
  assert.ok(text.includes('模型自评置信度 70%'), text);
});

console.log('');
if (fail === 0) {
  console.log(`全部通过：${pass} 项`);
} else {
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
