/**
 * 纯本地的「只含音频轨」报告。
 *
 * 为什么需要它：录像报告整条链路原本依赖「先上传到存储 → 再抽帧看画面」，
 * 未登录或断网时第一步就失败，连**本来就在手机上算好的音频轨**也一起没了。
 *
 * 但音频事件的计算只用本机数据（逐音判定结果 + 同步偏移），不需要任何网络。
 * 所以这里给一条降级路径：跳过上传与画面分析，直接产出一份音频轨可用的报告。
 *
 * 诚信约束：姿势轨必须是**空的且明说没看**，绝不能因为「没有姿势事件」
 * 就让报告看起来像「姿势没问题」。UI 靠 `frames.length === 0` 显示
 * 「这次没有做画面分析，姿势轨是空的」。
 */
import type { SessionReport } from '../../types/session';
import { buildAudioEvents, describeAudioEvent, type JudgedNote } from './audio-events';
import { drillForEvent, isSyncFailed } from './timeline';

export type LocalReportInput = {
  sessionId: string;
  /** 本机视频文件 uri（file://...），报告页直接拿它播放 */
  videoUri: string;
  durationMs: number;
  syncOffsetMs: number;
  /** 录制时逐音判定出来的结果，带真实时间戳，**不要重新生成时间** */
  judgedNotes: JudgedNote[];
  /** 录制时就没判定成功的原因；有值则音频轨标 unavailable */
  audioUnavailableReason?: string;
  bpm: number;
};

export function buildLocalAudioReport(input: LocalReportInput): SessionReport {
  const durationMs = Math.max(0, Math.round(input.durationMs));
  const syncOffsetMs = Math.round(input.syncOffsetMs);
  const audioStatus: SessionReport['audioStatus'] = input.audioUnavailableReason
    ? 'unavailable'
    : 'judged';

  const audioEvents =
    audioStatus === 'judged'
      ? buildAudioEvents({
          notes: input.judgedNotes,
          syncOffsetMs,
          durationMs,
        })
      : [];

  const drillBpm = Math.max(40, Math.round(input.bpm * 0.75));
  const drills = audioEvents.map((e) =>
    drillForEvent({
      id: `d-${e.id}`,
      eventId: e.id,
      startMs: e.startMs,
      endMs: e.endMs,
      durationMs,
      bpm: drillBpm,
      instruction: `${describeAudioEvent(e)}：放到 ${drillBpm} BPM，只过这一小节`,
    }),
  );

  return {
    sessionId: input.sessionId,
    // 直接用本机文件：报告页的 VideoStage 接受 file:// uri
    videoUrl: input.videoUri,
    durationMs,
    syncOffsetMs,
    audioEvents,
    // 画面没看，所以姿势轨必须是空的
    postureEvents: [],
    drills,
    source: 'real',
    syncFailed: isSyncFailed(syncOffsetMs),
    audioStatus,
    audioStatusReason: input.audioUnavailableReason,
    // 空数组是「没看画面」的证据，报告页据此显示「这次没有做画面分析」
    frames: [],
  };
}
