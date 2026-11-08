/**
 * 本地练习数据层（SQLite）：陪练记录、问答历史、同步队列。
 * 未登录时数据同样落本地，登录后补同步到云端。
 */
import { initDatabase } from './database';
import { getScopeUserId } from './account-scope';
import type { ChatMessage, NoteResult, PostureLogEntry, PracticeIssue, PracticeSessionRecord } from '../types/bass';
import type { PostureCheckRecord, PosturePromptProfile, PostureRegion } from '../types/posture';

type SessionRow = {
  id: string;
  user_id: string | null;
  lesson_id: string | null;
  task_title: string;
  target_bpm: number;
  duration_sec: number;
  posture_score: number | null;
  accuracy_score: number | null;
  rhythm_score: number | null;
  overall_score: number | null;
  note_hits: number;
  note_total: number;
  avg_offset_ms: number | null;
  offset_std_ms: number | null;
  issues_json: string | null;
  camera_available: number;
  ai_advice: string | null;
  advice_status: string;
  synced: number;
  started_at: number;
  pitch_source?: string | null;
  note_results_json?: string | null;
  avg_cents_error?: number | null;
  judgment_mode?: string | null;
  best_streak?: number | null;
  perfect_count?: number | null;
  posture_log_json?: string | null;
  posture_checks?: number | null;
  posture_issues_found?: number | null;
  posture_major_count?: number | null;
  posture_skipped?: number | null;
  posture_checks_json?: string | null;
  verify_latency_p50?: number | null;
  verify_latency_p95?: number | null;
};

type ChatRow = { id: string; role: string; content: string; image_url: string | null; created_at: number; user_id?: string | null };

function parseIssues(raw: string | null): PracticeIssue[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((it): it is PracticeIssue => {
      if (!it || typeof it !== 'object') return false;
      const v = it as Record<string, unknown>;
      return typeof v.t === 'number' && typeof v.type === 'string' && typeof v.label === 'string';
    });
  } catch {
    return [];
  }
}

function parseNoteResults(raw: string | null | undefined): NoteResult[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((it): it is NoteResult => {
      if (!it || typeof it !== 'object') return false;
      const v = it as Record<string, unknown>;
      return (
        typeof v.loop === 'number' &&
        typeof v.step === 'number' &&
        typeof v.expectedMidi === 'number' &&
        typeof v.verdict === 'string'
      );
    });
  } catch {
    return [];
  }
}

function parsePostureLog(raw: string | null | undefined): PostureLogEntry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((it): it is PostureLogEntry => {
      if (!it || typeof it !== 'object') return false;
      const v = it as Record<string, unknown>;
      return (
        typeof v.t === 'number' &&
        typeof v.part === 'string' &&
        typeof v.severity === 'string' &&
        typeof v.label === 'string'
      );
    });
  } catch {
    return [];
  }
}

function parsePostureChecks(raw: string | null | undefined): PostureCheckRecord[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((it): it is PostureCheckRecord => {
      if (!it || typeof it !== 'object') return false;
      const v = it as Record<string, unknown>;
      return (
        typeof v.id === 'string' &&
        typeof v.issueType === 'string' &&
        typeof v.region === 'string' &&
        typeof v.candidateCode === 'string' &&
        typeof v.confidence === 'number' &&
        typeof v.unclear === 'boolean'
      );
    });
  } catch {
    return [];
  }
}

function mapSession(row: SessionRow): PracticeSessionRecord {
  const noteResults = parseNoteResults(row.note_results_json ?? null);
  const postureLog = parsePostureLog(row.posture_log_json);
  return {
    id: row.id,
    userId: row.user_id ?? null,
    lessonId: row.lesson_id ?? null,
    taskTitle: row.task_title ?? '自由练习',
    targetBpm: Number(row.target_bpm) || 60,
    durationSec: Number(row.duration_sec) || 0,
    // 旧版扣分制姿势分：新版记录该列为 null，仅历史数据仍有值
    postureScore: row.posture_score == null ? null : Number(row.posture_score),
    postureLog,
    postureChecks: Number(row.posture_checks) || 0,
    postureIssuesFound: Number(row.posture_issues_found) || postureLog.length,
    postureMajorCount: Number(row.posture_major_count) || postureLog.filter((p) => p.severity === 'major').length,
    postureSkipped: Number(row.posture_skipped) || 0,
    postureChecksLog: parsePostureChecks(row.posture_checks_json).map((c) => ({
      ...c,
      region: c.region as PostureRegion,
      promptProfile: c.promptProfile as PosturePromptProfile,
    })),
    verifyLatencyP50: Number(row.verify_latency_p50) || 0,
    verifyLatencyP95: Number(row.verify_latency_p95) || 0,
    accuracyScore: Number(row.accuracy_score) || 0,
    rhythmScore: row.rhythm_score == null ? null : Number(row.rhythm_score),
    overallScore: row.overall_score == null ? null : Number(row.overall_score),
    noteHits: Number(row.note_hits) || 0,
    noteTotal: Number(row.note_total) || 0,
    avgOffsetMs: row.avg_offset_ms == null ? null : Number(row.avg_offset_ms),
    offsetStdMs: row.offset_std_ms == null ? 0 : Number(row.offset_std_ms),
    issues: parseIssues(row.issues_json ?? null),
    cameraAvailable: row.camera_available !== 0,
    pitchSource: row.pitch_source === 'acoustic' ? 'acoustic' : 'tap',
    noteResults,
    avgCentsError: row.avg_cents_error == null ? null : Number(row.avg_cents_error),
    // 历史记录没有该列时按旧口径（按拍窗口）解读，避免与新模式数据混淆
    judgmentMode: row.judgment_mode === 'continuous' ? 'continuous' : 'window',
    bestStreak: Number(row.best_streak) || 0,
    perfectCount: Number(row.perfect_count) || 0,
    aiAdvice: row.ai_advice ?? null,
    adviceStatus:
      row.advice_status === 'done' || row.advice_status === 'failed' ? row.advice_status : 'pending',
    synced: row.synced === 1,
    startedAt: Number(row.started_at) || Date.now(),
  };
}

