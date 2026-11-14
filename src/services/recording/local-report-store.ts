/**
 * 本机报告的暂存区（内存）。
 *
 * 为什么用内存而不是数据库：降级报告只是为了「刚录完就能看」这一屏，
 * 进程活着就够了；App 重启后这份报告本来也没有视频文件可配（缓存在系统里可能已被清理）。
 * 真要长期保存，走的是录像历史 + 云端那条路。
 */
import type { SessionReport } from '../../types/session';

const store = new Map<string, SessionReport>();
/** 上限防内存泄漏：最多留最近 5 份 */
const MAX_ENTRIES = 5;

export function putLocalReport(sessionId: string, report: SessionReport): void {
  if (!sessionId) return;
  store.set(sessionId, report);
  while (store.size > MAX_ENTRIES) {
    const oldest = store.keys().next().value;
    if (oldest === undefined) break;
    store.delete(oldest);
  }
}

export function getLocalReport(sessionId: string): SessionReport | null {
  return store.get(sessionId) ?? null;
}

export function clearLocalReports(): void {
  store.clear();
}
