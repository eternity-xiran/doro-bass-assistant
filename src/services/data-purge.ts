/**
 * 「删除我的数据」：清空当前账号的练习记录、问答历史、抓拍帧、课程进度与本机媒体文件，账号保留。
 *
 * 四条不变量（这一版的重点，改之前这些都没有）：
 * 1. 云端先删、本机后删。云端没删干净时本机一条都不动，用户原地重试即可；
 *    反过来的话会出现「本机看不见、账号里还在」的残留。
 * 2. 每一步都幂等：连点两次、删完重新登录、换设备登录，都不会报错，也不会让数据复活。
 * 3. 云端 4 张表 + 存储对象不是事务：单步失败不中断后续步骤，每轮尽量多做掉一点。
 * 4. 存储对象路径在删行之前就落盘：行删掉了还能靠这份清单继续删对象，否则对象永远成孤儿。
 */
import { supabase } from '../supabase/client';
import { storage, STORAGE_KEYS } from '../utils/storage';
import { getScopeUserId, resetGuestOwner } from './account-scope';
import { BUCKET_ID } from './cloud';
import { RECORDING_BUCKET } from './recording/upload';
import { deleteFiles, deleteScopeMedia, drainRecordingMedia } from './account-files';

export interface PurgeReport {
  localSessions: number;
  localMessages: number;
  localFiles: number;
  cloudSessions: number;
  cloudMessages: number;
  cloudProgress: number;
  cloudFiles: number;
  /** 云端仍有残留（某张表或存储对象没删成功），本机记录此时保持不动 */
  cloudPending: boolean;
  /** 云端失败原因，多条用「；」拼接 */
  cloudError: string | null;
}

const EMPTY: PurgeReport = {
  localSessions: 0,
  localMessages: 0,
  localFiles: 0,
  cloudSessions: 0,
  cloudMessages: 0,
  cloudProgress: 0,
  cloudFiles: 0,
  cloudPending: false,
  cloudError: null,
};

/** 待删除存储对象的路径清单：按下账号存，删行前写入，删成功后才清掉 */
function pendingFilesKey(userId: string): string {
  return `bass.purgePendingFiles::${userId}`;
}

/** 删除进行中的标记：存在时禁止把本机未同步记录补传到云端，否则刚删的数据会被传回去 */
const PURGE_MARK_KEY = 'bass.purgeInProgress';

export function markPurgeInProgress(): void {
  storage.set(PURGE_MARK_KEY, Date.now());
}

export function clearPurgeMark(): void {
  storage.remove(PURGE_MARK_KEY);
}

export function isPurgeInProgress(): boolean {
  const v = storage.get<number>(PURGE_MARK_KEY, 0);
  return typeof v === 'number' && v > 0;
}

type PurgeTable =
  | 'session_frames'
  | 'practice_sessions'
  | 'chat_messages'
  | 'user_progress'
  | 'recording_jobs'
  | 'live_runs';

/**
 * `live_runs` 是本期新增的表，平台生成的 Database 类型尚未包含它。
 * 这里只放宽表名，仍然用平台 client（鉴权与 RLS 一样生效）。
 */
function looseFrom(table: string) {
  const client = supabase as unknown as { from: (t: string) => any };
  return client.from(table);
}

/**
 * 删一张表里属于该用户的全部行。
 * RLS 把删除拦掉时 Supabase 不报错、只返回 0 行，所以删完必须再数一遍：
 * 只剩下「本来就没有」才能算删干净，否则记一条错误让上层保持本机不动、等重试。
 */
async function purgeTable(table: PurgeTable, userId: string): Promise<{ count: number; error: string | null }> {
  const { data, error } = await looseFrom(table).delete().eq('user_id', userId).select('id');
  if (error) return { count: 0, error: `${table}: ${error.message}` };
  const deleted = Array.isArray(data) ? data.length : 0;

  const check = await looseFrom(table)
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId);
  if (check.error) {
    return { count: deleted, error: `${table} 复查失败: ${check.error.message}` };
  }
  if (typeof check.count === 'number' && check.count > 0) {
    console.warn('[purge] 复查发现残留行', table, check.count);
    return { count: deleted, error: `${table}: 还剩 ${check.count} 行没删掉（可能被权限策略拦截）` };
  }
  console.info('[purge] 表已清空', table, `删除 ${deleted} 行`);
  return { count: deleted, error: null };
}

/** 列出该用户名下抓拍帧的存储路径 */
async function listFramePaths(userId: string): Promise<{ paths: string[]; error: string | null }> {
  const { data, error } = await supabase.from('session_frames').select('storage_path').eq('user_id', userId);
  if (error) return { paths: [], error: `session_frames 读取: ${error.message}` };
  const rows = Array.isArray(data) ? data : [];
  const paths = rows
    .map((row) => (row as { storage_path?: string | null }).storage_path)
    .filter((p): p is string => typeof p === 'string' && p.length > 0);
  return { paths, error: null };
}

