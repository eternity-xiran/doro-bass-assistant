# 阿里云函数计算部署（10 分钟）

一个函数，两个路由：

| 路由 | 作用 | 你需要做什么 |
|---|---|---|
| `POST /track` | 收匿名埋点 → 打成结构化日志 | 开启日志投递，用 SQL 查 |
| `POST /ai` | 转发模型请求（key 只在服务器） | 填两个环境变量 |

**不需要建数据库、不需要装依赖、不需要域名备案**（函数计算自带 `*.fcapp.run` 域名）。

---

## 一、创建函数

1. 打开 [函数计算控制台](https://fc.console.aliyun.com/) → **创建函数**
2. 选择 **Web 函数**（或「使用示例代码创建」）
3. 运行环境：**Node.js 18**
4. 请求处理程序：`index.handler`
5. 创建后进入在线编辑器，把 `index.js` 的内容整段贴进去 → **保存并部署**

## 二、配环境变量

函数配置 → **环境变量**，加：

| 变量名 | 值 | 必需 |
|---|---|---|
| `AI_CHAT_URL` | `https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions` | 用 `/ai` 时必需 |
| `AI_API_KEY` | 你的百炼 key `sk-...` | 用 `/ai` 时必需 |
| `AI_MODEL` | `qwen3-vl-plus` | 可选 |
| `TRACK_TOKEN` | 随便一串随机字符 | 可选，填了客户端必须带 |

> 只用 `/track` 的话，前两个可以不填。

## 三、创建 HTTP 触发器

函数 → **触发器** → 创建触发器 → 类型选 **HTTP 触发器** → 认证方式选 **无需认证**

创建完会给你一个地址，形如：

```
https://xxxxx.cn-hangzhou.fcapp.run
```

**这个地址就是你的后端根路径。**

## 四、验证

```powershell
# 埋点
Invoke-RestMethod -Method Post `
  -Uri "https://xxxxx.cn-hangzhou.fcapp.run/track" `
  -ContentType 'application/json' `
  -Body '{"event":"ping","device":"test","props":{"n":1}}'

# 应该返回 204（没有响应体）
```

```powershell
# AI 转发
$body = '{"messages":[{"role":"user","content":"你好"}]}'
Invoke-RestMethod -Method Post `
  -Uri "https://xxxxx.cn-hangzhou.fcapp.run/ai" `
  -ContentType 'application/json' -Body $body
```

返回模型 JSON 就说明 key 配对了；返回 `503 AI 未配置` 说明环境变量没填。

## 五、看数据

埋点是 `console.log` 出来的结构化 JSON，格式：

```json
{"__topic__":"track","event":"practice_done","device":"a3f9c2","appVersion":"1.0.0","props":{"durationSec":1120,"score":78}}
```

**开启日志投递**：函数 → 配置 → 日志 → 开启「日志投递到 SLS」，之后在 SLS 控制台可以查询：

```
__topic__: track | select date_trunc('day', __time__) as d, count(distinct device) as dau
                  from log group by d order by d desc limit 30
```

几条常用的：

```sql
-- 日活
__topic__: track and event: app_open
| select date_trunc('day', __time__) as d, count(distinct device) as dau group by d order by d desc

-- 人均练习时长
__topic__: track and event: practice_done
| select avg(props.durationSec) as avg_sec, count(*) as n

-- 7 日留存（按首次出现日期分组）
__topic__: track and event: app_open
| select device, min(date_trunc('day', __time__)) as first_day,
         count(distinct date_trunc('day', __time__)) as active_days
  group by device
```

## 六、接进 App

```bash
# .env 或 GitHub Secrets
EXPO_PUBLIC_TELEMETRY_URL=https://xxxxx.cn-hangzhou.fcapp.run
```

配了才有埋点；不配就完全静默（`track()` 直接 return）。

---

## 成本

| 项 | 免费额度 | 超出 |
|---|---|---|
| 调用次数 | 每月 100 万次 | 按量，很便宜 |
| 执行时间 | 每月 40 万 GB·秒 | 按量 |
| 日志服务 | 每月 500 MB | 按量 |

**一个用户一天 5 次埋点 → 100 个用户一个月约 1.5 万次调用，远在免费额度内。**

## 注意

- 函数在**国内节点**，手机访问不需要代理
- `*.fcapp.run` 域名自带 HTTPS，**不需要备案**
- 别把 key 写进代码，只放环境变量
- `/track` 只收数字和短字符串，**不收任何用户内容**（录音、录像、文字都不收）
