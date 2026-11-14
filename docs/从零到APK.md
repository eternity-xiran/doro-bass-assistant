# 从零到装上 APK

> 四个阶段，大约 25 分钟。每一步都能独立验证，卡住时知道卡在哪。
> 前置：GitHub 仓库已推送（`main` 上有代码）。

---

## 总览

```
① 建 Supabase 项目        → 拿到 URL + anon key
② 跑初始化 SQL + 关邮箱确认 → 数据库和存储桶就位
③ 把 URL/key 配成 GitHub Secrets
④ 触发构建 → 下 APK → 装到手机
```

---

## ① 建 Supabase 项目

1. https://supabase.com/dashboard → **New project**
2. 填 Project name（随意）、Database Password（**记下来**，以后跑 CLI 要用）、Region 选最近的（新加坡/东京）
3. 等 1–2 分钟初始化完

**取两个值**（后面要填两处）：
Project Settings → **API**

| 名称 | 在哪 | 用途 |
|---|---|---|
| Project URL | `https://xxxx.supabase.co` | `EXPO_PUBLIC_SUPABASE_URL` |
| anon / public key | `eyJ...` 那一长串 | `EXPO_PUBLIC_SUPABASE_ANON_KEY` |

> anon key 是公开的（靠 RLS 保护），可以放心打进 APK。
> **service_role key 绝对不要**放进 App 或仓库。

---

## ② 建表 + 关邮箱确认

### 2.1 跑初始化脚本

1. Supabase → 左侧 **SQL Editor** → **New query**
2. 打开仓库里的 [`docs/supabase-初始化.sql`](supabase-初始化.sql)，**整份复制粘贴**
3. 点 **Run**

这个文件是 `migrations/` 下 13 个文件按顺序拼好的，会创建：

- **8 张表**：`profiles` `practice_sessions` `session_frames` `chat_messages`
  `user_progress` `user_settings` `recording_jobs` `live_runs`
- **2 个存储桶**：`bass-frames`（抓拍帧，公开读）、`bass-recordings`（录像/录音，私有）
- 所有 RLS 策略与索引

**全部语句可重放**，跑两遍不报错。看到 `Success. No rows returned` 就是成功。

### 2.2 关掉邮箱确认（重要）

默认开启时，注册后必须去邮箱点确认链接才能登录；Supabase 自带发信额度很低，容易收不到。

**Authentication → Sign In / Providers → Email → 关掉 `Confirm email`** → Save

> 想保留确认也可以，App 会提示「账号已创建，去邮箱点确认链接」。只是自测时很麻烦。

---

## ③ 配 GitHub Secrets

仓库 → **Settings → Secrets and variables → Actions**

点 **`New repository secret`**（不是上面的 Manage environment secrets），加两条：

| Name | Secret |
|---|---|
| `EXPO_PUBLIC_SUPABASE_URL` | `https://xxxx.supabase.co` |
| `EXPO_PUBLIC_SUPABASE_ANON_KEY` | `eyJ...` |

名称必须一字不差，值不要加引号。

> 这两个是**构建期**注入的，改了必须重新构建，光改 Secret 不会影响已出的 APK。

---

## ④ 构建并安装

### 4.1 触发构建

推一次代码，或者手动：**Actions → Build Android APK → Run workflow → Run workflow**

约 8–12 分钟。

### 4.2 下载

**Actions → 点最新那次运行 → 页面底部 Artifacts → `doro-bass-assistant-apk`**

解压得到 `doro-bass-assistant-main.apk`。

### 4.3 安装

传到手机后点开安装。首次会提示「未知来源」→ 允许。

> APK 是 **debug 签名**的，可以侧载，不能上架 Google Play。

---

## 装完之后先验这四件事

| 检查 | 预期 |
|---|---|
| 能打开、不闪退 | 进去是首页，没有「尚未配置后端」提示 |
| 注册 / 登录 | 用邮箱密码注册，能直接进（或按提示确认邮箱） |
| 首页下拉/刷新 | 不报网络错误 |
| 练一次 → 报告页 | 出现分数；节奏分显示「未测量」是正常的（见下） |

> **节奏分显示「未测量」不是 bug**：它只在逐音测到 `offsetMs` 时才有值，
> 按拍窗口模式本来就不产出这个数据。详见 `src/services/rhythm-score.ts`。

---

## 常见问题

| 现象 | 原因 | 处理 |
|---|---|---|
| 装上去提示「尚未配置后端」 | Secrets 没配或名字写错 | 检查 ③，改完重新构建 |
| 注册后登录失败 | 邮箱确认开着但没确认 | 关掉 Confirm email，或去邮箱点链接 |
| 登录报 `Invalid API key` | anon key 复制不全 | 重新复制，注意别带首尾空格 |
| 上传报 `new row violates row-level security` | 迁移没跑完 | 重跑 ②，确认 7 张表都在 |
| 录像上传失败 403 | `bass-recordings` 桶没建 | 跑 ② 的脚本 |
| 报告页视频打不开 | 签名 URL 过期 | 页面会显示「刷新链接重试」，点它 |
| Actions 报 `Failed to find package 'tools'` | 已修 | 见提交 `8b6b87f` |

---

## 之后要改后端时

| 想做什么 | 改哪里 |
|---|---|
| 换成另一个 Supabase | 改 ③ 的两个 Secret → 重新构建 |
| 改 AI 提示词 | 改 `supabase/functions/bass-coach-ai/index.ts` → **重新部署函数**，不用重打 APK（见 `部署边缘函数.md`） |
| 改 App 界面 | 改 `src/**` → push → CI 自动出 APK |
