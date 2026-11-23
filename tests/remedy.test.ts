/**
 * 「未测量 → 补救动作」的断言。
 *
 * 核心不变量：**任何 unclear 事件都必须能拿到一句非空的"怎么办"**。
 * 这条断言的意义：以后谁都不许只写「没测到」就完事。
 */
import assert from 'node:assert/strict';
import {
  DEFAULT_REMEDY,
  emptyPostureCopy,
  remedyFor,
} from '../src/services/recording/remedy';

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

/* ---------------- 原因 → 动作 ---------------- */

check('被琴体挡住 → 换机位', () => {
  const r = remedyFor('这一段手部被琴体挡住，关键点不完整');
  assert.ok(r.includes('机位'), r);
});

check('太暗 → 开灯或挪近', () => {
  assert.ok(remedyFor('画面太暗').includes('灯'));
});

check('画面糊 → 擦镜头对焦', () => {
  assert.ok(remedyFor('手部影像模糊').includes('对焦'));
});

check('双手没入镜 → 放远半米', () => {
  const r = remedyFor('画面里没看到两只手');
  assert.ok(r.includes('放远') || r.includes('进画面'), r);
});

check('手太小 → 挪近到 1 米', () => {
  assert.ok(remedyFor('手在画面里太小').includes('1 米'));
});

check('没拿到画面 → 等预览再检查机位', () => {
  assert.ok(remedyFor('未拍到画面').includes('检查机位'));
});

/* ---------------- 兜底 ---------------- */

check('空原因 → 通用兜底，不是空串', () => {
  assert.equal(remedyFor(''), DEFAULT_REMEDY);
  assert.equal(remedyFor(undefined), DEFAULT_REMEDY);
  assert.ok(DEFAULT_REMEDY.length > 0);
});

check('认不出的原因 → 兜底，绝不返回空', () => {
  const weird = ['???', 'xyz', '一切正常但就是没测到', '——'];
  for (const w of weird) {
    const r = remedyFor(w);
    assert.ok(typeof r === 'string' && r.length > 0, `输入 ${JSON.stringify(w)} 返回空`);
  }
});

check('frame 类问题优先给取景建议', () => {
  const r = remedyFor('无法判断', 'frame');
  assert.ok(r.includes('进画面'), r);
});

/* ---------------- 不变量 ---------------- */

check('不变量：每个 unclear 事件都能拿到非空 remedy', () => {
  const cases = [
    { reason: '这一段手部被琴体挡住', kind: 'posture' as const },
    { reason: '', kind: 'posture' as const },
    { reason: undefined, kind: 'frame' as const },
    { reason: '坐姿上半身出画', kind: 'frame' as const },
    { reason: '太暗', kind: 'posture' as const },
  ];
  for (const c of cases) {
    const r = remedyFor(c.reason, c.kind);
    assert.ok(r.trim().length > 0, `未给出补救：${JSON.stringify(c)}`);
  }
});

/* ---------------- 空态三段式 ---------------- */

check('零帧 + 有音频：说明仍可信', () => {
  const c = emptyPostureCopy({ frameCount: 0, audioEventCount: 5 });
  assert.ok(c.why.includes('一帧'), c.why);
  assert.ok(c.stillTrustworthy.includes('5 条'), c.stillTrustworthy);
  assert.ok(c.stillTrustworthy.includes('不受影响'), c.stillTrustworthy);
  assert.ok(c.nextTime.includes('1 米'), c.nextTime);
});

check('有帧但都看不清：说清是"看不清"而不是"没录"', () => {
  const c = emptyPostureCopy({ frameCount: 36, audioEventCount: 3 });
  assert.ok(c.why.includes('36 帧'), c.why);
  assert.ok(c.why.includes('没有一帧'), c.why);
});

check('音频也空：如实说"没判出来"，不暗示"没问题"', () => {
  const c = emptyPostureCopy({ frameCount: 0, audioEventCount: 0 });
  assert.ok(c.stillTrustworthy.includes('不代表'), c.stillTrustworthy);
  assert.ok(c.stillTrustworthy.includes('没判出'), c.stillTrustworthy);
});

console.log('');
if (fail === 0) {
  console.log(`全部通过：${pass} 项`);
} else {
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
