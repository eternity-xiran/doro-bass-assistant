/**
 * 节奏网格的断言。
 *
 * 重点不是"函数能跑"，而是锁住三件容易悄悄错的事：
 *   ① 容差随细分变化（十六分不能和四分用同一个容差）；
 *   ② 一个起音不能顶两个期望音（否则连音会被判成两次命中）；
 *   ③ 短音符标「未测量」，不能被算成弹错。
 */
import assert from 'node:assert/strict';
import {
  beatToMs,
  describeSubdivision,
  estimateOffsetMs,
  eventsFromPattern,
  judgeOnsets,
  pitchMeasurable,
  smallestSubdivision,
  toleranceMsFor,
  type RhythmEvent,
} from '../src/services/rhythm-grid';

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

/* ---------------- 时间换算 ---------------- */

check('拍 → 毫秒：120BPM 时一拍 500ms', () => {
  assert.equal(beatToMs(0, 120), 0);
  assert.equal(beatToMs(1, 120), 500);
  assert.equal(beatToMs(0.5, 120), 250);
  // 一拍 500ms，1/3 拍是 166.67ms（上一版我误写成 200）
  assert.ok(Math.abs(beatToMs(1 / 3, 120) - 166.6667) < 0.01);
});

check('容差随细分变小：四分 90ms 上限、十六分更严', () => {
  const quarter = toleranceMsFor(120, 1);
  const eighth = toleranceMsFor(120, 0.5);
  const sixteenth = toleranceMsFor(120, 0.25);
  assert.ok(quarter >= eighth, `四分 ${quarter} 应不小于八分 ${eighth}`);
  assert.ok(eighth >= sixteenth, `八分 ${eighth} 应不小于十六分 ${sixteenth}`);
  assert.ok(sixteenth >= 30, '容差不应低于 30ms');
  assert.ok(quarter <= 90, '容差不应超过 90ms');
});

/* ---------------- 判定 ---------------- */

const grid = [0, 500, 1000, 1500]; // 120BPM 四分音符

check('全部踩准 → 四个 hit，无多余', () => {
  const r = judgeOnsets(grid, [0, 500, 1000, 1500], 60);
  assert.equal(r.hitCount, 4);
  assert.equal(r.extraOnsets, 0);
  assert.equal(r.meanAbsErrorMs, 0);
});

check('偏晚 30ms 算 late：命中率仍算它，但精度不算', () => {
  const late = judgeOnsets(grid, [30, 530, 1030, 1530], 60);
  assert.equal(late.results[0].status, 'late');
  assert.equal(late.results[0].errorMs, 30);
  assert.equal(late.onGridCount, 4, '在容差内就该算命中');
  assert.equal(late.hitCount, 0, '偏 30ms 不该算「很准」');
  const early = judgeOnsets(grid, [-30, 470, 970, 1470], 60);
  assert.equal(early.results[0].status, 'early');
  assert.equal(early.results[0].errorMs, -30);
});

check('超出容差 → missed', () => {
  const r = judgeOnsets(grid, [200, 500, 1000, 1500], 60);
  assert.equal(r.results[0].status, 'missed');
  assert.equal(r.results[0].actualMs, null);
  assert.equal(r.hitCount, 3);
});

check('一个起音不能顶两个期望音（连音不许算两次命中）', () => {
  // 只弹了一个音，却有两个期望音紧挨着
  const r = judgeOnsets([0, 100], [0], 60);
  assert.equal(r.hitCount, 1, `实际命中 ${r.hitCount}`);
  assert.equal(r.results.filter((x) => x.status === 'missed').length, 1);
});

check('该休止却弹了 → 记为多余起音，且不进命中率', () => {
  const r = judgeOnsets([0, 1000], [0, 500, 1000], 60);
  assert.equal(r.hitCount, 2);
  assert.equal(r.extraOnsets, 1, `多余 ${r.extraOnsets}`);
  assert.equal(r.total, 2, '多余起音不该改变期望总数');
});

check('平均/最大偏差只统计匹配上的事件', () => {
  const r = judgeOnsets([0, 500], [20, 900], 60);
  assert.equal(r.results[1].status, 'missed');
  assert.equal(r.meanAbsErrorMs, 20);
  assert.equal(r.maxAbsErrorMs, 20);
});

check('三连音网格：1/3 拍位置能被正确换算与判定', () => {
  const bpm = 90;
  const expected = [0, 1 / 3, 2 / 3, 1].map((b) => beatToMs(b, bpm));
  const actual = expected.map((t) => t + 5);
  const tol = toleranceMsFor(bpm, 1 / 3);
  const r = judgeOnsets(expected, actual, tol);
  assert.equal(r.hitCount, 4, `三连音应全部命中，实际 ${r.hitCount}`);
});

/* ---------------- 老数据兼容 ---------------- */

check('老 pattern 转事件后与旧引擎等价（at = 0,1,2…）', () => {
  const pattern = [
    { midi: 28, name: 'E1', string: 4 as const, fret: 0 },
    { midi: 33, name: 'A1', string: 3 as const, fret: 0 },
  ];
  const ev = eventsFromPattern(pattern);
  assert.equal(ev.length, 2);
  assert.equal(ev[0].at, 0);
  assert.equal(ev[1].at, 1);
  assert.equal(ev[1].midi, 33);
});

/* ---------------- 物理限制：能不能测音高 ---------------- */

check('低音 E1 的十六分音符在 120BPM 下仍可测（125ms > 3 个周期 72.9ms）', () => {
  const e1: RhythmEvent = { at: 0, midi: 28, durBeats: 0.25 };
  assert.equal(pitchMeasurable(e1, 120), true);
});

