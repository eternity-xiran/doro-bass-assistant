/**
 * doro 贝斯助手 · 阿里云函数计算 —— **事件函数 / ES 模块版本**
 *
 * 用于控制台把入口建成 `index.mjs` 的情况（Node.js 18 默认走 ES 模块）。
 * 报错特征：`exports is not defined in ES module scope`
 *
 * 如果入口是 `.js` 且运行时按 CommonJS 解析，请用 index.js。
 * 如果是 Web 函数，请用 index-web.js。
 *
 * 路由：
 *   POST /track  —— 匿名埋点，打成结构化日志（SLS 采集后可直接 SQL）
 *   POST /ai     —— 转发模型请求（key 只在服务端环境变量）
 *
 * 环境变量：AI_CHAT_URL / AI_API_KEY / AI_MODEL / TRACK_TOKEN（可选）
 */

const AI_CHAT_URL = process.env.AI_CHAT_URL || '';
const AI_API_KEY = process.env.AI_API_KEY || '';
const AI_MODEL = process.env.AI_MODEL || 'qwen3-vl-plus';
const TRACK_TOKEN = process.env.TRACK_TOKEN || '';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Track-Token',
};

/** 把 FC 的两种调用形态统一成 { method, path, headers, body } */
function normalize(reqEvent) {
  if (reqEvent && typeof reqEvent.on === 'function') {
    return {
      raw: true,
      method: (reqEvent.method || 'POST').toUpperCase(),
      path: reqEvent.url || '/',
      headers: reqEvent.headers || {},
      readBody: () =>
        new Promise((resolve) => {
          let data = '';
          reqEvent.on('data', (c) => (data += c));
          reqEvent.on('end', () => resolve(data));
        }),
    };
  }
  return {
    raw: false,
    method: (reqEvent.httpMethod || reqEvent.method || 'POST').toUpperCase(),
    path: reqEvent.path || reqEvent.rawPath || '/',
    headers: reqEvent.headers || {},
    readBody: async () => reqEvent.body || '',
  };
}

function parseJson(text) {
  try {
    const v = JSON.parse(text || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

function reply(statusCode, payload) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json', ...CORS },
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
  };
}

function handleTrack(body, headers) {
  if (TRACK_TOKEN && headers['x-track-token'] !== TRACK_TOKEN) {
    return reply(401, { error: 'bad token' });
  }
  const safe = {
    __topic__: 'track',
    event: typeof body.event === 'string' ? body.event.slice(0, 40) : 'unknown',
    device: typeof body.device === 'string' ? body.device.slice(0, 40) : '',
    appVersion: typeof body.appVersion === 'string' ? body.appVersion.slice(0, 20) : '',
    props: {},
  };
  if (body.props && typeof body.props === 'object') {
    for (const [k, v] of Object.entries(body.props)) {
      if (typeof v === 'number' && Number.isFinite(v)) safe.props[String(k).slice(0, 30)] = v;
    }
  }
  console.log(JSON.stringify(safe));
  return reply(204, '');
}

async function handleAi(body) {
  if (!AI_CHAT_URL || !AI_API_KEY) {
    return reply(503, { error: 'AI 未配置：请在函数环境变量里设置 AI_CHAT_URL 与 AI_API_KEY' });
  }
  const messages = Array.isArray(body.messages) ? body.messages : null;
  if (!messages) return reply(400, { error: '缺少 messages' });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 75_000);
  try {
    const upstream = await fetch(AI_CHAT_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${AI_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: typeof body.model === 'string' && body.model ? body.model : AI_MODEL,
        messages,
        stream: false,
      }),
      signal: controller.signal,
    });
    const text = await upstream.text();
    if (!upstream.ok) {
      console.warn(`[ai] upstream ${upstream.status}`);
      return reply(502, { error: `模型返回 ${upstream.status}`, detail: text.slice(0, 300) });
    }
    return reply(200, text);
  } catch (e) {
    console.error('[ai] failed', e && e.message);
    return reply(504, { error: '模型请求失败或超时' });
  } finally {
    clearTimeout(timer);
  }
}

/* ES 模块导出：控制台把入口建成 index.mjs 时必须用这种写法 */
export const handler = async (reqEvent, respOrContext) => {
  const req = normalize(reqEvent);

  if (req.method === 'OPTIONS') {
    if (req.raw && respOrContext && respOrContext.setHeader) {
      respOrContext.statusCode = 204;
      for (const [k, v] of Object.entries(CORS)) respOrContext.setHeader(k, v);
      respOrContext.end();
      return;
    }
    return reply(204, '');
  }

  const path = (req.path || '').split('?')[0];
  const body = parseJson(await req.readBody());

  // 阿里云 FC 的网关可能把路径吃掉（实测收到的是 "/"），所以不能只靠 path 路由。
  // 优先用请求体里的 type 字段，path 只作为直连时的兜底。
  const route =
    typeof body.type === 'string'
      ? body.type
      : path.includes('track')
        ? 'track'
        : path.includes('ai')
          ? 'ai'
          : '';
  console.log(JSON.stringify({ __topic__: 'route', path, route, method: req.method }));

  let result;
  if (route === 'track') result = handleTrack(body, req.headers);
  else if (route === 'ai') result = await handleAi(body);
  else result = reply(404, { error: '未知路由：请在请求体里加 type:"track" 或 type:"ai"' });

  if (req.raw && respOrContext && respOrContext.setHeader) {
    respOrContext.statusCode = result.statusCode;
    for (const [k, v] of Object.entries(result.headers || {})) respOrContext.setHeader(k, v);
    respOrContext.end(result.body);
    return;
  }
  return result;
};
