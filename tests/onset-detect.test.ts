/**
 * 起音检测的断言。
 *
 * 这类算法的坑很具体：阈值写死会在安静房间能用、空调边上全乱；
 * 没有不应期时一个拨弦会触发好几下。所以断言要覆盖：
 *   ① 间隔准确（十六分的 125ms 不能被糊成一个音）；
 *   ② 静音不产生起音；
 *   ③ 持续音（没有起音）不误报；
 *   ④ 有底噪时仍能检出（阈值是自适应的）；
 *   ⑤ 一次拨弦只报一次。
 */
import assert from 'node:assert/strict';
import { detectOnsets, onsetsToMs } from '../src/services/onset-detect';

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

/** 生成一段"拨弦"：快速起振 + 指数衰减 */
function pluck(atSec: number, freq: number, durSec: number, totalSec: number, amp = 0.5): Float32Array {
  const n = Math.round(totalSec * RATE);
  const buf = new Float32Array(n);
  const start = Math.round(atSec * RATE);
  const len = Math.round(durSec * RATE);
  for (let i = 0; i < len && start + i < n; i += 1) {
    const t = i / RATE;
    const env = Math.exp(-t * 8) * (i < 24 ? i / 24 : 1); // 1ms 起振 + 衰减
    buf[start + i] = Math.sin(2 * Math.PI * freq * t) * env * amp;
  }
  return buf;
}

function mix(a: Float32Array, b: Float32Array): Float32Array {
  const n = Math.max(a.length, b.length);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) out[i] = (a[i] ?? 0) + (b[i] ?? 0);
  return out;
}

/** 固定伪随机噪声（可复现） */
function noise(totalSec: number, amp: number): Float32Array {
  let s = 42;
  const n = Math.round(totalSec * RATE);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    s = (s * 1_664_525 + 1_013_904_223) >>> 0;
    out[i] = ((s / 0x1_0000_0000) * 2 - 1) * amp;
  }
  return out;
}

/* ---------------- 基本检出 ---------------- */

check('每 500ms 一次拨弦（10 下）：检出的数量与位置都对', () => {
  const totalSec = 0.1 + 9 * 0.5 + 0.6;
  const buf = new Float32Array(Math.round(totalSec * RATE));
  for (let k = 0; k < 10; k += 1) {
    const at = 0.1 + k * 0.5;
    const p = pluck(at, 82.4, 0.4, totalSec);
    for (let i = 0; i < buf.length; i += 1) buf[i] += p[i];
  }
  const onsets = detectOnsets(buf, RATE);
  assert.ok(onsets.length >= 9, `应当检出约 10 下，实际 ${onsets.length}`);
  for (let k = 0; k < Math.min(9, onsets.length); k += 1) {
    const expect = 100 + k * 500;
    assert.ok(Math.abs(onsets[k].atMs - expect) <= 25, `第 ${k + 1} 下偏差 ${onsets[k].atMs - expect}ms`);
  }
});

check('十六分 @120BPM（125ms 间隔）能分开，不会糊成一个', () => {
  const step = 0.125;
  const totalSec = 0.05 + 15 * step + 0.5;
  const buf = new Float32Array(Math.round(totalSec * RATE));
  for (let k = 0; k < 16; k += 1) {
    const at = 0.05 + k * step;
    const p = pluck(at, 110, 0.12, totalSec, 0.4);
    for (let i = 0; i < buf.length; i += 1) buf[i] += p[i];
  }
  const onsets = detectOnsets(buf, RATE, { minGapMs: 30 });
  assert.ok(onsets.length >= 14, `十六分应当检出 ≥14 下，实际 ${onsets.length}`);
});

check('静音不产生起音', () => {
  const silence = new Float32Array(RATE); // 1 秒
  assert.equal(detectOnsets(silence, RATE).length, 0);
});

check('持续音（没有起音）不应报很多', () => {
  const n = RATE; // 1 秒
  const buf = new Float32Array(n);
  for (let i = 0; i < n; i += 1) buf[i] = Math.sin((2 * Math.PI * 82.4 * i) / RATE) * 0.3;
  const onsets = detectOnsets(buf, RATE);
  assert.ok(onsets.length <= 1, `持续音只允许 0–1 个（开头那一下），实际 ${onsets.length}`);
});

/* ---------------- 阈值自适应 ---------------- */

check('底噪 0.01 时仍能检出（阈值跟着底噪走）', () => {
  const bg = noise(1.2, 0.01);
  const p = pluck(0.2, 98, 0.3, 1.2, 0.5);
  const buf = mix(bg, p);
  const onsets = detectOnsets(buf, RATE);
  assert.ok(onsets.length >= 1, `应当至少检出 1 下，实际 ${onsets.length}`);
  assert.ok(Math.abs(onsets[0].atMs - 200) <= 30, `起音位置偏差 ${onsets[0].atMs - 200}ms`);
});

check('底噪 0.03（很吵）时不会把噪声当起音', () => {
  const bg = noise(1.5, 0.03);
  const onsets = detectOnsets(bg, RATE);
  assert.ok(onsets.length <= 3, `纯噪声不该连续报起音，实际 ${onsets.length}`);
});

/* ---------------- 不应期 ---------------- */

check('一次拨弦只报一次（不应期 40ms 生效）', () => {
  const p = pluck(0.1, 82.4, 0.5, 0.8, 0.6);
  const onsets = detectOnsets(p, RATE);
  assert.equal(onsets.length, 1, `一次拨弦应当只报 1 下，实际 ${onsets.length}`);
});

check('间隔 20ms 的两下（快于不应期）只报一次，不重复计数', () => {
  const a = pluck(0.1, 110, 0.05, 0.4, 0.5);
  const b = pluck(0.12, 110, 0.05, 0.4, 0.5);
  const onsets = detectOnsets(mix(a, b), RATE);
  assert.equal(onsets.length, 1, `不应期内的两下应当只认一下，实际 ${onsets.length}`);
});

/* ---------------- 接口小工具 ---------------- */

check('起音时间换算成相对练习开始的毫秒并按时间排序', () => {
  const ms = onsetsToMs(
    [
      { atMs: 1200, rms: 0.2 },
      { atMs: 700, rms: 0.2 },
    ],
    500,
  );
  assert.deepEqual(ms, [200, 700]);
});

check('太短的音频返回空数组而不是崩溃', () => {
  assert.deepEqual(detectOnsets(new Float32Array(10), RATE), []);
});

console.log('');
if (fail === 0) {
  console.log(`全部通过：${pass} 项`);
} else {
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
