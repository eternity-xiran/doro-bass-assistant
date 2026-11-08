/**
 * 没分析成时的「空报告」。
 *
 * 为什么需要它：报告页必须能打开（用户要能回看录像），但**不能**因为分析失败就
 * 画出一条「没有任何问题」的空轨道——那等于替用户下结论。所以这里产出的报告
 * 两条轨都为空，同时把 audioStatus 标成 unavailable 并写明原因，页面据此显示
 * 「这次没有判定结果，不代表没问题」。
 */
import type { SessionReport } from '../../types/session';

export function buildEmptyReport(params: {
  sessionId: string;
  videoUrl: string;
  durationMs: number;
  syncOffsetMs: number;
  reason: string;
}): SessionReport {
  return {
    sessionId: params.sessionId,
    videoUrl: params.videoUrl,
    durationMs: Math.max(0, Math.round(params.durationMs)),
    syncOffsetMs: Math.round(params.syncOffsetMs),
    audioEvents: [],
    postureEvents: [],
    drills: [],
    source: 'real',
    syncFailed: Math.abs(params.syncOffsetMs) > 500,
    audioStatus: 'unavailable',
    audioStatusReason: params.reason,
    frames: [],
  };
}