/**
 * YIN 音高检测 —— 动手实验
 *
 * 用法（在项目根目录）：
 *   node learn/yin-lab.mjs
 *
 * 这个文件不依赖项目代码，是一份"教学用迷你版"。
 * 它和 src/utils/pitch.ts 的算法结构一致（降采样 → 去直流 → 差分 → CMND → 谷检测 → 插值），
 * 只是去掉了工程细节（提示频率、异常处理），方便你一行一行看。
 *
 * 建议：先跑一遍看输出，再对照输出读文档。改一个数字再跑一次，观察哪里变了。
 */

const SR = 44100; // 采样率：每秒取 44100 个点

/* ============================================================
 * 实验 0：什么叫"波形是一串数字"
 * ============================================================ */
function sine(freq, samples, sr = SR, amp = 0.5) {
  const out = new Float32Array(samples);
  for (let i = 0; i < samples; i += 1) {
    out[i] = amp * Math.sin((2 * Math.PI * freq * i) / sr);
  }
  return out;
}

console.log('=== 实验 0：波形就是一串数字 ===');
{
  const f = sine(41.2, 4410); // 41.2Hz，取 4410 个点（0.1 秒）
  console.log('  41.2Hz 正弦的前 8 个采样值：');
  console.log('   ', Array.from(f.slice(0, 8)).map((v) => v.toFixed(4)).join(', '));
  console.log('    → 每个数字是"这一刻空气压强偏离平均值多少"，范围约 -1..1');
  console.log('    → 44100 个点 = 1 秒；4410 个点 = 0.1 秒');
}

/* ============================================================
 * 实验 1：周期有多长？—— 用"挪动对齐"自己找出来
 * ============================================================ */
console.log('\n=== 实验 1：把波形往右挪，看哪里重合得最好 ===');
{
  const f = sine(41.2, 4410);
  const expectLag = Math.round(SR / 41.2);
  console.log(`  理论周期 = 采样率 / 频率 = 44100 / 41.2 ≈ ${expectLag} 个点`);

  // 简单相关度：挪 lag 个点后，两段有多像（1 = 完全一样）
  function similarity(lag) {
    let sum = 0;
    let n = 0;
    for (let i = 0; i + lag < f.length; i += 1) {
      sum += f[i] * f[i + lag];
      n += 1;
    }
    return n > 0 ? sum / n : 0;
  }

  const probe = [1000, 1080, 1100, expectLag];
  for (const lag of probe) {
    console.log(`    挪 ${String(lag).padStart(4)} 个点 → 相似度 ${similarity(lag).toFixed(4)}`);
  }
  console.log('    → 在真正的周期处相似度最高；这就是"找周期"的原始思路');
  console.log('    → 但注意：挪 0、挪半个周期也可能"看起来相似"，于是有了 YIN 的改进');
}

/* ============================================================
 * 实验 2：YIN 的差分函数 d(τ) —— 为什么比"相似度"好用
 * ============================================================ */
function difference(buf, maxLag) {
  const d = new Float32Array(maxLag + 1);
  for (let tau = 1; tau <= maxLag; tau += 1) {
    let sum = 0;
    for (let i = 0; i + tau < buf.length; i += 1) {
      const v = buf[i] - buf[i + tau];
      sum += v * v;
    }
    d[tau] = sum;
  }
  return d;
}

function cmnd(d, maxLag) {
  const out = new Float32Array(maxLag + 1);
  out[0] = 1;
  let running = 0;
  for (let tau = 1; tau <= maxLag; tau += 1) {
    running += d[tau];
    out[tau] = running > 1e-12 ? (d[tau] * tau) / running : 1;
  }
  return out;
}

function findFirstDip(cmndArr, minLag, maxLag, threshold) {
  for (let tau = Math.max(1, minLag); tau <= maxLag; tau += 1) {
    if (cmndArr[tau] < threshold) {
      while (tau + 1 <= maxLag && cmndArr[tau + 1] < cmndArr[tau]) tau += 1;
      return { lag: tau, value: cmndArr[tau] };
    }
  }
  // 没有明显谷 → 取最小值
  let best = -1;
  let bestVal = 1;
  for (let tau = Math.max(1, minLag); tau <= maxLag; tau += 1) {
    if (cmndArr[tau] < bestVal) {
      bestVal = cmndArr[tau];
      best = tau;
    }
  }
  return { lag: best, value: bestVal };
}

