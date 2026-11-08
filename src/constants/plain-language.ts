/**
 * 面向大众的白话文案层。
 *
 * 初学者不认识「音准 / 节奏 / 判定口径 / 音分 / 持续监听」，
 * 这些词在专业语境里准确，但对第一次打开 App 的人是门槛。
 * 这里统一收口：术语 → 人话，并把一节课拆成「今天只做这三件事」。
 */
import { ALL_LESSONS, COURSE_UNITS } from './course-data';
import type { Lesson, PosturePart } from '../types/bass';

export const PLAIN = {
  /** 音准分 → 弹对的比例 */
  accuracy: '弹对的比例',
  /** 节奏分 → 跟拍稳不稳 */
  rhythm: '跟拍稳不稳',
  /** 「当前目标音」 */
  targetNote: '该弹的音',
  /** 「听到」 */
  heardNote: '你弹的',
  /** 「音分」 */
  deviation: '偏差',
  /** 判定方式：声学 / 跟拍 */
  byMic: '麦克风逐音听',
  byTap: '只按跟拍判断',
  /** 判定模式 */
  modeContinuous: '麦克风一直听',
  modeWindow: '按拍取样',
  /** 有效音符 */
  hitNotes: '弹对的音',
  modeLabel: '判定方式',
} as const;

/**
 * 姿势建议的具体动作库。
 * AI 原话缺失时用它兜底——「手型需要调整」用户无法执行，
 * 「指尖按在品丝右侧 2 毫米内」才能照做。
 */
export const POSTURE_ACTION: Record<PosturePart, { major: string; minor: string }> = {
  left_hand: {
    major: '左手四指立起来，用指尖按在品丝右侧 2 毫米内，拇指轻靠琴颈背面别扣住',
    minor: '左手拇指放松，别用整只手去捏琴颈，手腕保持接近笔直',
  },
  right_hand: {
    major: '右手拇指停在拾音器上作支点，食指中指交替拨弦，拨完立刻收回准备下一个音',
    minor: '右手别太用力，让每个音音量一样大，落点保持在拾音器附近',
  },
  both_hands: {
    major: '先单独练这一拍：左手只按住这一根弦别碰响邻弦，右手慢速拨到能听见完整的声音',
    minor: '左手别顺手压住旁边的弦，右手拨弦落点固定在一根弦上',
  },
  body: {
    major: '坐椅子前 1/3，腰背立起来，琴颈略微上抬，不要低头去找品',
    minor: '肩膀放松别耸，琴身贴住身体，别用左手托着琴的重量',
  },
};

export interface DailyStep {
  title: string;
  detail: string;
}

/**
 * 把一节课拆成热身 / 主练 / 收尾三步。
 * 大众需要的不是「这里有 30 个条目」，而是「今天这几分钟具体干什么」。
 */
export function dailySteps(lesson: Lesson): DailyStep[] {
  const warmer = lesson.unitId === 'u1'
    ? '四根空弦各拨一下，听清延音再换弦'
    : lesson.isDrill
      ? '先慢速空弦 1 分钟，活动开手指再上曲目'
      : '先慢速空弦 1 分钟，再把本课音型走一遍';
  const mainMinutes = Math.max(3, lesson.minutes - 3);
  return [
    { title: '热身 · 2 分钟', detail: warmer },
    {
      title: `主练 · ${mainMinutes} 分钟`,
      detail: `${lesson.taskTitle}，从 ${lesson.bpmRange[0]} BPM 开始，稳了再加 5`,
    },
    { title: '收尾 · 1 分钟', detail: '降到最慢速度完整弹一遍，确认没有卡住的两拍' },
  ];
}

/** 第几课 / 共几课 + 所属单元：给用户一个「我走到哪了」的坐标 */
export function lessonPosition(lessonId: string): { index: number; total: number; unitTitle: string } {
  const idx = ALL_LESSONS.findIndex((l) => l.id === lessonId);
  const lesson = idx >= 0 ? ALL_LESSONS[idx] : null;
  const unit = lesson ? COURSE_UNITS.find((u) => u.id === lesson.unitId) : null;
  return { index: idx >= 0 ? idx + 1 : 0, total: ALL_LESSONS.length, unitTitle: unit?.title ?? '' };
}

/** 整段练习条目：能从头到尾弹下来，是大众最想要的里程碑 */
export function drillLessons(): Lesson[] {
  return ALL_LESSONS.filter((l) => l.isDrill);
}

/** 把秒数说成「4 分 12 秒」这类人话 */
export function humanDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return m > 0 ? `${m} 分 ${s} 秒` : `${s} 秒`;
}
