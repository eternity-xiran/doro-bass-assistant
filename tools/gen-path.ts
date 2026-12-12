/**
 * 补课清单生成器（只产出清单，不改课程表）。
 *
 * 依据 `docs/学习路径v2-教材驱动.md` 的六阶段与四件套，用现有的三个生成器
 * （音阶 / 琶音 / 根音-五度）批量出课，先渲染成表格供人工复核；
 * 复核通过后再决定怎么接进 COURSE_UNITS。
 *
 * 【纪律】只生成生成器能算出来的东西。生成器没有的能力（十六分音符、
 * 闷音、泛音、Slap）一律不在这里"手写补"，宁缺勿造。
 */
import { writeFileSync } from 'node:fs';
import {
  ARPEGGIOS,
  SCALE_MODES,
  buildArpeggioLesson,
  buildOctaveLesson,
  buildRootFifthLesson,
  buildScaleLesson,
} from '../src/services/lesson-gen';

type Row = {
  id: string;
  stage: number;
  key: string;
  item: string;
  bpm: string;
  notes: number;
  head: string;
  ok: boolean;
};

const rows: Row[] = [];

function push(row: Row): void {
  rows.push(row);
}

/** 把 pattern 的前几个音渲染成 "E1(4弦0品) → ..." 便于扫一眼 */
function head(lesson: ReturnType<typeof buildScaleLesson>): string {
  if (!lesson) return '—';
  const detail = lesson.pattern
    .slice(0, 6)
    .map((p) => `${p.string}弦${p.fret}品`)
    .join(' ');
  return `${detail}${lesson.pattern.length > 6 ? ' …' : ''}（${lesson.pattern.length} 音）`;
}

/* ---------------- 阶段 1：一把位骨架（补 3 节） ---------------- */

const stage1: Array<{ id: string; label: string; build: () => ReturnType<typeof buildScaleLesson> }> = [
  {
    id: 'p1-c-major',
    label: 'C 大调音阶（一把位，上下行）',
    build: () => buildScaleLesson({ id: 'p1-c-major', unitId: 'path', root: 'C', mode: 'major', startFret: 0, descending: true }),
  },
  {
    id: 'p1-c-root5',
    label: 'C 根音-五度（一把位）',
    build: () => buildRootFifthLesson({ id: 'p1-c-root5', unitId: 'path', root: 'C', startFret: 0 }),
  },
  {
    id: 'p1-c-arp',
    label: 'C 大三和弦琶音（一把位）',
    build: () => buildArpeggioLesson({ id: 'p1-c-arp', unitId: 'path', root: 'C', type: 'major', startFret: 0 }),
  },
  {
    id: 'p1-c-oct',
    label: 'C 八度图形（根音—高八度来回）',
    build: () => buildOctaveLesson({ id: 'p1-c-oct', unitId: 'path', root: 'C', startFret: 0 }),
  },
];

for (const s of stage1) {
  const l = s.build();
  push({
    id: s.id,
    stage: 1,
    key: 'C',
    item: s.label,
    bpm: l ? `${l.bpmRange[0]}–${l.bpmRange[1]}` : '—',
    notes: l ? l.pattern.length : 0,
    head: head(l),
    ok: !!l,
  });
}

/* ---------------- 阶段 2：调性网格（6 调 × 4 件套 = 24 节） ---------------- */

const KEYS: Array<{ name: string; root: string; mode: 'major' | 'minor'; arp: 'major' | 'minor' }> = [
  { name: 'C 大调', root: 'C', mode: 'major', arp: 'major' },
  { name: 'G 大调', root: 'G', mode: 'major', arp: 'major' },
  { name: 'F 大调', root: 'F', mode: 'major', arp: 'major' },
  { name: 'a 小调', root: 'A', mode: 'minor', arp: 'minor' },
  { name: 'e 小调', root: 'E', mode: 'minor', arp: 'minor' },
  { name: 'd 小调', root: 'D', mode: 'minor', arp: 'minor' },
];

