/**
 * 端到端验证：假历史 → 自适应 → 真实生成 → 校验。
 *
 * 它回答一个断言覆盖不到的问题：**这几层串起来，实际会出什么？**
 * 单测只能证明每层各自没错；只有真跑一次，才能看到"命中率 90% 的用户"
 * 拿到的是不是一条升了难度的线。
 *
 * 用法：
 *   node tools/build-e2e/e2e-adaptive.js <函数地址>
 *
 * 只读：不写数据库、不改任何本地状态。
 */
import { adaptSpecFromHistory, summarize } from '../src/services/adaptive-spec';
import type { SessionLike } from '../src/services/adaptive-spec';
import type { NoteResult } from '../src/types/bass';
import { generateBasslineLesson, rootNameOf } from '../src/services/ai/bassline-run';
import type { ChatFn } from '../src/services/ai/bassline-run';

const ENDPOINT = process.argv[2] ?? '';
if (!ENDPOINT) {
  console.error('用法: node ... <函数地址>');
  process.exit(2);
}

/** 造一段历史：高命中（接近练熟） */
function strongHistory(): SessionLike[] {
  return [
    { noteTotal: 20, noteHits: 19, targetBpm: 80 },
    { noteTotal: 16, noteHits: 15, targetBpm: 80 },
  ];
}

/** 造一段历史：低命中，且总在 E（音级 4）上错 */
function weakHistory(): SessionLike[] {
  // NoteResult 还有 loop/step/cents/clarity 等字段，这里只关心 verdict 与音高，
  // 所以用 unknown 转一次：验证脚本造的是"最小可判断数据"，不是完整记录。
  const wrong = (midi: number, times: number) =>
    Array.from(
      { length: times },
      () =>
        ({
          expectedMidi: midi,
          expectedName: 'E2',
          detectedMidi: null,
          detectedName: null,
          verdict: 'wrong_note',
        }) as unknown as NoteResult,
    );
  return [
    { noteTotal: 20, noteHits: 6, targetBpm: 70, noteResults: wrong(40, 4) },
    { noteTotal: 20, noteHits: 8, targetBpm: 70, noteResults: wrong(40, 3) },
  ];
}

function makeChat(endpoint: string): ChatFn {
  return async ({ system, user }) => {
    try {
      const res = await fetch(`${endpoint.replace(/\/$/, '')}/ai`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'ai',
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
        }),
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
      const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      const text = body.choices?.[0]?.message?.content ?? '';
      return text ? { ok: true, text } : { ok: false, error: '没有 content' };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  };
}

async function runCase(name: string, history: SessionLike[], endpoint: string): Promise<void> {
  console.log(`\n=== ${name} ===`);
  const adapted = adaptSpecFromHistory(history);
  console.log('  自适应：' + summarize(adapted));
  for (const r of adapted.reason) console.log('    · ' + r);

  const out = await generateBasslineLesson({
    spec: {
      rootPc: adapted.rootPc,
      bars: adapted.bars,
      startFret: adapted.startFret,
      spanFret: adapted.spanFret,
      bpm: adapted.bpm,
    },
    rootName: rootNameOf(adapted.rootPc),
    chat: makeChat(endpoint),
    note: adapted.reason.join('；'),
  });

  console.log(`  来源：${out.source}（尝试 ${out.attempts} 次）${out.failCode ? ' 失败码 ' + out.failCode : ''}`);
  console.log(`  标题：${out.lesson.title}`);
  console.log(`  音型：${out.lesson.pattern.map((n) => `${n.name}(${n.string}弦${n.fret}品)`).join(' ')}`);
  console.log(`  说明：${out.lesson.summary.slice(0, 80)}…`);
  console.log(`  BPM：${out.lesson.bpmRange[0]}–${out.lesson.bpmRange[1]}`);
}

async function main(): Promise<void> {
  console.log(`端点 ${ENDPOINT}`);
  await runCase('练得不错的人（命中率 94%）', strongHistory(), ENDPOINT);
  await runCase('命中率低、且总在 E 上错的人', weakHistory(), ENDPOINT);
  await runCase('新用户（没有历史）', [], ENDPOINT);
}

void main();