function detect(frame, sr, { minFreq = 30, maxFreq = 800, threshold = 0.15 } = {}) {
  // ① 去直流：减掉平均值（麦克风可能整体偏移）
  let mean = 0;
  for (let i = 0; i < frame.length; i += 1) mean += frame[i];
  mean /= frame.length;

  const buf = new Float32Array(frame.length);
  let energy = 0;
  for (let i = 0; i < frame.length; i += 1) {
    const v = frame[i] - mean;
    buf[i] = v;
    energy += v * v;
  }
  if (energy < 1e-7) return { freq: null, clarity: 0, lag: -1, cmnd: null };

  // ② 要扫的 lag 范围
  const minLag = Math.max(2, Math.floor(sr / maxFreq));
  const maxLag = Math.min(Math.floor(buf.length / 2), Math.floor(sr / minFreq));
  if (maxLag <= minLag) return { freq: null, clarity: 0, lag: -1, cmnd: null };

  // ③ 差分 + CMND
  const d = difference(buf, maxLag);
  const c = cmnd(d, maxLag);

  // ④ 找第一个足够深的谷
  const { lag, value } = findFirstDip(c, minLag, maxLag, threshold);
  if (lag < 0 || value > 0.4) return { freq: null, clarity: Math.max(0, 1 - value), lag, cmnd: c };

  // ⑤ 抛物线插值：把"整数 lag"变成"小数 lag"
  let refined = lag;
  if (lag > minLag && lag < maxLag) {
    const a = c[lag - 1];
    const b = c[lag];
    const cc = c[lag + 1];
    const denom = a - 2 * b + cc;
    if (Math.abs(denom) > 1e-9) {
      const shift = (0.5 * (a - cc)) / denom;
      refined = lag + Math.max(-0.5, Math.min(0.5, shift));
    }
  }
  return { freq: sr / refined, clarity: 1 - value, lag, refined, cmnd: c };
}

console.log('\n=== 实验 2：差分函数 + CMND 之后的谷 ===');
{
  const f = sine(41.2, 4410);
  const r = detect(f, SR);
  console.log(`  检测结果：频率 ${r.freq?.toFixed(2)} Hz，清晰度 ${r.clarity.toFixed(3)}，谷在 lag=${r.lag}`);
  console.log(`  理论应为 41.20 Hz（E1 空弦）`);
  if (r.cmnd) {
    const at = [400, 900, 1070, 1300, 1460];
    console.log('    CMND 值（越小越像周期）：');
    for (const t of at) {
      if (t < r.cmnd.length) console.log(`      lag=${String(t).padStart(4)} → ${r.cmnd[t].toFixed(4)}`);
    }
    console.log(`    本次扫描范围：lag 2..${r.cmnd.length - 1}（由 minFreq=30Hz 决定）`);
    console.log('    → lag≈1070 处是一个深谷（接近 0），别处都在 0.3 以上');
    console.log('    → 两倍周期 2T≈2140 已经超出这次扫描范围，所以看不到它');
    console.log('    → 如果扫得更远（minFreq 调低），2T、3T 处也会有谷但更浅；');
    console.log('      YIN 取"第一个足够深的谷"，所以不会被成倍周期骗走 —— 这就是抗八度的原理');
  }
}

/* ============================================================
 * 实验 3：为什么自相关会错成高八度，而 YIN 不会
 * ============================================================ */
