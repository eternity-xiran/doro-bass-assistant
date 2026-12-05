/**
 * 八度折叠断言（文献一的落地部分）。
 *
 * 场景来自实测：低音区 + 短窗（43ms）+ 二次谐波强时，波形真正的周期是基频的一半，
 * YIN 会如实报出高八度。信号上没错，音乐上是错的音——练习场景里我们知道
 * 该弹哪个音，用 octaveHintHz 把它折回来。
 *
 * 同时要证明三件事不被误伤：
 *   ① 本来就对的音不能被翻掉；
 *   ② 弹错半音/全音的不能硬折成目标音；
 *   ③ 折叠后必须仍在可检测范围内。
 */
import assert from 'node:assert/strict';
import { detectPitch, midiToFreq } from '../src/utils/pitch';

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

function synth(freq: number, len: number, weights: number[]): Float32Array {
  const buf = new Float32Array(len);
  for (let i = 0; i < len; i += 1) {
    const t = i / RATE;
    let v = 0;
    for (let h = 0; h < weights.length; h += 1) v += Math.sin(2 * Math.PI * freq * (h + 1) * t) * weights[h];
    buf[i] = v * 0.25;
  }
  return buf;
}

const cents = (a: number, b: number): number => 1200 * Math.log2(a / b);

/*
 * 短窗 + 强二次谐波：实测里唯一会翻八度的用例。
 *
 * 机理要说清楚：41.2Hz 在 48kHz 下周期 1165 个采样点，43ms 窗降采样到 16kHz 后
 * 只有 682 点，lag 上限 341 < 388（基频周期）——**基频根本不在搜索范围内**，
 * 能测到的只有 T/2 = 194（即 E2）。所以这不是算法 bug，是窗长物理下限。
 * 相位决定能不能测到那半个周期：0 与附近若干相位直接返回 null。
 */
const PHASE = Math.PI; // 实测该相位稳定检出 +1210 音分（E2）
const HARD = (f: number): Float32Array => {
  const buf = new Float32Array(2048);
  const w = [0.55, 1, 0.25];
  for (let i = 0; i < buf.length; i += 1) {
    const t = i / RATE;
    let v = 0;
    for (let h = 0; h < w.length; h += 1) v += Math.sin(2 * Math.PI * f * (h + 1) * t + PHASE * (h + 1)) * w[h];
    buf[i] = v * 0.25;
  }
  return buf;
};

check('短窗下基频超出 lag 上限，检出的是高八度（记录当前行为）', () => {
  const r = detectPitch(HARD(41.2), RATE, 30, 800);
  assert.ok(r.freq, '该相位应当检出');
  if (!r.freq) return;
  const c = cents(r.freq, 41.2);
  assert.ok(c > 600 || c < -600, `预期翻八度，实际只差 ${c.toFixed(0)} 音分`);
});

check('给了 octaveHintHz=E1，结果折回 E1（误差 < 30 音分）', () => {
  const target = midiToFreq(28); // E1 = 41.20Hz
  const r = detectPitch(HARD(41.2), RATE, 30, 800, { octaveHintHz: target });
  assert.ok(r.freq, '应当检出');
  if (!r.freq) return;
  assert.ok(Math.abs(cents(r.freq, target)) < 30, `折回后 ${r.freq.toFixed(2)}Hz 偏离 E1 太多`);
});

check('干净信号给了参考也不翻（本来就在 ±100 音分内）', () => {
  const target = midiToFreq(33); // A1 = 55Hz
  const r = detectPitch(synth(55, 4096, [1]), RATE, 30, 800, { octaveHintHz: target });
  assert.ok(r.freq);
  if (!r.freq) return;
  assert.ok(Math.abs(cents(r.freq, target)) < 5, `55Hz 被翻掉了：${r.freq.toFixed(1)}`);
});

check('弹错全音（B1 对 A1）不会被硬折成目标音', () => {
  const target = midiToFreq(33); // 55Hz
  const b1 = midiToFreq(35); // 61.74Hz
  const r = detectPitch(synth(b1, 4096, [1]), RATE, 30, 800, { octaveHintHz: target });
  assert.ok(r.freq);
  if (!r.freq) return;
  // 应当仍是 B1 附近；折成 30.87Hz（低八度）或 123Hz 都算错
  assert.ok(Math.abs(cents(r.freq, b1)) < 40, `B1 被误折：${r.freq.toFixed(2)}Hz`);
});

check('参考音与检出差不到 600 音分时完全不干预', () => {
  const target = midiToFreq(33);
  const slightlyOff = 55 * Math.pow(2, 150 / 1200); // 偏高 150 音分
  const r = detectPitch(synth(slightlyOff, 4096, [1]), RATE, 30, 800, { octaveHintHz: target });
  assert.ok(r.freq);
  if (!r.freq) return;
  assert.ok(Math.abs(cents(r.freq, slightlyOff)) < 20, `被干预了：${r.freq.toFixed(2)}Hz`);
});

check('不给参考时行为与以前完全一致（不传就不折）', () => {
  const a = detectPitch(synth(73.42, 4096, [1]), RATE, 30, 800);
  const b = detectPitch(synth(73.42, 4096, [1]), RATE, 30, 800, {});
  assert.equal(a.freq, b.freq);
});

check('折叠后超出检测范围时不折（30–800Hz 之外不做）', () => {
  const target = 41.2;
  const high = 41.2 * 4; // 164.8Hz，与参考差两个八度
  const r = detectPitch(synth(high, 4096, [1]), RATE, 30, 800, { octaveHintHz: target });
  assert.ok(r.freq);
  if (!r.freq) return;
  // 折一半得 82.4（仍差一个八度），折两倍更远——不应低于 30Hz
  assert.ok(r.freq >= 30, `折到 ${r.freq.toFixed(1)}Hz，越界了`);
});

console.log('');
if (fail === 0) {
  console.log(`全部通过：${pass} 项`);
} else {
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
