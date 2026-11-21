/**
 * 生成编排层断言。
 *
 * chat 是注入的假函数，所以四条路径都能测：
 *   一次成功 / 第一次坏第二次好 / 两次都坏 → 兜底 / 网络失败 → 立刻兜底。
 */
import assert from 'node:assert/strict';
import {
  clearGeneratedLessons,
  findGeneratedLesson,
  makeGeneratedLesson,
  nextGeneratedId,
  registerGeneratedLesson,
} from '../src/services/generated-lessons';
import {
  generateBasslineLesson,
  rootNameOf,
} from '../src/services/ai/bassline-run';
import type { ChatFn } from '../src/services/ai/bassline-run';
import type { BasslineSpec } from '../src/services/ai/bassline-gen';

let pass = 0;
let fail = 0;
const failures: string[] = [];

function check(name: string, fn: () => void | Promise<void>): void {
  try {
    const r = fn();
    if (r instanceof Promise) {
      r.then(() => {
        pass += 1;
        console.log(`✓ ${name}`);
      }).catch((e: unknown) => {
        fail += 1;
        const msg = e instanceof Error ? e.message : String(e);
        failures.push(`${name} -> ${msg}`);
        console.log(`✗ ${name}\n    ${msg}`);
      });
      return;
    }
    pass += 1;
    console.log(`✓ ${name}`);
  } catch (e) {
    fail += 1;
    const msg = e instanceof Error ? e.message : String(e);
    failures.push(`${name} -> ${msg}`);
    console.log(`✗ ${name}\n    ${msg}`);
  }
}

const spec: BasslineSpec = { rootPc: 9, bars: 1, startFret: 0, spanFret: 7, bpm: 70 };
const goodReply = JSON.stringify({ notes: [{ midi: 33 }, { midi: 40 }, { midi: 33 }, { midi: 36 }] });
const badReply = JSON.stringify({ notes: [{ midi: 40 }, { midi: 40 }, { midi: 40 }, { midi: 40 }] });

/** 按顺序吐预设回复的假客户端，并记录被调用次数 */
function fakeChat(replies: ({ ok: true; text: string } | { ok: false; error: string })[]): ChatFn & { calls: number } {
  let i = 0;
  const fn = (async () => {
    fn.calls += 1;
    const r = replies[Math.min(i, replies.length - 1)];
    i += 1;
    return r;
  }) as unknown as ChatFn & { calls: number };
  fn.calls = 0;
  return fn;
}

