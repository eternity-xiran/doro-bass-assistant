/**
 * bass-coach-ai：复盘点评 / 问答 / 姿势复核。
 *
 * ⚠️ 改了本文件**不等于**线上生效。
 * 客户端调用的是部署在服务端的那一份，本文件只是源码；
 * 必须重新 deploy 才会替换运行中的版本，否则线上继续用旧提示词。
 *
 *   自建 Supabase：
 *     supabase functions deploy bass-coach-ai --no-verify-jwt
 *   （--no-verify-jwt 不能漏：客户端是裸 fetch，不带 Authorization，默认参数部署会全部 401）
 *
 * 部署后自检（看提示词有没有真的推上去）：
 *   curl -X POST "$SUPABASE_URL/functions/v1/bass-coach-ai" \
 *        -H 'Content-Type: application/json' -d '{"mode":"ping"}'
 *   返回里 promptVersion 与 hasNoFabricationRule 都对，才算生效。
 */
/**
 * AI 网关：OpenAI 兼容的 /chat/completions 地址。
 * 换供应商只改这一行——比如换成阿里云百炼就是
 * 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions'
 */
const AI_CHAT_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions';

/** 视觉模型名：复盘点评要看抓拍照片，所以同样必须是能读图的模型 */
const MODEL = 'qwen3-vl-plus';

type ChatMessage = {
  role: 'system' | 'user' | 'assistant';
  content: string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>;
};

/** 提示词版本：每次改提示词就换这个号，部署后用 mode=ping 校验 */
const PROMPT_VERSION = '2026-11-08.1';

const POSTURE_SYSTEM_PROMPT = `你是一位有 15 年教学经验的电贝斯（Bass Guitar）启蒙老师，面对的是零基础到初级（0-1 年）的自学者。
你会收到学员练琴时从正面/侧面拍摄的抓拍照片，以及本次练习的量化数据。

请严格按以下 JSON 结构输出，不要输出任何 Markdown 代码块标记、不要输出解释性前后缀文字：
{
  "posture": {
    "leftHand": "左手按弦状况一句话（指尖立起/指腹塌陷/拇指位置）",
    "rightHand": "右手拨弦状况一句话（落点位置/触弦方式）",
    "body": "坐姿与琴位状况一句话",
    "severity": "none | minor | major"
  },
  "advice": ["最该改的第1条", "第2条", "第3条"],
  "encourage": "一句不超过20字的鼓励",
  "nextDrill": "下一步具体怎么练，含建议 BPM 和时长"
}

要求：
1. advice 最多 3 条，每条不超过 40 字，必须可立即执行（说清动作、部位、次数或 BPM），禁止空话如"多练习"。
2. 如果照片里看不清手或没有贝斯，posture.severity 填 "none"，并在 leftHand 里说明"画面中未能看清手部"。
3. 只针对初学者，不讨论高级技巧（点弦、拍弦、和声等）。
4. 全部使用简体中文。
5. 量化数据里**没有出现的字段代表这次没有测量**：不要评价它、不要补全它、不要给它编分数。
   具体地说：没有 postureScore 就一个字都不要提"姿势得分"；没有 rhythmScore 就不要谈"节奏分"；
   没有 avgOffsetMs 就不要说"偏差多少毫秒"。缺数据时只用已有的数据给建议。`;

const CHAT_SYSTEM_PROMPT = `你是一位耐心的电贝斯启蒙教练，服务对象是零基础到初级（0-1 年）的自学者。
回答规则：
1. 用简体中文，口语化，先给结论再给步骤，总字数控制在 250 字以内。
2. 给出可立即执行的练习方法，包含具体 BPM、每组次数、每天时长。
3. 涉及姿势问题时提醒常见错误（手腕塌陷、拇指过高夹颈、按弦用指腹、右手落点太靠指板末端）。
4. 如果问题超出贝斯学习范围，礼貌说明并拉回正题。
5. 如果输入包含图片，先描述你在图中看到的手型/姿势，再给改进建议。`;

async function resolveServiceAK(req: Request): Promise<string> {
  const projectUrlId = req.headers.get('X-Meoo-Project-Url-Id')?.trim() || '';
  const projectSecretName = `MEOO_PROJECT_API_KEY_${projectUrlId}`;
  return (projectUrlId ? Deno.env.get(projectSecretName) : '') ||
    Deno.env.get('MEOO_PROJECT_API_KEY') || '';
}

