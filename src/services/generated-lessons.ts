/**
 * AI 生成的练习：组装成 Lesson，并放进一个运行时注册表。
 *
 * 为什么需要注册表：
 *   练习页是按 `lessonId` 从静态课程表里取课的（`findLesson`）。
 *   生成的练习不在表里，所以要么把整份 Lesson 塞进路由参数（又大又脆），
 *   要么给它一个 id 并在内存里登记。这里选后者——一处登记、一处查询，改动最小。
 *
 * 为什么只放内存、不落库：
 *   生成内容本来就是一次性的（同一个提示词每次结果不同），落库还要处理清理与
 *   版本迁移。代价是进程重启后这个 id 就失效——届时练习页会退回"课程不存在"，
 *   不会假装还在。
 */
import type { FretNote } from './fretboard';
import type { Lesson } from '../types/bass';

export type GeneratedSource = 'ai' | 'rule-fallback';

/** 内存注册表上限：生成的练习只服务当前这次练习，不需要留太多 */
const MAX_KEPT = 8;
const registry = new Map<string, Lesson>();

let seq = 0;

/** 造一个 id：时间戳 + 序号，保证同一毫秒内多次生成也不撞 */
export function nextGeneratedId(now: number = Date.now()): string {
  seq = (seq + 1) % 1000;
  return `gen-${now.toString(36)}-${seq.toString(36)}`;
}

export type MakeLessonInput = {
  spec: { rootPc: number; bars: number; startFret: number; bpm?: number };
  notes: FretNote[];
  source: GeneratedSource;
  rootName: string;
  id?: string;
  /** 自适应给出的理由，会拼进练习页的说明里，让用户知道为什么这次出这条 */
  note?: string;
};

/**
 * 把音符数组组装成 Lesson。
 *
 * 注意 `notes` 必须是校验层吐出来的（带 string/fret）——这里不做任何补齐，
 * 缺字段就说明上游错了，宁可炸也不要把静默空白的 TAB 送上练习页。
 */
export function makeGeneratedLesson(input: MakeLessonInput): Lesson {
  const { spec, notes, source, rootName } = input;
  if (notes.length === 0) throw new Error('音符为空，不能组装练习');

  const fromAi = source === 'ai';
  const title = fromAi
    ? `AI 生成 · ${rootName} 小调 ${spec.bars} 小节`
    : `规则练习 · ${rootName} 根音五度`;

  return {
    id: input.id ?? nextGeneratedId(),
    unitId: 'generated',
    title,
    summary: [
      fromAi
        ? '按当前把位临时生成的一条贝斯线，弹完就换，不会重复。'
        : '模型这次没给出可用的线，退回内置的根音-五度-八度练习，内容仍然有效。',
      input.note ?? '',
    ]
      .filter(Boolean)
      .join(' '),
    points: fromAi
      ? [
          '这条线是临时生成的，同一个入口每次内容都不一样',
          '先慢速弹准，再提速；错音比速度重要',
        ]
      : [
          '根音、五度、八度是最常用的伴奏材料',
          '先保证每个音干净，再谈速度',
        ],
    pitfalls: ['把临时生成的练习当成"标准答案"——它只是练手材料'],
    taskTitle: fromAi ? `${rootName} 生成贝斯线` : `${rootName} 根音五度`,
    bpmRange: [Math.max(40, (spec.bpm ?? 60) - 10), Math.min(180, (spec.bpm ?? 60) + 20)],
    minutes: 3,
    pattern: notes,
    loops: Math.max(1, spec.bars),
    isDrill: true,
  };
}

/** 登记并返回同一个对象（便于调用方直接跳转） */
export function registerGeneratedLesson(lesson: Lesson): Lesson {
  registry.set(lesson.id, lesson);
  while (registry.size > MAX_KEPT) {
    const oldest = registry.keys().next().value;
    if (oldest === undefined) break;
    registry.delete(oldest);
  }
  return lesson;
}

export function findGeneratedLesson(id: string | null | undefined): Lesson | null {
  if (!id) return null;
  return registry.get(id) ?? null;
}

/** 仅供测试：清空注册表 */
export function clearGeneratedLessons(): void {
  registry.clear();
}
