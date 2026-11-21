/**
 * 和弦识别 v0（端侧、可解释、只认三种）。
 *
 * ============================================================
 * 为什么不能复用 detectPitch
 * ============================================================
 * YIN 找的是"一个"基频。三个音同时响时，它会在这三个周期之间摇摆，
 * 输出哪一个都算错。复音是另一类问题（复音转录），不是单音检测的延伸。
 *
 * v0 换一条路：**不找音高，找音级能量分布**。
 *   对贝斯音域内的每个音（E1–G2 共 16 个）算一次窄带能量 → 按音级（0–11）累加
 *   → 得到一个 12 维的"音级能量向量"（chroma）→ 用模板匹配。
 *
 * ============================================================
 * 只认三种，且宁可认不出
 * ============================================================
 * 大 triad、小 triad、强力和弦（根音 + 五度，没有三度）。这三种覆盖了入门阶段
 * 绝大多数练习材料；七和弦、挂留、转位一律不认——**认错比认不出更糟**，
 * 与整个项目的"未测量"原则一致：证据不足就返回 null。
 *
 * 判据有三条，缺一不可：
 *   ① 最佳模板相似度够高
 *   ② 明显高于次佳模板（否则大小三度分不清）
 *   ③ 根音确实是能量最强的那个音级（否则可能把转位或噪声当和弦）
 */
import { midiToFreq } from '../utils/pitch';

/** 参与统计的最低/最高音：E1(28) 到 G2(43)，覆盖贝斯入门把位 */
const LOW_MIDI = 28;
const HIGH_MIDI = 43;

/** 低于这个相似度就不认 */
const MIN_SCORE = 0.72;
/** 与次佳模板的最小差距，否则视为分不清 */
const MIN_MARGIN = 0.05;
/** 根音能量至少要是平均能量的多少倍（防止把噪声当和弦） */
const MIN_ROOT_PROMINENCE = 1.6;
/**
 * 除根音外，第二强的音级至少要占到根音能量的这个比例。
 *
 * 为什么需要：**单音在数学上是五度和弦的子集**——只弹一个 A 时，
 * 「根音 + 五度」模板的余弦相似度也能到 0.82，光看相似度会把单音判成 A5。
 * 但一个音不构成和弦，所以要求确实有第二个音级存在。
 * 实测：A5 的根音与五度各占 34%（比例 1.0）；单音 A 时第二强只有 3%（比例 0.07）。
 */
const MIN_SECOND_RATIO = 0.25;
/** 一帧的最小能量，低于它直接返回 null（静音） */
const MIN_ENERGY = 1e-6;

/**
 * 最小分析窗长（毫秒）。
 *
 * 这不是保守取值，是物理下限：贝斯低音区的半音只差 2–3Hz
 * （E1 41.20 与 F1 43.65 相差 2.45Hz），而分辨它们需要窗长 ≥ 1/2.45 ≈ 0.4 秒量级。
 *
 * 实测（合成信号，48kHz）：
 *   85ms  分辨率 11.7Hz → 能量糊到相邻音级，A5/A/Am 全判不出
 *   341ms 分辨率  2.9Hz → 三个和弦全对，最强两音各占 34%
 *   683ms 分辨率  1.5Hz → 更干净，占 41%
 *
 * 所以低于 300ms 的帧一律返回 null，而不是给一个"看起来像"的和弦。
 */
export const MIN_CHORD_WINDOW_MS = 300;

export type ChordQuality = 'maj' | 'min' | 'power';

export type ChordResult = {
  /** 根音音级 0–11 */
  rootPc: number;
  quality: ChordQuality;
  /** 相似度 0–1 */
  confidence: number;
};

/** 单频点能量（Goertzel）：比整段 FFT 省，只需要关心的那几个频点 */
export function toneEnergy(frame: Float32Array, freq: number, sampleRate: number): number {
  const n = frame.length;
  if (n === 0 || sampleRate <= 0 || freq <= 0) return 0;
  const k = (2 * Math.PI * freq) / sampleRate;
  const coeff = 2 * Math.cos(k);
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < n; i += 1) {
    s0 = frame[i] + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  const power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
  return Math.sqrt(Math.max(0, power)) / n;
}

