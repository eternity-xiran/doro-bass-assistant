/**
 * 八度图形生成器断言。
 *
 * 依据：《轻松自学电贝司》下篇第六课「来了一些图形」(p66)，
 * 「每个音的上面或下面（或两者）都有一个八度」，谱例 37「Easy Octave」。
 *
 * 这类生成器的坑很具体：数字错一个八度（+12 写成 +11）在界面上看不出来，
 * 只会让用户按错品、判定全红。所以要断言音程，而不是只断言"能生成"。
 */
import assert from 'node:assert/strict';
import { buildOctaveLesson } from '../src/services/lesson-gen';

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

const lesson = buildOctaveLesson({ id: 't-oct', unitId: 'path', root: 'E', startFret: 0 });

check('能生成八度练习', () => {
  assert.ok(lesson, 'E 空弦八度应当能生成');
});

check('相邻两个音必须正好差 12 个半音（八度）', () => {
  assert.ok(lesson);
  const ms = lesson!.pattern.map((p) => p.midi);
  for (let i = 0; i + 1 < ms.length; i += 2) {
    assert.equal(ms[i + 1] - ms[i], 12, `第 ${i} 与 ${i + 1} 个音不是八度关系`);
  }
});

check('只用两个音高，交替出现', () => {
  assert.ok(lesson);
  const uniq = new Set(lesson!.pattern.map((p) => p.midi));
  assert.equal(uniq.size, 2, `出现了 ${uniq.size} 个不同音高，应当只有两个`);
});

check('每个音都要有弦号与品格（否则练习页不显示指法）', () => {
  assert.ok(lesson);
  for (const p of lesson!.pattern) {
    const str = p.string ?? -1;
    const fret = p.fret ?? -1;
    assert.ok(str >= 1 && str <= 4, `弦号缺失或越界：${str}`);
    assert.ok(fret >= 0, `品格缺失：${fret}`);
  }
});

check('所有音都落在生成时声明的把位窗口内', () => {
  assert.ok(lesson);
  for (const p of lesson!.pattern) {
    const fret = p.fret ?? -1;
    assert.ok(fret >= 0 && fret <= 7, `品格 ${fret} 超出 0–7 的窗口`);
  }
});

check('换一个根音（A）也能生成，且同样是八度', () => {
  const a = buildOctaveLesson({ id: 't-oct-a', unitId: 'path', root: 'A', startFret: 0 });
  assert.ok(a, 'A 空弦八度应当能生成');
  const ms = a!.pattern.map((p) => p.midi);
  assert.equal(ms[1] - ms[0], 12);
});

console.log('');
if (fail === 0) {
  console.log(`全部通过：${pass} 项`);
} else {
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