async function main(): Promise<void> {
  /* ---------------- 组装 ---------------- */

  check('id 唯一（同毫秒内也不撞）', () => {
    const a = nextGeneratedId(1_700_000_000_000);
    const b = nextGeneratedId(1_700_000_000_000);
    assert.notEqual(a, b);
  });

  check('组装出的 Lesson 字段齐全', () => {
    const notes = [
      { midi: 33, name: 'A1', string: 3 as const, fret: 0 },
      { midi: 40, name: 'E2', string: 2 as const, fret: 2 },
    ];
    const lesson = makeGeneratedLesson({ spec, notes, source: 'ai', rootName: 'A' });
    assert.equal(lesson.pattern.length, 2);
    assert.ok(lesson.title.includes('AI 生成'));
    assert.ok(lesson.bpmRange[0] < lesson.bpmRange[1]);
    assert.equal(lesson.loops, 1);
    assert.equal(lesson.isDrill, true);
    assert.ok(lesson.points.length > 0);
  });

  check('兜底来源的标题写明是规则练习（不冒充 AI）', () => {
    const notes = [{ midi: 33, name: 'A1', string: 3 as const, fret: 0 }];
    const lesson = makeGeneratedLesson({ spec, notes, source: 'rule-fallback', rootName: 'A' });
    assert.ok(lesson.title.includes('规则练习'), lesson.title);
    assert.ok(!lesson.title.includes('AI'), lesson.title);
  });

  check('空音符直接报错（不产出残缺练习）', () => {
    assert.throws(() => makeGeneratedLesson({ spec, notes: [], source: 'ai', rootName: 'A' }));
  });

  check('注册表能查到，且容量有限', () => {
    clearGeneratedLessons();
    const notes = [{ midi: 33, name: 'A1', string: 3 as const, fret: 0 }];
    const ids: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      const l = registerGeneratedLesson(makeGeneratedLesson({ spec, notes, source: 'ai', rootName: 'A' }));
      ids.push(l.id);
    }
    assert.ok(findGeneratedLesson(ids[11]), '最后一条应当还在');
    assert.equal(findGeneratedLesson(ids[0]), null, '最早的应被挤出');
  });

  check('查不存在的 id 返回 null', () => {
    assert.equal(findGeneratedLesson('nope'), null);
    assert.equal(findGeneratedLesson(null), null);
  });

  /* ---------------- 编排 ---------------- */

  check('第一次就成功 → source=ai，只调一次', async () => {
    clearGeneratedLessons();
    const chat = fakeChat([{ ok: true, text: goodReply }]);
    const out = await generateBasslineLesson({ spec, rootName: 'A', chat });
    assert.equal(out.source, 'ai');
    assert.equal(out.attempts, 1);
    assert.equal(chat.calls, 1);
    assert.equal(out.lesson.pattern.length, 4);
    assert.ok(findGeneratedLesson(out.lesson.id), '应当已登记');
  });

  check('第一次坏、第二次好 → 重试一次后成功', async () => {
    clearGeneratedLessons();
    const chat = fakeChat([{ ok: true, text: badReply }, { ok: true, text: goodReply }]);
    const out = await generateBasslineLesson({ spec, rootName: 'A', chat });
    assert.equal(out.source, 'ai');
    assert.equal(out.attempts, 2);
    assert.equal(chat.calls, 2);
  });

  check('两次都坏 → 退兜底，并带回失败原因', async () => {
    clearGeneratedLessons();
    const chat = fakeChat([{ ok: true, text: badReply }, { ok: true, text: badReply }]);
    const out = await generateBasslineLesson({ spec, rootName: 'A', chat });
    assert.equal(out.source, 'rule-fallback');
    assert.ok(out.failCode, '应当记录失败码');
    assert.ok(out.lesson.title.includes('规则练习'));
    assert.ok(out.lesson.pattern.length === 4);
    for (const n of out.lesson.pattern) {
      assert.equal(typeof n.string, 'number');
      assert.equal(typeof n.fret, 'number');
    }
  });

  check('网络失败 → 不重试，立刻兜底', async () => {
    clearGeneratedLessons();
    const chat = fakeChat([{ ok: false, error: '网络不可用' }]);
    const out = await generateBasslineLesson({ spec, rootName: 'A', chat });
    assert.equal(out.source, 'rule-fallback');
    assert.equal(out.failCode, 'chat_failed');
    assert.equal(chat.calls, 1, '不应重试网络失败');
  });

  check('客户端抛异常 → 兜底而不是把异常抛给界面', async () => {
    clearGeneratedLessons();
    let calls = 0;
    const chat: ChatFn = async () => {
      calls += 1;
      throw new Error('boom');
    };
    const out = await generateBasslineLesson({ spec, rootName: 'A', chat });
    assert.equal(out.source, 'rule-fallback');
    assert.equal(out.failCode, 'chat_threw');
    assert.equal(calls, 1);
  });

  check('根音显示名换算正确', () => {
    assert.equal(rootNameOf(9), 'A');
    assert.equal(rootNameOf(4), 'E');
    assert.equal(rootNameOf(0), 'C');
    assert.equal(rootNameOf(2), 'D');
  });

  await new Promise((r) => setTimeout(r, 50));
  console.log('');
  if (fail === 0) {
    console.log(`全部通过：${pass} 项`);
  } else {
    console.log(`通过 ${pass} 项，失败 ${fail} 项`);
    for (const f of failures) console.log(`  - ${f}`);
  }
  process.exit(fail === 0 ? 0 : 1);
}

void main();