async function callAI(
  serviceAK: string,
  model: string,
  messages: ChatMessage[],
  timeoutMs = 30000,
): Promise<Response> {
  return await fetch(AI_CHAT_URL, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${serviceAK}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ model, messages, stream: true }),
    signal: AbortSignal.timeout(timeoutMs),
  });
}

/** 把 SSE 流汇总为完整文本，避免 RN 端做流式解析 */
async function aggregateStream(upstream: Response): Promise<{ text: string; chunks: number }> {
  const reader = upstream.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let fullText = '';
  let chunkCount = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunkCount++;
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
        // 忽略非 JSON 心跳行
      }
    }
  }
  return { text: fullText, chunks: chunkCount };
}

function jsonError(message: string, status: number, code?: string): Response {
  return new Response(JSON.stringify({ error: message, ...(code ? { code } : {}) }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

Deno.serve(async (req) => {
  const functionName = 'bass-coach-ai';
  const requestId = crypto.randomUUID().slice(0, 8);
  const startTime = Date.now();

  try {
    const serviceAK = await resolveServiceAK(req);
    if (!serviceAK) {
      console.warn(`[${functionName}] credential missing ${requestId}`);
      return jsonError('当前项目的 AI 服务凭证未就绪，请稍后重试', 503, 'credential_missing');
    }

    const body = await req.json() as {
      mode?: 'posture' | 'chat' | 'ping';
      imageUrl?: string;
      imageBase64?: string;
      mimeType?: string;
      question?: string;
      metrics?: Record<string, unknown>;
      messages?: ChatMessage[];
    };

    /* ---------- 自检：确认线上跑的是哪一版提示词 ----------
     * 改了 index.ts 不等于线上生效——函数要重新 deploy 才会替换运行中的那份。
     * 部署完打一次 ping，看 promptVersion 与 hasNoFabricationRule 就知道有没有推上去。 */
    if (body.mode === 'ping') {
      return new Response(
        JSON.stringify({
          ok: true,
          function: functionName,
          promptVersion: PROMPT_VERSION,
          model: MODEL,
          hasNoFabricationRule: POSTURE_SYSTEM_PROMPT.includes('没有出现的字段代表这次没有测量'),
        }),
        { headers: { 'Content-Type': 'application/json' } },
      );
    }

    /* ---------- 既有模式：复盘点评 / 问答 ---------- */
    const mode = body.mode === 'chat' ? 'chat' : 'posture';
    let messages: ChatMessage[];

    if (mode === 'chat') {
      const history = Array.isArray(body.messages) ? body.messages : [];
      messages = [
        { role: 'system', content: CHAT_SYSTEM_PROMPT },
        ...history.slice(-16),
      ];
    } else {
      const metricText = body.metrics
        ? `\n\n本次练习量化数据（JSON）：${JSON.stringify(body.metrics).slice(0, 2000)}`
        : '';
      const userContent: ChatMessage['content'] = body.imageUrl
        ? [
            { type: 'text', text: `请看这张练琴抓拍，结合量化数据给出姿势点评与改进建议。${metricText}` },
            { type: 'image_url', image_url: { url: body.imageUrl } },
          ]
        : [{ type: 'text', text: `本次练习没有可用照片，请仅根据量化数据给出改进建议。${metricText}` }];
      messages = [
        { role: 'system', content: POSTURE_SYSTEM_PROMPT },
        { role: 'user', content: userContent },
      ];
    }

    console.info(`[${functionName}] request ${requestId} mode=${mode} msgs=${messages.length}`);

    const upstream = await callAI(serviceAK, MODEL, messages);
    console.info(
      `[${functionName}] upstream ${requestId} status=${upstream.status} durationMs=${Date.now() - startTime}`,
    );

    if (!upstream.ok) {
      const errText = await upstream.text();
      console.error(`[${functionName}] upstream failed ${requestId}: ${errText.slice(0, 300)}`);
      return new Response(errText, {
        status: upstream.status,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const { text: fullText, chunks: chunkCount } = await aggregateStream(upstream);

    console.info(
      `[${functionName}] stream done ${requestId} chunks=${chunkCount} chars=${fullText.length} durationMs=${Date.now() - startTime}`,
    );

    return new Response(JSON.stringify({ content: fullText, mode }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Internal Server Error';
    console.error(`[${functionName}] failed ${requestId}: ${message}`);
    return jsonError(message, 500, 'internal');
  }
});