for (const k of KEYS) {
  const slug = k.root.toLowerCase() + (k.mode === 'minor' ? 'm' : '');

  // ① 音阶（上下行）
  const scale = buildScaleLesson({
    id: `p2-${slug}-scale`, unitId: 'path', root: k.root, mode: k.mode, startFret: 0, descending: true,
  });
  push({
    id: `p2-${slug}-scale`, stage: 2, key: k.name, item: `音阶（${SCALE_MODES[k.mode].name}，上下行）`,
    bpm: scale ? `${scale.bpmRange[0]}–${scale.bpmRange[1]}` : '—',
    notes: scale ? scale.pattern.length : 0, head: head(scale), ok: !!scale,
  });

  // ② 根音-五度伴奏
  const rf = buildRootFifthLesson({ id: `p2-${slug}-root5`, unitId: 'path', root: k.root, startFret: 0 });
  push({
    id: `p2-${slug}-root5`, stage: 2, key: k.name, item: '根音-五度伴奏',
    bpm: rf ? `${rf.bpmRange[0]}–${rf.bpmRange[1]}` : '—',
    notes: rf ? rf.pattern.length : 0, head: head(rf), ok: !!rf,
  });

  // ③ 三和弦琶音
  const a1 = buildArpeggioLesson({ id: `p2-${slug}-arp`, unitId: 'path', root: k.root, type: k.arp, startFret: 0 });
  push({
    id: `p2-${slug}-arp`, stage: 2, key: k.name, item: `三和弦琶音（${ARPEGGIOS[k.arp].name}）`,
    bpm: a1 ? `${a1.bpmRange[0]}–${a1.bpmRange[1]}` : '—',
    notes: a1 ? a1.pattern.length : 0, head: head(a1), ok: !!a1,
  });

  // ④ 八度图形（教材 p66 的"最重要的图形"）
  const oct = buildOctaveLesson({ id: `p2-${slug}-oct`, unitId: 'path', root: k.root, startFret: 0 });
  push({
    id: `p2-${slug}-oct`, stage: 2, key: k.name, item: '八度图形（根音—高八度）',
    bpm: oct ? `${oct.bpmRange[0]}–${oct.bpmRange[1]}` : '—',
    notes: oct ? oct.pattern.length : 0, head: head(oct), ok: !!oct,
  });

  // ⑤ 七和弦琶音
  const a2 = buildArpeggioLesson({
    id: `p2-${slug}-7`, unitId: 'path', root: k.root, type: k.mode === 'minor' ? 'min7' : 'dom7', startFret: 0,
  });
  push({
    id: `p2-${slug}-7`, stage: 2, key: k.name, item: `七和弦琶音（${k.mode === 'minor' ? '小七' : '属七'}）`,
    bpm: a2 ? `${a2.bpmRange[0]}–${a2.bpmRange[1]}` : '—',
    notes: a2 ? a2.pattern.length : 0, head: head(a2), ok: !!a2,
  });
}

/* ---------------- 阶段 4：把位扩展（6 调 × 第二把位 = 6 节） ---------------- */

for (const k of KEYS) {
  const slug = k.root.toLowerCase() + (k.mode === 'minor' ? 'm' : '');
  const l = buildScaleLesson({
    id: `p4-${slug}-scale-5`, unitId: 'path', root: k.root, mode: k.mode, startFret: 5, descending: true,
  });
  push({
    id: `p4-${slug}-scale-5`, stage: 4, key: k.name, item: '同一音阶·第二把位（5 品起）',
    bpm: l ? `${l.bpmRange[0]}–${l.bpmRange[1]}` : '—',
    notes: l ? l.pattern.length : 0, head: head(l), ok: !!l,
  });
}

/* ---------------- 输出 ---------------- */

const byStage = new Map<number, Row[]>();
for (const r of rows) {
  const arr = byStage.get(r.stage) ?? [];
  arr.push(r);
  byStage.set(r.stage, arr);
}

const lines: string[] = [];
lines.push('# 补课清单（生成器产出，待复核）');
lines.push('');
lines.push('> 由 `tools/gen-path.ts` 生成。**只包含生成器能算出来的课**，');
lines.push('> 生成器没有的能力（十六分音符、闷音、泛音、Slap、点弦）不在这里造。');
lines.push('');
lines.push(`共 **${rows.length}** 节，其中生成成功 ${rows.filter((r) => r.ok).length} 节，失败 ${rows.filter((r) => !r.ok).length} 节。`);
lines.push('');

for (const [stage, list] of [...byStage.entries()].sort((a, b) => a[0] - b[0])) {
  lines.push(`## 阶段 ${stage}（${list.length} 节）`);
  lines.push('');
  lines.push('| id | 调 | 内容 | BPM | 音数 | 开头 | 结果 |');
  lines.push('|---|---|---|---|---|---|---|');
  for (const r of list) {
    lines.push(`| \`${r.id}\` | ${r.key} | ${r.item} | ${r.bpm} | ${r.notes} | ${r.head} | ${r.ok ? '✅' : '❌ 生成失败'} |`);
  }
  lines.push('');
}

lines.push('## 已知限制（不在本清单内）');
lines.push('');
lines.push('| 想补的内容 | 为什么没生成 |');
lines.push('|---|---|');
lines.push('| 八分/十六分节奏型 | 引擎是「一拍一音」，无法表达一拍两个音 |');
lines.push('| 闷音、泛音、Slap、点弦 | 判定与谱面都没这两类记号 |');
lines.push('| 混合拍号（9/8、6/4） | 引擎固定 4/4 |');
lines.push('| 二重奏曲 | 需要真实曲谱，不能由生成器编 |');
lines.push('');
lines.push('**这四类要么等引擎扩展，要么只能从教材里抄真实曲例，不许编。**');

writeFileSync('docs/补课清单.md', lines.join('\n') + '\n', 'utf8');
console.log(`已生成 docs/补课清单.md：${rows.length} 节，成功 ${rows.filter((r) => r.ok).length}`);
for (const [stage, list] of [...byStage.entries()].sort((a, b) => a[0] - b[0])) {
  console.log(`  阶段 ${stage}: ${list.length} 节（失败 ${list.filter((r) => !r.ok).length}）`);
}