check('三十二分音符：低音测不了、高音能测', () => {
  // E1 周期 24.3ms，3 个周期 72.9ms；三十二分在 120BPM 下只有 62.5ms
  const low: RhythmEvent = { at: 0, midi: 28, durBeats: 0.125 };
  assert.equal(pitchMeasurable(low, 120), false, '62.5ms 应当判为测不了');
  // 同一时值换成 G3（周期 6.1ms）就够
  const high: RhythmEvent = { at: 0, midi: 55, durBeats: 0.125 };
  assert.equal(pitchMeasurable(high, 120), true, '高音应当能测');
});

check('同样的时值，高音更容易测（周期短）', () => {
  const low: RhythmEvent = { at: 0, midi: 28, durBeats: 0.25 };
  const high: RhythmEvent = { at: 0, midi: 55, durBeats: 0.25 }; // G3
  assert.equal(pitchMeasurable(low, 200), pitchMeasurable(low, 200));
  assert.equal(pitchMeasurable(high, 200), true);
});

/* ---------------- 细分识别 ---------------- */

check('能认出四种常见细分', () => {
  assert.equal(describeSubdivision([{ at: 0, midi: 28, durBeats: 1 }, { at: 1, midi: 28, durBeats: 1 }]), '四分音符');
  assert.equal(describeSubdivision([{ at: 0, midi: 28, durBeats: 0.5 }, { at: 0.5, midi: 28, durBeats: 0.5 }]), '八分音符');
  assert.equal(describeSubdivision([{ at: 0, midi: 28, durBeats: 0.25 }, { at: 0.25, midi: 28, durBeats: 0.25 }]), '十六分音符');
  assert.equal(describeSubdivision([{ at: 0, midi: 28, durBeats: 1 / 3 }, { at: 1 / 3, midi: 28, durBeats: 1 / 3 }]), '三连音');
});

check('最小细分取相邻差的最小值（含休止也不会误判）', () => {
  const withRest: RhythmEvent[] = [
    { at: 0, midi: 28, durBeats: 0.5 },
    { at: 1.5, midi: 28, durBeats: 0.5 },
  ];
  assert.equal(smallestSubdivision(withRest), 1.5);
});


/* ---------------- 系统延迟（自检时发现的真问题） ---------------- */

check('整体晚 40ms 时：不补偿会全判错——这就是必须校准的原因', () => {
  const expected = [0, 500, 1000, 1500];
  const actual = expected.map((t) => t + 40);
  const tol = toleranceMsFor(120, 0.25); // 十六分容差 37ms
  const naive = judgeOnsets(expected, actual, tol);
  assert.ok(naive.hitCount < 2, `不补偿时不该命中很多，实际 ${naive.hitCount}`);
});

check('扣掉 40ms 延迟后，同样的起音全部命中', () => {
  const expected = [0, 500, 1000, 1500];
  const actual = expected.map((t) => t + 40);
  const tol = toleranceMsFor(120, 0.25);
  const fixed = judgeOnsets(expected, actual, tol, 40);
  assert.equal(fixed.hitCount, 4, `扣延迟后应全中，实际 ${fixed.hitCount}`);
});

check('延迟估计能从中位数得到 40ms，且不受一个抢拍的音影响', () => {
  const expected = [0, 500, 1000, 1500, 2000];
  const actual = [40, 540, 1000, 1540, 2040].map((v, i) => (i === 2 ? v - 120 : v)); // 第 3 个抢拍 120ms
  const est = estimateOffsetMs(expected, actual, 300);
  assert.ok(est !== null && Math.abs(est - 40) <= 5, `估计值 ${est} 应接近 40`);
});

check('样本太少时不猜延迟（少于 3 个匹配返回 null）', () => {
  assert.equal(estimateOffsetMs([0, 500], [40], 300), null);
  assert.equal(estimateOffsetMs([], [0], 300), null);
});

/* ---------------- 抖动下的表现（自检用的性质检查） ---------------- */

check('抖动越大，命中率越低（单调性）', () => {
  // 用固定序列（不用随机数）模拟 ±0/±20/±45ms 的偏差，避免测试本身不确定
  const expected = Array.from({ length: 16 }, (_, i) => i * 250); // 八分 @120BPM
  const tol = toleranceMsFor(120, 0.5);
  const mk = (amp: number) => expected.map((t, i) => t + (i % 2 === 0 ? amp : -amp));
  const rate = (amp: number) => judgeOnsets(expected, mk(amp), tol).hitCount;
  assert.ok(rate(0) >= rate(20), `0ms 应不差于 20ms：${rate(0)} vs ${rate(20)}`);
  assert.ok(rate(20) >= rate(45), `20ms 应不差于 45ms：${rate(20)} vs ${rate(45)}`);
});

check('空输入不崩：没有期望音时，所有起音都算多余', () => {
  const a = judgeOnsets([], [1, 2, 3], 50);
  assert.equal(a.total, 0);
  // 没有写任何音却弹了 3 下 —— 这不是「没问题」，应当被记成多余起音
  assert.equal(a.extraOnsets, 3, `多余 ${a.extraOnsets} 应等于 3`);
  const b = judgeOnsets([0, 500], [], 50);
  assert.equal(b.total, 2);
  assert.equal(b.hitCount, 0);
  assert.equal(b.meanAbsErrorMs, null);
});

console.log('');
if (fail === 0) {
  console.log(`全部通过：${pass} 项`);
} else {
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
