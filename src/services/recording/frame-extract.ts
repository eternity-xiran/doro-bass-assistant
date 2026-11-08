/**
 * 抽帧计划：一段录像里到底取哪几帧去做姿势判断。
 *
 * 抽样是有代价的——帧越密，云端调用越多、等得越久；帧太稀又看不出问题。
 *
 * 两条轨各有各的用途，预算也分开：
 *   - **事件帧**：音频发现问题的那几秒，±1 秒各取 5 帧 → 回答「这一次为什么没弹对」；
 *   - **铺底帧**：全程均匀铺 → 回答「整段的手型有没有一直错」。
 *
 * 只有事件帧时，弹得越准看得越少——弹得很好但一直塌手腕的情况完全不可见。
 * 所以铺底帧必须密到「全程没有长时间盲区」：3 分钟录像约每 8–10 秒一张，
 * 中途停下来 10 秒的手型问题就不会漏掉。
 *
 * 预算：总帧数上限 36 → 最多 6 次模型调用（原来 30 帧 / 5 次）。
 * 事件多时预算向事件倾斜（最多 3 个事件），事件少时剩下的全部给全程铺底。
 *
 * 这里只算「该取哪些时刻」，真正抓图与压缩在 analyze.ts 里做（需要原生能力）。
 */

/** 开头几秒通常是调音、找位置，跳过 */
export const SKIP_HEAD_MS = 2_000;
/** 抽样间隔：4 秒一帧（只用于已废弃的 planFrameTimes） */
export const FRAME_INTERVAL_MS = 4_000;
/** 单次录像最多抽这么多帧：36 帧 = 6 次模型调用 */
export const MAX_FRAMES = 36;
/** 一次请求送几帧给视觉模型：太多容易超时，太少请求次数多 */
export const FRAMES_PER_REQUEST = 6;
/** 送模型的缩略图宽度上限（像素），再大对判断没帮助，只增加上传时间 */
export const THUMBNAIL_MAX_WIDTH = 720;
/** 缩略图压缩质量 */
export const THUMBNAIL_QUALITY = 0.6;
/** 视频尾部留一点余量，避免抽到最后一帧黑屏 */
export const TAIL_MARGIN_MS = 500;

/**
 * 计划抽帧时刻（毫秒，相对视频开头，升序）。
 * durationMs 无效时返回空数组——宁可不抽帧，也不要瞎猜时间点。
 *
 * @deprecated 全片均匀抽帧已被 {@link planEventFrameTimes} 取代（按音频问题点对齐）。
 *   保留它只为既有测试与历史报告的对照，新代码不要再调用。
 */
export function planFrameTimes(durationMs: number): number[] {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return [];
  const times: number[] = [];
  const lastAllowed = Math.max(0, durationMs - TAIL_MARGIN_MS);
  for (let t = SKIP_HEAD_MS; t <= lastAllowed && times.length < MAX_FRAMES; t += FRAME_INTERVAL_MS) {
    times.push(Math.round(t));
  }
  // 太短的录像（不足 2.5 秒）取中间一帧，总比一帧都不看好
  if (times.length === 0) times.push(Math.round(durationMs / 2));
  return times;
}

/** 按批切分，逐批送模型，便于展示「分析了 12/28 帧」的进度 */
export function chunkItems<T>(items: T[], size: number = FRAMES_PER_REQUEST): T[][] {
  const step = Number.isFinite(size) && size > 0 ? Math.floor(size) : FRAMES_PER_REQUEST;
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += step) chunks.push(items.slice(i, i + step));
  return chunks;
}

/** 帧图存储路径：和 video/audio 放在同一个 session 目录下，方便一起清理 */
export function frameObjectPath(userId: string, sessionId: string, index: number): string {
  return `${userId}/${sessionId}/frames/f${String(index).padStart(3, '0')}.jpg`;
}

/* ============================================================
 * 事件对齐 + 全程铺底：两条轨一起抽
 *
 * 为什么不是「只」全片均匀抽：
 *   均匀 4 秒一帧只能看出「一直塌着手腕」，看不出「弹错那一下手在干什么」。
 *   音频事件已经告诉我们「哪一秒出了问题」，把帧集中到那几秒，才能回答
 *   「这一次为什么没弹对」，而不是泛泛地评价姿势。
 *
 * 为什么也必须「有」足够密的全程铺底：
 *   只取事件点会造出一个致命盲区——弹得越准、事件越少、看得越少。
 *   一次弹得很好但全程手腕塌着、拇指绕颈的练习，会得到 0 条姿势事件，
 *   报告写成「没有发现问题」，这是错的结论。
 *   姿势问题本质上是**持续**的（手型、肘角度、琴体位置），不是事件性的，
 *   所以铺底必须密到 8–10 秒一张，才能让「中途停下来那 10 秒」也被看见。
 * ============================================================ */