/**
 * 本机记录的账号作用域条件：登录后只看自己的行，未登录只看游客行（user_id 为空）。
 * 未登录时用 IS NULL 而不是 'guest'，是为了让老版本留下的记录仍然可见。
 */
function scopeWhere(column = 'user_id'): { clause: string; params: (string | number)[] } {
  const uid = getScopeUserId();
  return uid ? { clause: `${column} = ?`, params: [uid] } : { clause: `${column} IS NULL`, params: [] };
}

export async function saveSession(record: PracticeSessionRecord): Promise<void> {
  const db = await initDatabase();
  await db.runAsync(
    `INSERT INTO practice_sessions (
      id, user_id, lesson_id, task_title, target_bpm, duration_sec,
      posture_score, accuracy_score, rhythm_score, overall_score,
      note_hits, note_total, avg_offset_ms, offset_std_ms, issues_json,
      camera_available, ai_advice, advice_status, synced, started_at,
      pitch_source, note_results_json, avg_cents_error,
      judgment_mode, best_streak, perfect_count,
      posture_log_json, posture_checks, posture_issues_found, posture_major_count, posture_skipped,
      posture_checks_json, verify_latency_p50, verify_latency_p95
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET
      posture_score=excluded.posture_score,
      accuracy_score=excluded.accuracy_score,
      rhythm_score=excluded.rhythm_score,
      overall_score=excluded.overall_score,
      issues_json=excluded.issues_json,
      ai_advice=excluded.ai_advice,
      advice_status=excluded.advice_status,
      synced=excluded.synced,
      pitch_source=excluded.pitch_source,
      note_results_json=excluded.note_results_json,
      avg_cents_error=excluded.avg_cents_error,
      judgment_mode=excluded.judgment_mode,
      best_streak=excluded.best_streak,
      perfect_count=excluded.perfect_count,
      posture_log_json=excluded.posture_log_json,
      posture_checks=excluded.posture_checks,
      posture_issues_found=excluded.posture_issues_found,
      posture_major_count=excluded.posture_major_count,
      posture_skipped=excluded.posture_skipped,
      posture_checks_json=excluded.posture_checks_json,
      verify_latency_p50=excluded.verify_latency_p50,
      verify_latency_p95=excluded.verify_latency_p95`,
    [
      record.id,
      record.userId,
      record.lessonId,
      record.taskTitle,
      record.targetBpm,
      record.durationSec,
      // 新版不再产出扣分制姿势分：有历史值才写，否则留 null
      record.postureScore ?? null,
      record.accuracyScore,
      record.rhythmScore,
      record.overallScore,
      record.noteHits,
      record.noteTotal,
      record.avgOffsetMs,
      record.offsetStdMs,
      JSON.stringify(record.issues.slice(0, 40)),
      record.cameraAvailable ? 1 : 0,
      record.aiAdvice,
      record.adviceStatus,
      record.synced ? 1 : 0,
      record.startedAt,
      record.pitchSource === 'acoustic' ? 'acoustic' : 'tap',
      JSON.stringify((record.noteResults ?? []).slice(-200)),
      record.avgCentsError ?? null,
      record.judgmentMode === 'continuous' ? 'continuous' : 'window',
      record.bestStreak ?? 0,
      record.perfectCount ?? 0,
      JSON.stringify((record.postureLog ?? []).slice(-40)),
      record.postureChecks ?? 0,
      record.postureIssuesFound ?? (record.postureLog ?? []).length,
      record.postureMajorCount ?? (record.postureLog ?? []).filter((p) => p.severity === 'major').length,
      record.postureSkipped ?? 0,
      JSON.stringify((record.postureChecksLog ?? []).slice(-40)),
      record.verifyLatencyP50 ?? 0,
      record.verifyLatencyP95 ?? 0,
    ],
  );
}

