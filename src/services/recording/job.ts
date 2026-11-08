/**
 * 录像复盘任务的读写。
 *
 * 一条任务 = 一次录像 + 一份分析产物。分析在本机编排（抽帧 + 逐批问视觉模型，
 * 见 analyze.ts），产物整份写进 `recording_jobs.report_json`，报告页按 jobId 读回来。
 *
 * 云端的表只是**存档**：即使写库失败，本机也有一份报告可以看，
 * 界面会明说「还没同步」，而不是假装保存成功。
 */
import { supabase } from '../../supabase/client';
import { getCurrentUserId } from '../cloud';
import { storage, STORAGE_KEYS } from '../../utils/storage';
import { removeRecordingSession } from './upload';
import { mergeJobLists } from './job-view';
import type { JobStatus, RecordingJob, ReportSource, SessionReport } from '../../types/session';

const LOCAL_JOBS_LIMIT = 50;

type JobRow = {
  id: string;
  status: string | null;
  source: string | null;
  created_at: string | null;
  video_path: string | null;
  audio_path: string | null;
  error_message: string | null;
  analyzed_frames: number | null;
  total_frames: number | null;
  failure_stage: string | null;
};

const JOB_COLUMNS =
  'id, status, source, created_at, video_path, audio_path, error_message, analyzed_frames, total_frames, failure_stage';

/**
 * recording_jobs 是本期新增的表，平台生成的 Database 类型尚未包含它。
 * 这里只放宽类型，仍然使用平台 client（鉴权、RLS 一样生效），不另建连接。
 */
function jobsTable() {
  const client = supabase as unknown as {
    from: (table: string) => any;
  };
  return client.from('recording_jobs');
}

export type FailureStage = RecordingJob['failureStage'];

function mapFailureStage(value: string | null): FailureStage | undefined {
  if (value === 'extract' || value === 'upload' || value === 'analyze') return value;
  if (value === 'unknown') return 'unknown';
  return undefined;
}

function mapRow(row: JobRow): RecordingJob {
  const status: JobStatus =
    row.status === 'processing' || row.status === 'done' || row.status === 'failed' ? row.status : 'queued';
  const source: ReportSource = row.source === 'real' ? 'real' : 'mock';
  const createdAt = row.created_at ? Date.parse(row.created_at) : Date.now();
  return {
    id: row.id,
    status,
    source,
    createdAt: Number.isFinite(createdAt) ? createdAt : Date.now(),
    videoPath: row.video_path ?? undefined,
    audioPath: row.audio_path ?? undefined,
    errorMessage: row.error_message ?? undefined,
    analyzedFrames: typeof row.analyzed_frames === 'number' ? row.analyzed_frames : undefined,
    totalFrames: typeof row.total_frames === 'number' ? row.total_frames : undefined,
    failureStage: mapFailureStage(row.failure_stage),
  };
}

export type CreateJobInput = {
  videoPath: string;
  audioPath: string;
  videoStartMs: number;
  audioStartMs: number;
  durationMs: number;
};

export type CreateJobResult = { ok: true; job: RecordingJob } | { ok: false; message: string };

export async function createRecordingJob(input: CreateJobInput): Promise<CreateJobResult> {
  const userId = await getCurrentUserId();
  if (!userId) {
    return { ok: false, message: '未登录账号，本次分析结果只留在本机，没有云端存档。' };
  }
  try {
    const { data, error } = await jobsTable()
      .insert({
        user_id: userId,
        video_path: input.videoPath,
        audio_path: input.audioPath,
        video_start_ms: Math.round(input.videoStartMs),
        audio_start_ms: Math.round(input.audioStartMs),
        duration_ms: Math.round(input.durationMs),
        sync_offset_ms: Math.round(input.audioStartMs - input.videoStartMs),
        status: 'processing',
        source: 'real',
      })
      .select(JOB_COLUMNS)
      .single();

    if (error) return { ok: false, message: `创建分析任务失败：${error.message}` };
    const job = mapRow(data as JobRow);
    cacheLocalJob(job);
    return { ok: true, job };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.warn('[recording] 创建任务异常', message);
    return { ok: false, message: `创建分析任务异常：${message}` };
  }
}

export async function getRecordingJob(id: string): Promise<RecordingJob | null> {
  try {
    const { data, error } = await jobsTable().select(JOB_COLUMNS).eq('id', id).maybeSingle();
    if (error || !data) return null;
    const job = mapRow(data as JobRow);
    cacheLocalJob(job);
    return job;
  } catch (e) {
    console.warn('[recording] 读取任务异常', e);
    return null;
  }
}

/** 分析过程中的进度回写（不许编百分比，只报已处理帧数） */
export async function updateJobProgress(
  id: string,
  analyzedFrames: number,
  totalFrames: number,
): Promise<void> {
  try {
    const { error } = await jobsTable()
      .update({
        status: 'processing',
        analyzed_frames: Math.max(0, Math.round(analyzedFrames)),
        total_frames: Math.max(0, Math.round(totalFrames)),
      })
      .eq('id', id);
    if (error) console.warn('[recording] 进度回写失败', error.message);
  } catch (e) {
    console.warn('[recording] 进度回写异常', e);
  }
}

