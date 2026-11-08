/**
 * 决定报告页用哪个播放地址（纯函数，可在 Node 里断言）。
 *
 * 背景：`bass-recordings` 是私有桶，播放地址是**1 小时有效的签名 URL**。
 * 之前把签名 URL 直接存进了 `report_json`，于是报告一小时后必定打不开。
 *
 * 现在的优先级：
 *   1. 现场重签出来的 freshSignedUrl（最可靠，报告里存的是 videoPath）
 *   2. 报告里原有的 videoUrl（老数据只存了这个，可能已经过期）
 *   3. 本机文件 localUri（刚录完、还没上传成功时仍能回放）
 *
 * 示例数据用打包内的 demo 视频，不参与上面的判断。
 */
export type VideoSourceInput = {
  source: 'mock' | 'real';
  videoUrl?: string | null;
  videoPath?: string | null;
  localUri?: string | null;
  freshSignedUrl?: string | null;
};

/** 打包内的示例视频标识 */
export const DEMO_VIDEO_SENTINEL = 'demo';

export function chooseVideoSource(params: VideoSourceInput): string | null {
  if (params.source === 'mock') return DEMO_VIDEO_SENTINEL;
  if (params.freshSignedUrl) return params.freshSignedUrl;
  if (params.videoUrl === DEMO_VIDEO_SENTINEL) return DEMO_VIDEO_SENTINEL;
  return params.videoUrl || params.localUri || null;
}

/** 有 videoPath 就说明还能重签；没有就只能用报告里的旧地址 */
export function canRefreshVideoUrl(videoPath?: string | null): boolean {
  return typeof videoPath === 'string' && videoPath.length > 0;
}

/** 上传时视频固定叫这个名字（见 upload.ts 的路径拼装） */
export const DEFAULT_VIDEO_FILE = 'video.mp4';

/**
 * 反推对象路径：老报告只存了过期的 videoUrl，没有 videoPath。
 * 对象键是按 `{userId}/{sessionId}/video.mp4` 固定布局的，所以还能救回来。
 * 拿不到 userId 或 sessionId 时返回 null（调用方退回原地址）。
 */
export function deriveVideoPath(
  userId: string | null | undefined,
  sessionId: string | null | undefined,
  fileName: string = DEFAULT_VIDEO_FILE,
): string | null {
  if (!userId || !sessionId || !fileName) return null;
  return `${userId}/${sessionId}/${fileName}`;
}
