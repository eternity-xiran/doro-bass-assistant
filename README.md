# doro贝斯助手

电贝斯自学 App：课程 + 麦克风实时音准判定 + 静音录像双轨复盘。

> 本仓库已从 Meoo 平台导出并完成去平台化，构建与安装包发布全部走 GitHub Actions，不再依赖 Meoo。

---

## 快速开始

```bash
# 1. 安装依赖（Node 22+、pnpm 10）
pnpm install

# 2. 配置后端（可选，见下一节）
cp .env.example .env   # 然后填入你自己的 Supabase 地址与 anon key

# 3. 本地跑起来
pnpm start             # Metro
pnpm android           # 需要本机 Android SDK + 模拟器/真机
```

## 下载安装包（不装任何开发环境）

1. 打开本仓库的 **Releases** 页
2. 下载最新 `doro-bass-assistant-vX.Y.Z.apk`
3. 手机允许「安装未知来源应用」后安装

APK 由 `.github/workflows/android.yml` 自动构建：推 `main` 出 Artifact，打 `v*` tag 出 Release 资产。

> 当前为 **debug 签名**，可直接侧载安装，但不能上架 Google Play。上架另需配置 release keystore。

## 后端

**必须配置自己的 Supabase 才能运行。** 源码里不内置任何后端地址或 anon key——
这个仓库是要公开的，内置别人的密钥等于把凭据一起发布出去。

1. 新建 Supabase 项目
2. 把 `migrations/` 下的 SQL 按文件名顺序执行一遍
3. 复制 `.env.example` 为 `.env`，填入：

```bash
EXPO_PUBLIC_SUPABASE_URL=https://<your-project>.supabase.co
EXPO_PUBLIC_SUPABASE_ANON_KEY=<anon key>
```

4. 重新构建。缺这两个变量时 App 会直接报错并说明缺什么，不会悄悄连到别的实例。

GitHub Actions 里对应两个 Repository Secret：`EXPO_PUBLIC_SUPABASE_URL`、`EXPO_PUBLIC_SUPABASE_ANON_KEY`。
没配的话 CI 仍能打出 APK，但装上去会提示缺少后端配置。

## AI 云函数

`functions/` 下两个 Deno Edge Function：

| 函数 | 作用 |
|---|---|
| `bass-coach-ai` | 复盘点评 / 教练问答 / 旧姿势复核 |
| `bass-motion-analyze` | 逐帧姿势标签（返回 MediaPipe 形状的结构化结果） |

两个函数目前都指向原平台的 AI 网关（`api.meoo.host`）。迁移时把它们各自文件顶部的 `MEOO_AI_BASE_URL` 与 key 环境变量换成自己的模型供应商即可，其余逻辑不用动。

## 目录

```
src/
├─ app/           路由与页面（expo-router）
├─ components/    通用组件
├─ hooks/         录制相关 hook
├─ services/      业务服务（recording/ 是双轨复盘链路）
├─ types/         领域契约（session.ts 是双轨报告的数据结构）
├─ utils/         音高工具与存储
└─ supabase/      客户端（本仓库自行维护）
functions/        Deno Edge Functions
migrations/       Supabase DDL
.github/          CI：自动构建 APK
```

## 技术栈

Expo 56 · React Native 0.85 · React 19 · TypeScript 6（strict）· expo-router · Supabase · Deno Edge Functions · expo-video（抽帧）· expo-audio（实时 PCM）

## 已知状态

- 报告里的姿势分析目前是「客户端抽帧 → 云端视觉模型出标签」，不是端上关键点
- 录像上传把整个文件读进内存，1080p 长录像有 OOM 风险（待修）
- 未接入服务端 Python 管线；离线高帧率分析是下一步
