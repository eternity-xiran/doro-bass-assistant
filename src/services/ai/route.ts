/**
 * AI 走哪条路（纯函数，可在 Node 里断言）。
 *
 *   direct —— 用户自己填了 key，App 直连模型（不经过任何服务器）
 *   proxy  —— 没填 key，但构建时配了你的转发地址：请求发到 `/ai`，
 *             key 在你服务器的环境变量里，手机全程不碰 key
 *   none   —— 两条都没有，只能提示用户去设置里填
 */

export type AiRoute = 'direct' | 'proxy' | 'none';

export type AiRouteInput = {
  apiKey?: string;
  proxyUrl?: string;
};

export function resolveAiRoute(input: AiRouteInput): AiRoute {
  const key = (input.apiKey ?? '').trim();
  if (key) return 'direct';
  const proxy = (input.proxyUrl ?? '').trim();
  if (proxy) return 'proxy';
  return 'none';
}

/** 代理的完整地址：`{proxyUrl}/ai`，容忍末尾斜杠 */
export function proxyEndpoint(proxyUrl: string): string {
  return `${proxyUrl.trim().replace(/\/+$/, '')}/ai`;
}
