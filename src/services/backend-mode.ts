/**
 * 后端模式的全局状态（没有任何 import，避免与 supabase/client 形成循环依赖）。
 *
 * 三种状态：
 *   unknown —— 还没探过（启动瞬间）
 *   online  —— 探通了，正常联网
 *   offline —— 探不通，进入「本地模式」：所有云端请求立刻失败，不再等超时
 */

export type BackendMode = 'unknown' | 'online' | 'offline';

let mode: BackendMode = 'unknown';
const listeners = new Set<(mode: BackendMode) => void>();

export function getBackendMode(): BackendMode {
  return mode;
}

export function subscribeBackendMode(fn: (mode: BackendMode) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function setBackendMode(next: BackendMode): void {
  if (mode === next) return;
  mode = next;
  for (const fn of listeners) {
    try {
      fn(next);
    } catch (e) {
      console.warn('[backend] 监听器异常', e);
    }
  }
}

/** 本地模式下所有云端请求统一抛这个，调用方按普通网络错误处理即可 */
export class OfflineBackendError extends Error {
  constructor() {
    super('当前为本地模式：连不上云端，本次操作没有上传。');
    this.name = 'OfflineBackendError';
  }
}

export function isOffline(): boolean {
  return mode === 'offline';
}
