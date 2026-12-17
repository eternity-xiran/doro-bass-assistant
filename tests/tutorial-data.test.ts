/** 上手教程数据断言：步骤完整、时间点合法、外链地址正确。 */
import assert from 'node:assert/strict';
import {
  TUTORIAL_STEPS,
  TUTORIAL_VIDEO,
  tutorialUrl,
  validateTutorialData,
} from '../src/constants/tutorial-data';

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

check('步骤数量 ≥ 6 且数据无校验错误', () => {
  assert.ok(TUTORIAL_STEPS.length >= 6, `只有 ${TUTORIAL_STEPS.length} 步`);
  assert.deepEqual(validateTutorialData(), []);
});

check('每步都有要点、有目标，且不是空话', () => {
  for (const s of TUTORIAL_STEPS) {
    assert.ok(s.goal.length >= 6, `${s.id} 目标太短`);
    assert.ok(s.points.length >= 2, `${s.id} 要点少于 2 条`);
    for (const p of s.points) assert.ok(p.length >= 8, `${s.id} 有一条要点太短：${p}`);
  }
});

check('视频时间点都是合法章节起点', () => {
  const expected = [0, 129, 419, 496, 756];
  const got = TUTORIAL_STEPS.filter((s) => s.videoStartSec != null).map((s) => s.videoStartSec);
  for (const t of got) {
    assert.ok(t != null && t >= 0 && t <= TUTORIAL_VIDEO.durationSec, `时间点越界：${t}`);
    assert.ok(expected.includes(t as number), `时间点 ${t} 不在已知章节里`);
  }
});

check('tutorialUrl：带时间戳 / 不带时间戳', () => {
  assert.equal(tutorialUrl(0), TUTORIAL_VIDEO.url);
  assert.equal(tutorialUrl(129), `${TUTORIAL_VIDEO.url}?t=129`);
  assert.equal(tutorialUrl(129.7), `${TUTORIAL_VIDEO.url}?t=129`);
  assert.equal(tutorialUrl(-5), TUTORIAL_VIDEO.url);
});

check('有页内动作的步骤（调音器 / 看 TAB / 去练习）', () => {
  const actions = TUTORIAL_STEPS.map((s) => s.action).filter(Boolean);
  assert.ok(actions.includes('tuner'));
  assert.ok(actions.includes('tab'));
  assert.ok(actions.includes('practice'));
});

check('每一步要么有视频，要么有页内动作（没有空步骤）', () => {
  for (const s of TUTORIAL_STEPS) {
    assert.ok(s.videoStartSec != null || s.action != null, `${s.id} 既没视频也没动作`);
  }
});

check('validateTutorialData 能发现重复 id 与越界时间', () => {
  const bad = [
    { ...TUTORIAL_STEPS[0], id: 'x' },
    { ...TUTORIAL_STEPS[0], id: 'x', videoStartSec: 99999 },
  ];
  const problems = validateTutorialData(bad as typeof TUTORIAL_STEPS);
  assert.ok(problems.some((p) => p.includes('重复')));
  assert.ok(problems.some((p) => p.includes('越界')));
});

console.log('');
if (fail === 0) {
  console.log(`全部通过：${pass} 项`);
} else {
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
