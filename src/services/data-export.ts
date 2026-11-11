/**
 * 把本机数据导成一个 JSON 文件并调起系统分享。
 *
 * 为什么需要它：静默补传要等后端建好才生效，而测试可能更早就开始。
 * 有了导出，测试者练完直接发你一个文件，不依赖网络、不依赖登录、不依赖 Supabase。
 *
 * 导出的范围就是这台设备上该账号的数据：练习记录、实时练习结果、课程进度。
 * 不包含音视频文件（太大），也不包含抓拍图。
 */
import * as Sharing from 'expo-sharing';
import * as LegacyFileSystem from 'expo-file-system/legacy';
import { initDatabase } from './database';
import { getScopeUserId } from './account-scope';

export type ExportCounts = {
  sessions: number;
  liveRuns: number;
  progress: number;
};

export type ExportResult =
  | { ok: true; uri: string; counts: ExportCounts }
  | { ok: false; message: string };

/** 收集本机数据，返回可直接写盘的对象 */
export async function collectLocalExport(): Promise<{ payload: unknown; counts: ExportCounts }> {
  const db = await initDatabase();
  const uid = getScopeUserId();
  const clause = uid ? 'user_id = ?' : 'user_id IS NULL';
  const params = uid ? [uid] : [];

  const sessions = await db.getAllAsync<Record<string, unknown>>(
    `SELECT * FROM practice_sessions WHERE ${clause} ORDER BY started_at DESC`,
    params,
  );
  const liveRuns = await db.getAllAsync<Record<string, unknown>>(
    `SELECT * FROM live_runs WHERE ${clause} ORDER BY created_at DESC`,
    params,
  );
  const progress = await db.getAllAsync<Record<string, unknown>>(
    `SELECT * FROM user_progress WHERE ${clause}`,
    params,
  ).catch(() => [] as Record<string, unknown>[]);

  const counts: ExportCounts = {
    sessions: Array.isArray(sessions) ? sessions.length : 0,
    liveRuns: Array.isArray(liveRuns) ? liveRuns.length : 0,
    progress: Array.isArray(progress) ? progress.length : 0,
  };

  return {
    counts,
    payload: {
      app: 'doro-bass-assistant',
      // 导出时间用 ISO，方便在电脑上按时间排序、也避免时区歧义
      exportedAt: new Date().toISOString(),
      schemaVersion: 1,
      scopeUserId: uid,
      counts,
      sessions,
      liveRuns,
      progress,
    },
  };
}

/**
 * 导出并调起系统分享。
 *
 * 失败一律返回 message 而不是抛异常——这是个人资料收集功能，
 * 出错时给一句能看懂的话，比让页面崩掉有用。
 */
export async function exportAndShareLocalData(): Promise<ExportResult> {
  try {
    const { payload, counts } = await collectLocalExport();

    if (counts.sessions === 0 && counts.liveRuns === 0) {
      return { ok: false, message: '本机还没有练习记录，先练一次再导出。' };
    }

    const dir = LegacyFileSystem.cacheDirectory ?? '';
    if (!dir) return { ok: false, message: '拿不到缓存目录，无法导出。' };
    const uri = `${dir.endsWith('/') ? dir : `${dir}/`}doro-export-${Date.now()}.json`;

    await LegacyFileSystem.writeAsStringAsync(uri, JSON.stringify(payload, null, 2), {
      encoding: LegacyFileSystem.EncodingType.UTF8,
    });

    const canShare = await Sharing.isAvailableAsync().catch(() => false);
    if (!canShare) {
      // 没有分享能力时也把路径告诉用户，至少能通过文件管理器找到
      return { ok: false, message: `已生成文件，但这台设备不支持分享：\n${uri}` };
    }

    await Sharing.shareAsync(uri, {
      mimeType: 'application/json',
      dialogTitle: '导出练习数据',
      UTI: 'public.json',
    });

    return { ok: true, uri, counts };
  } catch (e) {
    console.warn('[export] 导出失败', e);
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}
