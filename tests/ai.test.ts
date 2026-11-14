/** AI 直连层的纯逻辑断言：JSON 抠取 + 逐帧请求文案。 */
import assert from 'node:assert/strict';
import { extractJsonObject } from '../src/services/ai/json';
import { buildFrameUserText, FRAME_PROMPT_VERSION, FRAME_SYSTEM_PROMPT } from '../src/services/ai/prompts';
import { proxyEndpoint, resolveAiRoute } from '../src/services/ai/route';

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

/* ---------- JSON 抠取 ---------- */

check('干净 JSON 直接解析', () => {
  const r = extractJsonObject('{"frames":[]}');
  assert.deepEqual(r, { frames: [] });
});

check('```json 代码块能剥掉（模型最常见的行为）', () => {
  const r = extractJsonObject('```json\n{"frames":[{"index":0}]}\n```');
  assert.ok(r);
  assert.equal((r as { frames: unknown[] }).frames.length, 1);
});

check('前后带解释文字也能抠出来', () => {
  const r = extractJsonObject('好的，结果如下：\n{"frames":[{"index":0},{"index":1}]}\n以上。');
  assert.ok(r);
  assert.equal((r as { frames: unknown[] }).frames.length, 2);
});

check('数组或纯文本一律返回 null（不瞎猜）', () => {
  assert.equal(extractJsonObject('[1,2,3]'), null);
  assert.equal(extractJsonObject('模型什么都没说'), null);
  assert.equal(extractJsonObject(''), null);
});

check('坏 JSON 返回 null 而不是抛异常', () => {
  assert.equal(extractJsonObject('{"frames": [oops]}'), null);
});

/* ---------- 逐帧请求文案 ---------- */

check('请求文案说清「第几张 / 视频第几秒」', () => {
  const text = buildFrameUserText([{ tMs: 0 }, { tMs: 12_500 }]);
  assert.ok(text.includes('第 1 张画面，index=0，视频时刻 0 秒'), text);
  assert.ok(text.includes('第 2 张画面，index=1，视频时刻 12.5 秒'), text);
  assert.ok(text.includes('共 2 帧') || text.includes('2 帧画面'), text);
});

check('帧数为 0 时也不产出误导性文案', () => {
  const text = buildFrameUserText([]);
  assert.equal(typeof text, 'string');
  assert.ok(text.length > 0);
});

/* ---------- 提示词本身的约束 ---------- */

check('提示词包含「拿不准就 unknown，绝不猜」', () => {
  assert.ok(FRAME_SYSTEM_PROMPT.includes('unknown'));
  assert.ok(FRAME_SYSTEM_PROMPT.includes('不要猜'));
});

check('提示词要求纯 JSON、不要 Markdown', () => {
  assert.ok(FRAME_SYSTEM_PROMPT.includes('严格输出 JSON'));
  assert.ok(FRAME_SYSTEM_PROMPT.includes('不要 Markdown'));
});

check('提示词带版本号（便于排查线上跑的是哪一版）', () => {
  assert.ok(/^\d{4}-\d{2}-\d{2}/.test(FRAME_PROMPT_VERSION), FRAME_PROMPT_VERSION);
});


/* ---------- AI 走哪条路 ---------- */

check('填了 key → 直连（用户自己的额度）', () => {
  assert.equal(resolveAiRoute({ apiKey: 'sk-1', proxyUrl: '' }), 'direct');
});

check('填了 key 同时也配了代理 → 仍然直连（用户的选择优先）', () => {
  assert.equal(resolveAiRoute({ apiKey: 'sk-1', proxyUrl: 'https://x.fcapp.run' }), 'direct');
});

check('没 key 但配了代理 → 走共享服务', () => {
  assert.equal(resolveAiRoute({ apiKey: '', proxyUrl: 'https://x.fcapp.run' }), 'proxy');
});

check('两者都没有 → 未配置（界面要提示去填）', () => {
  assert.equal(resolveAiRoute({}), 'none');
  assert.equal(resolveAiRoute({ apiKey: '   ', proxyUrl: '  ' }), 'none');
});

check('代理地址末尾的斜杠被吃掉，不产生 //ai', () => {
  assert.equal(proxyEndpoint('https://x.fcapp.run/'), 'https://x.fcapp.run/ai');
  assert.equal(proxyEndpoint('https://x.fcapp.run///'), 'https://x.fcapp.run/ai');
  assert.equal(proxyEndpoint('  https://x.fcapp.run  '), 'https://x.fcapp.run/ai');
});

console.log('');
if (fail === 0) {
  console.log(`全部通过：${pass} 项`);
} else {
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
