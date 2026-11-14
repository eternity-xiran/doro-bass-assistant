/**
 * 逐帧姿势判断（视觉模型版）。
 *
 * 输入一批从录像里抽出来的画面（base64），输出**每帧一份**结构化标签：
 * 左右手手腕角度、长按手拇指位置、肩与躯干状态、这一帧能不能看清。
 *
 * 设计上照 MediaPipe 关键点的语义命名：将来换成端侧/服务端关键点服务时，
 * 只要把关键点映射成同样的结构返回，客户端合段逻辑与报告页都不用改。
 *
 * 这个函数只描述「看到了什么」，不做鼓励、不判对错、不生成建议——
 * 措辞与结论一律在客户端用 neutral 文案组织。
 *
 * 必须用 verify_jwt=false 部署：客户端裸 fetch 不带 Authorization。
 */
/**
 * AI 网关：OpenAI 兼容的 /chat/completions 地址。
 * 换供应商只改这一行——比如换成阿里云百炼就是
 * 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions'
 */
const AI_CHAT_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions';
/**
 * 视觉模型名。这个函数要把录像抽出来的画面发给模型看，
 * **必须是能读图的模型**——纯文本模型（如 deepseek 系列）收到 base64 图片会直接报错。
 */
const MODEL = 'qwen3-vl-plus';
/** 一次最多看这么多帧：再多容易让模型把顺序弄乱 */
const MAX_FRAMES = 8;
/** 单帧 base64 上限，防止有人把整段视频塞进来 */
const MAX_IMAGE_CHARS = 1_200_000;

type ChatContent =
  | string
  | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>;

type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: ChatContent };

type FrameRequest = { index?: number; tMs?: number; image?: string };

const WRIST_VALUES = ['small', 'neutral', 'large', 'unknown'] as const;
const THUMB_VALUES = ['over_neck', 'behind_neck', 'neutral', 'unknown'] as const;
const SHOULDER_VALUES = ['shrugged', 'relaxed', 'unknown'] as const;
const TORSO_VALUES = ['leaning', 'upright', 'unknown'] as const;

const SYSTEM_PROMPT = `你是一位有 15 年教学经验的电贝斯老师，正在逐帧观看学员练习录像里抽出来的画面。
你的任务只有一个：客观描述每一帧里看到的**动作事实**，不做鼓励、不做总结、不判断对错。

严格输出 JSON，不要 Markdown 代码块，不要任何解释性文字：
{"frames":[{"index":0,"handsInFrame":true,"rightHand":{"wrist":"neutral","thumb":"neutral"},"leftHand":{"wrist":"neutral","thumb":"behind_neck"},"body":{"shoulder":"relaxed","torso":"upright"},"confidence":0.8,"unclear":false,"unclearReason":""}]}

字段取值只能是下面这些字符串：
- wrist: "small"（手腕塌陷或过度弯曲）| "neutral"（自然）| "large"（手腕翘起或过度外翻）| "unknown"
- thumb: "over_neck"（拇指扣在琴颈外侧）| "behind_neck"（拇指在琴颈背面）| "neutral" | "unknown"
- shoulder: "shrugged"（明显耸肩）| "relaxed" | "unknown"
- torso: "leaning"（身体明显前倾或歪斜）| "upright" | "unknown"

规则：
1. frames 数组长度必须等于用户给出的图片数量，index 与图片顺序一一对应（第 1 张图 index 为 0）。
2. 如果这一帧看不到两只手（没入镜、被挡住、太暗、太糊），handsInFrame 填 false，其余动作字段一律 "unknown"，unclear 填 true，unclearReason 用不超过 15 个汉字说明原因。
3. 只在能看清的情况下判断；拿不准就用 "unknown"，绝对不要猜。
4. confidence 是你对这一帧整体判断的把握程度，0 到 1 之间的小数。
5. 不要描述人名、乐器品牌、背景环境，只描述与演奏动作有关的内容。`;

async function resolveServiceAK(req: Request): Promise<string> {
  const projectUrlId = req.headers.get('X-Meoo-Project-Url-Id')?.trim() || '';
  const projectSecretName = `MEOO_PROJECT_API_KEY_${projectUrlId}`;
  return (projectUrlId ? Deno.env.get(projectSecretName) : '') ||
    Deno.env.get('MEOO_PROJECT_API_KEY') || '';
}

