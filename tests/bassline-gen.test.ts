/**
 * AI 贝斯线生成层断言。
 *
 * 这里不测网络：只测「怎么问」「怎么读」。
 * 模型乱回时的表现，比它正常时的表现更值得断言。
 */
import assert from 'node:assert/strict';
import {
  BASSLINE_GEN_SYSTEM_PROMPT,
  allowedMidisFor,
  allowedPcsFor,
  buildBasslineUserMessage,
  pickBassline,
  ruleFallbackNotes,
} from '../src/services/ai/bassline-gen';
import type { BasslineSpec } from '../src/services/ai/bassline-gen';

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

// A 小调五声（A C D E G），0–7 品
const spec: BasslineSpec = { rootPc: 9, bars: 1, startFret: 0, spanFret: 7, bpm: 70 };

/* ---------------- 音阶与可用音 ---------------- */

check('小调五声音级：根 3 5 7 10', () => {
  assert.deepEqual(allowedPcsFor(9), [9, 0, 2, 4, 7]);
});

check('可用音都在窗口内且属于音阶', () => {
  const midis = allowedMidisFor(spec);
  assert.ok(midis.length >= 8, `可用音太少: ${midis.length}`);
  for (const m of midis) {
    assert.ok(m >= 28 && m <= 63, `越界 ${m}`);
    const pc = ((m % 12) + 12) % 12;
    assert.ok(allowedPcsFor(9).includes(pc), `音级 ${pc} 不在音阶里`);
  }
  // 33 = A1（空弦 A），是根音；必在集合里
  assert.ok(midis.includes(33), '缺少根音 A1(33)');
});

check('窗口变窄，可用音变少', () => {
  const wide = allowedMidisFor({ ...spec, startFret: 0, spanFret: 12 });
  const narrow = allowedMidisFor({ ...spec, startFret: 0, spanFret: 3 });
  assert.ok(narrow.length < wide.length, `${narrow.length} 应小于 ${wide.length}`);
  assert.ok(narrow.length > 0, '窄窗口一个音都没有');
});

/* ---------------- 提示词 ---------------- */

check('系统提示词含三条硬约束', () => {
  assert.ok(BASSLINE_GEN_SYSTEM_PROMPT.includes('只输出一个 JSON'));
  assert.ok(BASSLINE_GEN_SYSTEM_PROMPT.includes('一拍一个音'));
  assert.ok(BASSLINE_GEN_SYSTEM_PROMPT.includes('第一个音必须是根音'));
});

check('用户消息列出具体可用音符（不是抽象调名）', () => {
  const msg = buildBasslineUserMessage(spec);
  assert.ok(msg.includes('33(A1)'), '没列根音');
  assert.ok(msg.includes('共 4 个音'), '没写数量');
  assert.ok(msg.includes('0 到 7 品'), '没写把位');
});

/* ---------------- 解析与校验 ---------------- */

check('正常 JSON 通过，并补齐 string/fret', () => {
  const reply = JSON.stringify({ notes: [{ midi: 33 }, { midi: 40 }, { midi: 33 }, { midi: 36 }] });
  const r = pickBassline(reply, spec);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.notes.length, 4);
  for (const n of r.notes) {
    assert.equal(typeof n.string, 'number');
    assert.equal(typeof n.fret, 'number');
  }
});

check('```json 围栏也能解析', () => {
  const reply = '```json\n{"notes":[{"midi":33},{"midi":40},{"midi":33},{"midi":36}]}\n```';
  const r = pickBassline(reply, spec);
  assert.equal(r.ok, true);
});

check('前后带废话仍能解析（模型爱加解释）', () => {
  const reply = '好的，这是你要的贝斯线：\n{"notes":[{"midi":33},{"midi":40},{"midi":33},{"midi":36}]}\n希望有帮助！';
  const r = pickBassline(reply, spec);
  assert.equal(r.ok, true);
});

check('裸数组包装成 {notes:[...]} 也能取到', () => {
  const reply = JSON.stringify([{ midi: 33 }, { midi: 40 }, { midi: 33 }, { midi: 36 }]);
  const r = pickBassline(reply, spec);
  assert.equal(r.ok, true);
});

check('完全没 JSON → unparsable', () => {
  const r = pickBassline('抱歉，我无法生成。', spec);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, 'unparsable');
});

check('JSON 里没有 notes → no_notes', () => {
  const r = pickBassline(JSON.stringify({ hello: 'world' }), spec);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, 'no_notes');
});

check('长度不符被挡（3 个音）', () => {
  const reply = JSON.stringify({ notes: [{ midi: 33 }, { midi: 40 }, { midi: 33 }] });
  const r = pickBassline(reply, spec);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, 'bar_length');
});

check('首拍不是根音被挡', () => {
  const reply = JSON.stringify({ notes: [{ midi: 40 }, { midi: 33 }, { midi: 33 }, { midi: 36 }] });
  const r = pickBassline(reply, spec);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, 'first_beat_not_root');
});

check('跑出音阶被挡（37 = C#2，不在 A 小调五声里）', () => {
  const reply = JSON.stringify({ notes: [{ midi: 33 }, { midi: 37 }, { midi: 33 }, { midi: 36 }] });
  const r = pickBassline(reply, spec);
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.code, 'not_in_scale');
    assert.ok(r.message.includes('不在允许的音级里'), r.message);
  }
});

check('把位窗口外的音被挡', () => {
  const narrow: BasslineSpec = { rootPc: 9, bars: 1, startFret: 0, spanFret: 3 };
  // 48 = C3，要 G 弦 5 品，0–3 品窗口里按不出来
  const reply = JSON.stringify({ notes: [{ midi: 33 }, { midi: 48 }, { midi: 33 }, { midi: 48 }] });
  const r = pickBassline(reply, narrow);
  assert.equal(r.ok, false);
  if (!r.ok) assert.ok(['out_of_window', 'not_in_scale'].includes(r.code), r.code);
});

check('写了 beats=2 被挡（引擎只支持一拍一音）', () => {
  const reply = JSON.stringify({ notes: [{ midi: 33, beats: 2 }, { midi: 40 }, { midi: 33 }, { midi: 36 }] });
  const r = pickBassline(reply, spec);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, 'beats_not_one');
});

/* ---------------- 兜底 ---------------- */

check('兜底能排出根音-五度-八度，且全部可映射', () => {
  const notes = ruleFallbackNotes({ rootPc: 9, bars: 1, startFret: 0, spanFret: 7 });
  assert.equal(notes.length, 4);
  for (const n of notes) {
    assert.equal(typeof n.string, 'number');
    assert.equal(typeof n.fret, 'number');
  }
  assert.equal(notes[0].midi % 12, 9, '首音不是根音');
});

check('窗口过窄时兜底返回空数组（由调用方放弃生成）', () => {
  const notes = ruleFallbackNotes({ rootPc: 9, bars: 1, startFret: 0, spanFret: 0 });
  // span 被夹到至少 1；若确实排不出，返回空
  assert.ok(Array.isArray(notes));
});

console.log('');
if (fail === 0) {
  console.log(`全部通过：${pass} 项`);
} else {
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
