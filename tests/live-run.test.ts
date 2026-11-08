/**
 * 实时练习逻辑的验收断言（纯逻辑，不需要真机）。
 *
 * 对应需求：
 *   - 红只标"明显弹错"（wrong_note / missed），音名对但有偏差不标红；
 *   - 中断次数单独统计，且不计入节奏；
 *   - 报告取**最后一次**；
 *   - 反复错的位置（错 ≥2 次）才出加练卡；
 *   - 报告"如实写"：错过几次、最后一次有没有改对；
 *   - 片段按小节切、整曲才滚动。
 */
import assert from 'node:assert/strict';
import {
  appendResult,
  barIndexOf,
  classifyLiveVerdict,
  createAttempt,
  maskStatesForMode,
  summarizeBar,
  describePositionHistory,
  planBars,
  pickRepeatErrorPositions,
  summarizeRun,
  type Attempt,
} from '../src/services/recording/live-run';
import type { NoteState } from '../src/services/recording/live-run';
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

function note(verdict: NoteResult['verdict'], cents = 0): NoteResult {
  return {
    loop: 0,
    step: 0,
    expectedMidi: 40,
    expectedName: 'E1',
    detectedMidi: verdict === 'missed' ? null : 40,
    detectedName: verdict === 'missed' ? null : 'E1',
    cents,
    clarity: 0.9,
    verdict,
  };
}

/** 用一串 verdict 造一次尝试段 */
function attempt(seq: number, startIndex: number, verdicts: NoteResult['verdict'][]): Attempt {
  let b = createAttempt(seq, startIndex);
  for (let i = 0; i < verdicts.length; i += 1) {
    b = appendResult(b, startIndex + i, note(verdicts[i]));
  }
  return b;
}

/* ---------- 颜色规则 ---------- */

check('实时颜色：弹对 = 绿', () => {
  assert.equal(classifyLiveVerdict(note('hit')), 'green');
});

check('实时颜色：弹成别的音 = 红', () => {
  assert.equal(classifyLiveVerdict(note('wrong_note')), 'red');
});

check('实时颜色：该弹没弹 = 红', () => {
  assert.equal(classifyLiveVerdict(note('missed')), 'red');
});

check('实时颜色：音名对但有音分偏差 = 不上色（留给报告）', () => {
  assert.equal(classifyLiveVerdict(note('off_pitch', 40)), 'none');
});

/* ---------- 尝试段 ---------- */

check('appendResult 不改原对象（便于 React 比较）', () => {
  const a = createAttempt(0, 0);
  const b = appendResult(a, 0, note('hit'));
  assert.equal(a.noteCount, 0);
  assert.equal(b.noteCount, 1);
  assert.equal(b.hits, 1);
});

check('一次弹完 = 0 次中断', () => {
  const s = summarizeRun([attempt(0, 0, ['hit', 'hit', 'hit'])]);
  assert.equal(s.interruptions, 0);
  assert.equal(s.attempts.length, 1);
});

check('断开一次 = 1 次中断（回退重弹也算）', () => {
  const s = summarizeRun([
    attempt(0, 0, ['hit', 'wrong_note']),
    attempt(1, 0, ['hit', 'hit']),
  ]);
  assert.equal(s.interruptions, 1);
});

/* ---------- 报告取最后一次 ---------- */

check('命中率只取最后一次，不被前面差的那次拖低', () => {
  const s = summarizeRun([
    attempt(0, 0, ['wrong_note', 'wrong_note', 'hit']), // 33%
    attempt(1, 0, ['hit', 'hit', 'hit']), // 100%
  ]);
  assert.equal(s.lastAccuracy, 100);
});

check('没有尝试时命中率为 null（不显示 0）', () => {
  assert.equal(summarizeRun([]).lastAccuracy, null);
});

/* ---------- 反复错的位置 ---------- */

check('同一位置错 2 次才会被挑出来加练', () => {
  const s = summarizeRun([
    attempt(0, 0, ['wrong_note', 'hit', 'hit']),
    attempt(1, 0, ['wrong_note', 'hit', 'hit']),
  ]);
  assert.deepEqual(pickRepeatErrorPositions(s), [0]);
});

check('只错 1 次的位置不生成加练卡', () => {
  const s = summarizeRun([
    attempt(0, 0, ['wrong_note', 'hit']),
    attempt(1, 0, ['hit', 'hit']),
  ]);
  assert.deepEqual(pickRepeatErrorPositions(s), []);
});

check('不同位置分别累计，互不干扰', () => {
  // 第 1、2 个音各错两次（两个位置都要 ≥2 次才会被同时挑出来）
  const s = summarizeRun([
    attempt(0, 0, ['wrong_note', 'wrong_note']),
    attempt(1, 0, ['wrong_note', 'wrong_note']),
  ]);
  assert.deepEqual(pickRepeatErrorPositions(s), [0, 1]);
});

