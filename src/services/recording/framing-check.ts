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
// 提示词放在纯模块里：这个文件 import 了 aiChat，测试加载会崩，
// 提示词留在这里就一条断言都写不了。
export { FRAMING_PROMPT_VERSION, FRAMING_SYSTEM_PROMPT } from './framing-prompts';
import { FRAMING_PROMPT_VERSION, FRAMING_SYSTEM_PROMPT } from './framing-prompts';
import type { FramingResult } from './framing-core';

/** 取景检查只需要看一张图，给 30 秒足够；比正式分析（75 秒）短，用户等得起 */
const FRAMING_TIMEOUT_MS = 30_000;

/** 拍到的照片 → 结论。永远不抛异常。 */
export async function checkFraming(base64Jpeg: string): Promise<FramingResult> {
  if (!hasAi()) return syntheticFraming('no_ai');
  if (!base64Jpeg) {
    // 相机还没出画面（首帧、被遮挡）时拍照会拿到空 base64
    return syntheticFraming('error', '没有拍到画面', '没拿到画面，等预览出来后点一次「检查机位」。');
  }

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
      const reason =
        reply.kind === 'no_key'
          ? '这台手机没有配 AI，跳过取景检查。'
          : reply.kind === 'network' || reply.kind === 'timeout'
            ? '连不上 AI（网络超时），可以继续录制。'
            : 'AI 返回错误，可以继续录制。';
      return syntheticFraming('error', reply.error, reason);
    }

    const parsed = extractJsonObject(reply.text);
    const raw = parseRawFraming(parsed);
    if (!raw) {
      // 模型偶尔会把 JSON 写成一段话。这里不假装成功，也不吓用户——
      // 明确说"没看出机位"，并让他自己确认一下。
      console.warn('[framing] 模型回复解析不出结论', reply.text.slice(0, 120));
      return syntheticFraming(
        'error',
        '模型回复无法解析',
        '没看出机位（模型回复不完整），可以继续录制；建议自己确认两只手都在画面里。',
      );
    }
    return judgeFraming(raw);
  } catch (e) {
    console.warn('[framing] 检查异常', e);
    return syntheticFraming('error', e instanceof Error ? e.message : String(e));
  }
}
