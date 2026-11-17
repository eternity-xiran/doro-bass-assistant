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

import { createHmac, timingSafeEqual } from 'node:crypto';

const AI_CHAT_URL = process.env.AI_CHAT_URL || '';
const AI_API_KEY = process.env.AI_API_KEY || '';
const AI_MODEL = process.env.AI_MODEL || 'qwen3-vl-plus';
const TRACK_TOKEN = process.env.TRACK_TOKEN || '';
/**
 * App 调用凭证。
 *
 * 【为什么需要它】URL 本身不能当凭证。EXPO_PUBLIC_* 会被内联进 bundle，
 * 任何人拿到 APK 或抓到包，就能绕过 App 直接刷这个地址 —— 刷的是你的模型额度。
 *
 * 配上之后：请求头必须带 `x-app-token`，否则 401。
 * 旧包（没带 token 的）会立刻失效，这就是"止血"的手段。
 * 不配则不校验（兼容还没升级的部署）。
 */
const APP_TOKEN = process.env.APP_TOKEN || '';

/* ---------------- 激活码（一次性） ---------------- */

const OSS_BUCKET = process.env.OSS_BUCKET || '';
const OSS_REGION = process.env.OSS_REGION || 'oss-cn-hangzhou';
const OSS_KEY_ID = process.env.OSS_ACCESS_KEY_ID || '';
const OSS_KEY_SECRET = process.env.OSS_ACCESS_KEY_SECRET || '';
/** 白名单，逗号分隔。配了就只认这些码；不配则任何 16 位数字只要没被用过都能激活 */
const ACTIVATION_CODES = (process.env.ACTIVATION_CODES || '')
  .split(',')
  .map((s) => s.replace(/\D/g, ''))
  .filter((s) => s.length === 16);

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Track-Token',
};

/**
 * 把 FC 的几种调用形态统一成 { method, path, headers, readBody }。
 *
 * 实测（阿里云 FC 3.0，HTTP 触发器 + 事件函数）：
 *   第一个参数是 **Buffer**，里面是完整的原始 HTTP 报文：
 *     POST /track HTTP/1.1\r\nHost: ...\r\nContent-Type: ...\r\n\r\n{"type":"track",...}
 *   所以要自己切请求行 / 头 / 体。
 */
function parseRawHttp(buf) {
  const text = buf.toString('utf8');
  const splitAt = text.indexOf('\r\n\r\n');
  const head = splitAt >= 0 ? text.slice(0, splitAt) : text;
  const body = splitAt >= 0 ? text.slice(splitAt + 4) : '';
  const lines = head.split('\r\n');
  const requestLine = lines.shift() || '';
  const m = requestLine.match(/^([A-Z]+)\s+(\S+)/);
  const headers = {};
  for (const line of lines) {
    const idx = line.indexOf(':');
    if (idx > 0) headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
  }
  // 有 Transfer-Encoding 或 chunked 时不做完整解码，直接取原文（我们的客户端不带这些）
  return {
    raw: false,
    method: (m && m[1]) || 'POST',
    path: (m && m[2]) || '/',
    headers,
    readBody: async () => body,
  };
}

/**
 * 形态零解析：阿里云 FC 3.0 的 HTTP 触发器把请求包成 API 网关事件，
 * 以 **Buffer** 的形式传进来，Buffer 里是一段 JSON：
 *
 *   {"version":"v1","rawPath":"/track","httpMethod":"POST",
 *    "headers":{...},"body":"...","isBase64Encoded":false}
 *
 * 所以要先解码成字符串，再尝试 JSON；不是 JSON 才按原始 HTTP 报文处理。
 */
function parseBufferish(buf) {
  const text = buf.toString('utf8').trimStart();
  if (text.startsWith('{')) {
    try {
      const evt = JSON.parse(text);
      if (evt && typeof evt === 'object' && (evt.rawPath || evt.httpMethod || evt.path)) {
        // body 可能在几个不同的字段里（不同网关版本 / 不同内容类型）
        let rawBody = '';
        if (typeof evt.body === 'string' && evt.body) rawBody = evt.body;
        else if (evt.body && typeof evt.body === 'object') rawBody = JSON.stringify(evt.body);
        else if (typeof evt.payload === 'string' && evt.payload) rawBody = evt.payload;
        else if (typeof evt.requestBody === 'string' && evt.requestBody) rawBody = evt.requestBody;
        else if (typeof evt.data === 'string' && evt.data) rawBody = evt.data;
        // 有些网关即使 flag=false 也给了 base64，先试解一次看是不是合法 JSON
        if (rawBody && !rawBody.trimStart().startsWith('{')) {
          try {
            const decoded = Buffer.from(rawBody, 'base64').toString('utf8');
            if (decoded.trimStart().startsWith('{')) rawBody = decoded;
          } catch {
            // 保持原样
          }
        }
        return {
          raw: false,
          method: String(evt.httpMethod || evt.requestContext?.http?.method || 'POST').toUpperCase(),
          path: evt.rawPath || evt.path || '/',
          headers: evt.headers || {},
          readBody: async () =>
            evt.isBase64Encoded === true && rawBody
              ? Buffer.from(rawBody, 'base64').toString('utf8')
              : rawBody,
        };
      }
    } catch {
      // 不是 JSON，按原始 HTTP 报文继续
    }
  }
  return parseRawHttp(buf);
}

