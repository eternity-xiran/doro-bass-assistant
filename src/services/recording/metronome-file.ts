/**
 * 把合成的节拍音轨落到缓存目录，交给播放器循环。
 *
 * 落盘用 `expo-file-system/legacy` 的 `writeAsStringAsync`（base64），
 * 因为新 API 的 `File` 没有同步写二进制的方法，而 legacy 这条在 SDK 56 里仍可用。
 * 同一个 BPM 只生成一次，进程内缓存 uri。
 */
import * as LegacyFileSystem from 'expo-file-system/legacy';
import { CLICK_BEATS_PER_BAR, encodeBase64, metronomeFileName, synthesizeMetronomeBar } from './metronome-track';

const cache = new Map<string, string>();

export function metronomeCacheDir(): string {
  const dir = LegacyFileSystem.cacheDirectory ?? '';
  if (!dir) throw new Error('拿不到缓存目录');
  return dir.endsWith('/') ? dir : `${dir}/`;
}

/**
 * 确保当前 BPM 的小节音轨存在，返回可播放的 uri。
 * 失败返回 null（调用方退回单拍播放，不能让节拍器整个消失）。
 */
export async function ensureMetronomeTrack(
  bpm: number,
  beatsPerBar: number = CLICK_BEATS_PER_BAR,
): Promise<string | null> {
  const name = metronomeFileName(bpm, beatsPerBar);
  const hit = cache.get(name);
  if (hit) return hit;

  try {
    const uri = `${metronomeCacheDir()}${name}`;
    const bytes = synthesizeMetronomeBar(bpm, beatsPerBar);
    await LegacyFileSystem.writeAsStringAsync(uri, encodeBase64(bytes), {
      encoding: LegacyFileSystem.EncodingType.Base64,
    });
    cache.set(name, uri);
    return uri;
  } catch (e) {
    console.warn('[metronome] 生成小节音轨失败，退回单拍播放', e);
    return null;
  }
}

/** 仅供测试/排查：清空进程内缓存 */
export function clearMetronomeCache(): void {
  cache.clear();
}