console.log('\n=== 实验 3：强二次谐波（最容易骗过旧算法的信号）===');
{
  const samples = 4410;
  const f = new Float32Array(samples);
  for (let i = 0; i < samples; i += 1) {
    // 基频 41.2 + 音量更大的二次谐波 82.4
    f[i] =
      0.4 * Math.sin((2 * Math.PI * 41.2 * i) / SR) +
      0.36 * Math.sin((2 * Math.PI * 82.4 * i) / SR);
  }
  const r = detect(f, SR);
  console.log(`  YIN 结果：${r.freq?.toFixed(2)} Hz（期待 ≈41.20，若变成 82.4 就是跳八度了）`);
  console.log(`  清晰度：${r.clarity.toFixed(3)}`);
  console.log('    → 这就是项目里那条断言要守住的事：强二次谐波不许跳八度');
}

/* ============================================================
 * 实验 3b：二次谐波比基频还响（手机录贝斯的真实情况）
 * ============================================================ */
console.log('\n=== 实验 3b：谐波比基频强 3 倍 ===');
{
  const samples = 4410;
  const f = new Float32Array(samples);
  for (let i = 0; i < samples; i += 1) {
    // 基频很弱（0.2），二次谐波很强（0.6）
    f[i] =
      0.2 * Math.sin((2 * Math.PI * 41.2 * i) / SR) +
      0.6 * Math.sin((2 * Math.PI * 82.4 * i) / SR);
  }
  const r = detect(f, SR);
  console.log(`  YIN 结果：${r.freq?.toFixed(2)} Hz`);
  if (r.cmnd) {
    console.log('  两处候选谷的深度：');
    console.log(`    lag= 535（半周期，会被误当成 82.4Hz）→ ${r.cmnd[535].toFixed(4)}`);
    console.log(`    lag=1070（整周期，真正的 41.2Hz）  → ${r.cmnd[1070] ? r.cmnd[1070].toFixed(4) : '超出范围'}`);
    console.log('    535 处的谷**更浅**（因为谐波占主导，半周期就已经很像了）');
    console.log('    1070 处的谷**更深**，但它在右边 —— 所以"取第一个够深的谷"这一步要小心：');
    console.log('    阈值 0.15 的作用就是不让 535 那种"半像"的浅谷骗过去');
  }
}

/* ============================================================
 * 实验 4：静音与噪声 —— 什么时候必须返回 null
 * ============================================================ */
console.log('\n=== 实验 4：静音 / 噪声 ===');
{
  const silence = new Float32Array(4410); // 全是 0
  const rs = detect(silence, SR);
  console.log(`  全 0（静音）→ freq=${rs.freq}（必须是 null，不能瞎猜）`);

  const noise = new Float32Array(4410);
  for (let i = 0; i < noise.length; i += 1) noise[i] = Math.random() * 2 - 1;
  const rn = detect(noise, SR);
  console.log(`  随机噪声 → freq=${rn.freq?.toFixed(2) ?? rn.freq}，清晰度=${rn.clarity.toFixed(3)}`);
  console.log('    → 噪声没有周期，YIN 找不到深谷，清晰度很低 → 返回 null 是正确的');
}

/* ============================================================
 * 实验 5：窗口太短会发生什么（解释"为什么贝斯难"）
 * ============================================================ */
console.log('\n=== 实验 5：窗口长度的影响 ===');
{
  for (const n of [512, 1024, 2205, 4410]) {
    const f = sine(41.2, n);
    const r = detect(f, SR);
    const periods = (n / SR) * 41.2;
    console.log(
      `  窗口 ${String(n).padStart(4)} 点（约 ${periods.toFixed(2)} 个周期）→ ` +
        `freq=${r.freq ? r.freq.toFixed(2) : 'null'}，clarity=${r.clarity.toFixed(3)}`,
    );
  }
  console.log('    → 窗口不足约 2 个周期时，任何算法都没有足够信息，结果不可信');
  console.log('    → 这就是为什么采集窗口要足够长：41.2Hz 一个周期就有 1070 个点');
}

/* ============================================================
 * 实验 6：采样率怎么影响结果（为什么代码里要降到 16000）
 * ============================================================ */
