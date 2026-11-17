/**
 * 数据层：**本机 SQLite 优先**，Supabase 仅作尽力而为的同步。
 *
 * 注意 AI 不走这里了：教练对话与姿势点评改由 `services/ai/client.ts` 直连模型
 * （或走阿里云函数代理）。Supabase 的域名在部分网络下解析不到，
 * 走边缘函数会让教练功能整个不可用。
 */
import { supabase, supabaseUrl } from '../supabase/client';
import type { ChatMessage, LessonProgress, PostureLogEntry, PracticeSessionRecord, UserSettings } from '../types/bass';
import { MASTER_THRESHOLD } from '../constants/course-data';
import { STORAGE_KEYS, storage } from '../utils/storage';
import { markSessionSynced, saveSession } from './local-store';
import { aiChat } from './ai/client';
import { CHAT_SYSTEM_PROMPT, METRICS_ONLY_SYSTEM_PROMPT, POSTURE_SYSTEM_PROMPT } from './ai/coach-prompts';

export const BUCKET_ID = 'c9bd7451-8fab-4abe-b48b-e004883e2609';

export async function getCurrentUserId(): Promise<string | null> {
  try {
    const { data } = await supabase.auth.getSession();
    return data.session?.user?.id ?? null;
  } catch {
    return null;
  }
}

export async function ensureSettingsRow(userId: string, settings: UserSettings): Promise<void> {
  const { error } = await supabase.from('user_settings').upsert(
    {
      user_id: userId,
      alert_level: settings.alertLevel,
      voice_on: settings.voiceOn,
      default_bpm: settings.defaultBpm,
      daily_minutes: settings.dailyMinutes,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'user_id' },
  );
  if (error) console.warn('[cloud] 设置同步失败', error.message);
}

export async function fetchCloudSettings(userId: string): Promise<UserSettings | null> {
  const { data, error } = await supabase
    .from('user_settings')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) {
    console.warn('[cloud] 读取设置失败', error.message);
    return null;
  }
  if (!data) return null;
  const row = data as Record<string, unknown>;
  const level = row.alert_level;
  return {
    alertLevel: level === 'severe' || level === 'eager' ? level : 'key',
    voiceOn: row.voice_on !== false,
    defaultBpm: typeof row.default_bpm === 'number' ? row.default_bpm : 60,
    dailyMinutes: typeof row.daily_minutes === 'number' ? row.daily_minutes : 15,
    // 云端 user_settings 尚无检查间隔这两列，以本机设置为准
    postureCheckBeats: 2,
    // 每日提醒是设备本地通知，只存在于本机，不跟云端走
    reminderOn: false,
    reminderHour: 19,
  };
}

/**
 * 把本地抓拍图转成公网可访问 URL，供视觉模型「真看图」。
 * 未登录（无云端写入权限）时上传失败返回 null —— 此时 AI 只能基于文字描述点评，
 * 调用方需在结果里如实标注这一口径。
 */
export async function frameToPublicUrl(
  uri: string,
  marker: string,
  offsetSec: number,
): Promise<string | null> {
  return await uploadFrame(uri, `posture-${marker}`, offsetSec);
}

/** 上传一张抓拍图，返回 public url；失败返回 null（不阻塞主流程） */
export async function uploadFrame(
  uri: string,
  sessionId: string,
  offsetSec: number,
): Promise<string | null> {
  try {
    // 对象路径首段必须是当前账号 ID：存储策略按这段判定归属，别的账号读不到也删不掉
    const userId = await getCurrentUserId();
    if (!userId) {
      console.warn('[cloud] 未登录，跳过抓拍图上传');
      return null;
    }
    const response = await fetch(uri);
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength === 0) return null;
    const path = `${userId}/${sessionId}/${offsetSec}-${Date.now()}.jpg`;
    const { error } = await supabase.storage.from(BUCKET_ID).upload(path, buffer, {
      contentType: 'image/jpeg',
      upsert: false,
    });
    if (error) {
      console.warn('[cloud] 抓拍图上传失败', error.message);
      return null;
    }
    const { data } = supabase.storage.from(BUCKET_ID).getPublicUrl(path);
    return data.publicUrl ?? null;
  } catch (e) {
    console.warn('[cloud] 抓拍图上传异常', e);
    return null;
  }
}

