/**
 * doro 贝斯助手 · 阿里云函数计算 —— **Web 函数**版本
 *
 * 什么时候用这个文件：
 *   你创建函数时选的是「Web 函数」，代码要自己监听端口。
 *   如果选的是「事件函数」，请改用 index.js。
 *
 * 路由：
 *   POST /track  —— 匿名埋点，打成结构化日志
 *   POST /ai     —— 转发模型请求（key 在服务端环境变量）
 *
 * 环境变量：AI_CHAT_URL / AI_API_KEY / AI_MODEL / TRACK_TOKEN（可选）
 */

const http = require('http');

const AI_CHAT_URL = process.env.AI_CHAT_URL || '';
const AI_API_KEY = process.env.AI_API_KEY || '';
const AI_MODEL = process.env.AI_MODEL || 'qwen3-vl-plus';
const TRACK_TOKEN = process.env.TRACK_TOKEN || '';
const PORT = process.env.PORT || 9000;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Track-Token',
};

function send(res, status, payload) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json', ...CORS });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => resolve(data));
  });
}

function parseJson(text) {
  try {
    const v = JSON.parse(text || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

function handleTrack(body, headers) {
  if (TRACK_TOKEN && headers['x-track-token'] !== TRACK_TOKEN) {
    return { status: 401, payload: { error: 'bad token' } };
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
  return { status: 204, payload: '' };
}

async function handleAi(body) {
  if (!AI_CHAT_URL || !AI_API_KEY) {
    return { status: 503, payload: { error: 'AI 未配置：请设置 AI_CHAT_URL 与 AI_API_KEY 环境变量' } };
  }
  const messages = Array.isArray(body.messages) ? body.messages : null;
  if (!messages) return { status: 400, payload: { error: '缺少 messages' } };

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
      return { status: 502, payload: { error: `模型返回 ${upstream.status}`, detail: text.slice(0, 300) } };
    }
    return { status: 200, payload: text };
  } catch (e) {
    console.error('[ai] failed', e && e.message);
    return { status: 504, payload: { error: '模型请求失败或超时' } };
  } finally {
    clearTimeout(timer);
  }
}

const server = http.createServer(async (req, res) => {
  const path = (req.url || '').split('?')[0];

  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS);
    res.end();
    return;
  }

  const body = parseJson(await readBody(req));

  try {
    // 与 index.mjs 一致：优先请求体里的 type，path 只作兜底
    const route =
      typeof body.type === 'string'
        ? body.type
        : path.includes('track')
          ? 'track'
          : path.includes('ai')
            ? 'ai'
            : '';
    if (route === 'track') {
      // 埋点缺 event 说明 body 没解析出来：当场 400，别静默写成空数据
      if (!body.event) {
        send(res, 400, { error: '请求体解析失败或缺少 event 字段' });
        return;
      }
      const out = handleTrack(body, req.headers);
      send(res, out.status, out.payload);
      return;
    }
    if (route === 'ai') {
      const out = await handleAi(body);
      send(res, out.status, out.payload);
      return;
    }
    send(res, 404, { error: '未知路由：请在请求体里加 type:"track" 或 type:"ai"' });
  } catch (e) {
    console.error('[handler] crashed', e && e.stack);
    send(res, 500, { error: '函数内部错误' });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`listening on ${PORT}`);
});
