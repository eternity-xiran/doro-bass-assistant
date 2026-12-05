/**
 * 数值金标准（golden snapshot）：把当前实现的输出钉住，防止"悄悄漂移"。
 *
 * ============================================================
 * 为什么需要它（借自文献二的概念）
 * ============================================================
 * 持续学习文献里的核心风险是**灾难性遗忘**：学新任务时把旧能力弄坏。
 * 我们没有训练，但有同一个风险——**改判定口径时把别的用例悄悄弄坏**。
 *
 * 现有 26 组断言锁的是"行为对不对"（命中/漏检/是否抛异常），
 * 锁不住"数值漂不漂"：改一个阈值，断言全绿，但音分误差可能从 0.0 变成 2.8。
 * 实测里就发生过——八度折叠那轮，期望值解码的中位误差是 0.6 音分，
 * 断言看不出来，只有并排测才看见。
 *
 * 这个文件就是论文里"经验回放缓冲区"在我们项目里的等价物：
 * 固定一批确定性输入 → 记录当前输出 → 每次改动后比对，
 * 超过容差就报警。**它不是断言，是体检。**
 *
 * ============================================================
 * 用法
 * ============================================================
 *   node tools/build-golden/tools/golden.js            比对（CI / 手动）
 *   node tools/build-golden/tools/golden.js --update   重写基准（确认是有意改动后）
 *
 * 重写基准必须是有意识的动作：先看 diff，确认每个变化都能解释，再 --update。
 */
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { detectPitch } from '../src/utils/pitch';

const RATE = 48_000;
const SNAPSHOT = 'tests/golden-snapshot.json';

/** 频率容差（相对）：0.2% ≈ 3.5 音分；清晰度容差 0.02 */
const FREQ_TOL = 0.002;
const CLARITY_TOL = 0.02;

type Case = { id: string; len: number; weights: number[]; freq: number; phase: number };

/** 固定相位，不随机——基准必须可复现 */
const CASES: Case[] = [];
for (const len of [2048, 4096]) {
  for (const [wi, weights] of [[1], [1, 0.35, 0.15], [0.55, 1, 0.25]].entries()) {
    for (const f of [41.2, 55.0, 73.42, 98.0, 146.83]) {
      CASES.push({ id: `${f.toFixed(2)}Hz-w${wi}-${len}`, len, weights, freq: f, phase: Math.PI });
    }
  }
}

function synth(c: Case): Float32Array {
  const buf = new Float32Array(c.len);
  for (let i = 0; i < c.len; i += 1) {
    const t = i / RATE;
    let v = 0;
    for (let h = 0; h < c.weights.length; h += 1) {
      v += Math.sin(2 * Math.PI * c.freq * (h + 1) * t + c.phase * (h + 1)) * c.weights[h];
    }
    buf[i] = v * 0.25;
  }
  return buf;
}

type Entry = { freq: number | null; clarity: number };

function measure(): Record<string, Entry> {
  const out: Record<string, Entry> = {};
  for (const c of CASES) {
    const r = detectPitch(synth(c), RATE, 30, 800);
    out[c.id] = {
      freq: r.freq == null ? null : Number(r.freq.toFixed(4)),
      clarity: Number(r.clarity.toFixed(3)),
    };
  }
  return out;
}

function compare(prev: Record<string, Entry>, next: Record<string, Entry>): number {
  let bad = 0;
  for (const id of Object.keys(next)) {
    const a = prev[id];
    const b = next[id];
    if (!a) {
      console.log(`  [新增] ${id}`);
      bad += 1;
      continue;
    }
    if (a.freq == null || b.freq == null) {
      if (a.freq !== b.freq) {
        console.log(`  [变化] ${id}  ${a.freq} → ${b.freq}`);
        bad += 1;
      }
      continue;
    }
    const rel = Math.abs(b.freq - a.freq) / a.freq;
    if (rel > FREQ_TOL) {
      const cents = 1200 * Math.log2(b.freq / a.freq);
      console.log(`  [频率漂移] ${id}  ${a.freq} → ${b.freq}  (${cents.toFixed(1)} 音分)`);
      bad += 1;
    }
    if (Math.abs(b.clarity - a.clarity) > CLARITY_TOL) {
      console.log(`  [清晰度漂移] ${id}  ${a.clarity} → ${b.clarity}`);
      bad += 1;
    }
  }
  return bad;
}

function main(): void {
  const update = process.argv.includes('--update');
  const now = measure();

  if (update) {
    writeFileSync(SNAPSHOT, JSON.stringify(now, null, 2) + '\n', 'utf8');
    console.log(`已写入基准：${SNAPSHOT}（${CASES.length} 个用例）`);
    return;
  }

  if (!existsSync(SNAPSHOT)) {
    console.log(`没有基准文件，先跑一次 --update 生成：${SNAPSHOT}`);
    process.exit(2);
  }
  const prev = JSON.parse(readFileSync(SNAPSHOT, 'utf8')) as Record<string, Entry>;
  const bad = compare(prev, now);
  if (bad === 0) {
    console.log(`金标准一致：${CASES.length} 个用例全部在容差内（频率 ${FREQ_TOL * 100}% / 清晰度 ${CLARITY_TOL}）`);
    return;
  }
  console.log(`\n有 ${bad} 处超出容差。如果这些变化是有意的，跑 --update 重写基准并提交。`);
  process.exit(1);
}

main();
