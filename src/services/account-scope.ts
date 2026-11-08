/**
 * 账号作用域：本机数据按账号隔离。
 *
 * 本机 SQLite 与 key-value 存储里可能先后躺过多个账号的记录，切换账号后不该互相看见。
 * 这里维护一个「同步可读」的当前作用域：已登录时是 auth 用户 id，未登录时是 guest。
 *
 * 为什么不在每次读写时现取 auth session：本机存储的读取大量发生在渲染期，只能同步取值，
 * 而 session 是异步的。因此启动时取一次，之后跟随登录态变化更新。
 */
import { supabase } from '../supabase/client';
import { storage, STORAGE_KEYS } from '../utils/storage';
import type { LessonProgress } from '../types/bass';

/** 练习草稿的存储键，与 practice-draft.ts 保持一致 */
const DRAFT_KEY = 'bass.practiceDraft';

/** 未完成的游客归并：记下目标账号，下次启动继续做完 */
const CLAIM_PENDING_KEY = 'bass.claimPendingUser';
/** 游客数据已经归给谁：一旦有归属，就不允许再改判给另一个账号 */
const GUEST_OWNER_KEY = 'bass.guestOwner';

let currentUserId: string | null = null;
let watching = false;
const listeners = new Set<() => void>();

export function getScopeUserId(): string | null {
  return currentUserId;
}

/** 作用域标识：未登录为 guest，已登录为用户 id */
export function getScopeId(): string {
  return currentUserId ?? 'guest';
}

/** 给本机存储键加账号分区：同一台设备上多账号互不可见 */
export function scopedKey(base: string): string {
  return `${base}::${getScopeId()}`;
}