/** 分析成功：整份报告落库，任务置为 done */
export async function saveRecordingReport(id: string, report: SessionReport): Promise<boolean> {
  try {
    const { error } = await jobsTable()
      .update({
        status: 'done',
        source: 'real',
        report_json: report,
        error_message: null,
        failure_stage: null,
      })
      .eq('id', id);
    if (error) {
      console.warn('[recording] 报告保存失败', error.message);
      return false;
    }
    const cached = listLocalJobs().find((job) => job.id === id);
    if (cached) cacheLocalJob({ ...cached, status: 'done', source: 'real', errorMessage: undefined });
    return true;
  } catch (e) {
    console.warn('[recording] 报告保存异常', e);
    return false;
  }
}

/** 分析失败：记下卡在哪一步，界面据此给出可行动的重试建议 */
export async function markJobFailed(id: string, stage: FailureStage, message: string): Promise<void> {
  try {
    const { error } = await jobsTable()
      .update({ status: 'failed', failure_stage: stage ?? 'unknown', error_message: message.slice(0, 500) })
      .eq('id', id);
    if (error) console.warn('[recording] 失败状态回写失败', error.message);
  } catch (e) {
    console.warn('[recording] 失败状态回写异常', e);
  }
}

/**
 * 读回一份真实报告。
 * 形状不对就当没有——宁可让页面提示「还没分析完」，也不要拿半份数据画出错位的时间轴。
 */
export async function loadRecordingReport(id: string): Promise<SessionReport | null> {
  try {
    const { data, error } = await jobsTable().select('report_json').eq('id', id).maybeSingle();
    if (error || !data) return null;
    const raw = (data as { report_json: unknown }).report_json;
    if (!raw || typeof raw !== 'object') return null;
    const report = raw as SessionReport;
    // 有 videoPath 就能随时重新签名，比 videoUrl 更耐放；
    // 老报告只有视频地址，也放行（只是打不开时会提示刷新）
    if (typeof report.videoPath !== 'string' && typeof report.videoUrl !== 'string') return null;
    if (!(report.durationMs > 0)) return null;
    if (!Array.isArray(report.audioEvents) || !Array.isArray(report.postureEvents)) return null;
    return report;
  } catch (e) {
    console.warn('[recording] 读取报告异常', e);
    return null;
  }
}

export function listLocalJobs(): RecordingJob[] {
  const raw = storage.get<RecordingJob[]>(STORAGE_KEYS.recordingJobs, []);
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((job) => job && typeof job.id === 'string' && typeof job.createdAt === 'number')
    .slice(0, LOCAL_JOBS_LIMIT);
}

export function cacheLocalJob(job: RecordingJob): void {
  const next = [job, ...listLocalJobs().filter((item) => item.id !== job.id)].slice(0, LOCAL_JOBS_LIMIT);
  storage.set(STORAGE_KEYS.recordingJobs, next);
}

/**
 * 录像历史列表：登录时以云端为准并合并本机，未登录只看本机。
 *
 * 这样换设备/重装 App 之后仍能看到之前的录像复盘；刚录完还没同步成功的那条
 * 也不会从列表里消失（它在 local 里）。
 */
export async function listRecordingJobs(limit = LOCAL_JOBS_LIMIT): Promise<RecordingJob[]> {
  const local = listLocalJobs();
  const userId = await getCurrentUserId();
  if (!userId) return mergeJobLists([], local, limit);

  try {
    const { data, error } = await jobsTable()
      .select(JOB_COLUMNS)
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error || !Array.isArray(data)) {
      console.warn('[recording] 云端历史读取失败，退回本机', error?.message);
      return mergeJobLists([], local, limit);
    }
    return mergeJobLists((data as JobRow[]).map(mapRow), local, limit);
  } catch (e) {
    console.warn('[recording] 云端历史异常，退回本机', e);
    return mergeJobLists([], local, limit);
  }
}

/** 只从本机清单里摘掉一条（云端删失败时用，保证列表不会卡着一条删不掉的记录） */
export function removeLocalJob(id: string): void {
  const next = listLocalJobs().filter((item) => item.id !== id);
  storage.set(STORAGE_KEYS.recordingJobs, next);
}

/**
 * 删除一次录像：云端对象 → 云端行 → 本机清单。
 *
 * 顺序沿用「先对象后行」：行删掉之后就再也查不到对象路径了。
 * 任一步失败都只记日志并继续——历史列表里"删除"不该因为网络问题把人卡住，
 * 界面会按返回值如实提示"云端没删干净"。
 */
export async function deleteRecordingJob(job: RecordingJob): Promise<{ cloudOk: boolean; message: string }> {
  const userId = await getCurrentUserId();
  let cloudOk = true;
  const notes: string[] = [];

  if (userId) {
    try {
      const removed = await removeRecordingSession(userId, job.id);
      if (removed === 0) notes.push('云端没有找到这次录像的文件');
    } catch (e) {
      cloudOk = false;
      notes.push(`文件删除失败：${e instanceof Error ? e.message : String(e)}`);
    }

    try {
      const res = await jobsTable().delete().eq('id', job.id).eq('user_id', userId);
      if (res.error) {
        cloudOk = false;
        notes.push(`任务记录删除失败：${res.error.message}`);
      }
    } catch (e) {
      cloudOk = false;
      notes.push(`任务记录删除异常：${e instanceof Error ? e.message : String(e)}`);
    }
  } else {
    notes.push('未登录，只清理了本机记录');
  }

  removeLocalJob(job.id);
  return { cloudOk, message: notes.length > 0 ? notes.join('；') : '已删除' };
}