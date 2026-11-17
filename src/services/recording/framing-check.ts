/**
 * 取景自检：录制前拍一张，问模型「两只手在不在、是不是太小、清不清楚」。
 *
 * 为什么值得多花这一次调用：一次录像 2–3 分钟，抽 36 帧、跑 6 次模型。
 * 如果机位本来就不对，用户要等完整条流程、看完报告才发现「这次没看成」。
 * 录制前花 2 秒问一句，能省掉整轮白跑。
 *
 * 边界：
 *   - 没配 AI → 直接返回 no_ai，不拦路；
 *   - 网络/模型出错 → 返回 error，允许继续录（宁可漏拦，不能挡住用户）；
 *   - 这是粗判，不报像素数，结论只用于给一句机位提示。
 */
import { aiChat, extractJsonObject } from '../ai/client';
import { hasAi } from '../ai/config';
import { judgeFraming, parseRawFraming, syntheticFraming } from './framing-core';
import type { FramingResult } from './framing-core';

/** 取景检查只需要看一张图，给 30 秒足够；比正式分析（75 秒）短，用户等得起 */
const FRAMING_TIMEOUT_MS = 30_000;

export const FRAMING_PROMPT_VERSION = '2026-11-17.1';

export const FRAMING_SYSTEM_PROMPT = `你在帮一位贝斯学习者确认录像机位是否合适。只会看到一张照片。

只判断三件事，不做任何教学评价：
1. 画面里能不能同时看到两只手（左手在琴颈按弦、右手在琴身拨弦）；
2. 手在画面里是不是太小——小到看不清手指与琴弦的接触；
3. 画面是否偏暗、偏糊或被挡住。

严格输出 JSON，不要 Markdown 代码块，不要解释性文字：
{"bothHands":true,"handSize":"ok","clear":true,"reason":""}

字段规则：
- bothHands：两只手都能看到填 true；只看到一只、或手不在画面里填 false。
- handSize："small"（手占画面很小，看不清手指细节）| "ok"（大小合适）| "large"（手几乎占满画面，可能拍不到另一只手）| "unknown"（看不清不好判断）。
- clear：画面清楚填 true；太暗、太糊、被挡住填 false。
- reason：一句话说明理由，不超过 15 个汉字；没把握时填 ""。

拿不准就按最保守的判断填，不要猜。`;

/** 拍到的照片 → 结论。永远不抛异常。 */
export async function checkFraming(base64Jpeg: string): Promise<FramingResult> {
  if (!hasAi()) return syntheticFraming('no_ai');
  if (!base64Jpeg) return syntheticFraming('error', '没有拍到画面');

  try {
    const reply = await aiChat({
      system: FRAMING_SYSTEM_PROMPT,
      userText: '这是用户准备开始录像时拍下的一张照片。请按要求输出 JSON。',
      images: [`data:image/jpeg;base64,${base64Jpeg}`],
      timeoutMs: FRAMING_TIMEOUT_MS,
    });

    if (!reply.ok) {
      // 不把技术错误甩给用户，界面只需要知道"没检查成，可以继续"
      console.warn('[framing] 模型调用失败', reply.kind, reply.error);
      return syntheticFraming('error', reply.error);
    }

    const parsed = extractJsonObject(reply.text);
    const raw = parseRawFraming(parsed);
    if (!raw) {
      console.warn('[framing] 模型回复解析不出结论', reply.text.slice(0, 120));
      return syntheticFraming('error', '模型回复无法解析');
    }
    return judgeFraming(raw);
  } catch (e) {
    console.warn('[framing] 检查异常', e);
    return syntheticFraming('error', e instanceof Error ? e.message : String(e));
  }
}
