/**
 * 复盘 TAB 着色断言。
 *
 * 重点：`noteResults` 是**按循环展开**的，TAB 只画一份音型。
 * 直接按下标着色会错位（第 2 遍的第 1 个音画到第 1 遍的第 2 格），
 * 所以这里要验证"按 step 归并、多遍取最差"的规则。
 */
import assert from 'node:assert/strict';
import { countBad, marksFromNoteResults } from '../src/services/report-marks';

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

/** 造一批结果：每个 step 给一个 verdict，loops 遍 */
function make(loops: number, verdicts: string[]) {
  const out: Array<{ step: number; verdict: string }> = [];
  for (let l = 0; l < loops; l += 1) {
    verdicts.forEach((v, step) => out.push({ step, verdict: v }));
  }
  return out;
}

check('全命中：每一拍都是 ok', () => {
  const marks = marksFromNoteResults(make(2, ['hit', 'hit', 'hit', 'hit']), 4);
  assert.deepEqual(marks, ['ok', 'ok', 'ok', 'ok']);
});

check('两遍里只要有一遍弹错，这一拍就标 bad', () => {
  // 第 1 遍全对；第 2 遍第 1 拍弹错
  const results = [
    ...[0, 1, 2, 3].map((step) => ({ step, verdict: 'hit' })),
    { step: 0, verdict: 'hit' },
    { step: 1, verdict: 'wrong_note' },
    { step: 2, verdict: 'hit' },
    { step: 3, verdict: 'hit' },
  ];
  const marks = marksFromNoteResults(results, 4);
  assert.deepEqual(marks, ['ok', 'bad', 'ok', 'ok']);
});

check('missed（没弹）也算 bad', () => {
  const marks = marksFromNoteResults(make(1, ['hit', 'missed', 'hit']), 3);
  assert.deepEqual(marks, ['ok', 'bad', 'ok']);
});

check('off_pitch 不算 bad（音名对、只是音分偏）', () => {
  const marks = marksFromNoteResults(make(1, ['hit', 'off_pitch', 'hit']), 3);
  assert.deepEqual(marks, ['ok', 'ok', 'ok']);
});

check('越界的 step 会取模，不会写出数组外', () => {
  // 历史数据里 step 可能带偏移（比如按总拍数计），取模后仍落在音型内
  const marks = marksFromNoteResults(
    [
      { step: 0, verdict: 'hit' },
      { step: 5, verdict: 'wrong_note' }, // 5 % 4 = 1
    ],
    4,
  );
  assert.equal(marks?.length, 4);
  assert.equal(marks?.[1], 'bad');
});

check('没有任何结果 → null（不能当成"全对"）', () => {
  assert.equal(marksFromNoteResults(undefined, 4), null);
  assert.equal(marksFromNoteResults([], 4), null);
  assert.equal(marksFromNoteResults(make(0, []), 4), null);
});

check('音型长度为 0 → null（除零保护）', () => {
  assert.equal(marksFromNoteResults(make(1, ['hit']), 0), null);
});

check('没被判定到的拍保持 undefined，不冒充 ok', () => {
  // 只测了前两拍
  const marks = marksFromNoteResults(
    [
      { step: 0, verdict: 'hit' },
      { step: 1, verdict: 'hit' },
    ],
    4,
  );
  assert.equal(marks?.[0], 'ok');
  assert.equal(marks?.[1], 'ok');
  assert.equal(marks?.[2], undefined);
  assert.equal(marks?.[3], undefined);
});

check('countBad 只数 bad', () => {
  assert.equal(countBad(['ok', 'bad', 'ok', 'bad']), 2);
  assert.equal(countBad(['ok', 'ok']), 0);
  assert.equal(countBad(null), 0);
});

console.log('');
if (fail === 0) {
  console.log(`全部通过：${pass} 项`);
} else {
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
