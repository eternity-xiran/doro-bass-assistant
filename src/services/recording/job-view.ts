/**
 * 录像历史的展示规则（纯函数，可在 Node 里断言）。
 *
 * 这一层只负责"怎么显示"，不碰存储与网络：
 *   - 状态文案与色调
 *   - 排序（新的在前，不依赖后端排序）
 *   - 一行摘要（帧数、失败卡在哪一步）
 */
import type { JobStatus, RecordingJob } from '../../types/session';

export type JobTone = 'lime' | 'amber' | 'neutral' | 'danger';

export function jobStatusLabel(job: RecordingJob): { label: string; tone: JobTone } {
  switch (job.status) {
    case 'done':
      return { label: '已完成', tone: 'lime' };
    case 'processing':
      return { label: '分析中', tone: 'amber' };
    case 'failed':
      return { label: '失败', tone: 'danger' };
    default:
      return { label: '排队中', tone: 'neutral' };
  }
}

export function sortJobsNewestFirst(jobs: RecordingJob[]): RecordingJob[] {
  return [...jobs].sort((a, b) => b.createdAt - a.createdAt);
}

/** 失败卡在哪一步——用来给"下一步怎么办"，而不是只丢一句"失败了" */
export function failureStageText(job: RecordingJob): string | null {
  if (job.status !== 'failed') return null;
  switch (job.failureStage) {
    case 'extract':
      return '卡在抽帧：视频可能损坏或者太短';
    case 'upload':
      return '卡在上传：网络或存储权限有问题';
    case 'analyze':
      return '卡在看画面：模型超时或返回异常';
    default:
      return job.errorMessage ?? '失败了，原因不明';
  }
}

/**
 * 一行摘要。
 * done 显示帧数；failed 显示卡点；processing 显示进度；queued 只有时间。
 */
export function jobSummaryLine(job: RecordingJob): string {
  switch (job.status) {
    case 'done': {
      const total = job.totalFrames ?? 0;
      const analyzed = job.analyzedFrames ?? total;
      if (total > 0) return `分析了 ${analyzed}/${total} 帧`;
      return '分析完成';
    }
    case 'processing': {
      const total = job.totalFrames ?? 0;
      const analyzed = job.analyzedFrames ?? 0;
      return total > 0 ? `正在分析 ${analyzed}/${total} 帧` : '正在准备分析';
    }
    case 'failed':
      return failureStageText(job) ?? '失败';
    default:
      return '等待开始';
  }
}

/** 能不能从这里直接打开报告：只有 done 才有可读的产物 */
export function canOpenReport(job: RecordingJob): boolean {
  return job.status === 'done';
}

/**
 * 合并云端与本机两份列表。
 *
 * 规则：
 *   - 同 id 时**以云端为准**（状态、失败原因、帧数都是云端写的，本机只是缓存）；
 *   - 本机独有的一律保留——刚录完还没上传成功的那些只在本地存在；
 *   - 结果按时间倒序、截断到 limit。
 */
export function mergeJobLists(
  remote: RecordingJob[],
  local: RecordingJob[],
  limit = 20,
): RecordingJob[] {
  const byId = new Map<string, RecordingJob>();
  for (const job of local) {
    if (job && typeof job.id === 'string') byId.set(job.id, job);
  }
  for (const job of remote) {
    if (job && typeof job.id === 'string') byId.set(job.id, job);
  }
  return sortJobsNewestFirst([...byId.values()]).slice(0, Math.max(1, limit));
}

/** 时间戳 → `MM/DD HH:mm`（历史列表用，不需要年份） */
export function formatJobTime(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return '--';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
