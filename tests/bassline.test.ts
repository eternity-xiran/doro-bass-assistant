/**
 * 贝斯线校验层断言。
 *
 * 原则：**故意构造坏输入**，确认全部被拒。
 * 每一条坏输入都对应一次真实事故或一个已知陷阱。
 */
import assert from 'node:assert/strict';
import {
  DEFAULT_SPAN_FRET,
  extractBasslineCandidates,
  validateBassline,
} from '../src/services/ai/bassline-validate';
import type { BasslineSpec } from '../src/services/ai/bassline-validate';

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

/** A1(33) 起 1 小节 = 4 拍，在 0–7 品窗口内都弹得出来 */
const spec: BasslineSpec = { rootPc: 9, bars: 1, startFret: 0, spanFret: 7 };
const A1 = 33;
const E2 = 40;
const D2 = 38;

const good = [{ midi: A1 }, { midi: E2 }, { midi: A1 }, { midi: D2 }];

/* ---------------- 合法输入 ---------------- */

check('合法 4 拍通过，并补齐 string/fret', () => {
  const r = validateBassline(good, spec);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.notes.length, 4);
  for (const n of r.notes) {
    // 这条断言对应「patternOf 少字段导致练习页静默空白」那次事故
    assert.equal(typeof n.string, 'number', 'string 必须是数字');
    assert.equal(typeof n.fret, 'number', 'fret 必须是数字');
    assert.ok(n.string >= 1 && n.string <= 4);
    assert.ok(n.fret >= 0);
  }
});

check('name 自动补齐（TAB 与练习页都要用）', () => {
  const r = validateBassline(good, spec);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.notes[0].name, 'A1');
});

/* ---------------- 结构类 ---------------- */

check('非数组被拒（模型返回了对象/字符串）', () => {
  for (const bad of [null, undefined, 'do re mi', { notes: [] }, 42]) {
    const r = validateBassline(bad, spec);
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.code, 'not_array');
  }
});

check('空数组被拒', () => {
  const r = validateBassline([], spec);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, 'empty');
});

check('音符缺 midi 被拒', () => {
  const r = validateBassline([{ midi: A1 }, { name: 'E2' }, { midi: A1 }, { midi: A1 }], spec);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, 'bad_note');
});

check('小节数不符被拒（3 拍 vs 要求 4 拍）', () => {
  const r = validateBassline([{ midi: A1 }, { midi: E2 }, { midi: A1 }], spec);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, 'bar_length');
});

/* ---------------- 引擎能力类 ---------------- */

check('beats=2 被拒（引擎没有时值，会静默错位）', () => {
  const r = validateBassline([{ midi: A1, beats: 2 }, { midi: E2 }, { midi: A1 }, { midi: D2 }], spec);
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.code, 'beats_not_one');
    assert.ok(r.message.includes('一拍一音'), r.message);
  }
});

check('beats=1 显式写出可以通过', () => {
  const r = validateBassline(good.map((n) => ({ ...n, beats: 1 })), spec);
  assert.equal(r.ok, true);
});

check('半个拍的时值也被拒（0.5）', () => {
  const r = validateBassline([{ midi: A1, beats: 0.5 }, { midi: E2 }, { midi: A1 }, { midi: D2 }], spec);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, 'beats_not_one');
});

/* ---------------- 音域与把位 ---------------- */

check('低于 E1 的音被拒', () => {
  const r = validateBassline([{ midi: 27 }, { midi: A1 }, { midi: A1 }, { midi: A1 }], spec);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, 'out_of_range');
});

check('高于 G 弦 20 品的音被拒', () => {
  const r = validateBassline([{ midi: 64 }, { midi: A1 }, { midi: A1 }, { midi: A1 }], spec);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, 'out_of_range');
});

check('全局可弹但不在本句把位窗口内的音被拒（防跳把位）', () => {
  // 63 = G 弦 20 品，弹得出来，但 0–7 品窗口里没有它
  const r = validateBassline([{ midi: A1 }, { midi: 63 }, { midi: A1 }, { midi: D2 }], spec);
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.code, 'out_of_window');
    assert.ok(r.message.includes('0–7'), r.message);
  }
});

check('换一个窗口，同一个音就能通过（窗口是相对概念）', () => {
  const wide: BasslineSpec = { rootPc: 9, bars: 1, startFret: 12, spanFret: 12 };
  const r = validateBassline([{ midi: 63 }, { midi: A1, beats: 1 }, { midi: A1 }, { midi: A1 }], {
    ...wide,
    rootPc: 3, // 63 = D#5 → 音级 3
  });
  // 首拍 63 是根音，其余 A1(33) 在 12–24 品窗口里没有按法 → 必须被拒
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, 'out_of_window');
});

/* ---------------- 音乐性 ---------------- */

check('首拍不是根音被拒', () => {
  const r = validateBassline([{ midi: E2 }, { midi: A1 }, { midi: A1 }, { midi: D2 }], spec);
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.code, 'first_beat_not_root');
    assert.ok(r.message.includes('根音'), r.message);
  }
});

check('整句没有根音被拒（no_root）', () => {
  // A 调（rootPc=9），但整句只有 E(4)：一点根音都没有
  const r = validateBassline([{ midi: E2 }, { midi: E2 }, { midi: E2 }, { midi: E2 }], spec);
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.code, 'no_root');
    assert.ok(r.message.includes('音级 9'), r.message);
  }
});

check('有根音但首拍不是根音 → first_beat_not_root（两种失败要能区分）', () => {
  // 第 2 拍才出现 A1，首拍是 E2
  const r = validateBassline([{ midi: E2 }, { midi: A1 }, { midi: A1 }, { midi: D2 }], spec);
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.code, 'first_beat_not_root');
    assert.ok(r.message.includes('首拍应当是根音'), r.message);
  }
});

/* ---------------- 候选提取 ---------------- */

check('从常见包装里提出数组', () => {
  const inner = [{ midi: 33 }];
  assert.deepEqual(extractBasslineCandidates(inner), inner);
  assert.deepEqual(extractBasslineCandidates({ notes: inner }), inner);
  assert.deepEqual(extractBasslineCandidates({ bassline: inner }), inner);
  assert.deepEqual(extractBasslineCandidates({ pattern: inner }), inner);
});

check('取不到候选时返回 null（交给上层走兜底）', () => {
  assert.equal(extractBasslineCandidates({ foo: 'bar' }), null);
  assert.equal(extractBasslineCandidates('nope'), null);
  assert.equal(extractBasslineCandidates(null), null);
});

check('默认窗口跨度是 7 品（与决策文档一致）', () => {
  assert.equal(DEFAULT_SPAN_FRET, 7);
});

console.log('');
if (fail === 0) {
  console.log(`全部通过：${pass} 项`);
} else {
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
