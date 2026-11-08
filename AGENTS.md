# 贝斯 AI 教练 — 工程说明

## Dependencies

- `expo-camera`：陪练页相机预览与 `takePictureAsync` 单帧抓拍（固定壳无帧流回调）。
- `expo-audio`：`useAudioRecorder` 录音留档（m4a，仅本机）；`useAudioStream` 取实时 PCM 帧做端侧音高检测。
- `expo-haptics`、`expo-speech`、`expo-image-picker`、`expo-image-manipulator`：节拍提示、语音播报、问答拍照、裁剪。
- `react-native-svg`：图标、评分环、取景框绘制。
- `@supabase/supabase-js`：经平台生成的 `src/supabase/client.ts` 访问数据库、存储与 Edge Function。
- `pitchy`（ESM，MIT）：陪练/调音器每一帧的**影子对照**算法（McLeod MPM），只记录与现有自相关的差异，不参与判定。

## Architecture

- 数据分层：UI → `services/local-store.ts`（SQLite，本地优先）→ `services/cloud.ts`（Supabase 同步 / AI）。
- 陪练运行时：`services/practice-engine.ts` 的 `PracticeController` 用 setInterval 驱动节拍器；音准由 `services/pitch-tracker.ts` + `utils/pitch.ts` 逐音符判定。
- 姿势两段式：① 端侧 `services/posture-infer.ts` 从音准数据毫秒级推断手型问题（零成本、不联网）；② 仅当端侧报出问题时，经用户确认抓一帧 → 按区域裁剪 → `bass-coach-ai`（`mode=posture_verify`）复核 → `services/posture-decision.ts` 做一致性决策。视觉永远不能覆盖音频结论。
- 复核触发链：音频命中 → `pendingReview`（问用户要不要看）→ `activeReview`（引导框）→ 裁剪上传 → 决策落库（`posture_checks_json`）。
- 键值持久化 `utils/storage.ts`；auth session 走 `expo-secure-store`。
- 账号作用域 `services/account-scope.ts` 是唯一来源；本机媒体按账号分目录（`account-files.ts`）；删除数据先云后本地（`data-purge.ts`）。
- 双轨录像报告（`/recording` → `/recording-report`）：数据契约在 `types/session.ts`，纯逻辑在 `services/recording/timeline.ts`（同步偏移、标记位置、seek 目标、练习循环），mock 数据在 `services/recording/mock-report.ts`，上传在 `upload.ts`（私有桶 + 签名 URL），任务在 `job.ts`（`recording_jobs` 表）。`hooks/useDualRecorder.ts` 负责 3-2-1 + 静音视频 + 独立录音的并发录制与麦克风停滞检测；`components/recording/VideoStage.tsx` 是统一的播放/精确 seek 封装。
- 音频事件（橙 `palette.amber`）与姿势事件（蓝 `palette.info`）在数据层就没有交集，报告页也是两个独立列表，不存在合并结论。

## What Didn't Work

- ❌ 想在 Edge Function 里解码上传的录音 → 无 `AudioDecoder`，`npm:audio-decode` 冷启动超时 → 放弃「录音上云分析」，改为端侧实时检测。
- ❌ 想用云端模型做逐帧手部追踪 → 固定壳的 `expo-camera` 只有 `takePictureAsync`（单次数百毫秒），没有帧流回调，预装依赖也无端侧姿态估计 → 改为「端侧音频推断 + 事件触发的单帧复核」。
- ❌ 把视觉模型当实时纠正用 → 拍照 + 上传 + 模型往返秒级，按高频率调用单节练习成本超过任何 C 端订阅价。

## Lessons

- `utils/pitch.ts` 的归一化自相关在低音区会倍频误判：`maxLag` 取 `size/2` 会把 E1 的周期截断，实测 p95 误差可到上千音分；同样信号下 `pitchy` 稳定得多。换算法等于换判定口径，所以先做影子对照（`services/pitch-shadow*.ts`）：同帧并行、只记账、不改分数，攒够样本再决定是否切换。
- 影子层必须与主判定物理隔离：`compareFrame` 返回 void、内部 try/catch 兜住全部异常，且放在 `detectPitch` 之后、判定分支之前，任何失败都不能影响命中/失分。
- `bass-coach-ai` 必须 `verify_jwt=false` 部署：客户端裸 `fetch` 不带 `Authorization`，一旦用默认参数重新部署，全部 AI 调用会 401。
- AI 账号额度用尽时上游返回 403 `QUOTA_EXCEEDED`，函数映射为 502 `upstream_error`；客户端只能按「未完成」处理，不能编结论。
- 沙箱恢复后本地 `onedaybot-dev` 可能与 `nas/onedaybot-dev`（持久化快照）历史分叉，此时非快进推送被拒，外部表现是持续「代码保存错误」；先比对 `git merge-base --is-ancestor nas/onedaybot-dev HEAD`，再 `git merge -s ours nas/onedaybot-dev` 让快照成为祖先，即可恢复可快进。工作区被还原成旧代码时，用 `git log --all -- <文件>` 找回含最新实现的快照提交，`git checkout <sha> -- .` 恢复后别忘了清掉该删的旧文件。
- `tsconfig` 排除 `tests/`：断言脚本在 `tests/` 下，每个 suite 一个独立 tsconfig（只带 node types），编译到 `tests/build-*` 再跑。统一入口 `pnpm test`（`tests/run-all.mjs`）。`tmp/` 只放临时产物，不入库。
- Supabase 删数据前必须先在表上建 DELETE 策略，否则被 RLS 拦下仍返回 `error: null`；删完必须用 `count: 'exact', head: true` 复查。
- 存储对象删除策略按 `(storage.foldername(name))[1] = auth.uid()::text` 隔离，且清云端时要先删对象再删 `session_frames` 行。
- `expo-video`（SDK 56）没有 `seekTo()`：给 `player.currentTime = ms / 1000` 赋值就是精确 seek（`seekTolerance` 默认 0）。跳转误差不能靠嘴说，报告页在 seek 后 300ms 回读 `currentTime` 并把「目标/实际/误差」显示出来。
- `supabase.storage.from()` 接收的是桶 **id**（UUID）而不是桶名；迁移里用固定 UUID 建桶，代码里常量与之对齐，换环境要同时改这两处。
- 静音录像是否抢麦克风只能靠观测判断：`useDualRecorder` 每 200ms 看 `recorderState.durationMillis` 是否还在涨，连续 6 次不动即判定被占用并直接报错停止，绝不静默改成「录带音频的视频」。
- 平台后端只有 Deno Edge Functions，没有 FFmpeg/OpenCV/MediaPipe/Python 运行时，所以服务端抽帧+关键点管线在平台内不可能跑；报告里的 mock 数据必须打 `source: 'mock'` 并在页面顶栏明示，不能混进 job 的分析结果。