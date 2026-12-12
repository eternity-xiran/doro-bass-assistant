/**
 * 早期课程的阶段归类。
 *
 * ============================================================
 * 为什么单独放一张映射表，而不是逐条改那 30 个 lesson( ) 调用
 * ============================================================
 * ① 那 30 节是手写的长调用，逐个加参数风险大（容易改错 id 或漏改）；
 * ② 归类依据是标题，本身就该集中在一处、可一眼 review；
 * ③ 以后想调整某个阶段，改一行而不是翻 800 行文件。
 *
 * 归类依据：`docs/课程分阶段建议.md`（按标题逐条判断，用户已同意）。
 *
 * ============================================================
 * 一处需要说清的取舍
 * ============================================================
 * 这些课**没有教材页码依据**（是我们自己写的），所以只在映射表里给 stage，
 * 不写 sourceRef——不能让「没有出处的课」看起来像「有教材依据的课」。
 */
import type { CourseUnit, Lesson } from '../types/bass';

/** 手写课 id → 阶段。依据 docs/课程分阶段建议.md */
const HANDWRITTEN_STAGE: Record<string, 0 | 1 | 2 | 3 | 4 | 5> = {
  // u1 认识贝斯与持琴 → 上手
  'l1-1': 0,
  'l1-2': 0,
  'l1-3': 0,
  // u2 左手基本功 → 一把位骨架
  'l2-1': 1,
  'l2-2': 1,
  'l2-3': 1,
  // u3 节奏与律动：四分归到阶段 2（节奏基线），八分与切分归到节奏型
  'l3-1': 2,
  'l3-2': 3,
  'l3-3': 3,
  // u4 经典 bassline：12 小节布鲁斯属曲目；八度跳跃属把位；根音进行属调性网格
  'l4-1': 5,
  'l4-2': 4,
  'l4-3': 2,
  // u5 进阶手指技巧 → 把位扩展
  'l5-1': 4,
  'l5-2': 4,
  'l5-3': 4,
  // u6 律动风格入门 → 风格分支（见下）
  'l6-1': 5,
  'l6-2': 5,
  'l6-3': 5,
  // u7 编配与听觉 / u8 进阶曲目 → 曲目
  'l7-1': 5,
  'l7-2': 5,
  'l7-3': 5,
  'l8-1': 5,
  'l8-2': 5,
  'l8-3': 5,
  'l8-4': 5,
  'l8-5': 5,
  'l8-6': 5,
  'l8-7': 5,
  'l8-8': 5,
  'l8-9': 5,
};

/** 这些手写课属于风格分支（不计入主线进度） */
const STYLE_LESSON_IDS = new Set(['l6-1', 'l6-2', 'l6-3']);

/**
 * 生成练习的归类规则：
 * · 0 品起 → 阶段 1（一把位基本功）
 * · 5 品起 → 阶段 4（把位扩展）
 * 生成练习的 id 形如 `gen-scale-<root>-<mode>-<fret>`、`gen-arp-...`、`gen-rf-...`，末段都是起始品。
 */
function stageForGenerated(id: string): 1 | 4 | undefined {
  // 生成练习有三类：gen-scale- / gen-arp- / gen-rf-，末段都是起始品
  if (!/^gen-(scale|arp|rf)-/.test(id)) return undefined;
  const fret = Number(id.split('-').pop());
  if (!Number.isFinite(fret)) return undefined;
  return fret >= 5 ? 4 : 1;
}

/** 给一批单元里的课补 stage / track（不改动已有的值） */
export function tagLegacyStages(units: CourseUnit[]): CourseUnit[] {
  return units.map((u) => ({
    ...u,
    lessons: u.lessons.map((l: Lesson) => {
      if (typeof l.stage === 'number') return l; // 已经有阶段（教材补课）就别覆盖
      const stage = HANDWRITTEN_STAGE[l.id] ?? stageForGenerated(l.id);
      if (stage == null) return l;
      return {
        ...l,
        stage,
        track: STYLE_LESSON_IDS.has(l.id) ? ('style' as const) : ('main' as const),
      };
    }),
  }));
}
