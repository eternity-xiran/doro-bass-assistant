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
- **姿势只在「录像复盘」里看，练习过程不开摄像头**。练习只有麦克风：音准、节奏、命中率。早先那套「端侧 `posture-infer` 推断 → 抓帧 → `bass-coach-ai` 复核」的链路已随相机一起移除，`posture-infer.ts` / `posture-decision.ts` 不再存在；`PracticeMetrics.postureLog` 保留字段只是为了兼容历史记录，新记录恒为空。
- 报告页的「姿势观察」**只在真有数据时渲染**（历史记录可能带 `postureLog` 或旧版 `postureScore`）。不要给它加"本次未使用摄像头"这类空态文案 —— 那会让用户以为功能坏了。
- 报告页的 AI 建议在**没有照片**时必须用 `METRICS_ONLY_SYSTEM_PROMPT`（只谈数字、禁止评价手型）。用 `POSTURE_SYSTEM_PROMPT` 会让模型凭空编"左手手腕塌陷、坐姿前倾"——练习本来就没画面，那是纯捏造。
- （已移除）曾经有一条「音频命中 → 问用户要不要看 → 引导框 → 裁剪上传 → 决策落库」的视觉复核链。它依赖练习中开相机，与现在的产品定位冲突（练习只看声音，姿势去录像复盘），代码已删，别再按它理解当前流程。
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
- **调弦表曾经整体高一个八度**：`course-data.ts` 里写 `E1 = MIDI 40`，但 40 是 82.41Hz（E2）；真实低音 E 是 41.20Hz = MIDI 28。后果是每一根弦都判成「低 12 个半音 = 弹错」，准确率永远 0。这个错从初始提交就在，因为**从未在真贝斯上验证过**。现由 `services/fretboard.ts` 统一提供 28/33/38/43，并用「41.2Hz 正弦必须被认成空弦 E」的断言锁死。教训：**频率与 MIDI 的对应关系必须用合成信号验证一次**，不能靠肉眼觉得数字"大概对"。
- 生成式练习（`services/lesson-gen.ts`）有两个会静默出错的陷阱：① 根音若取到最细的弦，一个八度会超出把位窗口，音阶被**截断成两三个音而不报错**——要优先取「窗口内最低的主音」；② 根音搜索与音符映射必须用**同一个窗口**（音阶 7 品），否则根音落在窗口外，同样静默截断。断言「每个音程都必须落在窗口内」专门防这两类。
- TAB 渲染（`services/tab-layout.ts`）最容易错的不是画得丑，而是**弦号与行**：把 E 弦画到最上面一行，屏幕上看不出异常，但谱子读出来整体升高两个八度。缺弦号时必须返回 -1 让调用方跳过，绝不能默认画到第 0 行。注意引擎目前是「一拍一个音」，十六分音符/附点/休止画不了——那不是渲染问题，是引擎没有「时值」概念。
- 激活码「一码一次性」不需要数据库：OSS 的 PUT 带 `x-oss-forbid-overwrite: true`，对象已存在返回 409，**"创建成功"就等于"第一次使用"**，天然原子。重装后同设备可用同一码放行（否则用户重装即永久锁死），换设备才拒绝。签名实现用 RFC 2202 标准向量验证过；阿里云文档里的示例密钥已打码，别拿它当期望值。
- 阿里云 FC 3.0「HTTP 触发器 + 事件函数」传给函数的是 **Buffer**，里面是 API 网关事件 JSON（`rawPath`/`httpMethod`/`body`/`isBase64Encoded`），既不是普通对象也不是原始 HTTP 报文。按对象写会拿到 `undefined`，按原始报文切会切出空 body。排查办法：把收到的参数的 `constructor.name`、`isBuffer`、前 60 字节打出来，别猜。
- 用 PowerShell 把 JSON 传给 `curl.exe` 会**吃掉双引号**，服务器收到 `{props:{v:1}}` 这种非法 JSON。调试服务端时先用 Node 的 `fetch` 发请求，排除"测试工具本身有问题"这一层，否则会一直怀疑服务端。
- 平台后端只有 Deno Edge Functions，没有 FFmpeg/OpenCV/MediaPipe/Python 运行时，所以服务端抽帧+关键点管线在平台内不可能跑；报告里的 mock 数据必须打 `source: 'mock'` 并在页面顶栏明示，不能混进 job 的分析结果。
- **改「坐标系」必须连所有使用方一起改**：修调弦表那次只改了定义（`services/fretboard.ts` 的 28/33/38/43），漏了 25 处课程数据里的裸数字（`[[40,4],[45,4],...]` 本意是空弦）。这类数字**类型完全相同**，`tsc` 一声不响，后果是从「永远判错」恶化成「要求用户弹 12 品」。做法：改了音高/单位/阈值这类常量后，**grep 那个数字本身**（不只 grep 变量名），并给关键数据补「语义断言」——例如「空弦长音这一课的音高集合必须等于 [28,33,38,43]」，而不是只断言"能弹"。
- 同理，`patternOf` 这类"数据转换"函数如果少产出字段（`{midi,name}` 缺 `string/fret`），下游不会报错，只是**静默不显示**：练习页的「N 弦 M 品」和 TAB 谱都空白。凡是「可选字段驱动 UI」的地方，要么在转换处补齐，要么在断言里强制要求字段存在（本项目现在遍历所有课程强制要求 `string/fret` 非空）。
- **同一工作区可能有多个会话同时改代码**。症状：`git status` 里冒出你没写过的改动、`git log` 里出现不是你做的提交（带 BOM 的提交信息是一个可辨识特征）、整文件 diff 其实只是 CRLF/LF 差异。对策：
  ① 提交前先看 `git status` 与 `git log -3`，别默认工作区只有自己；
  ② 用 `git add <具体路径>` 而不是 `git add -A`，避免把别人的半成品一起提交；
  ③ 本仓库是 LF，PowerShell 的 `[IO.File]::WriteAllText` 写出来是 CRLF，会造成整文件 diff，写完要 `.Replace("\r\n", "\n")` 归一；
  ④ 遇到不是自己写的提交，**先审再推**：`git show --stat` 看范围，跑 `tsc` + `tests` + `expo export`，确认能过再 push，别盲目推也别盲目回滚。
- 埋点「写了、发得出去、但服务端看不见」是独立于前端的第二层坑：客户端 `sanitizeProps` 允许「数字 + 短字符串」，而服务端 `handleTrack` 曾经只收 number，于是 `track('error', { where:'mic', code:'start_failed' })` 到服务端只剩事件名、内容全空。**新增带字符串字段的埋点后，必须回到服务端确认它也收字符串**（现在两边都收 ≤40 字符、去掉控制符、字段数上限 8）。判断标准：不是"代码里有没有这行"，而是"SLS 里能不能看到这个字段"。
- 用 PowerShell 的 here-string 给 `git commit -m` 传含引号/中文的多行消息会被拆成多个 pathspec，报 `pathspec ... did not match any file(s)` 而提交根本没发生（`git log` 还停在上一条）。可靠做法：把消息写进临时文件，用 `git commit -F <文件>`，写完删掉。