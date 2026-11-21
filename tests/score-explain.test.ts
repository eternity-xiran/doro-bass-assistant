/**
 * 分数解释断言。
 *
 * 核心不是"文案好不好看"，而是**说明必须与实际算法一致**：
 * 综合分用 computeOverall 现算，所以这里要验证 explainScore().overall
 * 与 computeOverall() 在每种输入下都相等——文案不能自己编一个数。
 */
import assert from 'node:assert/strict';
import { explainScore } from '../src/services/score-explain';
import { computeOverall } from '../src/services/rhythm-score';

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

/* ---------------- 两维都有数据 ---------------- */

check('两维齐全：公式写 0.6 / 0.4，结果等于加权', () => {
  const r = explainScore({ accuracy: 82, rhythm: 74, noteHits: 18, noteTotal: 20 });
  assert.equal(r.overall, 79); // 82*0.6 + 74*0.4 = 79
  assert.equal(r.formula, '82 × 0.6 + 74 × 0.4 = 79');
  assert.equal(r.skipped.length, 0);
  assert.equal(r.parts.length, 2);
  assert.equal(r.parts[0].weight, 0.6);
  assert.equal(r.parts[1].weight, 0.4);
});

check('两维齐全：音准那一项写明命中数', () => {
  const r = explainScore({ accuracy: 90, rhythm: 80, noteHits: 18, noteTotal: 20 });
  assert.equal(r.parts[0].note, '18/20 个音命中');
});

/* ---------------- 缺测：节奏 ---------------- */

check('节奏缺测：只用音准，且公式标明「仅音准」', () => {
  const r = explainScore({ accuracy: 82, rhythm: null, noteHits: 18, noteTotal: 20 });
  assert.equal(r.overall, 82);
  assert.equal(r.formula, '82（仅音准）');
  assert.ok(r.skipped[0].includes('节奏'), r.skipped.join('|'));
  assert.equal(r.parts[0].weight, 1, '节奏缺测时音准权重应为 1');
  assert.equal(r.parts[1].weight, 0);
});

check('节奏缺测：说明里明确写「不按 0 分计」', () => {
  const r = explainScore({ accuracy: 82, rhythm: null, noteHits: 18, noteTotal: 20 });
  const text = r.lines.join(' ');
  assert.ok(text.includes('不按 0 分计'), text);
  assert.ok(text.includes('拉低总分'), text);
});

/* ---------------- 缺测：音准 ---------------- */

check('音准缺测：不给综合分（不是 0 分）', () => {
  const r = explainScore({ accuracy: null, rhythm: 70, noteHits: 0, noteTotal: 0 });
  assert.equal(r.overall, null);
  assert.equal(r.formula, '未评分');
  assert.ok(r.skipped.some((s) => s.includes('音准')), r.skipped.join('|'));
  assert.ok(r.lines[0].includes('不给综合分'), r.lines.join('|'));
});

/* ---------------- 一致性：文案不能自己算 ---------------- */

check('说明里的 overall 与 computeOverall 逐组一致', () => {
  const cases: Array<[number | null, number | null]> = [
    [100, 100],
    [0, 0],
    [82, 74],
    [60, null],
    [null, 60],
    [null, null],
    [33.4, 66.6],
  ];
  for (const [a, rr] of cases) {
    const explained = explainScore({ accuracy: a, rhythm: rr, noteHits: 1, noteTotal: 2 });
    assert.equal(
      explained.overall,
      computeOverall(a, rr),
      `accuracy=${a} rhythm=${rr} 时解释与算法不一致`,
    );
  }
});

check('小数输入先取整再展示（分数位置不出现小数）', () => {
  const r = explainScore({ accuracy: 82.6, rhythm: 74.2, noteHits: 1, noteTotal: 1 });
  assert.equal(r.overall, computeOverall(82.6, 74.2));
  // 公式里的 0.6 / 0.4 是权重，必须保留；这里查的是三个分数位置都是整数
  assert.match(r.formula, /^\d+ × 0\.6 \+ \d+ × 0\.4 = \d+$/, r.formula);
});

check('四舍五入边界：82.5 与 74.5 不出现银行家舍入差异', () => {
  const r = explainScore({ accuracy: 82.5, rhythm: 74.5, noteHits: 1, noteTotal: 1 });
  assert.equal(r.overall, Math.round(82.5 * 0.6 + 74.5 * 0.4));
});

console.log('');
if (fail === 0) {
  console.log(`全部通过：${pass} 项`);
} else {
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
