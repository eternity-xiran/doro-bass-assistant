/**
 * 直连 AI（OpenAI 兼容的 /chat/completions）。
 *
 * 不经过任何自建后端：抽帧 base64 → 这里 → 模型。
 * 以后要挡 key，把 config.chatUrl 换成自己的转发代理即可，这里不用改。
 */
import { readAiConfig } from './config';
import { proxyEndpoint, resolveAiRoute } from './route';
import { appTokenHeaders } from '../app-token';
import { extractJsonObject } from './json';

export { extractJsonObject };

export type AiChatResult =
  | { ok: true; text: string }
  | { ok: false; error: string; kind: 'no_key' | 'upstream' | 'timeout' | 'network' };

export type AiChatParams = {
  system: string;
  /** 用户文字，可为空（纯图片时也要有一句引导） */
  userText: string;
  /** data:image/jpeg;base64,... 形式，按顺序发给模型 */
  images?: string[];
  timeoutMs?: number;
  model?: string;
  /**
   * 多轮历史（教练对话用）。会插在 system 与本次 userText 之间。
   * 顺序必须是从旧到新；一般传 `history.slice(0, -1)`，最后一条放 userText。
   */
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
};

/** 单次请求默认超时：视觉模型看 6 张图通常 5–20 秒 */
export const AI_TIMEOUT_MS = 75_000;

type OpenAiMessage = {
  role: 'system' | 'user' | 'assistant';
  content: string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>;
};

export async function aiChat(params: AiChatParams): Promise<AiChatResult> {
  const cfg = readAiConfig();
  const route = resolveAiRoute({ apiKey: cfg.apiKey, proxyUrl: cfg.proxyUrl });
  if (route === 'none') {
    return {
      ok: false,
      error: '还没有配置 AI：在「AI 设置」里填 key，或让构建时带上共享服务地址',
      kind: 'no_key',
    };
  }

  const messages: OpenAiMessage[] = [{ role: 'system', content: params.system }];
  // 多轮对话：历史放在 system 之后、本轮提问之前
  if (params.history && params.history.length > 0) {
    for (const m of params.history) {
      if (!m.content?.trim()) continue;
      messages.push({ role: m.role, content: m.content });
    }
  }
  if (params.images && params.images.length > 0) {
    messages.push({
      role: 'user',
      content: [
        { type: 'text', text: params.userText },
        ...params.images.map((url) => ({ type: 'image_url' as const, image_url: { url } })),
      ],
    });
  } else {
    messages.push({ role: 'user', content: params.userText });
  }

  // 两条路：自己填了 key 就直连；否则发到共享代理（key 在服务器上）
  const url = route === 'proxy' ? proxyEndpoint(cfg.proxyUrl) : cfg.chatUrl;
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...appTokenHeaders() };
  if (route === 'direct') headers.Authorization = `Bearer ${cfg.apiKey}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? AI_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      // stream: false —— 手机上做流式聚合没有收益，反而多一层解析
      body: JSON.stringify({
        // 代理模式下服务端靠 type 路由（网关会吃掉路径）
        ...(route === 'proxy' ? { type: 'ai' } : {}),
        model: params.model || cfg.model,
        messages,
        stream: false,
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      return {
        ok: false,
        kind: 'upstream',
        error: `模型返回 ${res.status}${detail ? `：${detail.slice(0, 160)}` : ''}`,
      };
    }

    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const content = json.choices?.[0]?.message?.content;
    const text =
      typeof content === 'string'
        ? content
        : Array.isArray(content)
          ? content
              .map((p) => (p && typeof (p as { text?: unknown }).text === 'string' ? (p as { text: string }).text : ''))
              .join('')
          : '';
    if (!text) {
      return { ok: false, kind: 'upstream', error: '模型返回了空内容' };
    }
    return { ok: true, text };
  } catch (e) {
    const aborted = e instanceof Error && (e.name === 'AbortError' || /abort/i.test(e.message));
    return {
      ok: false,
      kind: aborted ? 'timeout' : 'network',
      error: aborted ? '模型响应超时' : `请求失败：${e instanceof Error ? e.message : String(e)}`,
    };
  } finally {
    clearTimeout(timer);
  }
}
