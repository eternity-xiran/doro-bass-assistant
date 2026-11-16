/**
 * 复盘用：把逐音符判定结果压成「每一拍弹得怎么样」，供 TAB 着色。
 *
 * 为什么要压：`noteResults` 是**按循环展开**的（练 2 遍就有 2 组同名拍），
 * 而 TAB 只画一份音型。直接按数组下标着色会错位——第 2 遍的第 1 个音
 * 会被画到第 1 遍的第 2 个位置上。
 */

export type BeatMark = 'ok' | 'bad';

type ResultLike = { step: number; verdict: string };

/**
 * @param results  本次的逐音符结果（可能为空）
 * @param patternLength 音型长度（每遍几拍）
 * @returns 长度恒为 patternLength 的数组（未判定处为 undefined）；没有可用结果时返回 null
 *
 * 规则（宁可少标，不可标错）：
 *   - 只要某一遍在这一拍上「弹错音」或「没弹」，就标 bad
 *   - 全部命中才标 ok
 *   - `off_pitch`（音名对但音分偏）**不算 bad**：它不是弹错，是音准细节，
 *     在报告里另有「平均音高偏差」专门说明
 *   - 没有 offsetMs 之类缺失数据不影响这里
 */
export function marksFromNoteResults(
  results: ResultLike[] | undefined,
  patternLength: number,
): Array<BeatMark | undefined> | null {
  if (!results || results.length === 0 || patternLength <= 0) return null;

  const bad = new Set<number>();
  const seen = new Set<number>();

  for (const r of results) {
    // step 是音型内下标；取模兜住越界（历史数据可能带 offsets）
    const idx = ((r.step ?? 0) % patternLength + patternLength) % patternLength;
    seen.add(idx);
    if (r.verdict === 'wrong_note' || r.verdict === 'missed') bad.add(idx);
  }

  if (seen.size === 0) return null;

  // 长度固定为 patternLength：调用方可以安全地按下标取。
  // 没被判定到的位置是 undefined（不是 'ok'），避免把「没测到」画成「弹得好」。
  const marks: Array<BeatMark | undefined> = [];
  for (let i = 0; i < patternLength; i += 1) {
    marks.push(seen.has(i) ? (bad.has(i) ? 'bad' : 'ok') : undefined);
  }
  return marks;
}

/** 统计有多少拍出过问题，用于文案 */
export function countBad(marks: Array<BeatMark | undefined> | null): number {
  if (!marks) return 0;
  return marks.filter((m) => m === 'bad').length;
}
