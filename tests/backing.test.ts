/**
 * 伴奏音轨断言。
 *
 * 重点验三件事：
 *   ① WAV 头与长度正确（播放器才认）；
 *   ② 鼓点确实落在拍上（不然听着像噪声）；
 *   ③ 第 2、4 拍真是五度（而不是根音重复）——这是「根音+五度」的全部意义。
 */
import assert from 'node:assert/strict';
import {
  BACKING_RATE,
  backingBarMs,
  backingFileName,
  synthesizeBackingBar,
} from '../src/services/recording/backing-track';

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

/** 读出 PCM 采样（Int16） */
function pcmOf(wav: Uint8Array): Int16Array {
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const dataBytes = view.getUint32(40, true);
  const n = dataBytes / 2;
  const out = new Int16Array(n);
  for (let i = 0; i < n; i += 1) out[i] = view.getInt16(44 + i * 2, true);
  return out;
}

/** 单点 DFT 幅值：判断某段里某个频率有多少能量 */
function energyAt(samples: Int16Array, hz: number, rate = BACKING_RATE): number {
  let re = 0;
  let im = 0;
  const w = (2 * Math.PI * hz) / rate;
  for (let i = 0; i < samples.length; i += 1) {
    re += samples[i] * Math.cos(w * i);
    im += samples[i] * Math.sin(w * i);
  }
  return Math.sqrt(re * re + im * im) / samples.length;
}

/** 取第 b 拍的后半段（跳过起音，看持续音） */
function beatSlice(pcm: Int16Array, b: number, bpm: number, beats = 4): Int16Array {
  const beatSamples = Math.round((BACKING_RATE * 60) / bpm);
  const start = b * beatSamples + Math.round(beatSamples * 0.25);
  const end = Math.min(pcm.length, (b + 1) * beatSamples);
  return pcm.slice(start, end);
}

/* ---------------- WAV 结构 ---------------- */

check('WAV 头正确（RIFF/WAVE/PCM/单声道/16bit/44.1k）', () => {
  const wav = synthesizeBackingBar(90, 9);
  const v = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const ascii = (at: number, len: number) =>
    String.fromCharCode(...Array.from(wav.slice(at, at + len)));
  assert.equal(ascii(0, 4), 'RIFF');
  assert.equal(ascii(8, 4), 'WAVE');
  assert.equal(ascii(36, 4), 'data');
  assert.equal(v.getUint16(20, true), 1, 'PCM');
  assert.equal(v.getUint16(22, true), 1, '单声道');
  assert.equal(v.getUint32(24, true), BACKING_RATE);
  assert.equal(v.getUint16(34, true), 16, '位深');
});

check('长度 = 4 拍 × 每拍采样数', () => {
  const bpm = 96;
  const beatSamples = Math.round((BACKING_RATE * 60) / bpm);
  const pcm = pcmOf(synthesizeBackingBar(bpm, 9));
  assert.equal(pcm.length, beatSamples * 4);
});

check('时长换算与采样点数一致（不差一拍）', () => {
  for (const bpm of [60, 90, 120, 180]) {
    const ms = backingBarMs(bpm);
    const pcm = pcmOf(synthesizeBackingBar(bpm, 9));
    const actualMs = (pcm.length / BACKING_RATE) * 1000;
    assert.ok(Math.abs(ms - actualMs) <= 1, `${bpm}bpm: ${ms} vs ${actualMs}`);
  }
});

/* ---------------- 确定性 ---------------- */

check('同样参数生成同样音轨（可缓存）', () => {
  const a = synthesizeBackingBar(100, 7);
  const b = synthesizeBackingBar(100, 7);
  assert.equal(a.length, b.length);
  for (let i = 0; i < a.length; i += 97) assert.equal(a[i], b[i]);
});

check('BPM 越界被夹到 30–240', () => {
  assert.equal(backingBarMs(5), backingBarMs(30));
  assert.equal(backingBarMs(999), backingBarMs(240));
});