/** 音频问题点往前取多久（毫秒）——「错误点左右各一秒」 */
export const EVENT_LEAD_MS = 1_000;
/** 音频问题点往后取多久（毫秒） */
export const EVENT_TAIL_MS = 1_000;
/** 一个问题点取几帧：正好一次请求（FRAMES_PER_REQUEST = 6）装得下 */
export const FRAMES_PER_EVENT = 5;
/** 事件帧的预算上限：15 帧 = 最多 3 个事件，剩下的额度全给铺底 */
export const MAX_EVENT_FRAMES = 15;
/** 铺底帧最多几张（3 分钟录像实际约 20 张，即每 8–10 秒一张） */
export const MAX_BASELINE_FRAMES = 36;
/** 铺底帧之间的最小间隔：密到能接住「中途停下来」的手型问题，又不至于退化成逐帧扫描 */
export const MIN_BASELINE_GAP_MS = 8_000;

export type PlannedFrame = {
  tMs: number;
  /** 属于哪个音频可复盘点；baseline 帧没有 */
  audioEventId?: string;
  window: 'event' | 'baseline';
};

/** 只挑置信度最高的问题点，避免 24 个事件把预算吃光；同分按时间先后 */
function pickEvents<T extends { id: string; startMs: number; endMs: number; confidence: number }>(
  events: T[],
): T[] {
  const maxEvents = Math.max(1, Math.floor(MAX_EVENT_FRAMES / FRAMES_PER_EVENT));
  return [...events]
    .filter((e) => Number.isFinite(e.startMs) && Number.isFinite(e.endMs))
    .sort((a, b) => b.confidence - a.confidence || a.startMs - b.startMs)
    .slice(0, maxEvents)
    .sort((a, b) => a.startMs - b.startMs);
}

/**
 * 按音频可复盘点规划抽帧时刻（升序，已去重、已夹在视频范围内）。
 *
 * 每个事件取 `[start - 1s, end + 1s]`，在这个窗口里等距取 FRAMES_PER_EVENT 帧；
 * 剩余预算按 `MIN_BASELINE_GAP_MS` 在全片均匀铺底。
 * durationMs 无效时返回空数组——宁可不抽，也不瞎猜时间点。
 */
export function planEventFrameTimes(
  audioEvents: { id: string; startMs: number; endMs: number; confidence: number }[],
  durationMs: number,
): PlannedFrame[] {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return [];

  const lastAllowed = Math.max(0, durationMs - TAIL_MARGIN_MS);
  const out: PlannedFrame[] = [];
  const seen = new Set<number>();

  const push = (tMs: number, meta: Omit<PlannedFrame, 'tMs'>) => {
    const t = Math.round(tMs);
    if (!Number.isFinite(t) || t < 0 || t > lastAllowed || seen.has(t)) return;
    seen.add(t);
    out.push({ tMs: t, ...meta });
  };

  for (const event of pickEvents(Array.isArray(audioEvents) ? audioEvents : [])) {
    const start = Math.max(0, Math.min(event.startMs, event.endMs));
    const end = Math.max(start, Math.max(event.startMs, event.endMs));
    const winStart = Math.max(0, start - EVENT_LEAD_MS);
    const winEnd = Math.min(lastAllowed, end + EVENT_TAIL_MS);
    if (!(winEnd > winStart)) continue;

    const span = winEnd - winStart;
    for (let i = 0; i < FRAMES_PER_EVENT; i += 1) {
      // 两端都取到：i=0 落在前 1 秒，最后一帧落在后 1 秒
      const t = winStart + (span * i) / (FRAMES_PER_EVENT - 1);
      push(t, { audioEventId: event.id, window: 'event' });
    }
  }

  // 铺底：在全片可用范围内均匀铺，覆盖后半段（固定间隔只铺得满前 2 分钟）
  const remaining = Math.max(0, MAX_FRAMES - out.length);
  const usable = Math.max(0, lastAllowed - SKIP_HEAD_MS);
  const byGap = Math.floor(usable / MIN_BASELINE_GAP_MS) + 1;
  const baselineCount = Math.min(MAX_BASELINE_FRAMES, remaining, byGap);
  if (baselineCount > 0 && usable > 0) {
    for (let i = 0; i < baselineCount; i += 1) {
      const t =
        baselineCount === 1
          ? SKIP_HEAD_MS + usable / 2
          : SKIP_HEAD_MS + (usable * i) / (baselineCount - 1);
      push(t, { window: 'baseline' });
    }
  }

  return out.sort((a, b) => a.tMs - b.tMs);
}