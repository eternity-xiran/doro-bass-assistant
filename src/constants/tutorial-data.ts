/**
 * 新手上手教程的数据。
 *
 * 【视频怎么用】
 * 我们不内嵌别人的视频（版权），也不假装自己有视频 —— 只做**带时间戳的外链**：
 * 每个步骤指向 B 站那支教程里对应的章节，点开就落在那一刻。
 * 章节时间来自 B 站播放器接口（view_points），不是猜的。
 *
 * 文字是我们自己写的（要点 + 常见错误），不是把视频的话抄一遍。
 */

/** 引用的教程（外部链接，仅作跳转） */
export const TUTORIAL_VIDEO = {
  bvid: 'BV1Zc411Q7qJ',
  title: '【贝斯新手入门】第一课 做好这些细节 又快又干净',
  author: '脚脚弹贝斯',
  durationSec: 863,
  url: 'https://www.bilibili.com/video/BV1Zc411Q7qJ/',
} as const;

/** 打开视频并跳到第 sec 秒（B 站链接支持 t 参数） */
export function tutorialUrl(startSec = 0): string {
  const s = Math.max(0, Math.floor(startSec));
  return s > 0 ? `${TUTORIAL_VIDEO.url}?t=${s}` : TUTORIAL_VIDEO.url;
}

export type TutorialStep = {
  id: string;
  /** 步骤标题 */
  title: string;
  /** 这一小段要达成什么（一句话） */
  goal: string;
  /** 动作要点（自己写的，可照做） */
  points: string[];
  /** 常见错误 */
  pitfalls: string[];
  /** 视频片段：从这一秒开始看（章节起点） */
  videoStartSec?: number;
  /** 页内动作（调音器 / 看 TAB 示例 / 去练第一课） */
  action?: 'tuner' | 'tab' | 'practice';
};

export const TUTORIAL_STEPS: TutorialStep[] = [
  {
    id: 'hold',
    title: '先把琴拿稳',
    goal: '让琴稳稳挂在身上，两只手才不紧张',
    points: [
      '坐着练时坐椅子前 1/3，双脚踩实，腰背挺直但别僵',
      '背带调到琴身大约在肚脐到胸口之间，琴颈略微向上斜',
      '琴身凹口搭在右腿上，右手前臂自然搭在琴身最高处当支点',
    ],
    pitfalls: [
      '琴放太低 → 左手要弯腰去够，手腕很快就累',
      '琴颈垂下去 → 左手要一直托着琴，按弦用不上力',
    ],
    videoStartSec: 0,
  },
  {
    id: 'pluck',
    title: '右手怎么拨弦',
    goal: '用两根手指交替，把弦拨响',
    points: [
      '食指、中指交替拨（两指法），不要用整只手去抓弦',
      '拨弦位置在拾音器上方、偏向琴颈那一侧，声音更厚',
      '指尖先触弦，再顺势把弦带过去，让声音自然出来',
    ],
    pitfalls: [
      '指甲刮到弦 → 声音刺耳',
      '只用一个手指 → 速度快不上去',
      '拨得太靠近琴桥 → 音色又硬又薄',
    ],
    videoStartSec: 129,
  },
  {
    id: 'return',
    title: '拨完要回拨',
    goal: '拨完手指回到原位，为下一个音做好准备',
    points: [
      '拨完一根弦，手指自然落回原来的位置（回拨）',
      '回拨时手指放松，不要一直悬在半空',
    ],
    pitfalls: ['拨完手悬着 → 下一个音找不到弦，节奏越来越乱'],
    videoStartSec: 419,
  },
  {
    id: 'fret',
    title: '左手按弦与护弦',
    goal: '指尖立起来，拇指在琴颈后面',
    points: [
      '用指尖按弦（不是指腹），手指立起来，像小锤子一样',
      '按在靠近品丝（金属条）的位置，省力而且音准',
      '拇指放在琴颈背面，轻轻抵住，不要整个手掌「握」住琴颈',
      '不用的手指轻轻贴住旁边的弦（护弦），避免杂音',
    ],
    pitfalls: [
      '用指腹按 → 声音发闷，还容易碰到旁边的弦',
      '手腕塌下去或者肘部架起来 → 很快就累',
    ],
    videoStartSec: 496,
  },
  {
    id: 'tune',
    title: '先把音调准',
    goal: '四根空弦从粗到细是 E1 · A1 · D2 · G2',
    points: [
      '打开调音器，弹一下空弦，把指针调到中间（±5 音分算准）',
      '换过弦、或觉得声音不对，回来再调一次',
    ],
    pitfalls: ['没调准就开始练 → 按得再对，听起来也偏'],
    action: 'tuner',
  },
  {
    id: 'tab',
    title: '看懂 TAB 谱',
    goal: '四条线、数字、0 分别是什么意思',
    points: [
      '四条线从上到下 = G / D / A / E（细弦在最上面）',
      '数字 = 品位；0 = 空弦（左手什么都不按）',
      '从左到右依次弹；同一列上下对齐的音一起弹',
    ],
    pitfalls: ['把 0 当成休止符 —— 0 是空弦，要弹响的'],
    action: 'tab',
  },
  {
    id: 'first',
    title: '开始第一次练习',
    goal: '用「空弦长音」这一课把右手练稳',
    points: [
      '跟着节拍器，把空弦弹得均匀、干净',
      '每次 5 分钟就够，先慢后快',
      '练完会有一份复盘：分数、逐音符明细、TAB 上哪一拍出错',
    ],
    pitfalls: ['一开始就追求速度 → 动作变形，越练越错'],
    action: 'practice',
    videoStartSec: 756,
  },
];

/** 数据自检：步骤 id 唯一、要点不为空、时间点合法 */
export function validateTutorialData(steps: TutorialStep[] = TUTORIAL_STEPS): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const s of steps) {
    if (!s.id) problems.push('步骤缺少 id');
    if (seen.has(s.id)) problems.push(`id 重复：${s.id}`);
    seen.add(s.id);
    if (!s.title.trim()) problems.push(`${s.id} 缺少标题`);
    if (!s.goal.trim()) problems.push(`${s.id} 缺少目标`);
    if (s.points.length === 0) problems.push(`${s.id} 没有要点`);
    if (s.videoStartSec != null && (s.videoStartSec < 0 || s.videoStartSec > TUTORIAL_VIDEO.durationSec)) {
      problems.push(`${s.id} 的视频时间点越界：${s.videoStartSec}`);
    }
  }
  return problems;
}
