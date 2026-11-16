/** 激活码的纯逻辑断言：规范化、分组显示、错误文案。 */
import assert from 'node:assert/strict';
import {
  formatCode,
  isCompleteCode,
  normalizeCode,
  reasonText,
} from '../src/services/activation-core';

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

const CODE = '1234567890123456';

/* ---------- 规范化 ---------- */

check('纯 16 位数字原样保留', () => {
  assert.equal(normalizeCode(CODE), CODE);
});

check('带空格/横线/零宽字符也能认出来', () => {
  assert.equal(normalizeCode('1234 5678-9012 3456'), CODE);
  assert.equal(normalizeCode('1234\u200b5678\u200b9012\u200b3456'), CODE);
});

check('多余的数字被截断到 16 位（用户多输不会炸）', () => {
  assert.equal(normalizeCode('1234567890123456999'), CODE);
});

check('空输入 / null 不抛异常', () => {
  assert.equal(normalizeCode(''), '');
  assert.equal(normalizeCode(undefined as unknown as string), '');
});

check('纯字母/符号被清成空', () => {
  assert.equal(normalizeCode('abcd-efgh'), '');
});

/* ---------- 完整性 ---------- */

check('16 位才算完整', () => {
  assert.equal(isCompleteCode(CODE), true);
  assert.equal(isCompleteCode('123456789012345'), false, '15 位不算完整');
  assert.equal(isCompleteCode(''), false);
});

check('超过 16 位也算完整（多输的部分其实被截掉了）', () => {
  assert.equal(isCompleteCode('1234567890123456999'), true);
});

/* ---------- 分组显示 ---------- */

check('按 4 位分组显示', () => {
  assert.equal(formatCode(CODE), '1234 5678 9012 3456');
});

check('不足 4 位时不留尾随空格', () => {
  assert.equal(formatCode('123'), '123');
  assert.equal(formatCode('1234'), '1234');
});

check('8 位时刚好一组空格', () => {
  assert.equal(formatCode('12345678'), '1234 5678');
});

check('分组后再规范化能还原（输入框来回编辑不会丢数字）', () => {
  const shown = formatCode(CODE);
  assert.equal(normalizeCode(shown), CODE);
});

/* ---------- 错误文案 ---------- */

check('每个原因都有非空文案，且不含工程术语', () => {
  const reasons = [
    'format',
    'invalid',
    'used',
    'not_configured',
    'upstream',
    'network',
    'not_enabled',
  ] as const;
  for (const r of reasons) {
    const text = reasonText(r);
    assert.ok(text.length > 4, `${r} 的文案太短`);
    assert.ok(!/409|500|undefined|null/i.test(text), `${r} 的文案含工程术语：${text}`);
  }
});

check('「已被使用」和「无效」是两句不同的话', () => {
  assert.notEqual(reasonText('used'), reasonText('invalid'));
});

check('未知原因有兜底文案，不会显示 undefined', () => {
  const text = reasonText('something-else' as never);
  assert.ok(text.includes('重试'));
});

console.log('');
if (fail === 0) {
  console.log(`全部通过：${pass} 项`);
} else {
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