console.log('\n=== 实验 6：同一首 41.2Hz，用不同采样率去测 ===');
{
  console.log('  采样率   lag    测得频率    1 个 lag 差 = 多少音分');
  for (const sr of [8000, 16000, 22050, 44100, 48000]) {
    const n = Math.round(sr * 0.2); // 0.2 秒
    const f = sine(41.2, n, sr);
    const r = detect(f, sr, { minFreq: 30, maxFreq: 800 });
    if (!r.freq || r.lag < 0) {
      console.log(`  ${String(sr).padStart(6)}   —       测不出`);
      continue;
    }
    // 相邻 lag 之间对应多少音分：1200*log2((lag+0.5)/(lag-0.5))
    const cents = 1200 * Math.log2((r.lag + 0.5) / (r.lag - 0.5));
    console.log(
      `  ${String(sr).padStart(6)}   ${String(r.lag).padStart(5)}   ${r.freq.toFixed(2)} Hz   ±${cents.toFixed(1)} 音分`,
    );
  }
  console.log('    → 采样率越低，lag 越小，"1 个 lag 的误差"折算成音分就越大');
  console.log('    → 44.1k 时 1 个 lag ≈ 1.6 音分，8k 时 ≈ 8.9 音分（以上表实测为准）');
  console.log('    → 但插值能把误差压到 0.1 lag 以内，所以低采样率仍然够用');
}

/* ============================================================
 * 实验 7：插值到底把误差压到多少？（实测，不靠拍脑袋）
 * ============================================================ */
console.log('\n=== 实验 7：误差实测（每个条件 60 次）===');
{
  // 固定随机种子，保证每次跑出来一样，方便对照
  let seed = 20261203;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };

  function centsErr(trueHz, gotHz) {
    return Math.abs(1200 * Math.log2(gotHz / trueHz));
  }

  function measure(sr, noise, trials = 60) {
    const errs = [];
    for (let t = 0; t < trials; t += 1) {
      const n = Math.round(sr * 0.2);
      const f = sine(41.2, n, sr);
      for (let i = 0; i < n; i += 1) f[i] += (rnd() * 2 - 1) * noise;
      const r = detect(f, sr, { minFreq: 30, maxFreq: 800 });
      if (r.freq) errs.push(centsErr(41.2, r.freq));
    }
    errs.sort((a, b) => a - b);
    const q = (p) => (errs.length ? errs[Math.min(errs.length - 1, Math.floor(p * errs.length))] : NaN);
    return { ok: errs.length, p50: q(0.5), p95: q(0.95) };
  }

  console.log('  采样率   噪声     成功   中位误差   95% 误差');
  for (const sr of [8000, 22050, 44100]) {
    for (const noise of [0, 0.02, 0.1]) {
      const m = measure(sr, noise);
      const tag = noise === 0 ? '无' : noise.toFixed(2);
      console.log(
        `  ${String(sr).padStart(6)}   ${tag.padStart(4)}   ${String(m.ok).padStart(3)}/60   ` +
          `${m.p50.toFixed(3).padStart(8)} 音分   ${m.p95.toFixed(3).padStart(8)} 音分`,
      );
    }
  }
  console.log('    → 干净信号：误差远小于 1 音分，采样率差别几乎看不出来');
  console.log('    → 加了噪声：误差明显变大，而且这时"采样率"已经不是主要误差来源');
  console.log('    → 结论：决定精度的是"信噪比 + 插值"，不是采样率本身');
}

/* ============================================================
 * 实验 8：插值到底在算什么（可以手算验证）
 * ============================================================ */