export function subscribeScope(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function apply(userId: string | null): void {
  if (userId === currentUserId) return;
  const previous = currentUserId;
  currentUserId = userId;
  listeners.forEach((fn) => fn());
  // 游客 → 某个账号：把本机游客数据归入该账号，完成后通知界面重新读一次
  if (userId && previous === null && mayClaimGuest(userId)) {
    void claimGuestData(userId).then(() => listeners.forEach((fn) => fn()));
  }
}

/** 游客数据只能有一个归属账号，换号登录不能把同一批数据改判给别人 */
function mayClaimGuest(userId: string): boolean {
  const pending = storage.get<string | null>(CLAIM_PENDING_KEY, null);
  if (pending && pending !== userId) return false;
  const owner = storage.get<string | null>(GUEST_OWNER_KEY, null);
  return !owner || owner === userId;
}

/** 游客数据被「删除我的数据」清空后，归属标记也要一起清掉，否则下次登录归并不再执行 */
export function resetGuestOwner(): void {
  storage.remove(GUEST_OWNER_KEY);
  storage.remove(CLAIM_PENDING_KEY);
}

/**
 * 游客数据归入账号：key-value 进度/草稿 + SQLite 练习记录与问答历史。
 *
 * 幂等：SQLite 侧只改 user_id IS NULL 的行，进度按 lessonId 取最高分合并，
 * 中途被杀进程后重跑不会重复插入、也不会把已经归好的行改回别人名下。
 * 中途失败时保留 PENDING 标记，下次启动（或该账号再次登录）继续做完。
 */
async function claimGuestData(userId: string): Promise<void> {
  storage.set(CLAIM_PENDING_KEY, userId);
  try {
    claimGuestLocalStorage(userId);
    const local = await import('./local-store');
    await local.claimGuestLocalRecords(userId);
    storage.set(GUEST_OWNER_KEY, userId);
    storage.remove(CLAIM_PENDING_KEY);
    console.info('[scope] 游客数据已归入账号', userId);
  } catch (e) {
    // 标记留着，下次启动重试；已完成的部分重复执行是空操作
    console.warn('[scope] 游客记录归入账号未完成，下次启动重试', e);
  }
}

/** 上次归并被中断时补做——只对同一个目标账号重试，不改判 */
function resumePendingClaim(): void {
  const pending = storage.get<string | null>(CLAIM_PENDING_KEY, null);
  if (!pending || currentUserId !== pending || !mayClaimGuest(pending)) return;
  void claimGuestData(pending).then(() => listeners.forEach((fn) => fn()));
}

/**
 * 老版本把课程进度与草稿存在不带账号后缀的键上。
 * 升级后第一次启动时把它们并入当前作用域，避免用户「进度全没了」。
 */
function migrateLegacyStorage(): void {
  const legacyPairs: [string, string][] = [
    [STORAGE_KEYS.progress, scopedKey(STORAGE_KEYS.progress)],
    [DRAFT_KEY, scopedKey(DRAFT_KEY)],
  ];
  for (const [legacyKey, targetKey] of legacyPairs) {
    try {
      const legacy = storage.get<unknown>(legacyKey, null);
      if (legacy == null || legacyKey === targetKey) continue;
      const existing = storage.get<unknown>(targetKey, null);
      if (existing == null) {
        storage.set(targetKey, legacy);
      } else if (Array.isArray(legacy) && Array.isArray(existing)) {
        const merged = new Map<string, LessonProgress>();
        for (const item of [...existing, ...legacy] as LessonProgress[]) {
          if (!item || typeof item.lessonId !== 'string') continue;
          const prev = merged.get(item.lessonId);
          if (!prev || (item.bestScore ?? 0) > (prev.bestScore ?? 0)) merged.set(item.lessonId, item);
        }
        storage.set(targetKey, [...merged.values()]);
      }
      storage.remove(legacyKey);
    } catch (e) {
      console.warn('[scope] 旧存储键迁移失败，跳过', e);
    }
  }
}

/**
 * 启动时调用一次：读取当前 session，并订阅之后的登录/退出。
 * 读取失败不阻断 App，按游客作用域继续。
 */
export async function initAccountScope(): Promise<void> {
  try {
    const { data } = await supabase.auth.getSession();
    apply(data.session?.user?.id ?? null);
  } catch (e) {
    console.warn('[scope] 读取登录态失败，按游客作用域继续', e);
    apply(null);
  }
  migrateLegacyStorage();
  resumePendingClaim();
  if (watching) return;
  watching = true;
  supabase.auth.onAuthStateChange((_event, session) => {
    apply(session?.user?.id ?? null);
  });
}

/** 登录/注册成功后立刻同步作用域，避免界面先按旧作用域读一次数据 */
export async function syncScopeNow(): Promise<string | null> {
  try {
    const { data } = await supabase.auth.getSession();
    const uid = data.session?.user?.id ?? null;
    apply(uid);
    return uid;
  } catch (e) {
    console.warn('[scope] 同步登录态失败', e);
    return currentUserId;
  }
}

/**
 * 把游客期间的本机记录并入刚登录的账号。
 * 只在「游客 → 某个账号」这一瞬间调用，不动其他账号的数据。
 */
export function claimGuestLocalStorage(userId: string): void {
  try {
    const guestProgressKey = `${STORAGE_KEYS.progress}::guest`;
    const targetKey = `${STORAGE_KEYS.progress}::${userId}`;
    const guest = storage.get<LessonProgress[] | null>(guestProgressKey, null);
    if (Array.isArray(guest) && guest.length > 0) {
      const existing = storage.get<LessonProgress[] | null>(targetKey, null);
      const merged = new Map<string, LessonProgress>();
      for (const item of [...(Array.isArray(existing) ? existing : []), ...guest]) {
        if (!item || typeof item.lessonId !== 'string') continue;
        const prev = merged.get(item.lessonId);
        if (!prev || (item.bestScore ?? 0) > (prev.bestScore ?? 0)) merged.set(item.lessonId, item);
      }
      storage.set(targetKey, [...merged.values()]);
      storage.remove(guestProgressKey);
    }
    storage.remove(`${DRAFT_KEY}::guest`);
  } catch (e) {
    console.warn('[scope] 游客数据归并失败', e);
  }
}
