/**
 * 录像文件上传（私有存储）。
 *
 * 与抓拍图不同，录像**不能**放公开桶、**不能**用 getPublicUrl：
 * 上传到私有 bucket `bass-recordings`，播放地址一律走 createSignedUrl。
 *
 * 能力边界（如实反映在界面上）：
 *   - `supabase.storage.upload` 没有字节级进度回调，这里只能给阶段进度，不编百分比；
 *   - 同样没有 abort，上传中途取消做不到，只能取消排队与清理已上传对象。
 */
import { supabase } from '../../supabase/client';
import { getCurrentUserId } from '../cloud';

/**
 * 私有桶的 **bucket id**（storage.buckets.id，不是 name）。
 * 名称是 `bass-recordings`，id 由 migrations/20261108_130000_create_recording_jobs.sql 固定下来，
 * 保证代码与库里的桶一一对应；换成别的环境时按 SQL 查询结果更新这一处。
 */
export const RECORDING_BUCKET = '0f0c3a52-6d1e-4a7b-9c1d-2e3f4a5b6c7d';
/** 签名地址有效期：1 小时，够一次复盘看完 */
export const SIGNED_URL_TTL_SEC = 3600;

/**
 * 给已存在的对象重新签发播放地址。
 *
 * 报告落库时只能存 `videoPath`：签名 URL 一小时后就失效，存下来等于存了一个坏链接。
 * 报告页每次打开都调这里重新签一次。
 */
export async function signRecordingVideo(
  path: string,
  ttlSec: number = SIGNED_URL_TTL_SEC,
): Promise<string | null> {
  if (!path) return null;
  try {
    const signed = await supabase.storage.from(RECORDING_BUCKET).createSignedUrl(path, ttlSec);
    if (signed.error) {
      console.warn('[recording] 重新签名失败', signed.error.message);
      return null;
    }
    return signed.data?.signedUrl ?? null;
  } catch (e) {
    console.warn('[recording] 重新签名异常', e);
    return null;
  }
}

export type UploadStage = 'preparing' | 'video' | 'audio' | 'signed-url';

export type UploadOk = {
  ok: true;
  videoPath: string;
  audioPath: string;
  /** 播放用签名地址；取不到时为 null，报告页会退回本机文件并明确提示 */
  videoUrl: string | null;
};

export type UploadFail = { ok: false; stage: UploadStage; message: string };

function extensionOf(uri: string, fallback: string): string {
  const match = /\.([a-z0-9]+)(?:\?|#|$)/i.exec(uri);
  return match ? match[1].toLowerCase() : fallback;
}

function contentTypeOf(ext: string): string {
  switch (ext) {
    case 'mp4':
      return 'video/mp4';
    case 'mov':
      return 'video/quicktime';
    case 'm4a':
      return 'audio/mp4';
    case 'aac':
      return 'audio/aac';
    case 'wav':
      return 'audio/wav';
    default:
      return 'application/octet-stream';
  }
}

async function readArrayBuffer(uri: string): Promise<ArrayBuffer> {
  const response = await fetch(uri);
  if (!response.ok) throw new Error(`读取本机文件失败（${response.status}）`);
  const buffer = await response.arrayBuffer();
  if (!buffer || buffer.byteLength === 0) throw new Error('本机文件内容为空');
  return buffer;
}

export async function uploadRecordingFiles(params: {
  sessionId: string;
  videoUri: string;
  audioUri: string;
  onStage?: (stage: UploadStage) => void;
}): Promise<UploadOk | UploadFail> {
  const { sessionId, videoUri, audioUri, onStage } = params;
  const userId = await getCurrentUserId();
  if (!userId) {
    return { ok: false, stage: 'preparing', message: '未登录账号，录像只保存在本机，未上传。' };
  }

  let videoPath = '';
  let audioPath = '';

  try {
    onStage?.('preparing');
    const videoExt = extensionOf(videoUri, 'mp4');
    const audioExt = extensionOf(audioUri, 'm4a');
    videoPath = `${userId}/${sessionId}/video.${videoExt}`;
    audioPath = `${userId}/${sessionId}/audio.${audioExt}`;

    onStage?.('video');
    const videoBuffer = await readArrayBuffer(videoUri);
    const videoRes = await supabase.storage.from(RECORDING_BUCKET).upload(videoPath, videoBuffer, {
      contentType: contentTypeOf(videoExt),
      upsert: true,
    });
    if (videoRes.error) {
      return { ok: false, stage: 'video', message: `视频上传失败：${videoRes.error.message}` };
    }

    onStage?.('audio');
    const audioBuffer = await readArrayBuffer(audioUri);
    const audioRes = await supabase.storage.from(RECORDING_BUCKET).upload(audioPath, audioBuffer, {
      contentType: contentTypeOf(audioExt),
      upsert: true,
    });
    if (audioRes.error) {
      return { ok: false, stage: 'audio', message: `音频上传失败：${audioRes.error.message}` };
    }

    onStage?.('signed-url');
    const signed = await supabase.storage.from(RECORDING_BUCKET).createSignedUrl(videoPath, SIGNED_URL_TTL_SEC);
    // 私有桶读不到是常见配置错误，必须自己先验一次，而不是等播放器报错
    const videoUrl = signed.error ? null : signed.data?.signedUrl ?? null;

    return { ok: true, videoPath, audioPath, videoUrl };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.warn('[recording] 上传异常', message);
    return { ok: false, stage: 'video', message: `上传中断：${message}` };
  }
}

/** 取消/失败后清理已上传的对象；删不掉也不阻断界面，只记日志 */
export async function removeRecordingObjects(paths: string[]): Promise<void> {
  const list = paths.filter(Boolean);
  if (list.length === 0) return;
  const res = await supabase.storage.from(RECORDING_BUCKET).remove(list);
  if (res.error) console.warn('[recording] 清理已上传对象失败', res.error.message);
}

/**
 * 删掉一次录像在私有桶里的全部对象（录像 / 独立录音 / 缩略图）。
 * 历史列表里"删除这一条"用它——只知道 sessionId，就按 `{userId}/{sessionId}/` 整层扫。
 */
export async function removeRecordingSession(userId: string, sessionId: string): Promise<number> {
  if (!userId || !sessionId) return 0;
  const root = `${userId}/${sessionId}`;

  const collect = async (prefix: string, depth: number): Promise<string[]> => {
    if (depth > 3) return [];
    const listed = await supabase.storage.from(RECORDING_BUCKET).list(prefix, { limit: 100 });
    if (listed.error) {
      console.warn('[recording] 列目录失败', prefix, listed.error.message);
      return [];
    }
    const rows = Array.isArray(listed.data) ? listed.data : [];
    const out: string[] = [];
    for (const row of rows) {
      const name = typeof (row as { name?: unknown }).name === 'string' ? (row as { name: string }).name : '';
      if (!name) continue;
      const full = `${prefix}/${name}`;
      const isFolder = !(row as { id?: unknown }).id;
      if (isFolder) out.push(...(await collect(full, depth + 1)));
      else out.push(full);
    }
    return out;
  };

  const paths = await collect(root, 0);
  if (paths.length === 0) return 0;
  const removed = await supabase.storage.from(RECORDING_BUCKET).remove(paths);
  if (removed.error) {
    console.warn('[recording] 删除录像目录失败', removed.error.message);
    return 0;
  }
  return paths.length;
}