export async function insertSessionFrames(
  sessionId: string,
  userId: string,
  frames: { offsetSec: number; issueType: string; url: string; storagePath: string }[],
): Promise<void> {
  if (frames.length === 0) return;
  const { error } = await supabase.from('session_frames').insert(
    frames.map((f) => ({
      session_id: sessionId,
      user_id: userId,
      offset_sec: f.offsetSec,
      issue_type: f.issueType,
      storage_path: f.storagePath,
      public_url: f.url,
    })),
  );
  if (error) console.warn('[cloud] 抓拍记录写入失败', error.message);
}

export async function fetchSessionFrames(sessionId: string): Promise<Map<number, string>> {
  const map = new Map<number, string>();
  const { data, error } = await supabase
    .from('session_frames')
    .select('offset_sec, public_url')
    .eq('session_id', sessionId)
    .order('offset_sec', { ascending: true });
  if (error) {
    console.warn('[cloud] 读取抓拍记录失败', error.message);
    return map;
  }
  for (const row of (data ?? []) as Array<{ offset_sec: number; public_url: string }>) {
    if (typeof row.offset_sec === 'number' && typeof row.public_url === 'string') {
      map.set(row.offset_sec, row.public_url);
    }
  }
  return map;
}

/** 把一条本地练习记录推到云端；成功返回 true */
export async function syncSession(record: PracticeSessionRecord): Promise<boolean> {
  const userId = await getCurrentUserId();
  if (!userId) return false;

  const payload = {
    id: record.id,
    user_id: userId,
    lesson_id: record.lessonId,
    task_title: record.taskTitle,
    target_bpm: record.targetBpm,
    duration_sec: record.durationSec,
    posture_score: record.postureScore,
    accuracy_score: Math.round(record.accuracyScore),
    rhythm_score: record.rhythmScore == null ? null : Math.round(record.rhythmScore),
    overall_score: record.overallScore == null ? null : Math.round(record.overallScore),
    note_hits: record.noteHits,
    note_total: record.noteTotal,
    avg_offset_ms: record.avgOffsetMs,
    pitch_source: record.pitchSource === 'acoustic' ? 'acoustic' : 'tap',
    note_results_json: (record.noteResults ?? []).slice(-200) as unknown as import('../supabase/types').Json,
    avg_cents_error: record.avgCentsError ?? null,
    judgment_mode: record.judgmentMode === 'continuous' ? 'continuous' : 'window',
    best_streak: record.bestStreak ?? 0,
    perfect_count: record.perfectCount ?? 0,
    posture_log_json: (record.postureLog ?? []).slice(-40) as unknown as import('../supabase/types').Json,
    posture_checks: record.postureChecks ?? 0,
    posture_issues_found: record.postureIssuesFound ?? (record.postureLog ?? []).length,
    posture_major_count: record.postureMajorCount ?? (record.postureLog ?? []).filter((p) => p.severity === 'major').length,
    posture_skipped: record.postureSkipped ?? 0,
    issues: record.issues.map(({ frameUri: _drop, ...rest }) => rest),
    ai_advice: record.aiAdvice,
    advice_status: record.adviceStatus,
    started_at: new Date(record.startedAt).toISOString(),
    ended_at: new Date(record.startedAt + record.durationSec * 1000).toISOString(),
  };

  const { data, error } = await supabase.from('practice_sessions').insert(payload).select('id');
  if (error || !data || data.length === 0) {
    console.warn('[cloud] 练习记录同步失败', error?.message ?? 'RLS 可能拦截了写入');
    return false;
  }

  // 抓拍图：先传文件，再写元数据
  const pending = record.issues.filter((i) => i.frameUri && !i.uploaded);
  if (pending.length > 0) {
    const frames: { offsetSec: number; issueType: string; url: string; storagePath: string }[] = [];
    for (const issue of pending) {
      const url = await uploadFrame(issue.frameUri as string, record.id, issue.t);
      if (!url) continue;
      issue.uploaded = true;
      issue.frameUrl = url;
      frames.push({
        offsetSec: issue.t,
        issueType: issue.type,
        url,
        storagePath: url.split(`/object/${BUCKET_ID}/`)[1] ?? '',
      });
    }
    await insertSessionFrames(record.id, userId, frames);
  }

  await markSessionSynced(record.id);
  await saveSession(record);
  return true;
}

