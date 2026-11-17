/**
 * 激活码（身份认证闸门）。方案 B：**云端兑换 + 本地记住**。
 *
 * ============================================================
 * 为什么必须联网才能"只用一次"
 * ============================================================
 * "这个码有没有被人用过"是一个**全局事实**，只能存在服务端。
 * 如果把码清单内置在 App 里：
 *   - 反编译就能拿到全部码
 *   - 换一台手机同一码能再用（本机没有记录）
 * 所以真正的"一次性"必须问服务器。
 *
 * 但**只问一次**：兑换成功后在本地记下"已激活"，
 * 之后启动全部离线可用 —— 否则没网时 App 就打不开了，
 * 而我们的音频分析本来就是端侧的，不该被网络绑架。
 *
 * ============================================================
 * 服务端怎么保证"不用数据库也不重复"
 * ============================================================
 * 每个码在 OSS 上写成一个对象，写入时带 `x-oss-forbid-overwrite: true`。
 * 对象已存在时 OSS 返回 409 —— "第一次写入成功"就是"第一次使用"，
 * 天然原子。细节见 server/aliyun-fc/index.mjs 的 handleRedeem。
 */
import { storage, STORAGE_KEYS } from '../utils/storage';
import { getDeviceId } from './telemetry';
import { appTokenHeaders } from './app-token';
import {
  formatCode,
  isCompleteCode,
  normalizeCode,
  reasonText,
  type RedeemReason,
} from './activation-core';

export { formatCode, isCompleteCode, normalizeCode, reasonText };
export type { RedeemReason };

const ENDPOINT = process.env.EXPO_PUBLIC_ACTIVATION_URL || '';
const TIMEOUT_MS = 15_000;

export type RedeemResult = { ok: true } | { ok: false; reason: RedeemReason };

/**
 * 是否需要激活闸门：
 *   构建时没配 EXPO_PUBLIC_ACTIVATION_URL → 不需要（开发/自用版本直接进）
 * ✓ 这样"加个闸门"不会把开发者自己锁在门外
 */
export function activationRequired(): boolean {
  return ENDPOINT.length > 0;
}

/* ---------------- 本机状态 ---------------- */

export type ActivationRecord = {
  /** 兑换成功的码（本机留存，用于"这个码已用过"的本地判断与展示） */
  code: string;
  /** 兑换时间 */
  at: number;
  /** 首次兑换成功的设备 id */
  device: string;
};

/** 读本机激活记录；没激活过返回 null */
export function getActivation(): ActivationRecord | null {
  const raw = storage.get<ActivationRecord | null>(STORAGE_KEYS.activation, null);
  if (!raw || typeof raw !== 'object' || !raw.code) return null;
  return raw;
}

export function isActivated(): boolean {
  if (!activationRequired()) return true;
  return getActivation() !== null;
}

function saveActivation(code: string): void {
  const record: ActivationRecord = { code, at: Date.now(), device: getDeviceId() };
  storage.set(STORAGE_KEYS.activation, record);
}

/* ---------------- 兑换 ---------------- */

/**
 * 把码发给服务端兑换。
 *
 * 注意：**成功才落本地**。失败一律不写任何状态 ——
 * 否则一次网络抖动就会让用户以为激活了，实际服务端没记。
 */
export async function redeemCode(input: string): Promise<RedeemResult> {
  if (!activationRequired()) {
    saveActivation(normalizeCode(input));
    return { ok: true };
  }

  const code = normalizeCode(input);
  if (code.length !== 16) return { ok: false, reason: 'format' };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${ENDPOINT.replace(/\/+$/, '')}/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...appTokenHeaders() },
      body: JSON.stringify({ type: 'redeem', code, device: getDeviceId() }),
      signal: controller.signal,
    });

    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; reason?: string };
    if (res.ok && data.ok) {
      saveActivation(code);
      return { ok: true };
    }
    return { ok: false, reason: (data.reason as RedeemReason) || 'upstream' };
  } catch {
    return { ok: false, reason: 'network' };
  } finally {
    clearTimeout(timer);
  }
}
