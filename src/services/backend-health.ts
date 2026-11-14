/**
 * 后端可达性探测。
 *
 * 为什么需要：Supabase 的 `*.supabase.co` 在某些网络（例如中国大陆）解析不到，
 * 每个云端请求都要先等几十秒超时才失败，界面到处弹网络错误 ——
 * 而实际上**本地功能完全可用**（陪练、录音、实时练习、课程进度都在 SQLite）。
 *
 * 做法：启动时探一次，探不到就进「本地模式」——
 * 之后所有 Supabase 请求立刻失败（见 supabase/client.ts 的 fetch 包装），
 * 顶层显示一条提示，不再让用户干等。
 *
 * 只探一次 + 手动重试，**不做轮询**：轮询会在弱网下变成持续耗电和日志噪音。
 */
import { supabaseUrl } from '../supabase/client';
import { getBackendMode, setBackendMode, type BackendMode } from './backend-mode';

/** 探测超时：超过这个时间就当不通 */
export const PROBE_TIMEOUT_MS = 6_000;

/**
 * 探一次后端。
 *
 * 打 `/auth/v1/health`：Supabase 的公开健康检查端点，不需要 key、不消耗配额；
 * 能通就说明「域名解析 + TLS + 服务」整条链路活着。
 * 收到任何 HTTP 响应都算通（哪怕 401/404），因为那已经证明网络可达。
 */
export async function probeBackend(): Promise<BackendMode> {
  const base = supabaseUrl.replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    await fetch(`${base}/auth/v1/health`, { method: 'GET', signal: controller.signal });
    setBackendMode('online');
    return 'online';
  } catch (e) {
    console.warn('[backend] 探测失败，进入本地模式', e);
    setBackendMode('offline');
    return 'offline';
  } finally {
    clearTimeout(timer);
  }
}

/** 用户点「重试」时调用：先回到 unknown，再探一次 */
export async function retryBackend(): Promise<BackendMode> {
  setBackendMode('unknown');
  return await probeBackend();
}

export { getBackendMode };