/** 补同步所有历史未同步记录（联网恢复 / 登录后调用） */
export async function flushUnsynced(): Promise<number> {
  const userId = await getCurrentUserId();
  if (!userId) return 0;
  // 正在执行「删除我的数据」：此刻补传会把刚删掉的记录又写回云端
  const { isPurgeInProgress } = await import('./data-purge');
  if (isPurgeInProgress()) return 0;
  const { getUnsyncedSessions } = await import('./local-store');
  const list = await getUnsyncedSessions();
  let ok = 0;
  for (const rec of list) {
    rec.userId = userId;
    if (await syncSession(rec)) ok++;
  }
  if (ok > 0) storage.set(STORAGE_KEYS.lastSyncAt, Date.now());
  return ok;
}

/* ------------------------- 静默补传 ------------------------- */

/** 单飞：同一时刻只允许一个补传在跑，避免点两下并发写同一条记录 */
let quietFlushPromise: Promise<number> | null = null;
/** 两次自动补传之间至少隔这么久，别每次保存都立刻打网络 */
const QUIET_FLUSH_MIN_INTERVAL_MS = 15_000;
let lastQuietFlushAt = 0;

/**
 * 静默补传：把本机还没上传的练习记录推上去。
 *
 * 为什么是 fire-and-forget：
 *   保存练习是本地动作，不该被网络拖住；失败也不该弹错——
 *   用户不关心"后台同步失败了"，他下次打开 App 再补就行。
 *   失败的记录会留在 `practice_sessions.synced = 0` 里，永远不会丢。
 *
 * 触发点：保存练习后、App 启动、从后台回到前台。
 * 手动入口仍在「我的 → 同步未上传记录」（那条走 flushUnsynced，会弹结果）。
 */
export async function syncPendingQuietly(reason: string, force = false): Promise<number> {
  if (quietFlushPromise) return quietFlushPromise;

  const now = Date.now();
  if (!force && now - lastQuietFlushAt < QUIET_FLUSH_MIN_INTERVAL_MS) return 0;
  lastQuietFlushAt = now;

  quietFlushPromise = (async () => {
    try {
      const n = await flushUnsynced();
      if (n > 0) console.info(`[sync] 静默补传 ${n} 条（${reason}）`);
      return n;
    } catch (e) {
      // 网络抖动、后端没起来都走这里：不打扰用户，下次再试
      console.warn('[sync] 静默补传失败，记录留在队列里', reason, e);
      return 0;
    } finally {
      quietFlushPromise = null;
    }
  })();

  return quietFlushPromise;
}

