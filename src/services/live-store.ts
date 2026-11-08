/**
 * 实时练习结果的本地存储。
 *
 * 单独一张 `live_runs` 表，不写进 `practice_sessions`：
 * 后者的口径建立在固定节拍网格上（按拍判命中/节奏），而实时练习是"跟着用户走"，
 * 中断段不计入节奏。两套口径混在一张表里，报告必然互相污染。
 *
 * 报告读的就是这张表：最后一次命中率、中断次数、反复错的位置、每段尝试的明细。
 */
import { initDatabase } from './database';
import { getScopeUserId } from './account-scope';
import { supabase } from '../supabase/client';
import { getCurrentUserId } from './cloud';
import type { Attempt } from './recording/live-run';

export type LiveRunRecord = {
  id: string;
  userId: string | null;
  lessonId: string | null;
  taskTitle: string;
  bpm: number;
  durationSec: number;
  interruptions: number;
  attemptCount: number;
  lastAccuracy: number | null;
  /** 反复出错的位置（绝对音符序号，0-based） */
  repeatPositions: number[];
  attempts: Attempt[];
  createdAt: number;
};

type LiveRunRow = {
  id: string;
  user_id: string | null;
  lesson_id: string | null;
  task_title: string;
  bpm: number;
  duration_sec: number;
  interruptions: number;
  attempt_count: number;
  last_accuracy: number | null;
  repeat_positions_json: string;
  attempts_json: string;
  created_at: number;
};

function parseNumberArray(raw: string | null): number[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
      : [];
  } catch {
    return [];
  }
}

function parseAttempts(raw: string | null): Attempt[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((it): it is Attempt => {
      if (!it || typeof it !== 'object') return false;
      const v = it as Record<string, unknown>;
      return typeof v.seq === 'number' && Array.isArray(v.results);
    });
  } catch {
    return [];
  }
}

function mapRow(row: LiveRunRow): LiveRunRecord {
  return {
    id: row.id,
    userId: row.user_id ?? null,
    lessonId: row.lesson_id ?? null,
    taskTitle: row.task_title ?? '实时练习',
    bpm: Number(row.bpm) || 70,
    durationSec: Number(row.duration_sec) || 0,
    interruptions: Number(row.interruptions) || 0,
    attemptCount: Number(row.attempt_count) || 0,
    lastAccuracy: row.last_accuracy == null ? null : Number(row.last_accuracy),
    repeatPositions: parseNumberArray(row.repeat_positions_json),
    attempts: parseAttempts(row.attempts_json),
    createdAt: Number(row.created_at) || Date.now(),
  };
}