check('一个位置错 2 次、相邻位置只错 1 次时只挑前者', () => {
  const s = summarizeRun([
    attempt(0, 0, ['wrong_note', 'wrong_note']),
    attempt(1, 0, ['wrong_note', 'hit']),
  ]);
  assert.deepEqual(pickRepeatErrorPositions(s), [0]);
});

/* ---------- 报告"如实写" ---------- */

check('错过一次、最后一次改对了 → 如实写"改对了"', () => {
  const attempts = [attempt(0, 0, ['wrong_note', 'hit']), attempt(1, 0, ['hit', 'hit'])];
  assert.equal(describePositionHistory(0, attempts), '错过一次，最后一次改对了');
});

check('错两次、最后一次还是错 → 写"连续没弹对"', () => {
  const attempts = [attempt(0, 0, ['wrong_note', 'hit']), attempt(1, 0, ['wrong_note', 'hit'])];
  assert.equal(describePositionHistory(0, attempts), '连续 2 次没弹对');
});

check('从没错过的位置不产生这一行', () => {
  const attempts = [attempt(0, 0, ['hit', 'hit'])];
  assert.equal(describePositionHistory(0, attempts), null);
});

check('音分偏差不算"错过"，不进历史文案', () => {
  const attempts = [attempt(0, 0, ['off_pitch', 'hit'])];
  assert.equal(describePositionHistory(0, attempts), null);
});

/* ---------- 小节切分 ---------- */

check('一小节 4 拍：8 个音切成 2 小节', () => {
  assert.deepEqual(planBars(8, 4), [
    { start: 0, end: 4 },
    { start: 4, end: 8 },
  ]);
});

check('不是整数倍时最后一小节按实际长度', () => {
  assert.deepEqual(planBars(6, 4), [
    { start: 0, end: 4 },
    { start: 4, end: 6 },
  ]);
});

check('绝对序号 → 小节号', () => {
  assert.equal(barIndexOf(0, 8, 4), 0);
  assert.equal(barIndexOf(3, 8, 4), 0);
  assert.equal(barIndexOf(4, 8, 4), 1);
  assert.equal(barIndexOf(8, 8, 4), -1);
  assert.equal(barIndexOf(-1, 8, 4), -1);
});

check('0 个音不产生小节', () => {
  assert.deepEqual(planBars(0, 4), []);
});

/* ---------- 双模式反馈 ---------- */

const S: NoteState[] = ['hit', 'wrong', 'hit', 'ignored', 'hit', 'hit', 'wrong', 'hit'];

check('跟弹模式：颜色原样返回（判完立刻可见）', () => {
  assert.deepEqual(maskStatesForMode(S, 5, 'live', 4), S);
});

check('评估模式：当前小节一律 pending（弹的过程中看不到对错）', () => {
  // index=5 → 在第 2 小节内（4..7），第 1 小节（0..3）已弹完
  const shown = maskStatesForMode(S, 5, 'bar', 4);
  assert.deepEqual(shown, ['hit', 'wrong', 'hit', 'ignored', 'pending', 'pending', 'pending', 'pending']);
});

check('评估模式：跨到下一小节后才亮出上一小节', () => {
  // index=8（全部弹完）→ 两个小节都已完成
  const shown = maskStatesForMode(S, 8, 'bar', 4);
  assert.deepEqual(shown, S);
});

check('评估模式：还没开始弹时全部 pending', () => {
  assert.deepEqual(maskStatesForMode(S, 0, 'bar', 4), ['pending', 'pending', 'pending', 'pending', 'pending', 'pending', 'pending', 'pending']);
});

check('评估模式：小节长度可配（按 2 拍一小节）', () => {
  const shown = maskStatesForMode(S, 3, 'bar', 2);
  // 2 拍一小节 → index=3 在第 2 小节，只有 0..1 已弹完
  assert.deepEqual(shown, ['hit', 'wrong', 'pending', 'pending', 'pending', 'pending', 'pending', 'pending']);
});

check('小节汇总：数出对/错/偏差', () => {
  assert.deepEqual(summarizeBar(S, 0, 4), { bar: 0, hits: 2, wrongs: 1, ignored: 1, judged: 4 });
  // 第 2 小节是 ['hit','hit','wrong','hit']
  assert.deepEqual(summarizeBar(S, 1, 4), { bar: 1, hits: 3, wrongs: 1, ignored: 0, judged: 4 });
});

check('小节汇总：还没弹的音不计入', () => {
  const partial: NoteState[] = ['hit', 'pending', 'pending', 'pending'];
  assert.deepEqual(summarizeBar(partial, 0, 4), { bar: 0, hits: 1, wrongs: 0, ignored: 0, judged: 1 });
});

check('小节汇总：越界小节返回全 0 而不是崩', () => {
  assert.deepEqual(summarizeBar(S, 9, 4), { bar: 9, hits: 0, wrongs: 0, ignored: 0, judged: 0 });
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
