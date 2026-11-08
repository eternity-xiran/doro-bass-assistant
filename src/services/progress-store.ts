/**
 * 课程进度（本机 key-value）：按账号作用域存，换账号看不到别人的进度。
 *
 * 进度不是一张表，只是一条按 lessonId 聚合的数组；放在这里统一读写，
 * 避免首页、课程页、我的页、陪练页各自拼 storage 键导致作用域漏掉某一处。
 */
import { MASTER_THRESHOLD } from '../constants/course-data';
import { scopedKey } from './account-scope';
import { STORAGE_KEYS, storage } from '../utils/storage';
import type { LessonProgress, PracticeSessionRecord } from '../types/bass';

function progressKey(): string {
  return scopedKey(STORAGE_KEYS.progress);
}

export function loadProgress(): LessonProgress[] {
  try {
    const list = storage.get<LessonProgress[]>(progressKey(), []);
    if (!Array.isArray(list)) return [];
    return list.filter(
      (item): item is LessonProgress =>
        !!item && typeof item.lessonId === 'string' && typeof item.bestScore === 'number',
    );
  } catch (e) {
    console.warn('[progress] 读取课程进度失败', e);
    return [];
  }
}

export function loadProgressMap(): Map<string, LessonProgress> {
  const map = new Map<string, LessonProgress>();
  for (const item of loadProgress()) map.set(item.lessonId, item);
  return map;
}

/** 练完一次后更新该课的最好成绩与次数 */
export function recordSessionProgress(record: PracticeSessionRecord): void {
  const lessonId = record.lessonId;
  if (!lessonId) return;
  try {
    const arr = loadProgress();
    const idx = arr.findIndex((p) => p.lessonId === lessonId);
    const mastered = record.overallScore != null && record.overallScore >= MASTER_THRESHOLD;
    if (idx >= 0) {
      const prev = arr[idx];
      arr[idx] = {
        lessonId,
        status: mastered || prev.status === 'mastered' ? 'mastered' : 'learning',
        bestScore: Math.max(prev.bestScore ?? 0, record.overallScore ?? 0),
        practiceCount: (prev.practiceCount ?? 0) + 1,
      };
    } else {
      arr.push({
        lessonId,
        status: mastered ? 'mastered' : 'learning',
        bestScore: record.overallScore,
        practiceCount: 1,
      });
    }
    storage.set(progressKey(), arr);
  } catch (e) {
    console.warn('[progress] 更新课程进度失败', e);
  }
}

export function clearProgress(): void {
  storage.remove(progressKey());
}