/** 递归列出某个账号目录下的全部对象（问答图片没有入库，只能靠目录扫描兜底） */
async function listPrefixFiles(
  bucket: string,
  prefix: string,
  depth = 0,
): Promise<{ paths: string[]; error: string | null }> {
  if (depth > 3) return { paths: [], error: null };
  const { data, error } = await supabase.storage.from(bucket).list(prefix, { limit: 100 });
  if (error) return { paths: [], error: `账号目录读取: ${error.message}` };
  const rows = Array.isArray(data) ? data : [];
  const out: string[] = [];
  for (const row of rows) {
    const name = typeof (row as { name?: unknown }).name === 'string' ? (row as { name: string }).name : '';
    if (!name) continue;
    const full = `${prefix}/${name}`;
    const isFolder = !(row as { id?: unknown }).id;
    if (isFolder) {
      const sub = await listPrefixFiles(bucket, full, depth + 1);
      if (sub.error) return { paths: out, error: sub.error };
      out.push(...sub.paths);
    } else {
      out.push(full);
    }
  }
  return { paths: out, error: null };
}

/**
 * 云端清空。每步独立执行、独立记账，不会因为第 2 张表失败就放弃后面几张。
 * 只要有一处失败就置 cloudPending，由上层决定「本机先别删，等重试」。
 */
export async function purgeCloudRecords(userId: string): Promise<Partial<PurgeReport>> {
  const errors: string[] = [];
  const out: Partial<PurgeReport> = { cloudSessions: 0, cloudMessages: 0, cloudProgress: 0, cloudFiles: 0 };

  const key = pendingFilesKey(userId);
  const saved = storage.get<string[]>(key, []);
  const listed = await listFramePaths(userId);
  if (listed.error) errors.push(listed.error);
  // 账号目录整层扫描：问答图片、没进索引的抓拍帧都挂在这个前缀下，光靠数据库行删不干净
  const owned = await listPrefixFiles(BUCKET_ID, userId);
  if (owned.error) errors.push(owned.error);
  const paths = Array.from(new Set([...(Array.isArray(saved) ? saved : []), ...listed.paths, ...owned.paths]));
  // 先落盘再删行：行删掉之后就再也查不到这些路径了
  if (paths.length > 0) storage.set(key, paths);
  console.info('[purge] 待删对象清单', paths.length, `（数据库 ${listed.paths.length} / 目录扫描 ${owned.paths.length}）`);

  // 先删对象再删行：老对象的删除策略要靠 session_frames 里的归属记录放行，
  // 行先删掉的话这批对象就再也删不掉了。对象没删成功时行保持不动，重试还能接着删。
  const remaining = storage.get<string[]>(key, []);
  if (remaining.length > 0) {
    const removed = await supabase.storage.from(BUCKET_ID).remove(remaining);
    if (removed.error) {
      // 清单留在本机，下次重试继续删这批对象
      console.warn('[purge] 抓拍帧对象删除失败，清单保留待重试', remaining.length, removed.error.message);
      errors.push(`抓拍帧文件: ${removed.error.message}`);
    } else {
      console.info('[purge] 抓拍帧对象已删除', remaining.length);
      out.cloudFiles = remaining.length;
      storage.remove(key);
    }
  }

  // 录像链路：bass-recordings 私有桶下 {userId}/ 的全部对象（录像 / 独立录音 / 缩略图）。
  // 之前这里完全没覆盖——用户删完数据，录像还躺在云端。
  // 同样遵循"先删对象、再删行"：行删掉后就再也查不到这些路径了。
  const recOwned = await listPrefixFiles(RECORDING_BUCKET, userId);
  if (recOwned.error) errors.push(recOwned.error);
  if (recOwned.paths.length > 0) {
    const removedRec = await supabase.storage.from(RECORDING_BUCKET).remove(recOwned.paths);
    if (removedRec.error) {
      errors.push(`录像文件: ${removedRec.error.message}`);
    } else {
      out.cloudFiles = (out.cloudFiles ?? 0) + recOwned.paths.length;
      console.info('[purge] 录像对象已删除', recOwned.paths.length);
    }
  }

  const frames = await purgeTable('session_frames', userId);
  if (frames.error) errors.push(frames.error);

  const sessions = await purgeTable('practice_sessions', userId);
  if (sessions.error) errors.push(sessions.error);
  else out.cloudSessions = sessions.count;

  const messages = await purgeTable('chat_messages', userId);
  if (messages.error) errors.push(messages.error);
  else out.cloudMessages = messages.count;

  const progress = await purgeTable('user_progress', userId);
  if (progress.error) errors.push(progress.error);
  else out.cloudProgress = progress.count;

  // recording_jobs rows (video analysis jobs) -- was never purged before.
  const jobs = await purgeTable('recording_jobs', userId);
  if (jobs.error) errors.push(jobs.error);

  // live practice runs (cloud copy)
  const live = await purgeTable('live_runs', userId);
  if (live.error) errors.push(live.error);

  out.cloudPending = errors.length > 0;
  out.cloudError = errors.length > 0 ? errors.join('；') : null;
  return out;
}

