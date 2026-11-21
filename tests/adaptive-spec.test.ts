/**
 * 难度自适应断言。
 *
 * 这一层全是规则，最容易出现"看起来合理但边界错"的问题，
 * 所以每条规则都配一个边界用例：样本不足、命中率刚好在分界上、
 * 上限下限夹取、错音并列时的选择。
 */
import assert from 'node:assert/strict';
import {
  DEFAULT_SPEC,
  adaptSpecFromHistory,
  summarize,
} from '../src/services/adaptive-spec';
import type { SessionLike } from '../src/services/adaptive-spec';
import type { NoteResult } from '../src/types/bass';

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

/** 造一条记录：hits/total 与任意个"错音" */
function session(total: number, hits: number, wrongMidis: number[] = [], bpm = 60): SessionLike {
  const noteResults: NoteResult[] = [];
  for (let i = 0; i < hits; i += 1) {
    noteResults.push({ expectedMidi: 33 + (i % 5), expectedName: 'A1', detectedMidi: 33, detectedName: 'A1', verdict: 'hit' } as NoteResult);
  }
  for (const m of wrongMidis) {
    noteResults.push({ expectedMidi: m, expectedName: 'X', detectedMidi: null, detectedName: null, verdict: 'wrong_note' } as NoteResult);
  }
  return { targetBpm: bpm, noteHits: hits, noteTotal: total, noteResults };
}

check('没有历史 → 默认值 + 说明', () => {
  const s = adaptSpecFromHistory([]);
  assert.equal(s.rootPc, DEFAULT_SPEC.rootPc);
  assert.equal(s.bars, 1);
  assert.equal(s.startFret, 0);
  assert.equal(s.bpm, 60);
  assert.ok(s.reason.length > 0);
});

check('样本不足（少于 8 个音）被忽略', () => {
  const s = adaptSpecFromHistory([session(4, 0, [33, 33, 33, 33], 50)]);
  assert.equal(s.rootPc, DEFAULT_SPEC.rootPc, '不应因为 4 个音就改调');
  assert.equal(s.bpm, 60, '不应因此提速/降速');
  assert.ok(s.reason[0].includes('足够完整'), s.reason[0]);
});

check('命中率高 → 把位上移 5、两小节、提速 5', () => {
  const prev = { rootPc: 9, startFret: 0, bpm: 60, bars: 1 };
  const s = adaptSpecFromHistory([session(20, 18)], prev);
  assert.equal(s.startFret, 5);
  assert.equal(s.bars, 2);
  assert.equal(s.bpm, 65);
  assert.ok(s.reason.some((r) => r.includes('命中率 90%')), s.reason.join('|'));
});

check('命中率低 → 把位下移、回到一小节、降速 10', () => {
  const prev = { rootPc: 9, startFret: 7, bpm: 80, bars: 2 };
  const s = adaptSpecFromHistory([session(20, 4)], prev);
  assert.equal(s.startFret, 5);
  assert.equal(s.bars, 1);
  assert.equal(s.bpm, 70);
});

check('命中率在中间 → 难度完全不变', () => {
  const prev = { rootPc: 2, startFret: 3, bpm: 70, bars: 1 };
  const s = adaptSpecFromHistory([session(20, 14)], prev); // 70%
  assert.equal(s.startFret, 3);
  assert.equal(s.bars, 1);
  assert.equal(s.bpm, 70);
  assert.equal(s.rootPc, 2);
});

check('上限夹取：把位不会超过 12，速度不超过 160', () => {
  const prev = { rootPc: 9, startFret: 10, bpm: 158, bars: 1 };
  const s = adaptSpecFromHistory([session(20, 20)], prev);
  assert.equal(s.startFret, 12);
  assert.equal(s.bpm, 160);
});

check('下限夹取：把位不会低于 0，速度不低于 40', () => {
  const prev = { rootPc: 9, startFret: 1, bpm: 45, bars: 1 };
  const s = adaptSpecFromHistory([session(20, 0)], prev);
  assert.equal(s.startFret, 0);
  assert.equal(s.bpm, 40);
});

check('最常错的音级被选为根音（33=A → 音级 9）', () => {
  const s = adaptSpecFromHistory([session(20, 16, [33, 33, 33, 36])], { rootPc: 2, startFret: 0, bpm: 60, bars: 1 });
  assert.equal(s.rootPc, 9, '应改到 A');
  assert.ok(s.reason.some((r) => r.includes('最常错的音')), s.reason.join('|'));
});

check('错音只有一次时不改调（避免被偶发错误带走）', () => {
  const s = adaptSpecFromHistory([session(20, 18, [33])], { rootPc: 2, startFret: 0, bpm: 60, bars: 1 });
  assert.equal(s.rootPc, 2, '只错 1 次不该改调');
});

check('错音并列时取音级小的那个（结果可复现）', () => {
  const s = adaptSpecFromHistory([session(20, 12, [40, 40, 36, 36])], { rootPc: 9, startFret: 0, bpm: 60, bars: 1 });
  // 40 = E(音级 4)，36 = C(音级 0)；并列 2 次 → 取小的 0
  assert.equal(s.rootPc, 0);
});

check('只看最近 5 次（更早的不参与）', () => {
  const old = session(20, 0, [36, 36, 36, 36], 40); // 很久以前，全是错
  const recentFive = Array.from({ length: 5 }, () => session(20, 20)); // 最近五次全对
  const s = adaptSpecFromHistory([...recentFive, old], { rootPc: 9, startFret: 0, bpm: 60, bars: 1 });
  assert.equal(s.rootPc, 9, '不应被第 6 条记录改调');
  assert.equal(s.bars, 2);
});

check('没有 noteResults 但有 noteTotal/noteHits 也能判断难度', () => {
  const s = adaptSpecFromHistory([{ noteTotal: 20, noteHits: 18 }], { rootPc: 9, startFret: 0, bpm: 60, bars: 1 });
  assert.equal(s.startFret, 5, '命中率 90% 应上移');
  assert.equal(s.rootPc, 9, '没有错音明细，根音保持');
});

check('一句话摘要包含四个参数', () => {
  const s = { ...DEFAULT_SPEC, rootPc: 9, startFret: 5, bars: 2, bpm: 65 };
  const text = summarize(s);
  assert.ok(text.includes('A 调'), text);
  assert.ok(text.includes('5 品起'), text);
  assert.ok(text.includes('2 小节'), text);
  assert.ok(text.includes('65 BPM'), text);
});

console.log('');
if (fail === 0) {
  console.log(`全部通过：${pass} 项`);
} else {
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