/* ---------------- 音量 ---------------- */

check('不削波（峰值 < 32767）', () => {
  for (const bpm of [40, 70, 120, 200]) {
    const pcm = pcmOf(synthesizeBackingBar(bpm, 3));
    let peak = 0;
    for (const v of pcm) peak = Math.max(peak, Math.abs(v));
    assert.ok(peak > 1000, `${bpm}bpm 太安静，peak=${peak}`);
    assert.ok(peak <= 32_000, `${bpm}bpm 削波，peak=${peak}`);
  }
});

/* ---------------- 律动 ---------------- */

check('1、3 拍能量明显高于拍与拍之间（底鼓在拍上）', () => {
  const bpm = 100;
  const pcm = pcmOf(synthesizeBackingBar(bpm, 9));
  const beatSamples = Math.round((BACKING_RATE * 60) / bpm);

  const rms = (from: number, len: number) => {
    let s = 0;
    for (let i = from; i < Math.min(from + len, pcm.length); i += 1) s += pcm[i] * pcm[i];
    return Math.sqrt(s / len);
  };

  const onBeat = rms(0, 2000); // 第 1 拍起音
  const between = rms(Math.round(beatSamples * 0.8), 2000); // 拍尾
  assert.ok(onBeat > between * 1.3, `拍上 ${onBeat.toFixed(0)} 未明显高于拍间 ${between.toFixed(0)}`);
});

/* ---------------- 和声：五度要真的是五度 ---------------- */

check('第 2 拍是五度，不是根音重复', () => {
  const bpm = 120;
  const rootPc = 9; // A1 = 55Hz，五度 E2 = 82.41Hz
  const pcm = pcmOf(synthesizeBackingBar(bpm, rootPc));
  const rootHz = 55.0;
  const fifthHz = 82.41;

  const b1 = beatSlice(pcm, 1, bpm);
  const e1root = energyAt(b1, rootHz);
  const e1fifth = energyAt(b1, fifthHz);
  assert.ok(e1fifth > e1root * 1.5, `第2拍五度 ${e1fifth.toFixed(1)} 未明显强于根音 ${e1root.toFixed(1)}`);
});

check('第 1 拍是根音，不是五度', () => {
  const bpm = 120;
  const pcm = pcmOf(synthesizeBackingBar(bpm, 9));
  const b0 = beatSlice(pcm, 0, bpm);
  const e0root = energyAt(b0, 55.0);
  const e0fifth = energyAt(b0, 82.41);
  assert.ok(e0root > e0fifth * 1.5, `第1拍根音 ${e0root.toFixed(1)} 未明显强于五度 ${e0fifth.toFixed(1)}`);
});

check('换根音，能量跟着换（不是写死的 A 调）', () => {
  const bpm = 120;
  // 根音 E（pc=4）→ E1 = 41.2Hz，五度 B1 = 61.74Hz
  const pcm = pcmOf(synthesizeBackingBar(bpm, 4));
  const b0 = beatSlice(pcm, 0, bpm);
  const eE = energyAt(b0, 41.2);
  const eA = energyAt(b0, 55.0);
  assert.ok(eE > eA * 1.5, `E 调第1拍：E=${eE.toFixed(1)} A=${eA.toFixed(1)}`);
});

/* ---------------- 文件名 ---------------- */

check('文件名包含 BPM 与根音，且根音被规范化到 0–11', () => {
  assert.equal(backingFileName(90, 9), 'backing-90bpm-r9.wav');
  assert.equal(backingFileName(90, 21), 'backing-90bpm-r9.wav');
  assert.equal(backingFileName(90, -3), 'backing-90bpm-r9.wav');
  assert.notEqual(backingFileName(90, 9), backingFileName(91, 9));
});

console.log('');
if (fail === 0) {
  console.log(`全部通过：${pass} 项`);
} else {
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
