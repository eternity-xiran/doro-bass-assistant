/**
 * 把合成的伴奏音轨落到缓存目录，交给播放器循环。
 *
 * 与 `metronome-file.ts` 同一套做法：base64 写盘 + 进程内缓存 uri。
 * 合成是纯函数，这里只负责落盘；任何一步失败都返回 null，
 * 由调用方降级为「只有节拍器」——不能让伴奏失败把练习页整个卡住。
 */
import * as LegacyFileSystem from 'expo-file-system/legacy';
import {
  BACKING_BEATS_PER_BAR,
  backingFileName,
  synthesizeBackingBar,
} from './backing-track';
import { encodeBase64 } from './metronome-track';

const cache = new Map<string, string>();

function cacheDir(): string {
  const dir = LegacyFileSystem.cacheDirectory ?? '';
  if (!dir) throw new Error('拿不到缓存目录');
  return dir.endsWith('/') ? dir : `${dir}/`;
}

/**
 * 确保当前 BPM + 根音的伴奏小节存在，返回可播放 uri。
 * 失败返回 null（调用方继续只播节拍器）。
 */
export async function ensureBackingTrack(
  bpm: number,
  rootPc = 9,
  beatsPerBar: number = BACKING_BEATS_PER_BAR,
): Promise<string | null> {
  const name = backingFileName(bpm, rootPc);
  const hit = cache.get(name);
  if (hit) return hit;

  try {
    const uri = `${cacheDir()}${name}`;
    const bytes = synthesizeBackingBar(bpm, rootPc, beatsPerBar);
    await LegacyFileSystem.writeAsStringAsync(uri, encodeBase64(bytes), {
      encoding: LegacyFileSystem.EncodingType.Base64,
    });
    cache.set(name, uri);
    return uri;
  } catch (e) {
    console.warn('[backing] 生成伴奏音轨失败，本次只有节拍器', e);
    return null;
  }
}

/** 仅供测试/排查：清空进程内缓存 */
export function clearBackingCache(): void {
  cache.clear();
}
