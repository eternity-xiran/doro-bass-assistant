/**
 * 学习风格偏好（纯模块，不依赖 expo，可在 Node 里直接测）。
 *
 * ============================================================
 * 设计原则：风格是「倾向」，不是「任务」
 * ============================================================
 * 用户选了 Blues，不代表之后每条练习都必须像 Blues。
 * 强行套风格会带来两个具体伤害：
 *   ① 用户还没掌握基础音型，为了"像那个风格"去弹超出能力的句子，
 *      命中率掉下来、越练越挫败；
 *   ② 动作变形会被反复练成习惯，比"没学过风格"更糟。
 *
 * 所以这里只提供**一句话的倾向说明**，由调用方决定要不要用：
 *   · 命中率 ≥ 0.7 才给生成器加这句；
 *   · 低于 0.7 直接不加，并在界面上说明"先把基础打稳"。
 *
 * ============================================================
 * ⚠️ 内容纪律：不许编
 * ============================================================
 * `works`（代表作品）与 `videos`（相关视频）**当前一律为空**。
 * 原因：这些是事实性信息，必须核对来源后才能写：
 *   · 教材里明确写到的（有页码）优先；
 *   · 教材没有的，核对「曲名 + 演奏者 + 贝斯手」三项一致才写；
 *   · 核对不过就留空，界面显示"代表作品待补充"，**不编一首凑数**。
 * 视频同理：链接必须人工点开确认过才能填。
 */
import type { LearningStyle } from '../types/bass';

export type StyleProfile = {
  id: LearningStyle;
  name: string;
  /** 一句话说清这是什么风格，给完全没接触过的人看 */
  oneLiner: string;
  /**
   * 取音上的倾向（进提示词的那一段）。
   * **必须有出处**：sourceRef 写书名与页码；没有出处的风格就留空，
   * 由 styleBiasForPrompt 退回通用兜底句。
   */
  bias?: string;
  /** 上述倾向的出处（书名 + 页码）；没有就不填 */
  sourceRef?: string;
  /** 这个风格的代表人物：**只填教材里明确写到的**，没有就留空 */
  figures?: readonly string[];
  /** 代表作品：**核对过才填**，空数组 = 待补充 */
  works: readonly string[];
  /** 相关视频：**人工确认过才填**，空数组 = 待补充 */
  videos: readonly { title: string; url: string }[];
};

export const STYLE_PROFILES: readonly StyleProfile[] = [
  {
    id: 'blues',
    name: '布鲁斯',
    oneLiner: '十二小节一圈、情绪起伏靠重复和微小变化，贝斯以稳和"走"为主。',
    bias: [
      '· 多多用根音与五度，偶尔用三度、六度（教材 Riff Blues 的取音是 1-3-5-6）；',
      '· 不要为了"像布鲁斯"强行铺满 12 小节——小节数仍按难度决定，',
      '  12 小节曲式与回转等专门内容留到独立课程；',
    ].join('\n'),
    sourceRef: '轻松自学电贝司 下篇第四课（p58–p60）',
    figures: ['B.B. King', 'Eric Clapton', 'Muddy Waters'],
    works: [],
    videos: [],
  },
  {
    id: 'rock',
    name: '摇滚',
    oneLiner: '以根音推进和八度跳进为主，靠力度与整齐度撑住整首歌。',
    works: [],
    videos: [],
  },
  {
    id: 'pop',
    name: '流行',
    oneLiner: '根音为主、留白多，重点是把和声的地基铺平，让歌能"立住"。',
    works: [],
    videos: [],
  },
];

export function styleProfileOf(id: LearningStyle | null | undefined): StyleProfile | null {
  if (!id) return null;
  return STYLE_PROFILES.find((s) => s.id === id) ?? null;
}

export function styleNameOf(id: LearningStyle | null | undefined): string {
  return styleProfileOf(id)?.name ?? '';
}

/**
 * 给生成器的「倾向」说明。**只在命中率达标时才会被使用。**
 *
 * 【为什么写得这么保守】
 * 这句话会直接进提示词，模型会照它编音型。所以只说"取音偏好"，
 * 不描述任何具体节奏型——具体节奏型必须等教材核实后另写（见 TODO）。
 *
 * TODO（等教材）：把下面这句换成各风格的具体音型约束，并标注书名与页码。
 * 候选来源：地狱贝司 No.8（Shuffle / Hard Rock Riff）、现代电贝司 例 29
 * （Jerry's Time，blues 线条）、轻松自学电贝司（风格与伴奏型章节，待读）。
 */
export function styleBiasForPrompt(id: LearningStyle | null | undefined): string {
  const p = styleProfileOf(id);
  if (!p) return '';
  const head = [
    `风格倾向：用户偏好「${p.name}」。`,
    '这只是**轻微倾向**，不是硬性要求：',
    '· 允许音级与节奏一律不变（仍是一拍一音、只用给定音级）；',
  ];
  // 有出处才给具体倾向；没有出处就用通用兜底，绝不自己编风格特征
  const body = p.bias
    ? [p.bias, `（依据：${p.sourceRef ?? '教材'}）`]
    : ['· 只在"选哪个允许音"上略作偏好，不改变结构；'];
  return [...head, ...body, '· **准确性优先于风格**。'].join('\n');
}

/** 命中率门槛：低于它不给风格倾向，先打基础 */
export const STYLE_MIN_HIT_RATE = 0.7;

/** 是否该给这次生成加风格倾向 */
export function shouldApplyStyle(style: LearningStyle | null | undefined, hitRate: number): boolean {
  if (!style) return false;
  return Number.isFinite(hitRate) && hitRate >= STYLE_MIN_HIT_RATE;
}
