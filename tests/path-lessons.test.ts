/**
 * 教材补课的断言（备课产物的验收）。
 *
 * 备课最容易出的错不是"课写得不好"，而是"课写进课程表了但根本弹不出来"：
 * 音高落在把位外、缺弦号品格、或者某一调只生成了三件套。
 * 这些错误界面上一眼看不出，所以用断言锁住。
 */
import assert from 'node:assert/strict';
import { COURSE_UNITS, ALL_LESSONS } from '../src/constants/course-data';
import { buildPathUnits } from '../src/constants/path-lessons';
import { allowedPcsFor } from '../src/services/ai/bassline-gen';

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

const units = buildPathUnits();
const grid = units.find((u) => u.id === 'p2');
const walk = units.find((u) => u.id === 'pw');
const boogie = units.find((u) => u.id === 'pbg');

check('三个补课单元都生成了', () => {
  assert.ok(grid, '缺调性网格单元');
  assert.ok(walk, '缺走低音单元');
  assert.ok(boogie, '缺布吉乌吉单元');
});

check('调性网格 24 节：6 个调 × 4 件套', () => {
  assert.equal(grid!.lessons.length, 24, `实际 ${grid!.lessons.length} 节`);
  const keys = new Set(grid!.lessons.map((l) => l.id.split('-')[1]));
  assert.equal(keys.size, 6, `只覆盖了 ${keys.size} 个调`);
});

check('走低音 5 节、布吉乌吉 3 节、第二把位 24 节（六调 × 四件套）', () => {
  assert.equal(walk!.lessons.length, 5);
  assert.equal(boogie!.lessons.length, 3);
  const pos = units.find((u) => u.id === 'p4');
  assert.ok(pos, '缺第二把位单元');
  assert.equal(pos!.lessons.length, 24, `实际 ${pos!.lessons.length} 节`);
  const keys = new Set(pos!.lessons.map((l) => l.id.split('-')[1]));
  assert.equal(keys.size, 6, `只覆盖 ${keys.size} 个调`);
});

check('早期课程全部补上了 stage（不再有未归类的课）', () => {
  const unclassified = ALL_LESSONS.filter((l) => typeof l.stage !== 'number');
  assert.equal(unclassified.length, 0, `仍有 ${unclassified.length} 节未归类：${unclassified.slice(0, 5).map((l) => l.id).join(',')}`);
});

check('风格分支只有 l6-x 与布吉乌吉', () => {
  const style = ALL_LESSONS.filter((l) => l.track === 'style').map((l) => l.id).sort();
  assert.deepEqual(style, ['l6-1', 'l6-2', 'l6-3', 'pbg-1-five', 'pbg-2-chord', 'pbg-3-blue']);
});

check('布吉乌吉标为 style（不计入主线进度）', () => {
  for (const l of boogie!.lessons) {
    assert.equal(l.track, 'style', `${l.id} 应当是风格分支`);
  }
  // 主线课程必须都是 main
  for (const u of units) {
    if (u.id === 'pbg') continue;
    for (const l of u.lessons) assert.equal(l.track, 'main', `${l.id} 应当是主线`);
  }
});

check('每节课都有 stage / track / sourceRef（出处不能缺）', () => {
  for (const u of units) {
    for (const l of u.lessons) {
      assert.ok(typeof l.stage === 'number', `${l.id} 缺 stage`);
      assert.ok(l.track === 'main' || l.track === 'style', `${l.id} 缺 track`);
      assert.ok(l.sourceRef && l.sourceRef.length > 4, `${l.id} 缺出处`);
    }
  }
});

check('每个音都必须有弦号与品格（缺了练习页不显示指法）', () => {
  for (const u of units) {
    for (const l of u.lessons) {
      assert.ok(l.pattern.length > 0, `${l.id} 没有音`);
      for (const p of l.pattern) {
        const str = p.string ?? -1;
        const fret = p.fret ?? -1;
        assert.ok(str >= 1 && str <= 4, `${l.id} 弦号越界：${str}`);
        assert.ok(fret >= 0 && fret <= 20, `${l.id} 品格越界：${fret}`);
      }
    }
  }
});

check('走低音第 1 节每个音都是同一个音高（只弹根音）', () => {
  const l = walk!.lessons.find((x) => x.id === 'pw-1-root');
  assert.ok(l);
  const uniq = new Set(l!.pattern.map((p) => p.midi));
  assert.equal(uniq.size, 1, `出现了 ${uniq.size} 个音高，第一步应当只有根音`);
});

check('布吉乌吉第 3 节含小三度（1 ♭3 ♭3 5），不是大三度', () => {
  const l = boogie!.lessons.find((x) => x.id === 'pbg-3-blue');
  assert.ok(l);
  const root = l!.pattern[0].midi;
  const pcs = new Set(l!.pattern.map((p) => ((p.midi % 12) + 12) % 12));
  const minorThird = (root + 3) % 12;
  const majorThird = (root + 4) % 12;
  assert.ok(pcs.has(minorThird), '缺少小三度');
  assert.ok(!pcs.has(majorThird), '出现了大三度，与「蓝调三音」不符');
});

check('补课全部进了课程表，且原 30 节手写课没丢', () => {
  const ids = new Set(ALL_LESSONS.map((l) => l.id));
  for (const u of units) {
    for (const l of u.lessons) assert.ok(ids.has(l.id), `${l.id} 没进课程表`);
  }
  /*
   * 手写课实际是 30 节（u1–u7 各 3 节 + u8 有 9 节）。
   * 之前文档里写的「25 节」是当初用正则 `lesson\('l` 数出来的，
   * 漏掉了 5 节写法不同的课——这里按运行时真实数字断言，不再用文档里的旧数字。
   */
  const handwritten = ALL_LESSONS.filter((l) => /^l\d-\d/.test(l.id));
  assert.equal(handwritten.length, 30, `手写课变成了 ${handwritten.length} 节`);
  assert.ok(COURSE_UNITS.length >= 8 + 3, '单元数不对');
});

check('蓝调时允许音级含 b5（小调五声 + b5），其他风格不含', () => {
  const rootPc = 0;
  const blues = allowedPcsFor(rootPc, 'blues');
  assert.ok(blues.includes(6), '蓝调应包含 b5（半音 6）');
  const pop = allowedPcsFor(rootPc, 'pop');
  assert.ok(!pop.includes(6), '非蓝调不应包含 b5');
});

console.log('');
if (fail === 0) {
  console.log(`全部通过：${pass} 项`);
} else {
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