export function newLiveRunId(): string {
  return `lr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export async function saveLiveRun(record: LiveRunRecord): Promise<void> {
  const db = await initDatabase();
  await db.runAsync(
    `INSERT INTO live_runs (
       id, user_id, lesson_id, task_title, bpm, duration_sec,
       interruptions, attempt_count, last_accuracy,
       repeat_positions_json, attempts_json, created_at
     ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET
       duration_sec=excluded.duration_sec,
       interruptions=excluded.interruptions,
       attempt_count=excluded.attempt_count,
       last_accuracy=excluded.last_accuracy,
       repeat_positions_json=excluded.repeat_positions_json,
       attempts_json=excluded.attempts_json`,
    [
      record.id,
      record.userId,
      record.lessonId,
      record.taskTitle,
      record.bpm,
      record.durationSec,
      record.interruptions,
      record.attemptCount,
      record.lastAccuracy,
      JSON.stringify(record.repeatPositions),
      // 只留最近 20 段，避免单行膨胀
      JSON.stringify(record.attempts.slice(-20)),
      record.createdAt,
    ],
  );

  // 尽力而为地存一份到云端：未登录或失败都不影响本机报告
  void syncLiveRunToCloud(record);
}

export async function getLiveRun(id: string): Promise<LiveRunRecord | null> {
  const db = await initDatabase();
  const row = await db.getFirstAsync<LiveRunRow>('SELECT * FROM live_runs WHERE id = ?', [id]);
  if (row) return mapRow(row);
  // 本机没有就去云端捞一次（换设备/重装后的第一跳）
  return await fetchLiveRunFromCloud(id);
}

/* ------------------------- 云端同步 ------------------------- */

type CloudLiveRunRow = {
  id: string;
  user_id: string;
  lesson_id: string | null;
  task_title: string;
  bpm: number;
  duration_sec: number;
  interruptions: number;
  attempt_count: number;
  last_accuracy: number | null;
  repeat_positions_json: unknown;
  attempts_json: unknown;
  created_at: string | null;
};

/**
 * `live_runs` 是本期新增的表，平台生成的 Database 类型尚未包含它。
 * 这里只放宽类型，仍然用平台 client（鉴权与 RLS 一样生效）。
 */
function liveRunsTable() {
  const client = supabase as unknown as { from: (table: string) => any };
  return client.from('live_runs');
}

function jsonArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value) as unknown;
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function mapCloudRow(row: CloudLiveRunRow): LiveRunRecord {
  const positions = jsonArray(row.repeat_positions_json).filter(
    (v): v is number => typeof v === 'number' && Number.isFinite(v),
  );
  const attempts = jsonArray(row.attempts_json).filter(
    (it): it is Attempt => Boolean(it) && typeof it === 'object' && Array.isArray((it as Attempt).results),
  );
  return {
    id: row.id,
    userId: row.user_id,
    lessonId: row.lesson_id,
    taskTitle: row.task_title ?? '实时练习',
    bpm: Number(row.bpm) || 70,
    durationSec: Number(row.duration_sec) || 0,
    interruptions: Number(row.interruptions) || 0,
    attemptCount: Number(row.attempt_count) || 0,
    lastAccuracy: row.last_accuracy == null ? null : Number(row.last_accuracy),
    repeatPositions: positions,
    attempts,
    createdAt: row.created_at ? Date.parse(row.created_at) || Date.now() : Date.now(),
  };
}

/**
 * 把一条实时练习推到云端。
 *
 * 刻意做成**尽力而为**：失败只记日志，不重试、不排队。
 * 理由：这条数据是"练完看一眼"的复盘，丢一次不比卡住练习重要；
 * 而引入队列会让 data-purge 多一处分叉（没同步成功的行删不删？），代价更大。
 */
export async function syncLiveRunToCloud(record: LiveRunRecord): Promise<boolean> {
  try {
    const userId = await getCurrentUserId();
    if (!userId) return false;
    const { error } = await liveRunsTable().upsert(
      {
        id: record.id,
        user_id: userId,
        lesson_id: record.lessonId,
        task_title: record.taskTitle,
        bpm: record.bpm,
        duration_sec: record.durationSec,
        interruptions: record.interruptions,
        attempt_count: record.attemptCount,
        last_accuracy: record.lastAccuracy,
        repeat_positions_json: record.repeatPositions,
        attempts_json: record.attempts.slice(-20),
        created_at: new Date(record.createdAt).toISOString(),
      },
      { onConflict: 'id' },
    );
    if (error) {
      console.warn('[live] 云端同步失败', error.message);
      return false;
    }
    return true;
  } catch (e) {
    console.warn('[live] 云端同步异常', e);
    return false;
  }
}

export async function fetchLiveRunFromCloud(id: string): Promise<LiveRunRecord | null> {
  try {
    const userId = await getCurrentUserId();
    if (!userId) return null;
    const { data, error } = await liveRunsTable().select('*').eq('id', id).maybeSingle();
    if (error || !data) return null;
    return mapCloudRow(data as CloudLiveRunRow);
  } catch (e) {
    console.warn('[live] 云端读取异常', e);
    return null;
  }
}

/** 云端历史（跨设备）：只取摘要字段，attempts 一并带回来用于报告 */
export async function fetchLiveRunsFromCloud(limit = 20): Promise<LiveRunRecord[]> {
  try {
    const userId = await getCurrentUserId();
    if (!userId) return [];
    const { data, error } = await liveRunsTable()
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error || !Array.isArray(data)) return [];
    return (data as CloudLiveRunRow[]).map(mapCloudRow);
  } catch (e) {
    console.warn('[live] 云端列表异常', e);
    return [];
  }
}

export async function listLiveRuns(limit = 20): Promise<LiveRunRecord[]> {
  const db = await initDatabase();
  const uid = getScopeUserId();
  const rows = uid
    ? await db.getAllAsync<LiveRunRow>(
        'SELECT * FROM live_runs WHERE user_id = ? ORDER BY created_at DESC LIMIT ?',
        [uid, limit],
      )
    : await db.getAllAsync<LiveRunRow>(
        'SELECT * FROM live_runs WHERE user_id IS NULL ORDER BY created_at DESC LIMIT ?',
        [limit],
      );
  return (Array.isArray(rows) ? rows : []).map(mapRow);
}
