/**
 * 风格偏好断言。
 *
 * 重点不是"功能能跑"，而是锁住两条纪律：
 *   ① 风格只是倾向：命中率不达标时**不许**给提示词加风格段；
 *   ② 代表作品与视频**空着就是空着**，不许为了界面好看填假内容。
 */
import assert from 'node:assert/strict';
import {
  STYLE_MIN_HIT_RATE,
  STYLE_PROFILES,
  shouldApplyStyle,
  STYLE_MIN_MAIN_RATIO,
  styleReadiness,
  styleBiasForPrompt,
  styleNameOf,
  styleProfileOf,
} from '../src/services/style-prefs';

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

check('三种风格都在册，且 id 唯一', () => {
  assert.equal(STYLE_PROFILES.length, 3);
  const ids = new Set(STYLE_PROFILES.map((s) => s.id));
  assert.equal(ids.size, 3);
});

check('没选风格时：不加倾向、名字为空、profile 为 null', () => {
  assert.equal(shouldApplyStyle(null, 1), false);
  assert.equal(shouldApplyStyle(undefined, 1), false);
  assert.equal(styleBiasForPrompt(null), '');
  assert.equal(styleNameOf(null), '');
  assert.equal(styleProfileOf(null), null);
});

check(`命中率恰好等于门槛（${STYLE_MIN_HIT_RATE}）时应当给倾向`, () => {
  assert.equal(shouldApplyStyle('blues', STYLE_MIN_HIT_RATE), true);
});

check('命中率低于门槛时不给倾向——先打基础', () => {
  assert.equal(shouldApplyStyle('blues', STYLE_MIN_HIT_RATE - 0.01), false);
  assert.equal(shouldApplyStyle('rock', 0.2), false);
});

check('命中率是 NaN / 负数时一律不给（脏数据不能放行）', () => {
  assert.equal(shouldApplyStyle('pop', Number.NaN), false);
  assert.equal(shouldApplyStyle('pop', -1), false);
});

check('倾向说明包含风格名，且明确写了"准确性优先"', () => {
  const t = styleBiasForPrompt('blues');
  assert.ok(t.includes('布鲁斯'), '缺少风格名');
  assert.ok(t.includes('准确性优先'), '缺少"准确性优先"这条兜底');
});

check('倾向说明不改变音级与节奏（提示词里必须写明）', () => {
  const t = styleBiasForPrompt('rock');
  assert.ok(t.includes('一拍一音'), '必须声明节奏不变');
  assert.ok(t.includes('允许音级'), '必须声明音级集合不变');
});

check('代表作品与视频当前必须为空——没核实就不许填', () => {
  for (const s of STYLE_PROFILES) {
    assert.equal(s.works.length, 0, `${s.id} 的代表作品没核实却被填了`);
    assert.equal(s.videos.length, 0, `${s.id} 的视频没核实却被填了`);
  }
});

check('每个风格都有一句话介绍（给完全没接触过的人看）', () => {
  for (const s of STYLE_PROFILES) {
    assert.ok(s.oneLiner.length >= 10, `${s.id} 的介绍太短`);
  }
});


check('布鲁斯的代表人物只来自教材原文（p58 列出的三位）', () => {
  const blues = STYLE_PROFILES.find((s) => s.id === 'blues');
  assert.ok(blues, '布鲁斯不在册');
  if (!blues) return;
  assert.deepEqual([...(blues.figures ?? [])], ['B.B. King', 'Eric Clapton', 'Muddy Waters']);
});

check('有大纲式倾向的风格必须写明出处（书名 + 页码）', () => {
  for (const s of STYLE_PROFILES) {
    if (!s.bias) continue;
    assert.ok(s.sourceRef && /\d/.test(s.sourceRef), `${s.id} 有倾向却没写出处页码`);
  }
});

check('没读到教材依据的风格不许带具体倾向（pop 现在就没有）', () => {
  // blues / rock 已读到教材（各有 sourceRef），pop 还没读 → 必须为空
  const pop = STYLE_PROFILES.find((s) => s.id === 'pop');
  assert.ok(pop, 'pop 不在册');
  assert.equal(pop!.bias, undefined, 'pop 没读教材却写了具体倾向');
  // 有 bias 的必须有出处（与上一条断言互补，这里再兜一次）
  for (const s of STYLE_PROFILES) {
    if (s.bias) assert.ok(s.sourceRef, `${s.id} 有倾向但没出处`);
  }
});


check('主线没练够时不给风格——依据是教材把风格课放在倒数第三课', () => {
  const r = styleReadiness({ style: 'blues', hitRate: 0.95, doneMainLessons: 5, totalMainLessons: 25 });
  assert.equal(r.ready, false);
  assert.ok(r.reason.includes('主线'), '理由里要说清是主线不够：' + r.reason);
});

check('主线够了但命中率不够，也不给（弹不准谈风格没意义）', () => {
  const need = Math.ceil(25 * STYLE_MIN_MAIN_RATIO);
  const r = styleReadiness({ style: 'rock', hitRate: 0.5, doneMainLessons: need, totalMainLessons: 25 });
  assert.equal(r.ready, false);
  assert.ok(r.reason.includes('命中率'), '理由里要说清是命中率不够：' + r.reason);
});

check('两个条件都满足才 ready', () => {
  const need = Math.ceil(25 * STYLE_MIN_MAIN_RATIO);
  const r = styleReadiness({ style: 'pop', hitRate: 0.8, doneMainLessons: need, totalMainLessons: 25 });
  assert.equal(r.ready, true);
});

check('没选风格时永远不 ready（不偏向是默认行为）', () => {
  const r = styleReadiness({ style: null, hitRate: 1, doneMainLessons: 25, totalMainLessons: 25 });
  assert.equal(r.ready, false);
});

check('主线门槛是 70%：25 节要 18 节才算熟练', () => {
  assert.equal(STYLE_MIN_MAIN_RATIO, 0.7);
  assert.equal(Math.ceil(25 * STYLE_MIN_MAIN_RATIO), 18);
  assert.equal(styleReadiness({ style: 'blues', hitRate: 0.9, doneMainLessons: 17, totalMainLessons: 25 }).ready, false);
  assert.equal(styleReadiness({ style: 'blues', hitRate: 0.9, doneMainLessons: 18, totalMainLessons: 25 }).ready, true);
});

check('摇滚的代表人物只来自教材原文（p80–p81）', () => {
  const rock = STYLE_PROFILES.find((s) => s.id === 'rock');
  assert.ok(rock && rock.figures && rock.figures.length >= 3, '摇滚缺少教材里的人物');
  assert.ok(rock!.figures!.includes('Led Zeppelin'));
  assert.ok(rock!.figures!.includes('Metallica'));
});

check('流行还没读到教材依据，因此不许有具体倾向', () => {
  const pop = STYLE_PROFILES.find((s) => s.id === 'pop');
  assert.ok(pop);
  assert.equal(pop!.bias, undefined);
});

console.log('');
if (fail === 0) {
  console.log(`全部通过：${pass} 项`);
} else {
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
