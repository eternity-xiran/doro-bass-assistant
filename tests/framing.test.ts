/** 取景自检的纯逻辑断言：解析宽容度、结论映射、是否该拦。 */
import assert from 'node:assert/strict';
import {
  judgeFraming,
  parseRawFraming,
  shouldWarn,
  syntheticFraming,
} from '../src/services/recording/framing-core';
import type { RawFraming } from '../src/services/recording/framing-core';
import {
  FRAMING_PROMPT_VERSION,
  FRAMING_SYSTEM_PROMPT,
} from '../src/services/recording/framing-prompts';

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

const raw = (o: Partial<RawFraming>): RawFraming => ({
  bothHands: true,
  handSize: 'ok',
  clear: true,
  ...o,
});

/* ---------- 解析：该宽容的地方要宽容 ---------- */

check('标准回复能解析', () => {
  const r = parseRawFraming({ bothHands: true, handSize: 'ok', clear: true, reason: '可以' });
  assert.ok(r);
  assert.equal(r.bothHands, true);
  assert.equal(r.handSize, 'ok');
  assert.equal(r.reason, '可以');
});

check('字符串 "false" 也当 false（模型常这么写）', () => {
  const r = parseRawFraming({ bothHands: 'false', clear: 'true' });
  assert.ok(r);
  assert.equal(r.bothHands, false);
  assert.equal(r.clear, true);
});

check('缺 bothHands 时按乐观处理，不误报"看不到手"', () => {
  const r = parseRawFraming({ handSize: 'ok' });
  assert.ok(r);
  assert.equal(r.bothHands, true);
});

check('handSize 乱写 → unknown，不抛异常', () => {
  const r = parseRawFraming({ bothHands: true, handSize: 'huge', clear: true });
  assert.ok(r);
  assert.equal(r.handSize, 'unknown');
});

check('完全无法判断 → null', () => {
  assert.equal(parseRawFraming({}), null);
  assert.equal(parseRawFraming(null), null);
  assert.equal(parseRawFraming('字符串'), null);
  assert.equal(parseRawFraming([]), null);
});

check('reason 被截断到 60 字', () => {
  const r = parseRawFraming({ bothHands: true, clear: true, reason: 'x'.repeat(200) });
  assert.ok(r);
  assert.equal(r.reason?.length, 60);
});

/* ---------- 结论映射 ---------- */

check('两只手都在 + 大小合适 + 清楚 → ok', () => {
  const r = judgeFraming(raw({}));
  assert.equal(r.verdict, 'ok');
  assert.equal(shouldWarn(r.verdict), false);
});

check('看不到手 → no_hands，并给出"放远/朝左"的提示', () => {
  const r = judgeFraming(raw({ bothHands: false }));
  assert.equal(r.verdict, 'no_hands');
  assert.ok(r.hint.includes('两只手'), r.hint);
  assert.equal(shouldWarn(r.verdict), true);
});

check('看不清（暗/糊）→ unclear，提示开灯', () => {
  const r = judgeFraming(raw({ clear: false }));
  assert.equal(r.verdict, 'unclear');
  assert.ok(r.hint.includes('暗') || r.hint.includes('灯'), r.hint);
});

check('手太小 → too_far，提示挪近到约 1 米', () => {
  const r = judgeFraming(raw({ handSize: 'small' }));
  assert.equal(r.verdict, 'too_far');
  assert.ok(r.hint.includes('1 米'), r.hint);
});

check('优先级：看不到手 > 看不清 > 太小', () => {
  const r = judgeFraming(raw({ bothHands: false, clear: false, handSize: 'small' }));
  assert.equal(r.verdict, 'no_hands');
  const r2 = judgeFraming(raw({ clear: false, handSize: 'small' }));
  assert.equal(r2.verdict, 'unclear');
});

check('手太大（large）不拦：可能只是只拍到一只手，交给 bothHands 判', () => {
  const r = judgeFraming(raw({ handSize: 'large' }));
  assert.equal(r.verdict, 'ok');
  assert.equal(shouldWarn(r.verdict), false);
});

/* ---------- 失败与跳过 ---------- */

check('没配 AI → no_ai，且不拦路', () => {
  const r = syntheticFraming('no_ai');
  assert.equal(r.verdict, 'no_ai');
  assert.equal(shouldWarn(r.verdict), false);
  assert.ok(r.hint.includes('跳过'), r.hint);
});

check('检查失败 → error，允许继续录', () => {
  const r = syntheticFraming('error', '网络超时');
  assert.equal(r.verdict, 'error');
  assert.equal(shouldWarn(r.verdict), false);
  assert.equal(r.detail, '网络超时');
});

/* ---------------- 提示词口径（防漂移） ---------------- */

check('提示词给了手宽占画面宽度的量化锚点', () => {
  // 这三个区间是从实测里定出来的：手宽 12.5% 时关键点稳；
  // 低于 1/10 就分不清手指与琴弦的接触。
  assert.ok(FRAMING_SYSTEM_PROMPT.includes('1/10'), '缺少 1/10 下界');
  assert.ok(FRAMING_SYSTEM_PROMPT.includes('1/3'), '缺少 1/3 上界');
  assert.ok(FRAMING_SYSTEM_PROMPT.includes('占画面宽度'), '没说明按什么比例估');
});

check('提示词要求先估比例再填 handSize（而不是凭感觉）', () => {
  assert.ok(FRAMING_SYSTEM_PROMPT.includes('先估这个比例'), '缺少"先估比例"的顺序要求');
});

check('提示词版本号已随口径更新', () => {
  // 改提示词必须改版本号，否则排查"同图两次不同结论"时无法区分口径
  assert.equal(FRAMING_PROMPT_VERSION, '2026-11-22.1');
});

check('只有三种结论会拦（no_hands / too_far / unclear）', () => {
  assert.equal(shouldWarn('ok'), false);
  assert.equal(shouldWarn('no_ai'), false);
  assert.equal(shouldWarn('error'), false);
  assert.equal(shouldWarn('no_hands'), true);
  assert.equal(shouldWarn('too_far'), true);
  assert.equal(shouldWarn('unclear'), true);
});

console.log('');
if (fail === 0) {
  console.log(`全部通过：${pass} 项`);
} else {
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
