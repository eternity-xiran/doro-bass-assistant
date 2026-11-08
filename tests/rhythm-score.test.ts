/**
 * 「分数不再骗人」的验收断言。
 *
 * 核心规矩：没有真实测量就返回 null，界面显示"未测量"，绝不能显示 0。
 */
import assert from 'node:assert/strict';
import {
  computeAvgCents,
  computeOverall,
  computeRhythm,
  MIN_RHYTHM_SAMPLES,
  OFFSET_DECAY_MS,
} from '../src/services/rhythm-score';
import type { NoteResult } from '../src/types/bass';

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

/** 造 n 个命中音符，偏移按 offsets 循环取值；不传 offsetMs 模拟"按拍窗口模式" */
function notes(n: number, offsets?: number[], cents?: (number | null)[]): NoteResult[] {
  return Array.from({ length: n }, (_, i) => {
    const base: NoteResult = {
      loop: 0,
      step: i,
      expectedMidi: 40,
      expectedName: 'E1',
      detectedMidi: 40,
      detectedName: 'E1',
      cents: cents ? (cents[i % cents.length] as number | null) : 5,
      clarity: 0.9,
      verdict: 'hit',
    };
    if (!offsets) return base;
    return { ...base, offsetMs: offsets[i % offsets.length] };
  });
}

/* ---------- 节奏分：只用真实 offsetMs ---------- */

check('按拍窗口模式（没有 offsetMs）→ 节奏分为 null，不是 0', () => {
  const r = computeRhythm(notes(40));
  assert.equal(r.score, null);
  assert.equal(r.avgOffsetMs, null);
  assert.equal(r.sampleCount, 0);
});

check('样本不足（< MIN_RHYTHM_SAMPLES）→ null', () => {
  const few = notes(MIN_RHYTHM_SAMPLES - 1, [10]);
  const r = computeRhythm(few);
  assert.equal(r.score, null);
  assert.equal(r.sampleCount, MIN_RHYTHM_SAMPLES - 1);
});

check('刚好够样本 → 出分', () => {
  const r = computeRhythm(notes(MIN_RHYTHM_SAMPLES, [10]));
  assert.notEqual(r.score, null);
  assert.equal(r.sampleCount, MIN_RHYTHM_SAMPLES);
});

check('零偏移 → 100 分，平均偏差 0ms', () => {
  const r = computeRhythm(notes(20, [0]));
  assert.equal(r.score, 100);
  assert.equal(r.avgOffsetMs, 0);
});

check('平均偏差取绝对值（提前和滞后一样对待）', () => {
  const r = computeRhythm(notes(20, [-40, 40]));
  assert.equal(r.avgOffsetMs, 40);
});

check('偏移越大分越低（单调）', () => {
  const a = computeRhythm(notes(20, [10])).score as number;
  const b = computeRhythm(notes(20, [60])).score as number;
  const c = computeRhythm(notes(20, [200])).score as number;
  assert.ok(a > b && b > c, `${a} > ${b} > ${c}`);
});

check('衰减公式与常量一致（120ms 处约 37 分）', () => {
  const r = computeRhythm(notes(20, [OFFSET_DECAY_MS]));
  assert.equal(r.score, Math.round(100 * Math.exp(-1)));
});

check('missed 不参与节奏计算', () => {
  const withMissed = notes(20, [10]).map((n, i) =>
    i % 2 === 0 ? { ...n, verdict: 'missed' as const, offsetMs: undefined } : n,
  );
  const r = computeRhythm(withMissed);
  assert.equal(r.avgOffsetMs, 10);
  assert.equal(r.sampleCount, 10);
});

check('score 被夹在 0–100', () => {
  const r = computeRhythm(notes(20, [99999]));
  assert.ok((r.score as number) >= 0 && (r.score as number) <= 100);
});

/* ---------- 平均音分：同一条规矩 ---------- */

check('没有 cents → null，不显示 ±0 音分', () => {
  assert.equal(computeAvgCents(notes(10)), computeAvgCents(notes(10)));
  const none = notes(10).map((n) => ({ ...n, cents: null }));
  assert.equal(computeAvgCents(none), null);
});

check('平均音分取绝对值', () => {
  assert.equal(computeAvgCents(notes(10, undefined, [-20, 20])), 20);
});

/* ---------- 综合分 ---------- */

check('节奏为 null 时只用音准，不拿 0 顶替', () => {
  assert.equal(computeOverall(80, null), 80);
});

check('音准为 null → 综合为 null', () => {
  assert.equal(computeOverall(null, 90), null);
});

check('两者都有 → 6:4 加权', () => {
  assert.equal(computeOverall(80, 90), Math.round(80 * 0.6 + 90 * 0.4));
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
