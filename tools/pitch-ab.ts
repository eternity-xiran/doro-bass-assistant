/**
 * 解码方式 A/B：现有抛物线插值 vs 文献的期望值解码 + 熵周期性。
 *
 * 用例设计（对齐项目真实的难处）：
 *   · 低音区（41.2 / 55 Hz）——历史事故就出在这
 *   · 强二次谐波——自相关时代的八度误判来源
 *   · 短窗（43ms）——120BPM 以上每拍的可用样本
 *   · 白噪声——用来验证熵能否把它挡掉
 *
 * 输出：每个用例的 |音分误差| 中位/p90、八度误判次数、噪声周期性命中率。
 *
 * 用法：
 *   node tools/build-pitch-ab/tools/pitch-ab.js
 */
import { detectPitch } from '../src/utils/pitch';
import { detectPitchEv } from '../src/services/pitch-ev';

const RATE = 48_000;
const TRIALS = 24;

type Timbre = { name: string; weights: number[] };

const TIMBRES: Timbre[] = [
  { name: '纯正弦', weights: [1] },
  { name: '含2-3次谐波', weights: [1, 0.35, 0.15] },
  { name: '二次谐波更强', weights: [0.55, 1, 0.25] },
];

const FREQS = [41.2, 55.0, 73.42, 98.0, 146.83];
const LENGTHS = [2048, 4096];

function synth(freq: number, len: number, weights: number[], phase: number): Float32Array {
  const buf = new Float32Array(len);
  for (let i = 0; i < len; i += 1) {
    const t = i / RATE;
    let v = 0;
    for (let h = 0; h < weights.length; h += 1) {
      v += Math.sin(2 * Math.PI * freq * (h + 1) * t + phase * (h + 1)) * weights[h];
    }
    buf[i] = v * 0.25;
  }
  return buf;
}

function noise(len: number, seed: number): Float32Array {
  let s = seed >>> 0;
  const buf = new Float32Array(len);
  for (let i = 0; i < len; i += 1) {
    s = (s * 1_664_525 + 1_013_904_223) >>> 0;
    buf[i] = ((s / 0x1_0000_0000) * 2 - 1) * 0.3;
  }
  return buf;
}

const centsErr = (got: number | null, want: number): number | null =>
  got == null || got <= 0 ? null : 1200 * Math.log2(got / want);

function pct(v: number[], q: number): number {
  if (v.length === 0) return NaN;
  const s = [...v].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))];
}

type Row = {
  label: string;
  baseErr: number[];
  evErr: number[];
  baseMiss: number;
  evMiss: number;
  baseOctave: number;
  evOctave: number;
  n: number;
};

function runCase(label: string, make: (phase: number, len: number) => Float32Array, want: number, len: number): Row {
  const row: Row = {
    label: `${label} @${(len / RATE * 1000).toFixed(0)}ms`,
    baseErr: [], evErr: [], baseMiss: 0, evMiss: 0, baseOctave: 0, evOctave: 0, n: TRIALS,
  };
  for (let k = 0; k < TRIALS; k += 1) {
    const phase = (k / TRIALS) * 2 * Math.PI;
    const frame = make(phase, len);

    const b = detectPitch(frame, RATE, 30, 800);
    const e = detectPitchEv(frame, RATE, 30, 800);

    const be = centsErr(b.freq, want);
    const ee = centsErr(e.freq, want);
    if (be == null) row.baseMiss += 1;
    else {
      row.baseErr.push(Math.abs(be));
      if (Math.abs(be) > 600) row.baseOctave += 1;
    }
    if (ee == null) row.evMiss += 1;
    else {
      row.evErr.push(Math.abs(ee));
      if (Math.abs(ee) > 600) row.evOctave += 1;
    }
  }
  return row;
}

function fmt(v: number): string {
  return Number.isFinite(v) ? v.toFixed(1) : '—';
}

function print(rows: Row[]): void {
  console.log('用例                              抛物线 中位/p90   期望值 中位/p90   漏检(抛/期)  八度错(抛/期)');
  console.log('-'.repeat(104));
  for (const r of rows) {
    console.log(
      `${r.label.padEnd(30)} ${fmt(pct(r.baseErr, 0.5)).padStart(7)}/${fmt(pct(r.baseErr, 0.9)).padStart(7)}`
      + `   ${fmt(pct(r.evErr, 0.5)).padStart(7)}/${fmt(pct(r.evErr, 0.9)).padStart(7)}`
      + `      ${String(r.baseMiss).padStart(2)}/${String(r.evMiss).padStart(2)}`
      + `          ${String(r.baseOctave).padStart(2)}/${String(r.evOctave).padStart(2)}`,
    );
  }
}

function noiseCase(len: number): void {
  let baseVoiced = 0;
  let evVoiced = 0;
  let evPeriodSum = 0;
  for (let k = 0; k < TRIALS; k += 1) {
    const f = noise(len, 1000 + k * 37);
    if (detectPitch(f, RATE, 30, 800).freq != null) baseVoiced += 1;
    const e = detectPitchEv(f, RATE, 30, 800);
    if (e.freq != null) evVoiced += 1;
    evPeriodSum += e.periodicity;
  }
  console.log(
    `白噪声 @${(len / RATE * 1000).toFixed(0)}ms：抛物线误报 ${baseVoiced}/${TRIALS}，`
    + `期望值误报 ${evVoiced}/${TRIALS}，平均熵周期性 ${(evPeriodSum / TRIALS).toFixed(2)}`,
  );
}

function main(): void {
  const rows: Row[] = [];
  for (const len of LENGTHS) {
    for (const t of TIMBRES) {
      for (const f of FREQS) {
        rows.push(runCase(`${f.toFixed(1)}Hz ${t.name}`, (ph, l) => synth(f, l, t.weights, ph), f, len));
      }
    }
  }
  print(rows);
  console.log('');
  for (const len of LENGTHS) noiseCase(len);

  // 汇总：中位误差的总体变化
  const allBase = rows.flatMap((r) => r.baseErr);
  const allEv = rows.flatMap((r) => r.evErr);
  const octBase = rows.reduce((s, r) => s + r.baseOctave, 0);
  const octEv = rows.reduce((s, r) => s + r.evOctave, 0);
  const missBase = rows.reduce((s, r) => s + r.baseMiss, 0);
  const missEv = rows.reduce((s, r) => s + r.evMiss, 0);
  console.log('');
  console.log('总体：抛物线 中位 ' + fmt(pct(allBase, 0.5)) + ' / p90 ' + fmt(pct(allBase, 0.9))
    + '，八度错 ' + octBase + '，漏检 ' + missBase);
  console.log('总体：期望值 中位 ' + fmt(pct(allEv, 0.5)) + ' / p90 ' + fmt(pct(allEv, 0.9))
    + '，八度错 ' + octEv + '，漏检 ' + missEv);
}

main();
