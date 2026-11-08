/**
 * 本机媒体文件的账号目录。
 *
 * SQLite 行已经按账号隔离，但录音、抓拍帧这些文件原来都留在缓存目录里：
 * 记录删了文件还在，「删除我的数据」名不副实；换账号也没有任何目录边界。
 * 这里给每个作用域一个固定目录（document/accounts/<scopeId>/），
 * 新建的音视频文件一律归档进去，删除数据时整目录删掉。
 */
import { Directory, File, Paths } from 'expo-file-system';
import { getScopeId } from './account-scope';
import { storage, STORAGE_KEYS } from '../utils/storage';

/** 最多记这么多条，够覆盖最近的录像与独立录音 */
const TRACKED_MEDIA_LIMIT = 50;

/**
 * 记一笔本机产生的录像/录音文件。
 *
 * 录制产物落在 expo-camera / expo-audio 的缓存目录，不在 accounts/ 下，
 * 所以 \deleteScopeMedia\ 覆盖不到它们。这里单独记一份清单，
 * 「删除我的数据」时按清单逐个删——否则录像会以"缓存文件"的形式一直留在手机上。
 */
export function trackRecordingMedia(uris: string[]): void {
  try {
    const clean = uris.filter((u): u is string => typeof u === 'string' && u.length > 0);
    if (clean.length === 0) return;
    const prev = storage.get<string[]>(STORAGE_KEYS.recordingMedia, []);
    const merged = Array.from(new Set([...clean, ...(Array.isArray(prev) ? prev : [])]))
      .slice(0, TRACKED_MEDIA_LIMIT);
    storage.set(STORAGE_KEYS.recordingMedia, merged);
  } catch (e) {
    console.warn('[files] 记录录像清单失败', e);
  }
}

/** 取出并清空清单：读一次就把键删掉，避免删失败后无限重试 */
export function drainRecordingMedia(): string[] {
  try {
    const prev = storage.get<string[]>(STORAGE_KEYS.recordingMedia, []);
    storage.remove(STORAGE_KEYS.recordingMedia);
    return Array.isArray(prev) ? prev : [];
  } catch {
    return [];
  }
}

const ROOT = 'accounts';

function rootDir(): Directory {
  return new Directory(Paths.document, ROOT);
}

function scopeDir(scopeId: string): Directory {
  return new Directory(rootDir(), scopeId);
}

/** 确保当前账号目录存在，返回它 */
function ensureScopeDir(): Directory {
  const root = rootDir();
  if (!root.exists) root.create();
  const dir = scopeDir(getScopeId());
  if (!dir.exists) dir.create();
  return dir;
}

function extensionOf(name: string, kind: 'audio' | 'frame'): string {
  const dot = name.lastIndexOf('.');
  if (dot > 0 && name.length - dot <= 6) return name.slice(dot);
  return kind === 'audio' ? '.m4a' : '.jpg';
}

/**
 * 把刚录好 / 刚拍下的临时文件归档到当前账号目录，返回新路径。
 * 归档失败（存储满、权限问题）就退回原路径，不能让一次练习因此失败。
 */
export function adoptMediaFile(srcUri: string, kind: 'audio' | 'frame'): string {
  if (!srcUri) return srcUri;
  try {
    const source = new File(srcUri);
    if (!source.exists) return srcUri;
    const dir = ensureScopeDir();
    const target = new File(
      dir,
      `${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}${extensionOf(source.name, kind)}`,
    );
    source.copy(target);
    // 归档后删掉缓存里的原件，避免同一份内容在设备上留两份
    try {
      source.delete();
    } catch {
      // 缓存文件删不掉不影响使用
    }
    console.info('[files] 媒体已归档到账号目录', kind, target.name);
    return target.uri;
  } catch (e) {
    console.warn('[files] 媒体归档失败，继续使用临时文件', e);
    return srcUri;
  }
}

/** 删除若干明确路径的文件，返回真正删掉的个数 */
export function deleteFiles(uris: string[]): number {
  let removed = 0;
  for (const uri of uris) {
    if (!uri) continue;
    try {
      const file = new File(uri);
      if (file.exists) {
        file.delete();
        removed += 1;
      }
    } catch (e) {
      console.warn('[files] 删除文件失败', uri, e);
    }
  }
  return removed;
}

/**
 * 删除某个作用域的整个媒体目录，返回删掉的文件个数。
 * 不传 scopeId 时删当前作用域——退出登录后当前作用域是 guest，
 * 但账号目录必须显式传 uid 才能删，避免删错人。
 */
export function deleteScopeMedia(scopeId: string = getScopeId()): number {
  try {
    const dir = scopeDir(scopeId);
    if (!dir.exists) return 0;
    const entries = dir.list();
    dir.delete();
    return Array.isArray(entries) ? entries.length : 0;
  } catch (e) {
    console.warn('[files] 删除账号媒体目录失败', scopeId, e);
    return 0;
  }
}
