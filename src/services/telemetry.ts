/**
 * 匿名埋点。
 *
 * 只回答「有多少人在用、用了多久」，**不收集任何用户内容**
 * （没有录音、没有录像、没有文字），也不含任何可识别身份的信息。
 *
 * 设计约束：
 *   1. 没配 `EXPO_PUBLIC_TELEMETRY_URL` 就完全静默，一个请求都不发
 *   2. 失败一律吞掉，绝不影响练习主流程
 *   3. 不发 await：埋点不该让用户等
 *   4. 只发数字和短字符串，客户端先过滤一遍
 */
import { storage, STORAGE_KEYS } from '../utils/storage';
import { sanitizeProps, type TelemetryProps } from './telemetry-core';
import { appTokenHeaders } from './app-token';

export { sanitizeProps };
export type { TelemetryProps };

/** 埋点事件名。新增事件请只加在这里，避免各处拼字符串。 */
export type TelemetryEvent =
  | 'app_open'
  | 'practice_start'
  | 'practice_done'
  | 'recording_done'
  | 'live_practice_done'
  | 'export_done'
  | 'recording_start'
  | 'error';


const ENDPOINT = process.env.EXPO_PUBLIC_TELEMETRY_URL || '';
/** 可选口令：服务端配了 TRACK_TOKEN 时这里也要一致 */
const TRACK_TOKEN = process.env.EXPO_PUBLIC_TRACK_TOKEN || '';

const TIMEOUT_MS = 4_000;

export function telemetryEnabled(): boolean {
  return ENDPOINT.length > 0;
}

/**
 * 匿名设备 id：随机 UUID，存在本机。
 * 只用来区分「同一台设备第二次打开」，不含任何硬件信息。
 */
export function getDeviceId(): string {
  const existing = storage.get<string>(STORAGE_KEYS.deviceId, '');
  if (existing) return existing;
  const id = randomId();
  storage.set(STORAGE_KEYS.deviceId, id);
  return id;
}

function randomId(): string {
  const hex = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < 12; i += 1) out += hex[Math.floor(Math.random() * 16)];
  return out;
}



/**
 * 发一条埋点。**不返回 Promise**——调用方不需要也不该等它。
 * 任何失败都静默。
 */
export function track(event: TelemetryEvent, props?: TelemetryProps): void {
  if (!telemetryEnabled()) return;
  try {
    const payload = JSON.stringify({
      // 阿里云 FC 网关会吃掉路径，服务端靠这个字段路由
      type: 'track',
      event,
      device: getDeviceId(),
      appVersion: process.env.EXPO_PUBLIC_APP_VERSION || '1.0.0',
      props: sanitizeProps(props),
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    void fetch(`${ENDPOINT.replace(/\/+$/, '')}/track`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(TRACK_TOKEN ? { 'X-Track-Token': TRACK_TOKEN } : {}),
      },
      body: payload,
      signal: controller.signal,
    })
      .catch(() => undefined)
      .finally(() => clearTimeout(timer));
  } catch {
    // 埋点永远不能影响主流程
  }
}