console.log('\n=== 实验 8：整数 lag 的误差 vs 插值后的误差 ===');
{
  for (const sr of [8000, 22050]) {
    const trueLag = sr / 41.2; // 真实周期，带小数
    const n = Math.round(sr * 0.2);
    const f = sine(41.2, n, sr);
    const r = detect(f, sr, { minFreq: 30, maxFreq: 800 });

    // 重新算一遍 cmnd，好把三个相邻点打出来
    let mean = 0;
    for (let i = 0; i < f.length; i += 1) mean += f[i];
    mean /= f.length;
    const buf = new Float32Array(f.length);
    for (let i = 0; i < f.length; i += 1) buf[i] = f[i] - mean;
    const minLag = Math.max(2, Math.floor(sr / 800));
    const maxLag = Math.min(Math.floor(buf.length / 2), Math.floor(sr / 30));
    const d = difference(buf, maxLag);
    const c = cmnd(d, maxLag);

    const lagInt = Math.floor(trueLag);
    const a = c[lagInt - 1];
    const b = c[lagInt];
    const cc = c[lagInt + 1];
    const shift = b === a || b === cc ? 0 : (0.5 * (a - cc)) / (a - 2 * b + cc);

    console.log(`\n  采样率 ${sr}Hz，真实周期 = ${sr} / 41.2 = ${trueLag.toFixed(3)} 个点`);
    console.log(`    三个相邻整数点（cmnd 越小越像周期）：`);
    console.log(`      lag=${lagInt - 1} → ${a.toFixed(4)}`);
    console.log(`      lag=${lagInt} → ${b.toFixed(4)}   ← 最小值在这里`);
    console.log(`      lag=${lagInt + 1} → ${cc.toFixed(4)}`);
    console.log(`    手算偏移：0.5 x (a - c) / (a - 2b + c) = ${shift.toFixed(3)}`);
    console.log(`    → 插值后的周期 = ${lagInt} + ${shift.toFixed(3)} = ${(lagInt + shift).toFixed(3)}（真实 ${trueLag.toFixed(3)}）`);
    console.log(`    不插值：用 ${lagInt} 算 → ${(sr / lagInt).toFixed(2)} Hz，误差 ${Math.abs(1200 * Math.log2((sr / lagInt) / 41.2)).toFixed(2)} 音分`);
    console.log(`    插值后：用 ${(lagInt + shift).toFixed(3)} 算 → ${(sr / (lagInt + shift)).toFixed(2)} Hz，误差 ${Math.abs(1200 * Math.log2((sr / (lagInt + shift)) / 41.2)).toFixed(3)} 音分`);
    console.log(`    （程序实际输出：${r.freq ? r.freq.toFixed(2) : 'null'} Hz）`);
  }
}

/* ============================================================
 * 实验 9：贝斯常用音对照表（频率 ↔ 周期点数的反比关系）
 * ============================================================ */
console.log('\n=== 实验 9：贝斯各音与周期点数 ===');
{
  const SR9 = 22050; // 模拟降采样后的实际采样率（44100 降到 22050）
  const notes = [
    ['B0', 30.87, '5 弦空弦'],
    ['E1', 41.20, '4 弦空弦'],
    ['A1', 55.00, '3 弦空弦'],
    ['D2', 73.42, '2 弦空弦'],
    ['G2', 98.00, '1 弦空弦'],
    ['E2', 82.41, '4 弦 12 品'],
    ['A2', 110.0, '3 弦 12 品'],
    ['D3', 146.83, '2 弦 12 品'],
    ['G3', 196.0, '1 弦 12 品'],
  ];

  console.log('  音名    频率      理论 lag    实测频率     误差');
  for (const [name, hz, where] of notes) {
    const n = Math.round(SR9 * 0.3);
    const f = sine(hz, n, SR9);
    const r = detect(f, SR9, { minFreq: 30, maxFreq: 800 });
    const theory = SR9 / hz;
    const err = r.freq ? Math.abs(1200 * Math.log2(r.freq / hz)) : NaN;
    console.log(
      `  ${name.padEnd(4)}  ${hz.toFixed(2).padStart(7)}   ${theory.toFixed(1).padStart(7)}   ` +
        `${(r.freq ? r.freq.toFixed(2) : 'null').padStart(8)} Hz   ${err.toFixed(3).padStart(7)} 音分   ${where}`,
    );
  }
  console.log('    → 看"理论 lag"那一列：频率越高，lag 越小（反比关系）');
  console.log('    → 看"误差"那一列：每个音都在 0.05 音分以内');
}

console.log('\n=== 全部实验结束 ===');
console.log('下一步：改文件里的数字再跑一次。例如把 41.2 改成 55（A1）或 98（G2），看 lag 怎么变。');