export async function upsertProgress(userId: string, progress: LessonProgress): Promise<void> {
  const { error } = await supabase
    .from('user_progress')
    .upsert(
      {
        user_id: userId,
        lesson_id: progress.lessonId,
        status: progress.status,
        best_score: progress.bestScore,
        practice_count: progress.practiceCount,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id,lesson_id' },
    );
  if (error) console.warn('[cloud] 课程进度同步失败', error.message);
}

export async function fetchCloudProgress(userId: string): Promise<LessonProgress[]> {
  const { data, error } = await supabase.from('user_progress').select('*').eq('user_id', userId);
  if (error) {
    console.warn('[cloud] 读取课程进度失败', error.message);
    return [];
  }
  return ((data ?? []) as Array<Record<string, unknown>>)
    .filter((r) => typeof r.lesson_id === 'string')
    .map((r) => ({
      lessonId: r.lesson_id as string,
      status:
        r.status === 'mastered' || r.status === 'learning' ? (r.status as LessonProgress['status']) : 'todo',
      bestScore: typeof r.best_score === 'number' ? r.best_score : null,
      practiceCount: typeof r.practice_count === 'number' ? r.practice_count : 0,
    }));
}

export async function pullCloudHistory(userId: string): Promise<void> {
  const [sessions, chatRows] = await Promise.all([
    supabase
      .from('practice_sessions')
      .select('*')
      .eq('user_id', userId)
      .order('started_at', { ascending: false })
      .limit(100),
    supabase
      .from('chat_messages')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: true })
      .limit(100),
  ]);

  if (sessions.error) console.warn('[cloud] 拉取练习记录失败', sessions.error.message);
  const local = await import('./local-store');
  for (const raw of (sessions.data ?? []) as Array<Record<string, unknown>>) {
    const id = typeof raw.id === 'string' ? raw.id : '';
    if (!id) continue;
    const issuesRaw = raw.issues;
    const issues = Array.isArray(issuesRaw) ? issuesRaw : [];
    await local.saveSession({
      id,
      userId,
      lessonId: typeof raw.lesson_id === 'string' ? raw.lesson_id : null,
      taskTitle: typeof raw.task_title === 'string' ? raw.task_title : '自由练习',
      targetBpm: Number(raw.target_bpm) || 60,
      durationSec: Number(raw.duration_sec) || 0,
      postureScore: raw.posture_score == null ? null : Number(raw.posture_score),
      postureLog: Array.isArray(raw.posture_log_json) ? (raw.posture_log_json as PostureLogEntry[]) : [],
      postureChecks: Number(raw.posture_checks) || 0,
      postureIssuesFound: Number(raw.posture_issues_found) || 0,
      postureMajorCount: Number(raw.posture_major_count) || 0,
      postureSkipped: Number(raw.posture_skipped) || 0,
      accuracyScore: Number(raw.accuracy_score) || 0,
      rhythmScore: Number(raw.rhythm_score) || 0,
      overallScore: Number(raw.overall_score) || 0,
      noteHits: Number(raw.note_hits) || 0,
      noteTotal: Number(raw.note_total) || 0,
      avgOffsetMs: Number(raw.avg_offset_ms) || 0,
      offsetStdMs: 0,
      pitchSource: raw.pitch_source === 'acoustic' ? 'acoustic' : 'tap',
      noteResults: Array.isArray(raw.note_results_json) ? (raw.note_results_json as PracticeSessionRecord['noteResults']) : [],
      avgCentsError: Number(raw.avg_cents_error) || 0,
      issues: issues as PracticeSessionRecord['issues'],
      cameraAvailable: true,
      aiAdvice: typeof raw.ai_advice === 'string' ? raw.ai_advice : null,
      adviceStatus: 'done',
      synced: true,
      startedAt: raw.started_at ? new Date(raw.started_at as string).getTime() : Date.now(),
    });
  }

  if (chatRows.error) console.warn('[cloud] 拉取问答历史失败', chatRows.error.message);
  for (const raw of (chatRows.data ?? []) as Array<Record<string, unknown>>) {
    const id = typeof raw.id === 'string' ? raw.id : '';
    if (!id) continue;
    await local.saveChatMessage(
      {
        id,
        role: raw.role === 'assistant' ? 'assistant' : 'user',
        content: typeof raw.content === 'string' ? raw.content : '',
        imageUrl: typeof raw.image_url === 'string' ? raw.image_url : null,
        createdAt: raw.created_at ? new Date(raw.created_at as string).getTime() : Date.now(),
      },
      userId,
    );
  }
  storage.set(STORAGE_KEYS.lastSyncAt, Date.now());
}

export async function pushChatMessage(message: ChatMessage, userId: string): Promise<void> {
  const { error } = await supabase
    .from('chat_messages')
    .insert({
      user_id: userId,
      role: message.role,
      content: message.content,
      image_url: message.imageUrl ?? null,
    });
  if (error) console.warn('[cloud] 问答记录同步失败', error.message);
}

/* ---------------- AI（直连模型 / 阿里云代理） ---------------- */

/**
 * 调用教练 AI。
 *
 * 【原来是走 Supabase 边缘函数的】`fetch(${supabaseUrl}/functions/v1/bass-coach-ai)`。
 * 但 Supabase 的域名在国内解析不到，教练对话就整个不可用 —— 用户看到的是"发消息没反应"。
 * 现在改走 `aiChat`：配了 key 就直连模型，配了代理地址就走阿里云函数。
 *
 * 两条路都不通时返回 null，调用方按"未完成"处理（不编造回答）。
 */
