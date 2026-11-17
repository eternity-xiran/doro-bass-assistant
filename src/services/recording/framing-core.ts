/**
 * 取景自检的纯逻辑（不碰相机、不发请求，可在 Node 里断言）。
 *
 * 解决什么问题：用户不知道手机该放多远。放近了只拍到手，放远了两只手都小得看不清，
 * 录完 3 分钟才发现「这次没看成」——时间白花了。
 *
 * 做法：录制前拍一张，问模型三个粗判问题（两只手在不在、手是不是太小、画面清不清楚），
 * 给一句能照做的提示。**这不是测量**，是「看起来大概率有问题」的提前拦截；
 * 所以文案只说「可能太小」，不报像素数。
 */

export type FramingVerdict = 'ok' | 'no_hands' | 'too_far' | 'unclear' | 'no_ai' | 'error';

export type FramingResult = {
  verdict: FramingVerdict;
  /** 给用户看的一句话，直接显示在界面上 */
  hint: string;
  /** 模型给的原因（可能为空），用于排查 */
  detail?: string;
  bothHands: boolean;
  handSize: 'small' | 'ok' | 'large' | 'unknown';
  clear: boolean;
};

/** 模型给那一帧的原始判断 */
export type RawFraming = {
  bothHands: boolean;
  handSize: 'small' | 'ok' | 'large' | 'unknown';
  clear: boolean;
  reason?: string;
};

const SIZES = new Set(['small', 'ok', 'large', 'unknown']);

/**
 * 把模型返回的任意 JSON 收敛成 RawFraming；结构不对就返回 null。
 *
 * 宽容策略：缺字段按「未知」处理，而不是当成 false——
 * 否则模型少给一个字段就会误报「看不到手」，把用户赶去乱调机位。
 */
export function parseRawFraming(obj: unknown): RawFraming | null {
  if (!obj || typeof obj !== 'object') return null;
  const o = obj as Record<string, unknown>;

  const size = typeof o.handSize === 'string' ? o.handSize.toLowerCase() : '';
  const handSize = SIZES.has(size) ? (size as RawFraming['handSize']) : 'unknown';

  // bothHands / clear：只认明确的 true / false；字符串 "false" 也当 false
  const asBool = (v: unknown): boolean | null => {
    if (v === true || v === 'true') return true;
    if (v === false || v === 'false') return false;
    return null;
  };
  const both = asBool(o.bothHands);
  const clear = asBool(o.clear);

  // 两个关键字段都拿不到 → 无法判断
  if (both === null && clear === null && handSize === 'unknown') return null;

  return {
    bothHands: both ?? true, // 没提到就当没说坏话
    handSize,
    clear: clear ?? true,
    reason: typeof o.reason === 'string' ? o.reason.slice(0, 60) : undefined,
  };
}

/** 原始判断 → 结论 + 一句提示 */
export function judgeFraming(raw: RawFraming): FramingResult {
  if (!raw.bothHands) {
    return {
      verdict: 'no_hands',
      hint: '画面里没看到两只手。把手机放远一点、镜头稍微朝左，让左手按弦和右手拨弦都进画面。',
      detail: raw.reason,
      bothHands: false,
      handSize: raw.handSize,
      clear: raw.clear,
    };
  }
  if (!raw.clear) {
    return {
      verdict: 'unclear',
      hint: '画面偏暗或偏糊，判断不了手型。开个灯，或者把手机挪近一点再试。',
      detail: raw.reason,
      bothHands: true,
      handSize: raw.handSize,
      clear: false,
    };
  }
  if (raw.handSize === 'small') {
    return {
      verdict: 'too_far',
      hint: '手在画面里太小了，手指动作看不清。把手机挪近一些（大约 1 米），或者只拍上半身。',
      detail: raw.reason,
      bothHands: true,
      handSize: 'small',
      clear: true,
    };
  }
  return {
    verdict: 'ok',
    hint: '机位看起来可以，开始录吧。',
    detail: raw.reason,
    bothHands: true,
    handSize: raw.handSize,
    clear: true,
  };
}

/** 不需要模型的几种情况，直接给结论 */
export function syntheticFraming(
  verdict: Extract<FramingVerdict, 'no_ai' | 'error'>,
  detail?: string,
  hintOverride?: string,
): FramingResult {
  if (verdict === 'no_ai') {
    return {
      verdict,
      hint: hintOverride ?? '没有配置 AI，跳过取景检查。自己确认一下两只手都在画面里就行。',
      detail,
      bothHands: true,
      handSize: 'unknown',
      clear: true,
    };
  }
  return {
    verdict,
    hint: hintOverride ?? '取景检查没做成（网络或模型问题），可以继续录制；建议自己看一眼两只手在不在画面里。',
    detail,
    bothHands: true,
    handSize: 'unknown',
    clear: true,
  };
}

/** 结论是否值得拦一下（ok / 跳过的都不拦） */
export function shouldWarn(verdict: FramingVerdict): boolean {
  return verdict === 'no_hands' || verdict === 'too_far' || verdict === 'unclear';
}
