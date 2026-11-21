/**
 * 一拍多音（和弦）断言。
 *
 * 重点在两处：
 *   ① 老数据（没有 sounds）行为必须完全不变；
 *   ② 主音没中时，不能因为"弹了和弦里的另外两个"就算过。
 */
import assert from 'node:assert/strict';
import {
  CHORD_TOLERANCE,
  chordMatchesStep,
  isChordStep,
  judgeStep,
  stepChordName,
  stepLabel,
  stepNotes,
  stepSize,
  validateStep,
} from '../src/services/chord-steps';
import type { PatternNote } from '../src/types/bass';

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

const A1: PatternNote = { midi: 33, name: 'A1', string: 3, fret: 0 };
const C2: PatternNote = { midi: 36, name: 'C2', string: 3, fret: 3 };
const E2: PatternNote = { midi: 40, name: 'E2', string: 2, fret: 2 };
const Cs2: PatternNote = { midi: 37, name: 'C#2', string: 3, fret: 4 };

const amStep: PatternNote = { ...A1, sounds: [{ ...C2 }, { ...E2 }] };
const aStep: PatternNote = { ...A1, sounds: [{ ...Cs2 }, { ...E2 }] };
const a5Step: PatternNote = { ...A1, sounds: [{ ...E2 }] };

/* ---------------- 向后兼容 ---------------- */

check('没有 sounds 的单音：展开仍是一个音', () => {
  assert.equal(isChordStep(A1), false);
  assert.equal(stepSize(A1), 1);
  assert.deepEqual(stepNotes(A1), [A1]);
});

check('单音判定与原来口径一致', () => {
  const r = judgeStep(A1, [33]);
  assert.equal(r.mainHit, true);
  assert.equal(r.complete, true);
  assert.equal(r.partial, false);
  assert.equal(r.total, 1);

  const miss = judgeStep(A1, [36]);
  assert.equal(miss.mainHit, false);
  assert.equal(miss.complete, false);
});

/* ---------------- 展开 ---------------- */

check('和弦展开：主音在前，其余跟在后面', () => {
  assert.equal(isChordStep(amStep), true);
  assert.equal(stepSize(amStep), 3);
  const notes = stepNotes(amStep);
  assert.equal(notes.length, 3);
  assert.equal(notes[0].name, 'A1');
  assert.deepEqual(notes.slice(1).map((n) => n.name), ['C2', 'E2']);
});

/* ---------------- 判定 ---------------- */

check('三个音全中 → complete', () => {
  const r = judgeStep(amStep, [33, 36, 40]);
  assert.equal(r.mainHit, true);
  assert.equal(r.hits, 3);
  assert.equal(r.complete, true);
  assert.equal(r.partial, false);
});

check('顺序无关：先弹高音也算全中', () => {
  const r = judgeStep(amStep, [40, 36, 33]);
  assert.equal(r.complete, true);
});

check('只弹主音 → 主音命中但和弦不全（partial）', () => {
  const r = judgeStep(amStep, [33]);
  assert.equal(r.mainHit, true);
  assert.equal(r.hits, 1);
  assert.equal(r.complete, false);
  assert.equal(r.partial, true);
});

check('主音没弹，只弹了另外两个 → 这一拍仍算没中', () => {
  const r = judgeStep(amStep, [36, 40]);
  assert.equal(r.mainHit, false, '主音没响就不该算命中');
  assert.equal(r.complete, false);
  assert.equal(r.partial, false);
});

check('完全没弹 → 全 false', () => {
  const r = judgeStep(amStep, []);
  assert.equal(r.mainHit, false);
  assert.equal(r.hits, 0);
  assert.equal(r.complete, false);
});

check('容差 ±1 半音内算命中，超一格不算', () => {
  assert.equal(CHORD_TOLERANCE, 1);
  // 34 = A#1，距 A1 一个半音
  assert.equal(judgeStep(A1, [34]).mainHit, true);
  // 35 = B1，距 A1 两个半音
  assert.equal(judgeStep(A1, [35]).mainHit, false);
});

check('同一个音不会被重复计数', () => {
  // 检测到两个 A1（例如回声），不该把 C2 的位置也占掉
  const r = judgeStep(amStep, [33, 33, 36, 40]);
  assert.equal(r.hits, 3, '最多等于应有的音数');
  assert.equal(r.complete, true);
});

/* ---------------- 和弦名 ---------------- */

check('Am 被命名', () => {
  assert.equal(stepChordName(amStep), 'Am');
});

check('A 大三被命名', () => {
  assert.equal(stepChordName(aStep), 'A');
});

check('A + E 被命名成 A5', () => {
  assert.equal(stepChordName(a5Step), 'A5');
});

check('C + D（二度撞音）不给和弦名', () => {
  const clash: PatternNote = { ...C2, sounds: [{ midi: 38, name: 'D2', string: 2, fret: 0 }] };
  assert.equal(stepChordName(clash), null);
});

check('单音不给和弦名', () => {
  assert.equal(stepChordName(A1), null);
});

check('人话标签：和弦给名字 + 音数，单音只给音名', () => {
  assert.equal(stepLabel(A1), 'A1');
  assert.equal(stepLabel(amStep), 'Am（3 个音）');
});

/* ---------------- 结构校验 ---------------- */

check('合法和弦没有 issue', () => {
  assert.deepEqual(validateStep(amStep), []);
});

check('重复音级被拦（八度重复也算重复）', () => {
  const dup: PatternNote = { ...A1, sounds: [{ midi: 45, name: 'A2', string: 2, fret: 7 }] };
  const issues = validateStep(dup);
  assert.ok(issues.some((i) => i.code === 'duplicate_midi'), JSON.stringify(issues));
});

check('缺 string/fret 被拦（防 TAB 静默空白）', () => {
  const bad: PatternNote = { ...A1, sounds: [{ midi: 36, name: 'C2' }] };
  const issues = validateStep(bad);
  assert.ok(issues.some((i) => i.code === 'missing_position'), JSON.stringify(issues));
});

check('一拍超过 4 个音被拦', () => {
  const big: PatternNote = {
    ...A1,
    sounds: [
      { midi: 36, name: 'C2', string: 3, fret: 3 },
      { midi: 40, name: 'E2', string: 2, fret: 2 },
      { midi: 43, name: 'G2', string: 1, fret: 0 },
      { midi: 45, name: 'A2', string: 1, fret: 2 },
    ],
  };
  const issues = validateStep(big);
  assert.ok(issues.some((i) => i.code === 'too_many_sounds'), JSON.stringify(issues));
});

/* ---------------- 谱面要求 vs 实际识别 ---------------- */

check('谱面要 Am，识别出 Am → 一致', () => {
  assert.equal(chordMatchesStep(amStep, 'Am'), true);
});

check('谱面要 Am，识别出 A5 → 不一致（少了个三度）', () => {
  assert.equal(chordMatchesStep(amStep, 'A5'), false);
});

check('大小写与空格不影响比对', () => {
  assert.equal(chordMatchesStep(amStep, ' am '), true);
});

check('单音拍不做和弦比对（没有要求就谈不上对错）', () => {
  assert.equal(chordMatchesStep(A1, 'A'), false);
});

check('没识别出和弦时返回 false', () => {
  assert.equal(chordMatchesStep(amStep, null), false);
  assert.equal(chordMatchesStep(amStep, ''), false);
});

console.log('');
if (fail === 0) {
  console.log(`全部通过：${pass} 项`);
} else {
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
