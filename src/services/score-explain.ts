/**
 * 把「综合得分」拆开讲清楚（纯逻辑，可断言）。
 *
 * ============================================================
 * 为什么需要它
 * ============================================================
 * 用户看到一个大数字，最常见的疑问是「这分怎么来的」。不解释的话，
 * 三种误解都会出现：以为是错的、以为不准、以为分数越高越好玩。
 *
 * 更糟的是"沉默的缺失"：节奏没测到时会只用音准算总分，
 * 如果不说明，用户会以为节奏也满分/也零分。
 *
 * 所以这里做两件事：
 *   ① 把公式按实际算法复述一遍（**直接调用 computeOverall**，不另写一份，
 *      否则文案与算法迟早会对不上）；
 *   ② 把"没有测量的维度"单独列出来，而不是让它悄悄消失。
 */
import { computeOverall } from './rhythm-score';

export type ScorePart = {
  key: 'pitch' | 'rhythm';
  label: string;
  /** 该维度得分，null 表示这次没测到 */
  score: number | null;
  /** 在总分里的权重，缺测时为 0 */
  weight: number;
  /** 这一维度的来源说明，例如「18/20 个音命中」 */
  note: string;
};

export type ScoreExplain = {
  overall: number | null;
  parts: ScorePart[];
  /** 一句话公式，例如「82 × 0.6 + 74 × 0.4 = 79」 */
  formula: string;
  /** 这次没有测量的维度（人话） */
  skipped: string[];
  /** 直接可以显示的多行说明 */
  lines: string[];
};

export type ScoreInput = {
  accuracy: number | null;
  rhythm: number | null;
  noteHits: number;
  noteTotal: number;
};

const r0 = (v: number): number => Math.round(v);

/**
 * 生成分数解释。
 *
 * 注意 `overall` 用 computeOverall 现算，而不是信任调用方传进来的值——
 * 这样"解释"和"分数"永远同源，不会出现页面显示 79、说明写着 80 的情况。
 */
export function explainScore(input: ScoreInput): ScoreExplain {
  const { accuracy, rhythm, noteHits, noteTotal } = input;
  const overall = computeOverall(accuracy, rhythm);

  const pitch: ScorePart = {
    key: 'pitch',
    label: '音准',
    score: accuracy,
    weight: accuracy == null ? 0 : rhythm == null ? 1 : 0.6,
    note:
      noteTotal > 0
        ? `${noteHits}/${noteTotal} 个音命中`
        : '这次没有可判定的音符',
  };

  const rhythmPart: ScorePart = {
    key: 'rhythm',
    label: '节奏',
    score: rhythm,
    weight: rhythm == null ? 0 : 0.4,
    note: rhythm == null ? '这次样本不足，没有测量' : '按每个音的落点偏差计算',
  };

  const skipped: string[] = [];
  if (rhythm == null) skipped.push('节奏（样本不足）');
  if (accuracy == null) skipped.push('音准（没有可判定的音符）');

  const lines: string[] = [];
  if (accuracy == null) {
    lines.push('这次没有测到可判定的音符，所以不给综合分。');
  } else if (rhythm == null) {
    lines.push(`这次节奏没有测到足够样本，综合分只按音准算：${r0(accuracy)}。`);
  } else {
    lines.push(
      `综合 = 音准 ${r0(accuracy)} × 0.6 + 节奏 ${r0(rhythm)} × 0.4 = ${overall ?? '—'}。`,
    );
  }
  if (skipped.length > 0) {
    lines.push(`没有测量的项：${skipped.join('、')}。缺测的维度不按 0 分计，也不会拉低总分。`);
  }

  const formula =
    accuracy == null
      ? '未评分'
      : rhythm == null
        ? `${r0(accuracy)}（仅音准）`
        : `${r0(accuracy)} × 0.6 + ${r0(rhythm)} × 0.4 = ${overall ?? '—'}`;

  return { overall, parts: [pitch, rhythmPart], formula, skipped, lines };
}