/** 把 FC 的几种调用形态统一成 { method, path, headers, readBody } */
function normalize(reqEvent) {
  // 形态零：Buffer / Uint8Array（阿里云 FC 3.0 实测就是这种）
  if (Buffer.isBuffer(reqEvent) || reqEvent instanceof Uint8Array) {
    return parseBufferish(Buffer.isBuffer(reqEvent) ? reqEvent : Buffer.from(reqEvent));
  }

  // 形态零之二：被序列化成「数字键的普通对象」{0:80,1:79,...}
  // JSON 传输后 Buffer 会变成这种形状，Object.keys 全是数字。
  if (
    reqEvent &&
    typeof reqEvent === 'object' &&
    typeof reqEvent.length === 'number' &&
    reqEvent.length > 0 &&
    typeof reqEvent.httpMethod === 'undefined'
  ) {
    const bytes = [];
    for (let i = 0; i < reqEvent.length; i += 1) {
      const v = reqEvent[i];
      if (typeof v !== 'number') return null;
      bytes.push(v & 0xff);
    }
    return parseRawHttp(Buffer.from(bytes));
  }

  // 形态一：Node 风格的 req 流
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
    readBody: async () => {
      const raw = reqEvent.body || '';
      // 阿里云网关有时会把 body 做 base64 编码并以标志位告知
      if (reqEvent.isBase64Encoded === true && typeof raw === 'string' && raw) {
        try {
          return Buffer.from(raw, 'base64').toString('utf8');
        } catch {
          return raw;
        }
      }
      return raw;
    },
  };
}

/**
 * 校验 App 凭证。
 *
 * 用 timingSafeEqual 而不是 === ：`===` 会在第一个不同字符处提前返回，
 * 理论上可以通过响应时间差逐位试探。虽然这里不是高价值目标，
 * 但正确写法只要两行，没有理由用错的。
 */
function appTokenOk(headers) {
  if (!APP_TOKEN) return true;
  const got = String((headers && (headers['x-app-token'] || headers['X-App-Token'])) || '');
  if (got.length !== APP_TOKEN.length) return false;
  try {
    return timingSafeEqual(Buffer.from(got), Buffer.from(APP_TOKEN));
  } catch {
    return false;
  }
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
    /*
     * props 允许数字和**短字符串**。
     *
     * 之前这里只收数字，结果 `track('error', { where: 'mic', code: 'start_failed' })`
     * 这类诊断埋点在服务端被整条丢掉 —— 只剩事件名，不知道是哪个环节出的问题。
     * 现在放行短字符串，但仍在服务端做一次独立过滤：
     *   - 只留可见字符（去掉换行/控制符），避免有人往里塞整段文本
     *   - 长度上限 40，字段数上限 8
     * 客户端本来就会过滤，这里是"不信任客户端"的第二道。
     */
    let count = 0;
    for (const [k, v] of Object.entries(body.props)) {
      if (count >= 8) break;
      const key = String(k).slice(0, 30);
      if (typeof v === 'number' && Number.isFinite(v)) {
        safe.props[key] = v;
        count += 1;
      } else if (typeof v === 'string') {
        const cleaned = v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40);
        if (cleaned) {
          safe.props[key] = cleaned;
          count += 1;
        }
      }
    }
  }
  console.log(JSON.stringify(safe));
  return reply(204, '');
}

/**
 * 取一份可用凭证。
 *
 * 优先级：
 *   1. **函数角色**给的临时凭证（context.credentials）—— 推荐
 *      阿里云 FC 会给函数注入 AssumeRole 的临时密钥（36 小时有效），
 *      代码里不需要任何长期 AK，泄露面从"永久"降到"这一次调用"。
 *   2. 环境变量里的长期 AK —— 兜底，兼容还没配角色的情况。
 *
 * 两种凭证只有一点差别：STS 多一个 securityToken，
 * 而且它**要参与签名**（OSS 文档：以 x-oss-security-token 的形式加入签名字符串）。
 */