/** 从本机记录里收集抓拍帧的文件路径，删除记录前先读出来 */
function collectMediaUris(rows: Array<Record<string, unknown>>): string[] {
  const uris: string[] = [];
  const push = (v: unknown) => {
    if (typeof v === 'string' && v.length > 0) uris.push(v);
  };
  const visit = (raw: unknown) => {
    if (typeof raw !== 'string' || raw.length === 0) return;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return;
      for (const item of parsed) {
        if (item && typeof item === 'object') push((item as { frameUri?: unknown }).frameUri);
      }
    } catch {
      // 历史脏数据直接跳过
    }
  };
  for (const row of rows) {
    visit(row.issues_json);
    visit(row.posture_log_json);
  }
  return Array.from(new Set(uris));
}

/**
 * 本机清空：只清当前作用域的行——别的账号在这台设备上的缓存不归「我的数据」管。
 * 记录删掉后再删文件，顺序反过来的话，删文件失败就再也找不到它们了。
 */
export async function purgeLocalRecords(): Promise<{ sessions: number; messages: number; files: number }> {
  const { initDatabase } = await import('./database');
  const db = await initDatabase();
  const uid = getScopeUserId();
  const clause = uid ? 'user_id = ?' : 'user_id IS NULL';
  const params = uid ? [uid] : [];

  const rows = await db.getAllAsync<Record<string, unknown>>(
    `SELECT id, issues_json, posture_log_json FROM practice_sessions WHERE ${clause}`,
    params,
  );
  const list = Array.isArray(rows) ? rows : [];
  const ids = list.map((r) => (typeof r.id === 'string' ? r.id : '')).filter((id) => id.length > 0);
  const media = collectMediaUris(list);

  const countRow = await db.getFirstAsync<{ c: number }>(
    `SELECT COUNT(*) AS c FROM chat_messages WHERE ${clause}`,
    params,
  );
  const messages = typeof countRow?.c === 'number' ? countRow.c : 0;

  await db.withTransactionAsync(async () => {
    if (ids.length > 0) {
      const holes = ids.map(() => '?').join(',');
      await db.runAsync(`DELETE FROM sync_queue WHERE entity_id IN (${holes})`, ids);
    }
    await db.runAsync(`DELETE FROM practice_sessions WHERE ${clause}`, params);
    await db.runAsync(`DELETE FROM chat_messages WHERE ${clause}`, params);
    // live practice runs also belong to "my data"
    await db.runAsync(`DELETE FROM live_runs WHERE ${clause}`, params);
  });

  const { clearDraft } = await import('./practice-draft');
  clearDraft();
  const { clearProgress } = await import('./progress-store');
  clearProgress();

  for (const key of [
    STORAGE_KEYS.postureInferStats,
    STORAGE_KEYS.postureInferSamples,
    STORAGE_KEYS.lastSyncAt,
    STORAGE_KEYS.recordingJobs,
  ]) {
    storage.remove(key);
  }

  // 账号目录里可能有当前记录没引用到的文件（比如没走到报告的录音），整目录一起删
  // 录像/录音产物在缓存目录，不在 accounts/ 下，必须按清单单独删
  const tracked = drainRecordingMedia();
  const files = deleteFiles(media) + deleteFiles(tracked) + deleteScopeMedia(uid ?? 'guest');

  return { sessions: ids.length, messages, files };
}

/**
 * 完整清理。云端有残留时本机保持原样并返回 cloudPending，
 * 用户再点一次就只做云端那部分（每步幂等），删干净后自动继续清本机。
 */
export async function purgeAllRecords(userId: string | null): Promise<PurgeReport> {
  const report: PurgeReport = { ...EMPTY };
  markPurgeInProgress();
  try {
    if (userId) {
      const cloud = await purgeCloudRecords(userId);
      Object.assign(report, cloud);
      if (report.cloudPending) {
        console.warn('[purge] 云端未删干净，本机记录保持不动：', report.cloudError);
        return report;
      }
    }
    const local = await purgeLocalRecords();
    report.localSessions = local.sessions;
    report.localMessages = local.messages;
    report.localFiles = local.files;
    if (!userId) resetGuestOwner();
    console.info(
      `[purge] 完成：本机 ${report.localSessions} 条练习 / ${report.localMessages} 条问答 / ${report.localFiles} 个文件；` +
        `云端 ${report.cloudSessions} 条练习 / ${report.cloudMessages} 条问答 / ${report.cloudProgress} 条进度 / ${report.cloudFiles} 个文件`,
    );
    return report;
  } finally {
    clearPurgeMark();
  }
}