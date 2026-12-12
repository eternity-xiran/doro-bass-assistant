/**
 * 节奏层端到端断言：合成音频 → 起音 → 网格判定。
 *
 * 这一层是 tracker 将来要调用的入口。用合成信号跑回归的价值在于：
 * 音频链路的输入变了（真麦克风），但"给定这些起音，判定该是什么"必须不变。
 */
import assert from 'node:assert/strict';
import { judgeTake, eventsToMs } from '../src/services/rhythm-run';
import type { RhythmEvent } from '../src/services/rhythm-grid';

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

function pluck(atSec: number, freq: number, durSec: number, totalSec: number, amp = 0.5): Float32Array {
  const n = Math.round(totalSec * RATE);
  const buf = new Float32Array(n);
  const start = Math.round(atSec * RATE);
  const len = Math.round(durSec * RATE);
  for (let i = 0; i < len && start + i < n; i += 1) {
    const t = i / RATE;
    const env = Math.exp(-t * 8) * (i < 24 ? i / 24 : 1);
    buf[start + i] = Math.sin(2 * Math.PI * freq * t) * env * amp;
  }
  return buf;
}

/** 按事件表造一段"演奏"（每个事件一次拨弦） */
function perform(events: RhythmEvent[], bpm: number, latencyMs = 0, endPadSec = 0.4): Float32Array {
  const lastBeat = events[events.length - 1].at;
  const totalSec = (lastBeat * 60) / bpm + endPadSec;
  const buf = new Float32Array(Math.round(totalSec * RATE));
  for (const e of events) {
    const atSec = (e.at * 60) / bpm + latencyMs / 1000;
    const durSec = Math.min(0.25, Math.max(0.08, (e.durBeats * 60) / bpm * 0.9));
    const freq = 440 * Math.pow(2, (e.midi - 69) / 12);
    const p = pluck(atSec, freq, durSec, totalSec);
    for (let i = 0; i < buf.length; i += 1) buf[i] += p[i];
  }
  return buf;
}

const eighths: RhythmEvent[] = Array.from({ length: 8 }, (_, i) => ({
  at: i * 0.5,
  midi: 33,
  durBeats: 0.5,
}));

const sixteenths: RhythmEvent[] = Array.from({ length: 16 }, (_, i) => ({
  at: i * 0.25,
  midi: 43,
  durBeats: 0.25,
}));

check('事件表换算毫秒：八分 @120BPM 是 0,250,500…', () => {
  const ms = eventsToMs(eighths, 120);
  assert.equal(ms[0], 0);
  assert.equal(ms[1], 250);
  assert.equal(ms[7], 1750);
});

check('八分 @120 弹在网格上 → 全部命中', () => {
  const samples = perform(eighths, 120);
  const r = judgeTake({ samples, sampleRate: RATE, events: eighths, bpm: 120 });
  assert.ok(r.judgement.onGridCount >= 7, `应命中 ≥7，实际 ${r.judgement.onGridCount}/${r.judgement.total}`);
  assert.equal(r.subdivision, '八分音符');
});

check('十六分 @120 也能判（起音不糊），命中率 ≥70%', () => {
  const samples = perform(sixteenths, 120);
  const r = judgeTake({ samples, sampleRate: RATE, events: sixteenths, bpm: 120 });
  const rate = r.judgement.onGridCount / r.judgement.total;
  assert.ok(rate >= 0.7, `十六分命中率 ${(rate * 100).toFixed(0)}%，应 ≥70%`);
  assert.equal(r.subdivision, '十六分音符');
});

check('整条都晚 40ms：不补偿会崩，自动补偿后恢复', () => {
  const samples = perform(sixteenths, 120, 40);
  const auto = judgeTake({ samples, sampleRate: RATE, events: sixteenths, bpm: 120 });
  /*
   * 注意：`usedLatencyMs` 不等于真实延迟 40ms，而是「真实延迟 + 起音检测偏差」。
   * 检测偏差随音高变化（220Hz 约 15ms、98Hz 约 30ms），所以这里不断言它接近 40，
   * 只断言「补偿后误差小、不补偿误差大」——这才是对用户有意义的东西。
   */
  const rate = auto.judgement.onGridCount / auto.judgement.total;
  assert.ok(rate >= 0.7, `补偿后命中率 ${(rate * 100).toFixed(0)}%，应 ≥70%`);
  assert.ok((auto.judgement.meanAbsErrorMs ?? 999) <= 15, `补偿后平均偏差 ${auto.judgement.meanAbsErrorMs}ms 应 ≤15`);

  /*
   * 显式给 0 延迟（模拟"没校准"）：必须明显更差。
   *
   * 这里比的是「平均偏差」而不是「命中数」——命中数是离散的，
   * 当容差恰好盖住 40ms 时两者可能都满分，看不出补偿有没有生效。
   */
  const naive = judgeTake({ samples, sampleRate: RATE, events: sixteenths, bpm: 120, latencyMs: 0 });
  const autoErr = auto.judgement.meanAbsErrorMs ?? 999;
  const naiveErr = naive.judgement.meanAbsErrorMs ?? 999;
  assert.ok(naiveErr >= 25, `不补偿时平均偏差 ${naiveErr}ms 应当很大`);
  assert.ok(autoErr < naiveErr - 15, `补偿后偏差 ${autoErr}ms 应明显小于不补偿 ${naiveErr}ms`);

  // 已知真实延迟（模拟校准过）时也应判得好
  const given = judgeTake({ samples, sampleRate: RATE, events: sixteenths, bpm: 120, latencyMs: 40 });
  assert.ok((given.judgement.meanAbsErrorMs ?? 999) <= 20, `给定 40ms 时偏差 ${given.judgement.meanAbsErrorMs}ms`);
});

check('少弹几个音 → 不许算成命中（漏音要能看见）', () => {
  const partial = eighths.filter((_, i) => i % 2 === 1); // 只弹后半拍
  const samples = perform(partial, 120);
  const r = judgeTake({ samples, sampleRate: RATE, events: eighths, bpm: 120 });
  assert.ok(r.judgement.onGridCount <= 5, `漏了一半音，命中数 ${r.judgement.onGridCount} 应明显偏低`);
  assert.ok(r.judgement.total === 8);
});

check('音高层：十六分在 G2 上可测，三十二分在低音上测不了', () => {
  const samples = perform(sixteenths, 120);
  const r = judgeTake({ samples, sampleRate: RATE, events: sixteenths, bpm: 120 });
  assert.equal(r.measurableCount, 16, 'G2 十六分应当全部可测');

  const veryFast: RhythmEvent[] = sixteenths.map((e) => ({ ...e, durBeats: 0.125, midi: 28 }));
  const r2 = judgeTake({ samples, sampleRate: RATE, events: veryFast, bpm: 120 });
  assert.equal(r2.measurableCount, 0, 'E1 三十二分应当全部标未测量');
});

check('空事件表不抛错：返回 total=0', () => {
  const r = judgeTake({ samples: new Float32Array(RATE), sampleRate: RATE, events: [], bpm: 120 });
  assert.equal(r.judgement.total, 0);
  assert.equal(r.totalEvents, 0);
});

check('完全没弹（静音）时命中为 0，但也不会有多余起音', () => {
  const r = judgeTake({ samples: new Float32Array(Math.round(2 * RATE)), sampleRate: RATE, events: eighths, bpm: 120 });
  assert.equal(r.judgement.onGridCount, 0);
  assert.equal(r.judgement.extraOnsets, 0);
});

console.log('');
if (fail === 0) {
  console.log(`全部通过：${pass} 项`);
} else {
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
