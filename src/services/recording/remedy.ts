/**
 * 「未测量」的补救建议（纯函数，可在 Node 里断言）。
 *
 * ============================================================
 * 为什么需要这一层
 * ============================================================
 * 只告诉用户「看不清」等于只做了诊断、没开处方——
 * 用户看到的是「你的系统不行」，而不是「我该怎么做」。
 *
 * 而且这和项目一贯的判定纪律不冲突：
 *   不猜（可弃权）是诚实的下限；给出补救动作才是专业的上限。
 *
 * 输入是模型给出的短原因（≤15 字，见 FRAME_SYSTEM_PROMPT），
 * 输出是一句用户能照做的动作。命中不了关键词时给通用兜底，
 * **永远不返回空串**——否则又退化成"只说没测到"。
 */

/** 原因 → 动作 的关键词表。顺序有意义：先匹配的先命中。 */
const RULES: Array<{ keys: string[]; remedy: string }> = [
  {
    keys: ['挡住', '遮挡', '被琴', '琴体', '遮住'],
    remedy: '换到右前方机位，别让琴体挡住右手',
  },
  {
    keys: ['暗', '光', '逆光', '曝光'],
    remedy: '开个灯或把手机挪近，别在逆光处录',
  },
  {
    keys: ['糊', '模糊', '对焦', '抖'],
    remedy: '擦一下镜头，等对焦稳定再录',
  },
  {
    keys: ['出画', '入镜', '不在画面', '没看到', '看不到', '少一只手', '两只手'],
    remedy: '把手机放远半米，让左手按弦、右手拨弦都进画面',
  },
  {
    keys: ['太远', '太小', '远'],
    remedy: '把手机挪近到约 1 米，或只拍上半身',
  },
  {
    keys: ['未拍到', '没有画面', '没拿到'],
    remedy: '等预览出现后再点「检查机位」',
  },
];

/** 通用兜底：任何模糊原因都给这一句，保证总有下一步 */
export const DEFAULT_REMEDY = '重录这一段：手机放右前方约 1 米，让双手都进画面';

/**
 * 把「为什么没测到」翻成「该怎么办」。
 *
 * @param reason 模型给的短原因，可能为空
 * @param kind   posture = 动作本身没看清；frame = 画面本身有问题
 */
export function remedyFor(reason?: string, kind?: 'posture' | 'frame'): string {
  const text = (reason ?? '').trim();

  for (const rule of RULES) {
    if (rule.keys.some((k) => text.includes(k))) return rule.remedy;
  }

  // 画面类问题（手不在框里等）优先给取景建议；动作类给重录建议
  if (kind === 'frame') return '把手机放远半米，让左手按弦、右手拨弦都进画面';

  return DEFAULT_REMEDY;
}

/** 空态报告的三段式说明（为什么空 / 仍可信 / 怎么拍到） */
export function emptyPostureCopy(params: { frameCount: number; audioEventCount: number }): {
  why: string;
  stillTrustworthy: string;
  nextTime: string;
} {
  const { frameCount, audioEventCount } = params;
  const why =
    frameCount === 0
      ? '这次一帧画面都没能看成（可能是录像失败，或分析没跑完）。'
      : `这次抽了 ${frameCount} 帧，但没有一帧能看清双手动作。`;

  const stillTrustworthy =
    audioEventCount > 0
      ? `音频轨有 ${audioEventCount} 条可复盘点，音准与节奏的结论不受影响。`
      : '音频轨也没有可复盘点——这次确实没判出东西，不代表你弹得没问题。';

  return {
    why,
    stillTrustworthy,
    nextTime: '下次：手机放右前方约 1 米、开个灯、别让琴体挡住右手。',
  };
}