function jsonError(message: string, status: number, code?: string): Response {
  return new Response(JSON.stringify({ error: message, ...(code ? { code } : {}) }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** 把 SSE 流汇总成完整文本，RN 端不做流式解析 */
async function aggregateStream(upstream: Response): Promise<string> {
  const reader = upstream.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let fullText = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const payload = trimmed.slice(5).trim();
      if (payload === '[DONE]') continue;
      try {
        const parsed = JSON.parse(payload) as {
          choices?: Array<{ delta?: { content?: string }; message?: { content?: string } }>;
        };
        const piece = parsed.choices?.[0]?.delta?.content ?? parsed.choices?.[0]?.message?.content;
        if (typeof piece === 'string') fullText += piece;
      } catch {
        // 忽略心跳行
      }
    }
  }
  return fullText;
}

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function extractJsonObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** 归一化一帧标签；字段缺失一律 unknown，不猜 */
function normalizeLabel(raw: unknown): Record<string, unknown> {
  const obj = asObject(raw);
  const right = asObject(obj.rightHand);
  const left = asObject(obj.leftHand);
  const body = asObject(obj.body);
  const handsInFrame = obj.handsInFrame !== false;
  const confidenceRaw = typeof obj.confidence === 'number' ? obj.confidence : 0.5;
  const unclear = obj.unclear === true || !handsInFrame;

  return {
    handsInFrame,
    rightHand: {
      wrist: pick(right.wrist, WRIST_VALUES, 'unknown'),
      thumb: pick(right.thumb, THUMB_VALUES, 'unknown'),
    },
    leftHand: {
      wrist: pick(left.wrist, WRIST_VALUES, 'unknown'),
      thumb: pick(left.thumb, THUMB_VALUES, 'unknown'),
    },
    body: {
      shoulder: pick(body.shoulder, SHOULDER_VALUES, 'unknown'),
      torso: pick(body.torso, TORSO_VALUES, 'unknown'),
    },
    confidence: Math.min(1, Math.max(0, confidenceRaw)),
    unclear,
    unclearReason: typeof obj.unclearReason === 'string' ? obj.unclearReason.slice(0, 40) : undefined,
  };
}

Deno.serve(async (req) => {
  const functionName = 'bass-motion-analyze';
  const requestId = crypto.randomUUID().slice(0, 8);
  const startTime = Date.now();

  try {
    const serviceAK = await resolveServiceAK(req);
    if (!serviceAK) {
      console.warn(`[${functionName}] credential missing ${requestId}`);
      return jsonError('当前项目的 AI 服务凭证未就绪，请稍后重试', 503, 'credential_missing');
    }

    const body = (await req.json()) as { frames?: FrameRequest[] };
    const frames = Array.isArray(body.frames) ? body.frames : [];
    const usable = frames
      .filter((f) => typeof f.image === 'string' && f.image.length > 0 && f.image.length <= MAX_IMAGE_CHARS)
      .slice(0, MAX_FRAMES);

    if (usable.length === 0) {
      return jsonError('没有可分析的画面', 400, 'no_frames');
    }

    const listText = usable
      .map((f, i) => `第 ${i + 1} 张画面，index=${i}，视频时刻 ${Math.round((f.tMs ?? 0) / 100) / 10} 秒`)
      .join('\n');

    const userContent: ChatContent = [
      { type: 'text', text: `下面是同一段贝斯练习录像里抽出的 ${usable.length} 帧画面，按时间顺序排列：\n${listText}\n\n请逐帧输出判断结果。` },
      ...usable.map((f) => ({ type: 'image_url' as const, image_url: { url: f.image as string } })),
    ];

    const messages: ChatMessage[] = [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: userContent },
    ];

    console.info(`[${functionName}] request ${requestId} frames=${usable.length}`);

    const upstream = await fetch(AI_CHAT_URL, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${serviceAK}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: MODEL, messages, stream: true }),
      signal: AbortSignal.timeout(75000),
    });

    if (!upstream.ok) {
      const errText = await upstream.text();
      console.warn(`[${functionName}] upstream failed ${requestId} status=${upstream.status}`);
      return jsonError(`视觉模型返回异常：${errText.slice(0, 200)}`, 502, 'upstream_error');
    }

    const text = await aggregateStream(upstream);
    const parsed = extractJsonObject(text);
    if (!parsed) {
      console.warn(`[${functionName}] unparsable ${requestId} chars=${text.length}`);
      return jsonError('视觉模型返回的内容不是 JSON', 502, 'unparsable');
    }

    const rawFrames = Array.isArray(parsed.frames) ? parsed.frames : [];
    const results = usable.map((frame, i) => {
      const raw = rawFrames.find((item) => asObject(item).index === i) ?? rawFrames[i];
      return {
        index: i,
        tMs: typeof frame.tMs === 'number' ? frame.tMs : 0,
        label: raw === undefined ? null : normalizeLabel(raw),
      };
    });

    console.info(
      `[${functionName}] done ${requestId} frames=${results.length} durationMs=${Date.now() - startTime}`,
    );

    return new Response(JSON.stringify({ results, model: MODEL }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Internal Server Error';
    console.warn(`[${functionName}] failed ${requestId}: ${message}`);
    return jsonError(`逐帧分析失败：${message}`, 500, 'internal');
  }
});