function resolveCreds(context) {
  const c = context && context.credentials;
  if (c && c.accessKeyId && c.accessKeySecret) {
    return {
      accessKeyId: c.accessKeyId,
      accessKeySecret: c.accessKeySecret,
      securityToken: c.securityToken || '',
      fromRole: true,
    };
  }
  return {
    accessKeyId: OSS_KEY_ID,
    accessKeySecret: OSS_KEY_SECRET,
    securityToken: '',
    fromRole: false,
  };
}

/**
 * 调 OSS（不装 SDK，手写 V1 签名）。
 *
 * 为什么不用 SDK：阿里云函数计算的在线编辑器装不了依赖，
 * 而 OSS 的 REST 接口只需要一个 HMAC-SHA1 签名，Node 自带 crypto 就够。
 */
function ossSign(method, key, { contentType = '', date, ossHeaders = {}, contentMd5 = '', secret = OSS_KEY_SECRET, bucket = OSS_BUCKET } = {}) {
  // 参与签名的 x-oss-* 头：按名字排序，每个后面必须跟一个换行
  const canonicalHeaders = Object.keys(ossHeaders)
    .sort()
    .map((k) => `${k}:${ossHeaders[k]}\n`)
    .join('');
  const stringToSign = [
    method,
    contentMd5,
    contentType,
    date,
    `${canonicalHeaders}/${bucket}/${key}`,
  ].join('\n');
  return createHmac('sha1', secret).update(stringToSign).digest('base64');
}

async function ossRequest(method, key, { body = '', contentType = '', ossHeaders = {}, creds = null } = {}) {
  const use = creds || {
    accessKeyId: OSS_KEY_ID,
    accessKeySecret: OSS_KEY_SECRET,
    securityToken: '',
    fromRole: false,
  };

  // STS 的 securityToken 必须以 x-oss-security-token 参与签名（官方要求）
  const signedHeaders = { ...ossHeaders };
  if (use.securityToken) signedHeaders['x-oss-security-token'] = use.securityToken;
  // forbid-overwrite 是 OSS 的控制头，值为字符串 'true'
  if (signedHeaders['x-oss-forbid-overwrite'] === true) signedHeaders['x-oss-forbid-overwrite'] = 'true';

  const date = new Date().toUTCString();
  const signature = ossSign(method, key, {
    contentType,
    date,
    ossHeaders: signedHeaders,
    secret: use.accessKeySecret,
  });

  const headers = {
    Date: date,
    Authorization: `OSS ${use.accessKeyId}:${signature}`,
    ...signedHeaders,
  };
  if (contentType) headers['Content-Type'] = contentType;

  const url = `https://${OSS_BUCKET}.${OSS_REGION}.aliyuncs.com/${key}`;
  const res = await fetch(url, {
    method,
    headers,
    body: method === 'GET' || method === 'DELETE' ? undefined : body,
  });
  return { status: res.status, body: await res.text() };
}

/**
 * 激活码兑换。
 *
 * 【怎么做到"一码只能用一次"而不建数据库】
 *   把每个码写成一个 OSS 对象：codes/<码>.json
 *   写入时带 `x-oss-forbid-overwrite: true` —— 对象已存在时 OSS 返回 409。
 *   于是"创建成功"就是"第一次使用"，天然原子，并发也不会撞车。
 *
 * 【重装/换手机的例外】
 *   同一个码 + 同一个设备 id 再来一次，允许通过（否则用户重装就永久锁死）。
 *   设备变了就拒绝 —— 那才是"别人用过了"。
 */