async function callCoachAI(body: Record<string, unknown>, timeoutMs = 25_000): Promise<string | null> {
  // 姿势点评：把量化数据当用户输入，图片走 images
  if (body.mode === 'posture') {
    const metrics = (body.metrics ?? {}) as Record<string, unknown>;
    const imageUrl = typeof body.imageUrl === 'string' ? body.imageUrl : '';
    /*
     * 有图用 POSTURE（能看手型）；没图必须用 METRICS_ONLY。
     * 练习过程本来就不开摄像头 —— 用 POSTURE 会让模型凭空编"左手怎样、坐姿怎样"。
     */
    const reply = await aiChat({
      system: imageUrl ? POSTURE_SYSTEM_PROMPT : METRICS_ONLY_SYSTEM_PROMPT,
      userText: imageUrl
        ? `本次练习的量化数据：\n${JSON.stringify(metrics, null, 2)}`
        : `本次练习的量化数据（没有照片，只能看数字）：\n${JSON.stringify(metrics, null, 2)}`,
      images: imageUrl ? [imageUrl] : [],
      timeoutMs,
    });
    return reply.ok ? reply.text : null;
  }

  // 对话：最后一条当本轮提问，之前的作为 history 传进去（保留多轮上下文）
  const rawMessages = Array.isArray(body.messages) ? (body.messages as Array<{ role: 'user' | 'assistant'; content: string }>) : [];
  const history = rawMessages.slice(0, -1);
  const last = rawMessages[rawMessages.length - 1];
  const imageUrl = typeof body.imageUrl === 'string' ? body.imageUrl : '';

  const reply = await aiChat({
    system: CHAT_SYSTEM_PROMPT,
    userText: last?.content ?? '',
    images: imageUrl ? [imageUrl] : [],
    history: history.length > 0 ? history : undefined,
    timeoutMs,
  });
  return reply.ok ? reply.text : null;
}

export interface PostureAdvice {
  leftHand: string;
  rightHand: string;
  body: string;
  severity: 'none' | 'minor' | 'major';
  advice: string[];
  encourage: string;
  nextDrill: string;
  /** 这次是否真的看了照片（false 时手型三句话必然为空，界面不该显示"手型"标签） */
  sawImage: boolean;
}

function extractJson(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : trimmed.slice(trimmed.indexOf('{'), trimmed.lastIndexOf('}') + 1);
  try {
    const parsed = JSON.parse(candidate) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function str(v: unknown, fallback = ''): string {
  return typeof v === 'string' && v.trim() ? v.trim() : fallback;
}

export function parsePostureAdvice(raw: string | null): PostureAdvice | null {
  if (!raw) return null;
  const obj = extractJson(raw);
  if (!obj) return null;

  const hasPosture = Boolean(obj.posture && typeof obj.posture === 'object');
  const posture = (hasPosture ? obj.posture : {}) as Record<string, unknown>;
  const sev = str(posture.severity, 'none');
  const adviceRaw = Array.isArray(obj.advice) ? obj.advice : [];

  /*
   * 关键：**没有 posture 字段时，手型三句话一律留空**。
   * 以前这里写的是"画面中未能看清左手按弦"这类兜底文案 ——
   * 在"本来就没照片"的场景下，这句话会被当作一条观察显示给用户，
   * 看起来像 AI 真的看了画面、只是没看清。空字符串表示"这次没有这项"。
   */
  return {
    leftHand: hasPosture ? str(posture.leftHand) : '',
    rightHand: hasPosture ? str(posture.rightHand) : '',
    body: hasPosture ? str(posture.body) : '',
    severity: sev === 'major' ? 'major' : sev === 'minor' ? 'minor' : 'none',
    advice: adviceRaw.filter((a): a is string => typeof a === 'string' && a.trim().length > 0).slice(0, 3),
    encourage: str(obj.encourage, '继续保持，稳比快重要。'),
    nextDrill: str(obj.nextDrill, ''),
    // 新增：这次是不是真的看了画面（report 据此决定要不要显示"手型"那一行）
    sawImage: hasPosture,
  };
}

/** 复盘阶段：结合抓拍图与量化数据生成点评 */
export async function requestPostureReview(
  metrics: Record<string, unknown>,
  imageUrl?: string | null,
): Promise<PostureAdvice | null> {
  const content = await callCoachAI({ mode: 'posture', metrics, imageUrl: imageUrl ?? null });
  return parsePostureAdvice(content);
}

export async function requestCoachChat(
  history: Array<{ role: 'user' | 'assistant'; content: string }>,
): Promise<string | null> {
  return await callCoachAI({ mode: 'chat', messages: history });
}

export async function requestCoachChatWithImage(
  question: string,
  imageUrl: string,
): Promise<string | null> {
  return await callCoachAI({
    mode: 'chat',
    messages: [{ role: 'user', content: `请看我这张练琴照片并回答：${question}` }],
    imageUrl,
  });
}

export { MASTER_THRESHOLD };
