/** 埋点的纯逻辑断言：过滤规则 + 开关 + 设备 id。 */
import assert from 'node:assert/strict';
import { sanitizeProps } from '../src/services/telemetry-core';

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

check('只保留数字和短字符串', () => {
  const out = sanitizeProps({ a: 1, b: 'x', c: true as unknown as string, d: null as unknown as string });
  assert.equal(out.a, 1);
  assert.equal(out.b, 'x');
  assert.equal('c' in out, false, '布尔值应被丢掉');
  assert.equal('d' in out, false, 'null 应被丢掉');
});

check('数字保留两位小数（避免把长浮点带出去）', () => {
  const out = sanitizeProps({ n: 1.23456789 });
  assert.equal(out.n, 1.23);
});

check('NaN / Infinity 被丢掉（JSON 里会变成 null）', () => {
  const out = sanitizeProps({ a: Number.NaN, b: Number.POSITIVE_INFINITY, c: 5 });
  assert.equal('a' in out, false);
  assert.equal('b' in out, false);
  assert.equal(out.c, 5);
});

check('长字符串被截断到 40 字符', () => {
  const long = 'x'.repeat(200);
  const out = sanitizeProps({ s: long });
  assert.equal(String(out.s).length, 40);
});

check('字段名被截断到 30 字符', () => {
  const key = 'k'.repeat(80);
  const out = sanitizeProps({ [key]: 1 });
  const keys = Object.keys(out);
  assert.equal(keys.length, 1);
  assert.equal(keys[0].length, 30);
});

check('最多 8 个字段（防止有人塞一整本数据进来）', () => {
  const many: Record<string, number> = {};
  for (let i = 0; i < 30; i += 1) many[`k${i}`] = i;
  const out = sanitizeProps(many);
  assert.equal(Object.keys(out).length, 8);
});

check('空输入返回空对象，不抛异常', () => {
  assert.deepEqual(sanitizeProps(undefined), {});
  assert.deepEqual(sanitizeProps({}), {});
});

console.log('');
if (fail === 0) {
  console.log(`全部通过：${pass} 项`);
} else {
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