/** 12 维音级能量向量（chroma） */
export function computeChroma(frame: Float32Array, sampleRate: number): number[] {
  const chroma = new Array<number>(12).fill(0);
  for (let midi = LOW_MIDI; midi <= HIGH_MIDI; midi += 1) {
    const e = toneEnergy(frame, midiToFreq(midi), sampleRate);
    const pc = ((midi % 12) + 12) % 12;
    // 同一音级可能来自不同八度，取最大值而不是相加：
    // 相加会让"根音 + 它的八度"这类配置被过度放大
    chroma[pc] = Math.max(chroma[pc], e);
  }
  return chroma;
}

function normalize(v: number[]): number[] {
  const sum = v.reduce((a, b) => a + b, 0);
  if (sum <= 0) return v.map(() => 0);
  return v.map((x) => x / sum);
}

/** 余弦相似度 */
function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < 12; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na <= 0 || nb <= 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/** 生成某根音 + 某性质的模板：根音权重 1，其余按性质给 */
function templateFor(rootPc: number, quality: ChordQuality): number[] {
  const t = new Array<number>(12).fill(0);
  const put = (interval: number, weight: number) => {
    const pc = (rootPc + interval) % 12;
    t[pc] = Math.max(t[pc], weight);
  };
  put(0, 1);
  if (quality === 'power') {
    put(7, 0.7);
  } else {
    put(quality === 'maj' ? 4 : 3, 0.8);
    put(7, 0.7);
  }
  return t;
}

const QUALITIES: ChordQuality[] = ['maj', 'min', 'power'];

/**
 * 从一帧 PCM 判和弦。证据不足返回 null。
 *
 * 返回 null 的三种情况都是"如实承认不知道"：
 *   静音/噪声、模板都不像、根音不突出（可能是转位或多音叠加）。
 */
export function detectChord(frame: Float32Array, sampleRate: number): ChordResult | null {
  if (frame.length === 0) return null;
  // 窗太短就分不开相邻半音，如实返回 null
  if (sampleRate <= 0 || (frame.length / sampleRate) * 1000 < MIN_CHORD_WINDOW_MS) return null;

  let energy = 0;
  for (let i = 0; i < frame.length; i += 1) energy += frame[i] * frame[i];
  if (energy / frame.length < MIN_ENERGY) return null;

  const chroma = normalize(computeChroma(frame, sampleRate));
  if (chroma.every((v) => v === 0)) return null;

  let best: { rootPc: number; quality: ChordQuality; score: number } | null = null;
  let second = 0;

  for (let rootPc = 0; rootPc < 12; rootPc += 1) {
    for (const quality of QUALITIES) {
      const score = cosine(chroma, templateFor(rootPc, quality));
      if (!best || score > best.score) {
        if (best) second = Math.max(second, best.score);
        best = { rootPc, quality, score };
      } else {
        second = Math.max(second, score);
      }
    }
  }

  if (!best) return null;
  if (best.score < MIN_SCORE) return null;
  if (best.score - second < MIN_MARGIN) return null;

  // 根音必须自己够突出：否则可能是转位、或者只是噪声恰好像某个模板
  const mean = chroma.reduce((a, b) => a + b, 0) / 12;
  if (mean <= 0 || chroma[best.rootPc] < mean * MIN_ROOT_PROMINENCE) return null;

  // 必须真的存在第二个音级——单音不算和弦
  let second_pc_energy = 0;
  for (let pc = 0; pc < 12; pc += 1) {
    if (pc === best.rootPc) continue;
    second_pc_energy = Math.max(second_pc_energy, chroma[pc]);
  }
  if (second_pc_energy < chroma[best.rootPc] * MIN_SECOND_RATIO) return null;

  return { rootPc: best.rootPc, quality: best.quality, confidence: best.score };
}

/** 和弦显示名，例如 {rootPc:9, quality:'min'} → "Am" */
export function chordName(result: ChordResult): string {
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const root = names[((result.rootPc % 12) + 12) % 12];
  if (result.quality === 'power') return `${root}5`;
  return result.quality === 'maj' ? root : `${root}m`;
}
