/**
 * AI 配置。
 *
 * 为什么放在 App 里而不是云函数：抽帧后是 base64 直接发给模型的（见 analyze.ts），
 * 本来就不经过任何对象存储。云函数唯一的作用是「藏 key」，而这对**自己用**没有意义。
 *
 * 优先顺序：
 *   1. 用户在设置里填的（存本机 KV，见 setStoredAiKey；**不是** SecureStore，未加密）
 *   2. 构建期环境变量 EXPO_PUBLIC_AI_CHAT_URL / EXPO_PUBLIC_AI_API_KEY / EXPO_PUBLIC_AI_MODEL
 *   3. 默认：阿里云百炼的 OpenAI 兼容端点，key 为空（= 不可用）
 *
 * 以后要做成给别人用的产品时，把 `chatUrl` 指向自己的转发代理即可，
 * 业务代码一行不用改（代理只转发，不碰提示词）。
 *
 * 也可以配 `EXPO_PUBLIC_AI_PROXY_URL`：没填 key 的用户自动走共享代理，
 * 此时手机不保存任何 key（见 services/ai/route.ts 的三条路）。
 */
import { storage, STORAGE_KEYS } from '../../utils/storage';
import { resolveAiRoute } from './route';

/** 阿里云百炼（DashScope）的 OpenAI 兼容端点，模型与请求体格式都是通用的 */
export const DEFAULT_AI_CHAT_URL =
  'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions';
/** 默认视觉模型：要能读图，纯文本模型会直接报错 */
export const DEFAULT_AI_MODEL = 'qwen3-vl-plus';

export type AiConfig = {
  chatUrl: string;
  apiKey: string;
  model: string;
  /** 构建时配的转发地址（形如 https://xxx.fcapp.run）；没配就是空 */
  proxyUrl: string;
};

export function readAiConfig(): AiConfig {
  const storedKey = storage.get<string>(STORAGE_KEYS.aiApiKey, '');
  const storedUrl = storage.get<string>(STORAGE_KEYS.aiChatUrl, '');
  const storedModel = storage.get<string>(STORAGE_KEYS.aiModel, '');
  return {
    chatUrl:
      storedUrl ||
      process.env.EXPO_PUBLIC_AI_CHAT_URL ||
      DEFAULT_AI_CHAT_URL,
    apiKey:
      storedKey ||
      process.env.EXPO_PUBLIC_AI_API_KEY ||
      '',
    model:
      storedModel ||
      process.env.EXPO_PUBLIC_AI_MODEL ||
      DEFAULT_AI_MODEL,
    proxyUrl: process.env.EXPO_PUBLIC_AI_PROXY_URL || '',
  };
}

/** 用户自己填了 key（= 直连模式） */
export function hasAiKey(): boolean {
  return readAiConfig().apiKey.length > 0;
}

/**
 * 「看画面」这条链路能不能跑：自己填了 key，或者构建时配了共享代理地址。
 * analyze.ts 用它决定是继续分析还是退到纯本地音频报告。
 */
export function hasAi(): boolean {
  const cfg = readAiConfig();
  return resolveAiRoute({ apiKey: cfg.apiKey, proxyUrl: cfg.proxyUrl }) !== 'none';
}

/** 设置里填过之后就存本地；传空字符串等于清除 */
export function setStoredAiKey(apiKey: string): void {
  if (apiKey) storage.set(STORAGE_KEYS.aiApiKey, apiKey.trim());
  else storage.remove(STORAGE_KEYS.aiApiKey);
}

export function setStoredAiEndpoint(chatUrl: string, model: string): void {
  if (chatUrl) storage.set(STORAGE_KEYS.aiChatUrl, chatUrl.trim());
  else storage.remove(STORAGE_KEYS.aiChatUrl);
  if (model) storage.set(STORAGE_KEYS.aiModel, model.trim());
  else storage.remove(STORAGE_KEYS.aiModel);
}
