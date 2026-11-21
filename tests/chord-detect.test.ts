/**
 * 和弦识别 v0 断言。
 *
 * 用合成信号当输入：先证明"能给对的答案"，再证明"该拒绝时会拒绝"。
 * 后者更重要——认错比认不出更糟。
 */
import assert from 'node:assert/strict';
import {
  MIN_CHORD_WINDOW_MS,
  chordName,
  computeChroma,
  detectChord,
  toneEnergy,
} from '../src/services/chord-detect';
import { midiToFreq } from '../src/utils/pitch';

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

const RATE = 48_000;
// 341ms @ 48kHz：分辨率 2.9Hz，刚好够分开低音区的相邻半音
const LEN = 16384;
const SHORT_LEN = 4096; // 85ms，分辨率 11.7Hz，必然分不开

/** 合成一个"和弦"：按 midi 列表叠加正弦，可选加二、三次谐波 */
function chordFrame(midis: number[], amp = 0.25, harmonics = [1, 0.35, 0.15]): Float32Array {
  const buf = new Float32Array(LEN);
  for (const midi of midis) {
    const f = midiToFreq(midi);
    for (let i = 0; i < LEN; i += 1) {
      const t = i / RATE;
      let v = 0;
      for (let h = 0; h < harmonics.length; h += 1) {
        v += Math.sin(2 * Math.PI * f * (h + 1) * t) * harmonics[h];
      }
      buf[i] += v * amp;
    }
  }
  return buf;
}

function silence(): Float32Array {
  return new Float32Array(LEN);
}

function noise(seed = 12345): Float32Array {
  let s = seed >>> 0;
  const buf = new Float32Array(LEN);
  for (let i = 0; i < LEN; i += 1) {
    s = (s * 1_664_525 + 1_013_904_223) >>> 0;
    buf[i] = ((s / 0x1_0000_0000) * 2 - 1) * 0.3;
  }
  return buf;
}

/* ---------------- 基础测量 ---------------- */

check('Goertzel 能在对应频点上测到能量', () => {
  const buf = chordFrame([33]); // A1 = 55Hz
  const e55 = toneEnergy(buf, 55, RATE);
  const e110 = toneEnergy(buf, 110, RATE);
  const e200 = toneEnergy(buf, 200, RATE);
  assert.ok(e55 > e200 * 5, `55Hz ${e55} 应远大于 200Hz ${e200}`);
  assert.ok(e110 > 0, '谐波位置也应有能量');
});

check('chroma 的 12 个音级里，A(9) 最强', () => {
  const chroma = computeChroma(chordFrame([33]), RATE);
  assert.equal(chroma.length, 12);
  const maxIdx = chroma.indexOf(Math.max(...chroma));
  assert.equal(maxIdx, 9, `最强音级应是 9(A)，实际 ${maxIdx}`);
});

/* ---------------- 能认对的 ---------------- */

check('A5 强力和弦被认成 A5', () => {
  const r = detectChord(chordFrame([33, 40]), RATE); // A1 + E2
  assert.ok(r, '应当识别出来');
  if (!r) return;
  assert.equal(r.rootPc, 9);
  assert.equal(r.quality, 'power');
  assert.equal(chordName(r), 'A5');
});

check('A 大三和弦被认成 A', () => {
  const r = detectChord(chordFrame([33, 37, 40]), RATE); // A1 + C#2 + E2
  assert.ok(r);
  if (!r) return;
  assert.equal(r.rootPc, 9);
  assert.equal(r.quality, 'maj');
  assert.equal(chordName(r), 'A');
});

check('A 小三和弦被认成 Am', () => {
  const r = detectChord(chordFrame([33, 36, 40]), RATE); // A1 + C2 + E2
  assert.ok(r);
  if (!r) return;
  assert.equal(r.rootPc, 9);
  assert.equal(r.quality, 'min');
  assert.equal(chordName(r), 'Am');
});

check('E 小三和弦被认成 Em（换根音也成立）', () => {
  const r = detectChord(chordFrame([28, 31, 35]), RATE); // E1 + G1 + B1
  assert.ok(r);
  if (!r) return;
  assert.equal(r.rootPc, 4);
  assert.equal(r.quality, 'min');
  assert.equal(chordName(r), 'Em');
});

check('加二、三次谐波后仍认得出', () => {
  const r = detectChord(chordFrame([33, 36, 40], 0.2, [1, 0.6, 0.4, 0.25]), RATE);
  assert.ok(r);
  if (!r) return;
  assert.equal(r.rootPc, 9);
  assert.equal(r.quality, 'min');
});

/* ---------------- 该拒绝时必须拒绝 ---------------- */

check('静音返回 null', () => {
  assert.equal(detectChord(silence(), RATE), null);
});

check('白噪声返回 null（不猜和弦）', () => {
  assert.equal(detectChord(noise(), RATE), null);
});

check('单音返回 null（证据不足，不硬判成五度）', () => {
  const r = detectChord(chordFrame([33]), RATE);
  assert.equal(r, null, '只有一个音时不该给和弦名');
});

check('空数组返回 null', () => {
  assert.equal(detectChord(new Float32Array(0), RATE), null);
});

check('窗长不足 300ms 返回 null（分不开相邻半音就不猜）', () => {
  const short = new Float32Array(SHORT_LEN);
  const f = midiToFreq(33);
  for (let i = 0; i < SHORT_LEN; i += 1) short[i] = Math.sin((2 * Math.PI * f * i) / RATE) * 0.3;
  assert.equal(detectChord(short, RATE), null);
});

check('最小窗长常量是 300ms', () => {
  assert.equal(MIN_CHORD_WINDOW_MS, 300);
});

check('两个音但不成五度 → null（C + D 不是和弦）', () => {
  // 36 = C2，38 = D2，间隔 2 个半音
  assert.equal(detectChord(chordFrame([36, 38]), RATE), null);
});

/* ---------------- 命名 ---------------- */

check('和弦名覆盖三种性质', () => {
  assert.equal(chordName({ rootPc: 0, quality: 'maj', confidence: 0.9 }), 'C');
  assert.equal(chordName({ rootPc: 3, quality: 'min', confidence: 0.9 }), 'D#m');
  assert.equal(chordName({ rootPc: 7, quality: 'power', confidence: 0.9 }), 'G5');
});

console.log('');
if (fail === 0) {
  console.log(`全部通过：${pass} 项`);
} else {
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