export async function listSessions(limit = 60): Promise<PracticeSessionRecord[]> {
  const db = await initDatabase();
  const scope = scopeWhere();
  const rows = await db.getAllAsync<SessionRow>(
    `SELECT * FROM practice_sessions WHERE ${scope.clause} ORDER BY started_at DESC LIMIT ?`,
    [...scope.params, limit],
  );
  return (Array.isArray(rows) ? rows : []).map(mapSession);
}

export async function getSession(id: string): Promise<PracticeSessionRecord | null> {
  const db = await initDatabase();
  const row = await db.getFirstAsync<SessionRow>('SELECT * FROM practice_sessions WHERE id = ?', [id]);
  return row ? mapSession(row) : null;
}

/**
 * 同一课、上一次练习记录（复盘页「和上次比」用）。
 * 只按 lesson_id 匹配：拿别的课当参照物没有意义。
 */
export async function getPreviousSession(
  lessonId: string,
  beforeStartedAt: number,
): Promise<PracticeSessionRecord | null> {
  const db = await initDatabase();
  const scope = scopeWhere();
  const row = await db.getFirstAsync<SessionRow>(
    `SELECT * FROM practice_sessions WHERE lesson_id = ? AND started_at < ? AND ${scope.clause} ORDER BY started_at DESC LIMIT 1`,
    [lessonId, beforeStartedAt, ...scope.params],
  );
  return row ? mapSession(row) : null;
}

export async function updateSessionAdvice(
  id: string,
  advice: string | null,
  status: 'pending' | 'done' | 'failed',
): Promise<void> {
  const db = await initDatabase();
  await db.runAsync('UPDATE practice_sessions SET ai_advice = ?, advice_status = ? WHERE id = ?', [
    advice,
    status,
    id,
  ]);
}

export async function markSessionSynced(id: string): Promise<void> {
  const db = await initDatabase();
  await db.runAsync('UPDATE practice_sessions SET synced = 1 WHERE id = ?', [id]);
}

/**
 * 待上传记录：只取属于当前作用域的行。
 * 已登录时额外带上游客行——它们是这台设备上登录前练的，归当前账号。
 */
export async function getUnsyncedSessions(): Promise<PracticeSessionRecord[]> {
  const db = await initDatabase();
  const uid = getScopeUserId();
  const rows = uid
    ? await db.getAllAsync<SessionRow>(
        'SELECT * FROM practice_sessions WHERE synced = 0 AND (user_id = ? OR user_id IS NULL) ORDER BY started_at ASC LIMIT 50',
        [uid],
      )
    : await db.getAllAsync<SessionRow>(
        'SELECT * FROM practice_sessions WHERE synced = 0 AND user_id IS NULL ORDER BY started_at ASC LIMIT 50',
      );
  return (Array.isArray(rows) ? rows : []).map(mapSession);
}

/**
 * 登录瞬间把游客记录归入该账号：练习记录与问答历史都改到该 user_id 名下。
 * 只改 user_id 为空的行，不会碰到其他账号的数据。
 */
export async function claimGuestLocalRecords(userId: string): Promise<void> {
  const db = await initDatabase();
  await db.runAsync('UPDATE practice_sessions SET user_id = ? WHERE user_id IS NULL', [userId]);
  await db.runAsync('UPDATE chat_messages SET user_id = ? WHERE user_id IS NULL', [userId]);
}

export async function saveChatMessage(message: ChatMessage, userId?: string | null): Promise<void> {
  const db = await initDatabase();
  const owner = userId === undefined ? getScopeUserId() : userId;
  await db.runAsync(
    `INSERT INTO chat_messages (id, role, content, image_url, created_at, user_id) VALUES (?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET content = excluded.content, image_url = excluded.image_url,
       user_id = COALESCE(chat_messages.user_id, excluded.user_id)`,
    [message.id, message.role, message.content, message.imageUrl ?? null, message.createdAt, owner],
  );
}

export async function listChatMessages(limit = 40): Promise<ChatMessage[]> {
  const db = await initDatabase();
  const scope = scopeWhere();
  const rows = await db.getAllAsync<ChatRow>(
    `SELECT * FROM chat_messages WHERE ${scope.clause} ORDER BY created_at DESC LIMIT ?`,
    [...scope.params, limit],
  );
  const list = (Array.isArray(rows) ? rows : []).map((r) => ({
    id: r.id,
    role: r.role === 'assistant' ? ('assistant' as const) : ('user' as const),
    content: typeof r.content === 'string' ? r.content : '',
    imageUrl: r.image_url ?? null,
    createdAt: Number(r.created_at) || Date.now(),
  }));
  return list.reverse();
}

/** 今日是否已有效打卡（单次满 5 分钟） */
export async function hasCheckedInToday(): Promise<boolean> {
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const db = await initDatabase();
  const scope = scopeWhere();
  const row = await db.getFirstAsync<{ c: number }>(
    `SELECT COUNT(*) AS c FROM practice_sessions WHERE started_at >= ? AND duration_sec >= 300 AND ${scope.clause}`,
    [startOfDay.getTime(), ...scope.params],
  );
  return (Number(row?.c) || 0) > 0;
}
