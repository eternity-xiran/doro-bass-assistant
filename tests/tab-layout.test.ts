/**
 * TAB 布局断言。
 *
 * 重点锁住「弦号 → 行」的对应：画错行不会报错，
 * 但谱子读出来音高全错（E 弦画到最上面 = 整体升高两个八度）。
 */
import assert from 'node:assert/strict';
import {
  TAB_CELL_WIDTH,
  TAB_ROWS,
  TAB_ROW_HEIGHT,
  barLines,
  layoutTab,
  rowForString,
  tabWidth,
} from '../src/services/tab-layout';
import { buildScaleLesson } from '../src/services/lesson-gen';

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

check('行序是 G / D / A / E（从细到粗，符合教材）', () => {
  assert.deepEqual(
    TAB_ROWS.map((r) => r.label),
    ['G', 'D', 'A', 'E'],
  );
  assert.deepEqual(
    TAB_ROWS.map((r) => r.string),
    [1, 2, 3, 4],
  );
});

check('弦号 → 行号：1 弦在最上面（0），4 弦在最下面（3）', () => {
  assert.equal(rowForString(1), 0);
  assert.equal(rowForString(2), 1);
  assert.equal(rowForString(3), 2);
  assert.equal(rowForString(4), 3);
});

check('没有弦号时返回 -1（调用方必须跳过，不能画到第 0 行）', () => {
  assert.equal(rowForString(undefined), -1);
  assert.equal(rowForString(0), -1);
  assert.equal(rowForString(9), -1);
});

check('音符按拍数横向排开，每拍一格', () => {
  const cells = layoutTab([
    { midi: 28, string: 4, fret: 0 },
    { midi: 31, string: 4, fret: 3 },
    { midi: 33, string: 3, fret: 0 },
  ]);
  assert.equal(cells.length, 3);
  assert.deepEqual(
    cells.map((c) => c.left),
    [0, TAB_CELL_WIDTH, TAB_CELL_WIDTH * 2],
  );
});

check('弦线的 y 坐标按行均分', () => {
  const cells = layoutTab([
    { midi: 43, string: 1, fret: 0 },
    { midi: 28, string: 4, fret: 0 },
  ]);
  assert.equal(cells[0].lineY, TAB_ROW_HEIGHT / 2);
  assert.equal(cells[1].lineY, 3 * TAB_ROW_HEIGHT + TAB_ROW_HEIGHT / 2);
});

check('缺弦号/品位的音符被跳过（宁可不画，也不能画错位）', () => {
  const cells = layoutTab([
    { midi: 28, string: 4, fret: 0 },
    { midi: 31 }, // 没有弦号
    { midi: 33, string: 3 }, // 没有品位
    { midi: 38, string: 2, fret: 0 },
  ]);
  assert.equal(cells.length, 2);
  assert.deepEqual(
    cells.map((c) => c.midi),
    [28, 38],
  );
});

check('同一行同一列不会出现两个音（重影会读成两个音）', () => {
  const lesson = buildScaleLesson({
    id: 't',
    unitId: 'u',
    root: 'E',
    mode: 'major',
    startFret: 0,
    descending: true,
  });
  assert.ok(lesson);
  const cells = layoutTab((lesson as NonNullable<typeof lesson>).pattern);
  const seen = new Set<string>();
  for (const c of cells) {
    const key = `${c.row}@${c.left}`;
    assert.ok(!seen.has(key), `重叠：${key}`);
    seen.add(key);
  }
});

check('真实音型：E 弦上的音必须落在最下面一行', () => {
  const lesson = buildScaleLesson({
    id: 't2',
    unitId: 'u',
    root: 'E',
    mode: 'minorPentatonic',
    startFret: 0,
  });
  const cells = layoutTab((lesson as NonNullable<typeof lesson>).pattern);
  const lowE = cells.filter((c) => c.midi < 33);
  assert.ok(lowE.length > 0, '应该有低音区的音');
  for (const c of lowE) assert.equal(c.row, 3, `midi ${c.midi} 画到了第 ${c.row} 行`);
});

check('宽度 = 拍数 × 格宽，最少一格', () => {
  assert.equal(tabWidth(8), 8 * TAB_CELL_WIDTH);
  assert.equal(tabWidth(0), TAB_CELL_WIDTH);
});

check('小节线按每 4 拍一条', () => {
  assert.deepEqual(barLines(8, 4), [0, 1, 2]);
  assert.deepEqual(barLines(4, 4), [0, 1]);
  assert.deepEqual(barLines(5, 4), [0, 1]);
});

console.log('');
if (fail === 0) {
  console.log(`全部通过：${pass} 项`);
} else {
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
