/**
 * 中断恢复草稿（B5）。
 *
 * 练到一半退出，下次进来不该「什么都没有」。
 * 这里保存上次的课、速度与已练时长；24 小时后自动失效，避免拿出过期的上下文。
 */
import { scopedKey } from './account-scope';
import { storage } from '../utils/storage';
import type { PracticeDraft } from '../types/bass';

const DRAFT_KEY = 'bass.practiceDraft';
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** 草稿跟账号走：换账号不该看到上一个账号练到一半的课 */
function draftKey(): string {
  return scopedKey(DRAFT_KEY);
}

export function saveDraft(draft: PracticeDraft): void {
  try {
    storage.set(draftKey(), draft);
  } catch (e) {
    console.warn('[draft] 保存草稿失败', e);
  }
}

export function loadDraft(lessonId?: string): PracticeDraft | null {
  const key = draftKey();
  const draft = storage.get<PracticeDraft | null>(key, null);
  if (!draft || typeof draft.updatedAt !== 'number' || typeof draft.bpm !== 'number') return null;
  if (Date.now() - draft.updatedAt > MAX_AGE_MS) {
    storage.remove(key);
    return null;
  }
  if (lessonId && draft.lessonId !== lessonId) return null;
  // 没有练到任何进度时不必提示「继续」
  if (draft.elapsedSec < 10) return null;
  return draft;
}

export function clearDraft(): void {
  storage.remove(draftKey());
}