async function handleRedeem(body, creds) {
  const code = String(body.code || '').replace(/\D/g, '');
  if (code.length !== 16) return reply(400, { ok: false, reason: 'format' });

  const device = String(body.device || '').replace(/[^\w-]/g, '').slice(0, 40);
  if (!device) return reply(400, { ok: false, reason: 'device' });

  const canUseEnvKey = Boolean(OSS_KEY_ID && OSS_KEY_SECRET);
  if (!OSS_BUCKET || (!creds?.fromRole && !canUseEnvKey)) {
    return reply(503, { ok: false, reason: 'not_configured' });
  }
  if (ACTIVATION_CODES.length > 0 && !ACTIVATION_CODES.includes(code)) {
    return reply(403, { ok: false, reason: 'invalid' });
  }

  // 码做哈希再当对象名：即使桶被人看到，也拿不到可用的码
  const key = `codes/${createHmac('sha256', 'doro-activation').update(code).digest('hex').slice(0, 32)}.json`;
  const record = JSON.stringify({ device, at: Date.now() });

  try {
    const put = await ossRequest('PUT', key, {
      body: record,
      contentType: 'application/json',
      ossHeaders: { 'x-oss-forbid-overwrite': 'true' },
      creds,
    });

    if (put.status === 200) {
      console.log(JSON.stringify({ __topic__: 'redeem', result: 'first', device }));
      return reply(200, { ok: true, first: true });
    }

    if (put.status === 409) {
      const got = await ossRequest('GET', key, { creds });
      let owner = '';
      try {
        owner = JSON.parse(got.body || '{}').device || '';
      } catch {
        owner = '';
      }
      if (owner && owner === device) {
        console.log(JSON.stringify({ __topic__: 'redeem', result: 'again', device }));
        return reply(200, { ok: true, again: true });
      }
      console.log(JSON.stringify({ __topic__: 'redeem', result: 'used', device }));
      return reply(409, { ok: false, reason: 'used' });
    }

    console.warn('[redeem] oss', put.status, put.body.slice(0, 200));
    // 把 OSS 的原始报错带回响应：配权限/桶名/签名时，只有它能指出问题在哪
    return reply(502, {
      ok: false,
      reason: 'upstream',
      // 排查用：告诉调用方这次用的是角色凭证还是环境变量 AK
      credSource: creds && creds.fromRole ? 'role' : 'env',
      ossStatus: put.status,
      oss: String(put.body || '').slice(0, 400),
    });
  } catch (e) {
    console.error('[redeem] failed', e && e.message);
    return reply(502, {
      ok: false,
      reason: 'upstream',
      error: String((e && e.message) || e).slice(0, 300),
    });
  }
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
  const req = normalize(reqEvent) || { raw: false, method: 'POST', path: '/', headers: {}, readBody: async () => '' };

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
  const rawBody = await req.readBody();
  const body = parseJson(rawBody);

  // 阿里云 FC 的网关可能把路径吃掉（实测收到的是 "/"），所以不能只靠 path 路由。
  // 优先用请求体里的 type 字段，path 只作为直连时的兜底。
  const route =
    typeof body.type === 'string'
      ? body.type
      : path.includes('redeem')
        ? 'redeem'
        : path.includes('track')
          ? 'track'
          : path.includes('ai')
            ? 'ai'
            : '';
  console.log(
    JSON.stringify({
      __topic__: 'route',
      path,
      route,
      method: req.method,
      bodyKeys: Object.keys(body).slice(0, 8),
      rawLen: typeof rawBody === 'string' ? rawBody.length : -1,
      rawPreview: typeof rawBody === 'string' ? rawBody.slice(0, 120) : String(rawBody).slice(0, 120),
    }),
  );

  let result;
  // 三个业务路由都要求 App 凭证；未知路由继续返回 404（不带凭证也不泄露存在性）
  if ((route === 'track' || route === 'ai' || route === 'redeem') && !appTokenOk(req.headers)) {
    console.log(JSON.stringify({ __topic__: 'auth', result: 'denied', route }));
    result = reply(401, { error: '缺少或错误的 x-app-token' });
  } else if (route === 'track' && !body.event) {
    // 埋点缺 event 说明 body 没解析出来：当场 400，别静默写成空数据
    console.log(JSON.stringify({ __topic__: 'bad-body', rawLen: String(rawBody || '').length }));
    result = reply(400, { error: '请求体解析失败或缺少 event 字段' });
  } else if (route === 'track') result = handleTrack(body, req.headers);
  else if (route === 'ai') result = await handleAi(body);
  else if (route === 'redeem') result = await handleRedeem(body, resolveCreds(respOrContext));
  else
    result = reply(404, {
      error: '未知路由：请在请求体里加 type:"track" 或 type:"ai"',
      debug: {
        ctor: reqEvent && reqEvent.constructor ? reqEvent.constructor.name : typeof reqEvent,
        len: reqEvent && typeof reqEvent === 'object' ? reqEvent.length : undefined,
        isBuffer: Buffer.isBuffer(reqEvent),
        isUint8: reqEvent instanceof Uint8Array,
        firstBytes:
          reqEvent && typeof reqEvent === 'object'
            ? String.fromCharCode.apply(
                null,
                Object.keys(reqEvent)
                  .filter((k) => /^\d+$/.test(k))
                  .slice(0, 60)
                  .map((k) => reqEvent[k] & 0x7f),
              )
            : '',
        eventKeys: reqEvent && typeof reqEvent === 'object' ? Object.keys(reqEvent).slice(0, 12) : [],
        method: req.method,
        path: req.path,
        isBase64: reqEvent && reqEvent.isBase64Encoded === true,
        bodyType: typeof reqEvent && typeof reqEvent.body,
        bodyPreview: String((reqEvent && reqEvent.body) || '').slice(0, 300),
      },
    });

  if (req.raw && respOrContext && respOrContext.setHeader) {
    respOrContext.statusCode = result.statusCode;
    for (const [k, v] of Object.entries(result.headers || {})) respOrContext.setHeader(k, v);
    respOrContext.end(result.body);
    return;
  }
  return result;
};
