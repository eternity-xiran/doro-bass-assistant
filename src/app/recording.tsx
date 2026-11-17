/**
 * 双轨录像页：静音录像 + 独立录音 + 录音时同步判音准。
 *
 * 界面上的每条承诺都对应真实行为：
 *   - 录像静音：CameraView 的 mute，录像本身不带音轨；
 *   - 录音独立：hook 先开录音再开相机，并盯着录音时长是否还在增长；
 *     连续约 3 秒不增长 → 判定麦克风被占用，立刻停并报错，**不**偷偷改成「录带声音的视频」；
 *   - 音准单独判：只在录音期间用端侧 PCM 逐音判定，和画面完全无关；
 *     采集不到就明说「这次不判音准」，姿势分析照常跑（两条轨道互不牵连）；
 *   - 录完自动走：上传 → 抽帧 → 逐帧看动作 → 生成报告，全程只报**已处理的帧数**，不编百分比。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { requestRecordingPermissionsAsync } from 'expo-audio';
import SafeView from '../components/SafeView';
import { Button, Card, SectionTitle, Tag } from '../components/ui';
import { VideoStage } from '../components/recording/VideoStage';
import { useDualRecorder } from '../hooks/useDualRecorder';
import type { DualRecording } from '../hooks/useDualRecorder';
import { useRecordingJudge } from '../hooks/useRecordingJudge';
import type { RecordingJudgeResult } from '../hooks/useRecordingJudge';
import { analyzeRecording, countLabeledFrames } from '../services/recording/analyze';
import type { AnalyzeProgress, AnalyzeStage } from '../services/recording/analyze';
import {
  createRecordingJob,
  markJobFailed,
  saveRecordingReport,
  updateJobProgress,
} from '../services/recording/job';
import { removeRecordingObjects, uploadRecordingFiles } from '../services/recording/upload';
import type { UploadStage } from '../services/recording/upload';
import { buildLocalAudioReport } from '../services/recording/local-report';
import { track } from '../services/telemetry';
import { putLocalReport } from '../services/recording/local-report-store';
import { checkFraming } from '../services/recording/framing-check';
import { syntheticFraming } from '../services/recording/framing-core';
import type { FramingResult } from '../services/recording/framing-core';
import { trackRecordingMedia } from '../services/account-files';
import { ALL_LESSONS } from '../constants/course-data';
import { MAX_RECORDING_MS } from '../types/session';
import type { Lesson } from '../types/bass';
import { palette, radius, spacing, typography } from '../constants/theme';

const UPLOAD_LABEL: Record<UploadStage, string> = {
  preparing: '整理文件',
  video: '上传视频',
  audio: '上传音频',
  'signed-url': '获取播放地址',
};

const ANALYZE_LABEL: Record<AnalyzeStage, string> = {
  extract: '从视频里抽帧',
  upload: '保存关键画面',
  analyze: '逐帧看动作',
};

/** 分析流水线的阶段：files = 上传原始文件，其余对应 analyze.ts 的三个阶段 */
type FlowStage = 'files' | AnalyzeStage;

type Flow =
  | { phase: 'idle' }
  | { phase: 'running'; stage: FlowStage; progress: AnalyzeProgress | null; note: string }
  | { phase: 'failed'; stage: FlowStage; message: string }
  | { phase: 'done' };

function pad(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, '0');
}

function fmt(ms: number): string {
  const total = Math.max(0, Math.round(ms));
  return `${pad(total / 60000)}:${pad((total % 60000) / 1000)}`;
}

function newSessionId(): string {
  return `rc${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export default function RecordingScreen() {
  const cameraRef = useRef<CameraView | null>(null);
  /** 前后摄像头切换：对着人练用前置更自然，拍手型用后置更清楚 */
  const [facing, setFacing] = useState<'back' | 'front'>('back');
  /** 取景自检：录制前拍一张，提前发现「手太小 / 少一只手 / 太暗」 */
  const [framing, setFraming] = useState<{ checking: boolean; result: FramingResult | null }>({
    checking: false,
    result: null,
  });
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  /** 相机挂载失败的具体原因（设备被占用、被系统策略禁用等），用于给用户一句能懂的话 */
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [micGranted, setMicGranted] = useState<boolean | null>(null);
  const [hint, setHint] = useState<string | null>(null);

  /*
   * 首次进入就请求相机权限。
   * 之前只在"点开始"时才请求，如果那时用户没注意弹窗直接按了别处，
   * 表现就是"摄像头一直打不开"。提前问，问题当场暴露。
   */
  useEffect(() => {
    if (cameraPermission && !cameraPermission.granted && cameraPermission.canAskAgain) {
      void requestCameraPermission();
    }
  }, [cameraPermission, requestCameraPermission]);

  const rec = useDualRecorder(cameraRef);
  const judge = useRecordingJudge();
  const judgeRef = useRef(judge);
  judgeRef.current = judge;

  const [lesson, setLesson] = useState<Lesson | null>(() => ALL_LESSONS[0] ?? null);
  const [bpm, setBpm] = useState<number>(() => ALL_LESSONS[0]?.bpmRange?.[0] ?? 80);
  const [judgeState, setJudgeState] = useState<'off' | 'on' | 'unavailable'>('off');
  const [judgeReason, setJudgeReason] = useState<string | null>(null);

  const [flow, setFlow] = useState<Flow>({ phase: 'idle' });

  const sessionIdRef = useRef<string | null>(null);
  const uploadedPathsRef = useRef<string[]>([]);
  const uploadedRef = useRef<{ videoPath: string; audioPath: string; videoUrl?: string } | null>(null);
  const jobIdRef = useRef<string | null>(null);
  const judgeResultRef = useRef<RecordingJudgeResult | null>(null);
  const collectedRef = useRef(false);
  const runningRef = useRef(false);
  const ranForRef = useRef<string | null>(null);
  const cancelRef = useRef(false);
  const lastProgressWriteRef = useRef(0);
  const micStalledRef = useRef(false);

  const drills = useMemo(() => ALL_LESSONS.filter((item) => item.pattern && item.pattern.length > 0), []);

  /** 进页面就申请一次麦克风权限，被拒绝时给明确提示而不是静默失败 */
  useEffect(() => {
    let alive = true;
    void requestRecordingPermissionsAsync()
      .then((res) => {
        if (alive) setMicGranted(res.granted);
      })
      .catch((e: unknown) => {
        if (alive) setMicGranted(false);
        console.warn('[recording] 麦克风权限检查失败', e);
      });
    return () => {
      alive = false;
    };
  }, []);

  /** 录制结束（正常停 / 出错 / 麦克风被打断）时把音准结果收回来 */
  useEffect(() => {
    if (rec.phase === 'idle') {
      collectedRef.current = false;
      return;
    }
    if (rec.phase !== 'ready' && rec.phase !== 'error') return;
    if (collectedRef.current) return;
    collectedRef.current = true;

    const result = judgeRef.current.stop();
    judgeResultRef.current = result;
    micStalledRef.current = rec.micStalled;
    setJudgeState(result.notes.length > 0 ? 'on' : 'unavailable');
    setJudgeReason(result.unavailableReason);
  }, [rec.phase, rec.micStalled]);

  const runPipeline = useCallback(async (clip: DualRecording) => {
    if (runningRef.current) return;
    runningRef.current = true;
    cancelRef.current = false;
    setFlow({ phase: 'running', stage: 'files', progress: null, note: '' });

    // 记下这次产生的录像/录音，供「删除我的数据」清掉缓存文件
    trackRecordingMedia([clip.videoUri, clip.audioUri]);

    const sessionId = sessionIdRef.current ?? newSessionId();
    sessionIdRef.current = sessionId;

    // 音频轨道：没采到就明说，绝不画成「没有音频问题」
    const judged = judgeResultRef.current;
    const audioUnavailableReason = micStalledRef.current
      ? '录音被系统打断，这次不判音准。'
      : judged && judged.notes.length > 0 && !judged.unavailableReason
        ? undefined
        : judged?.unavailableReason ?? '这次没有采到可用于判定的音频。';

    /**
     * 降级路径：上传或画面分析走不通时，只出「音频轨」报告。
     *
     * 音频事件本来就在手机上算（逐音判定 + 同步偏移），不需要任何网络；
     * 之前只是因为「先上传」这个顺序，把本来能用的东西一起卡死了。
     * 画面没看就明说没看——报告页靠 frames 为空显示「这次没有做画面分析」。
     */
    const openLocalReport = (note: string) => {
      const report = buildLocalAudioReport({
        sessionId,
        videoUri: clip.videoUri,
        durationMs: clip.durationMs,
        syncOffsetMs: clip.syncOffsetMs,
        judgedNotes: audioUnavailableReason ? [] : judged?.notes ?? [],
        audioUnavailableReason,
        bpm,
      });
      putLocalReport(sessionId, report);
      setFlow({ phase: 'done' });
      setHint(note);
      router.push({
        pathname: '/recording-report',
        params: {
          sessionId,
          local: '1',
          localUri: clip.videoUri,
          durationMs: String(Math.round(clip.durationMs)),
          syncOffsetMs: String(Math.round(clip.syncOffsetMs)),
          jobId: '',
          jobMessage: '',
          analysisError: note,
          labeledFrames: '0',
          totalFrames: '0',
        },
      });
    };

    try {
      // 1. 上传（重试时复用已传的对象，不重复占用流量）
      let uploaded = uploadedRef.current;
      if (!uploaded) {
        const up = await uploadRecordingFiles({
          sessionId,
          videoUri: clip.videoUri,
          audioUri: clip.audioUri,
          onStage: (stage) =>
            setFlow({ phase: 'running', stage: 'files', progress: null, note: UPLOAD_LABEL[stage] }),
        });
        if (!up.ok) {
          if (cancelRef.current) {
            setFlow({ phase: 'idle' });
            setHint('已取消，这次录像没有分析。');
            return;
          }
          // 没登录 / 断网都会走到这里：不再整条放弃，退到纯本地音频报告
          openLocalReport('这次没能上传，报告只包含音频轨；画面没有分析。');
          return;
        }
        uploaded = { videoPath: up.videoPath, audioPath: up.audioPath, videoUrl: up.videoUrl ?? undefined };
        uploadedRef.current = uploaded;
        uploadedPathsRef.current = [up.videoPath, up.audioPath];
      }
      if (!uploaded) {
        setFlow({ phase: 'failed', stage: 'files', message: '没有拿到上传结果，请重试。' });
        return;
      }

      if (cancelRef.current) {
        await removeRecordingObjects(uploadedPathsRef.current);
        uploadedPathsRef.current = [];
        uploadedRef.current = null;
        setFlow({ phase: 'idle' });
        setHint('已取消，并清理了已上传的临时文件。');
        return;
      }

      // 2. 建任务（未登录也要能看本地报告，所以失败不阻断）
      if (!jobIdRef.current) {
        const job = await createRecordingJob({
          videoPath: uploaded.videoPath,
          audioPath: uploaded.audioPath,
          videoStartMs: clip.videoStartMs,
          audioStartMs: clip.audioStartMs,
          durationMs: clip.durationMs,
        });
        if (job.ok) jobIdRef.current = job.job.id;
        else console.info('[recording] 任务未入库', job.message);
      }
      const jobId = jobIdRef.current;

      // 3. 抽帧 + 逐帧看动作（音频事件只做时间轴换算）
      const result = await analyzeRecording({
        sessionId,
        videoUri: clip.videoUri,
        videoUrl: uploaded.videoUrl ?? clip.videoUri,
        videoPath: uploaded.videoPath,
        durationMs: clip.durationMs,
        syncOffsetMs: clip.syncOffsetMs,
        judgedNotes: audioUnavailableReason ? [] : judged?.notes ?? [],
        audioUnavailableReason,
        bpm,
        onProgress: (progress) => {
          setFlow({ phase: 'running', stage: progress.stage, progress, note: ANALYZE_LABEL[progress.stage] });
          // 进度回写别每帧都打一次库，隔一段再写
          if (jobId && progress.done - lastProgressWriteRef.current >= 3) {
            lastProgressWriteRef.current = progress.done;
            void updateJobProgress(jobId, progress.done, progress.total);
          }
        },
      });

      if (!result.ok) {
        // 埋点：分析在哪一步失败的（extract / upload / analyze）
        track('error', { where: 'analyze', code: result.stage });
        if (jobId) void markJobFailed(jobId, result.stage, result.message);
        // 抽帧/看画面失败，但音频轨仍然算得出来 —— 同样退到本地报告
        openLocalReport(`画面分析没做成（${result.message}），这份报告只包含音频轨。`);
        return;
      }

      track('recording_done', {
        durationSec: Math.round(clip.durationMs / 1000),
        frames: (result.report.frames ?? []).length,
        audioEvents: result.report.audioEvents.length,
      });
      const saved = jobId ? await saveRecordingReport(jobId, result.report) : false;
      setFlow({ phase: 'done' });

      router.push({
        pathname: '/recording-report',
        params: {
          sessionId,
          videoUrl: result.report.videoUrl,
          localUri: clip.videoUri,
          durationMs: String(Math.round(clip.durationMs)),
          syncOffsetMs: String(Math.round(clip.syncOffsetMs)),
          jobId: jobId ?? '',
          jobMessage: saved ? '' : '报告已经生成了，但没存到云端：这次关掉页面就看不到。',
          labeledFrames: String(countLabeledFrames(result.report.frames ?? [])),
          totalFrames: String((result.report.frames ?? []).length),
          analysisError: '',
        },
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      console.warn('[recording] 分析流水线异常', message);
      if (jobIdRef.current) void markJobFailed(jobIdRef.current, 'unknown', message);
      setFlow({ phase: 'failed', stage: 'extract', message });
    } finally {
      runningRef.current = false;
    }
  }, [bpm]);

  /** 录完自动开始：用户不用再点一次「上传并分析」 */
  useEffect(() => {
    if (rec.phase !== 'ready' || !rec.result) return;
    if (ranForRef.current === rec.result.videoUri) return;
    ranForRef.current = rec.result.videoUri;
    void runPipeline(rec.result);
  }, [rec.phase, rec.result, runPipeline]);

  /**
   * 拍一张做取景自检。任何失败都不拦路——宁可漏拦，不能挡住用户录。
   */
  const runFramingCheck = useCallback(async () => {
    if (framing.checking) return;
    const cam = cameraRef.current;
    if (!cam) {
      Alert.alert('相机还没准备好', '等预览出现后再点一次');
      return;
    }
    setFraming({ checking: true, result: null });
    try {
      // quality 0.5：只是给模型看机位，不需要原图画质，小图也快
      const shot = await cam.takePictureAsync({ quality: 0.4, base64: true });
      const result = await checkFraming(shot?.base64 ?? '');
      setFraming({ checking: false, result });
    } catch (e) {
      console.warn('[recording] 取景检查失败', e);
      setFraming({
        checking: false,
        result: syntheticFraming('error', e instanceof Error ? e.message : String(e)),
      });
    }
  }, [framing.checking]);

  const onStart = useCallback(async () => {
    setHint(null);
    if (!cameraPermission?.granted) {
      const res = await requestCameraPermission();
      if (res.granted) setHint('相机权限已获取，请再点一次「开始录制」。');
      else setHint('没有相机权限，无法录制。');
      track('error', { where: 'camera', code: 'permission_denied' });
      return;
    }
    if (micGranted === false) {
      const res = await requestRecordingPermissionsAsync();
      setMicGranted(res.granted);
      if (!res.granted) {
        setHint('没有麦克风权限，录音会为空，本次不开始录制。');
        return;
        track('error', { where: 'mic', code: 'permission_denied' });
      }
    }

    collectedRef.current = false;
    judgeResultRef.current = null;
    setJudgeState('off');
    setJudgeReason(null);
    uploadedRef.current = null;
    jobIdRef.current = null;
    sessionIdRef.current = null;
    ranForRef.current = null;
    lastProgressWriteRef.current = 0;
    setFlow({ phase: 'idle' });

    // 埋点：权限都过了、马上开录（录像漏斗第二级）
    track('recording_start', { bpm, lesson: lesson ? 1 : 0 });
    const targetLesson = lesson;
    const targetBpm = bpm;
    void rec.start((audioStartMs) => {
      // 音频真的开录了才开始判定，时间轴直接对齐录音起点
      void judgeRef.current
        .start(targetLesson, targetBpm, audioStartMs)
        .then((ok) => setJudgeState(ok ? 'on' : 'unavailable'))
        .catch((e: unknown) => {
          console.warn('[recording] 音准判定启动失败', e);
          setJudgeState('unavailable');
        });
    });
  }, [bpm, cameraPermission?.granted, lesson, micGranted, rec, requestCameraPermission]);

  const onReset = useCallback(() => {
    uploadedRef.current = null;
    jobIdRef.current = null;
    sessionIdRef.current = null;
    judgeResultRef.current = null;
    ranForRef.current = null;
    collectedRef.current = false;
    lastProgressWriteRef.current = 0;
    setFlow({ phase: 'idle' });
    setJudgeState('off');
    setJudgeReason(null);
    rec.reset();
  }, [rec]);

  const onDelete = useCallback(() => {
    Alert.alert('删除这次录像？', '本机文件会丢弃；已上传的临时文件会一并清理。', [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            await removeRecordingObjects(uploadedPathsRef.current);
            uploadedPathsRef.current = [];
            onReset();
            setHint('已删除这次录像。');
          })();
        },
      },
    ]);
  }, [onReset]);

  const showCamera = rec.phase === 'idle' || rec.phase === 'countdown' || rec.phase === 'recording';
  const remaining = Math.max(0, MAX_RECORDING_MS - rec.elapsedMs);
  const running = flow.phase === 'running';

  return (
    <SafeView edges={['top']}>
      <ScrollView contentContainerStyle={styles.page} showsVerticalScrollIndicator={false}>
        <View style={styles.header}>
          <Pressable onPress={() => router.back()} hitSlop={10} style={styles.backBtn}>
            <Text style={styles.backText}>返回</Text>
          </Pressable>
          <View style={styles.headerText}>
            <Text style={styles.title}>录像复盘</Text>
            <Text style={styles.subtitle}>静音录像 + 独立录音 · 最长 3 分钟</Text>
          </View>
          <Tag
            label={rec.phase === 'recording' ? '录制中' : rec.phase === 'ready' ? '分析中' : '待机'}
            tone={rec.phase === 'recording' ? 'danger' : 'neutral'}
          />
        </View>

        {hint ? (
          <Card style={styles.noticeCard}>
            <Text style={styles.noticeText}>{hint}</Text>
          </Card>
        ) : null}

        {cameraPermission && !cameraPermission.granted ? (
          <Card style={styles.noticeCard}>
            <Text style={styles.noticeTitle}>需要相机权限</Text>
            <Text style={styles.noticeText}>
              {cameraPermission.canAskAgain
                ? '录制的是你的手和琴，画面只留在你自己的设备上。授权后才能开始。'
                : '相机权限已被拒绝，而且系统不会再弹窗。请到「设置 → 应用 → doro贝斯助手 → 权限」里手动打开相机。'}
            </Text>
            {cameraPermission.canAskAgain ? (
              <Button label="授权相机" small onPress={() => void requestCameraPermission()} />
            ) : (
              <Button
                label="去设置里打开"
                small
                onPress={() => {
                  void Linking.openSettings().catch(() => {});
                }}
              />
            )}
          </Card>
        ) : null}

        {cameraError ? (
          <Card style={styles.noticeCard}>
            <Text style={styles.noticeTitle}>摄像头打不开</Text>
            <Text style={styles.noticeText}>{cameraError}</Text>
          </Card>
        ) : null}

        {showCamera ? (
          <View style={styles.cameraWrap}>
            <CameraView
            ref={cameraRef}
            style={styles.camera}
            mode="video"
            mute
            facing={facing}
            // 钉住录像规格：原生默认是 1080p，3 分钟能到 200MB+，
            // 上传时整段读进 JS 内存会直接 OOM。720p / 2Mbps 下 3 分钟约 45MB。
            videoQuality="720p"
            videoBitrate={2_000_000}
            /*
             * 相机打不开时不要只留一片黑。
             * expo-camera 在设备被占用、系统策略禁用等情况下会走这里，
             * 把原始信息翻成一句能照着做的话。
             */
            onMountError={(e: { message?: string }) => {
              const msg = e?.message ?? '未知原因';
              setCameraError(
                /permission/i.test(msg)
                  ? '系统拒绝了相机权限，请到设置里手动打开。'
                  : /in use|busy|occupied/i.test(msg)
                    ? '摄像头正被其他应用占用，关掉那个应用再试。'
                    : `相机初始化失败：${msg}`,
              );
            }}
          />
              {/* 前后摄像头切换：录像时对着人练用前置，拍手型用后置 */}
              <Pressable
                onPress={() => setFacing((f) => (f === 'back' ? 'front' : 'back'))}
                disabled={rec.phase === 'recording' || rec.phase === 'countdown'}
                style={[styles.flipBtn, (rec.phase === 'recording' || rec.phase === 'countdown') && styles.flipBtnOff]}
              >
                <Text style={styles.flipText}>
                  {facing === 'back' ? '切换到前置' : '切换到后置'}
                </Text>
              </Pressable>
            {/*
              取景引导框。
              现在只有"录完才知道手太小/出框"，一次 3 分钟白录；
              给一个固定区域，"手机放多远"就从靠猜变成照着框对。

              它**不是测量、也不做判定** —— 只是参考区域。
              手有没有出框、图清不清楚，仍由录制前的取景自检去问模型；
              这里的作用是让那一步的通过率变高。
            */}
            <View pointerEvents="none" style={styles.guideLayer}>
              <View style={styles.guideFrame}>
                <View style={[styles.guideCorner, styles.cornerTL]} />
                <View style={[styles.guideCorner, styles.cornerTR]} />
                <View style={[styles.guideCorner, styles.cornerBL]} />
                <View style={[styles.guideCorner, styles.cornerBR]} />
                {/* 中线：琴颈大致对准它，画面左右就比较对称 */}
                <View style={styles.guideCenterLine} />
              </View>
              <Text style={styles.guideHint}>把双手和琴颈放进框内</Text>
            </View>
            {rec.phase === 'countdown' ? (
              <View style={styles.overlay}>
                <Text style={styles.countdown}>{rec.countdown > 0 ? rec.countdown : '开始'}</Text>
                <Text style={styles.overlayHint}>把双手和琴颈放进画面</Text>
              </View>
            ) : null}
            {rec.phase === 'recording' ? (
              <View style={styles.recBar}>
                <View style={styles.recDot} />
                <Text style={styles.recTime}>{fmt(rec.elapsedMs)}</Text>
                <Text style={styles.recRemain}>剩余 {fmt(remaining)}</Text>
              </View>
            ) : null}
          </View>
        ) : null}

        {rec.phase === 'idle' ? (
          <>
              <Card style={styles.tipCard}>
                <Text style={styles.tipTitle}>第一步：先看一眼机位</Text>
                <Text style={styles.tipText}>
                  手机横放或斜靠，放在你右前方约 1 米（一张桌子宽），让左手按弦、右手拨弦都在画面里。{'\n'}
                  点下面的按钮拍一张，确认手没出画、也没小到看不清。不检查也能直接录。
                </Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginTop: spacing.sm }}>
                  <Button
                    small
                    variant="secondary"
                    label={framing.checking ? '检查中…' : '检查机位'}
                    onPress={() => void runFramingCheck()}
                  />
                  {framing.result && framing.result.verdict === 'ok' ? <Tag label="机位可以" tone="lime" /> : null}
                  {framing.result && (framing.result.verdict === 'no_hands' || framing.result.verdict === 'too_far' || framing.result.verdict === 'unclear') ? (
                    <Tag label="建议调整" tone="amber" />
                  ) : null}
                </View>
                {framing.result ? (
                  <Text style={styles.tipText}>{framing.result.hint}</Text>
                ) : null}
              </Card>

            <Card style={styles.tipCard}>
              <Text style={styles.tipTitle}>这次练什么</Text>
              <Text style={styles.tipText}>
                选一首，音准就按它的音型逐音比；不选也能录，只是这次不判音准，只分析手型和坐姿。
              </Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
                <Pressable
                  onPress={() => setLesson(null)}
                  style={[styles.chip, lesson === null ? styles.chipOn : null]}
                >
                  <Text style={[styles.chipText, lesson === null ? styles.chipTextOn : null]}>不判音准</Text>
                </Pressable>
                {drills.map((item) => (
                  <Pressable
                    key={item.id}
                    onPress={() => {
                      setLesson(item);
                      setBpm(item.bpmRange?.[0] ?? bpm);
                    }}
                    style={[styles.chip, lesson?.id === item.id ? styles.chipOn : null]}
                  >
                    <Text style={[styles.chipText, lesson?.id === item.id ? styles.chipTextOn : null]}>
                      {item.title}
                    </Text>
                  </Pressable>
                ))}
              </ScrollView>
              <View style={styles.bpmRow}>
                <Text style={styles.metaKey}>速度</Text>
                <Pressable onPress={() => setBpm((v) => Math.max(40, v - 10))} style={styles.stepBtn}>
                  <Text style={styles.stepText}>-10</Text>
                </Pressable>
                <Text style={styles.bpmValue}>{bpm} BPM</Text>
                <Pressable onPress={() => setBpm((v) => Math.min(200, v + 10))} style={styles.stepBtn}>
                  <Text style={styles.stepText}>+10</Text>
                </Pressable>
              </View>
            </Card>

            <Card style={styles.tipCard}>
              <Text style={styles.tipTitle}>录制前</Text>
              <Text style={styles.tipText}>
                1. 手机横放或斜靠放在右前方约 1 米（一张桌子宽），让左手按弦、右手拨弦都在画面里；
                2. 倒计时 3 秒后同时开始静音录像与录音；{'\n'}
                3. 录完自动抽帧看动作，不用你再点上传。
              </Text>
              <Button label="开始录制（3-2-1）" onPress={() => void onStart()} />
              {micGranted === false ? (
                <Text style={styles.warnText}>麦克风权限未开启：录音会为空，本次无法开始。</Text>
              ) : null}
            </Card>
          </>
        ) : null}

        {rec.phase === 'countdown' ? (
          <Card style={styles.tipCard}>
            <Text style={styles.tipText}>倒计时中，做好准备。</Text>
          </Card>
        ) : null}

        {rec.phase === 'recording' ? (
          <Card style={styles.tipCard}>
            <Text style={styles.tipText}>正在同时录：视频静音、麦克风独立。到点自动停，也可以手动停。</Text>
            <Text style={judgeState === 'unavailable' ? styles.warnText : styles.metaHint}>
              {judgeState === 'on'
                ? `音准判定进行中${lesson ? `：${lesson.title}` : ''}`
                : judgeState === 'unavailable'
                  ? judgeReason ?? '这次拿不到分析用的音频，音准不判。'
                  : '正在建立音频判定…'}
            </Text>
            <Button label="停止录制" variant="danger" onPress={() => void rec.finish()} />
          </Card>
        ) : null}

        {rec.error ? (
          <Card style={styles.dangerCard}>
            <Text style={styles.dangerTitle}>{rec.micStalled ? '麦克风很可能被录像占用' : '录制没有完成'}</Text>
            <Text style={styles.dangerText}>{rec.error}</Text>
            <Text style={styles.dangerText}>
              没有自动降级成「录带音频的视频」——那会改变整条链路的口径，需要你确认后再说。
            </Text>
            <Button label="重新开始" small onPress={onReset} />
          </Card>
        ) : null}

        {rec.phase === 'ready' && rec.result ? (
          <>
            <VideoStage source={rec.result.videoUri} />

            <Card style={styles.metaCard}>
              <Text style={styles.metaTitle}>本次录制（实测）</Text>
              <View style={styles.metaRow}>
                <Text style={styles.metaKey}>时长</Text>
                <Text style={styles.metaValue}>{fmt(rec.result.durationMs)}</Text>
              </View>
              <View style={styles.metaRow}>
                <Text style={styles.metaKey}>音视频启动偏差</Text>
                <Text style={styles.metaValue}>{Math.round(rec.result.syncOffsetMs)}ms</Text>
              </View>
              <View style={styles.metaRow}>
                <Text style={styles.metaKey}>音准</Text>
                <Text style={styles.metaValue}>
                  {judgeState === 'on'
                    ? `已逐音判定 ${judgeResultRef.current?.notes.length ?? 0} 个音`
                    : '这次不判音准'}
                </Text>
              </View>
              <Text style={styles.metaHint}>
                偏差来自两次系统时钟记录（先开录音、再开相机），没有做拍手/提示音对齐；
                超过 500ms 会在报告页标为同步失败。
              </Text>
            </Card>

            <Card style={styles.tipCard}>
              <Text style={styles.tipTitle}>分析</Text>
              {flow.phase === 'running' ? (
                <>
                  <Text style={styles.uploadStage}>阶段：{flow.note || '准备中'}</Text>
                  {flow.progress ? (
                    <Text style={styles.metaHint}>
                      {ANALYZE_LABEL[flow.progress.stage]} {flow.progress.done}/{flow.progress.total}
                    </Text>
                  ) : (
                    <Text style={styles.metaHint}>存储接口没有字节级进度，这里只显示阶段，不编百分比。</Text>
                  )}
                  <Button
                    label="取消分析"
                    variant="danger"
                    small
                    onPress={() => {
                      cancelRef.current = true;
                      setHint('正在取消：上传无法中途打断，会在当前文件传完后清理。');
                    }}
                  />
                </>
              ) : flow.phase === 'failed' ? (
                <>
                  <Text style={styles.dangerTitle}>
                    卡在「{flow.stage === 'files' ? '上传文件' : ANALYZE_LABEL[flow.stage]}」
                  </Text>
                  <Text style={styles.dangerText}>{flow.message}</Text>
                  <View style={styles.rowGap}>
                    <Button label="重试分析" small onPress={() => (rec.result ? void runPipeline(rec.result) : undefined)} />
                    <Button
                      label="先看录像"
                      variant="secondary"
                      small
                      onPress={() =>
                        router.push({
                          pathname: '/recording-report',
                          params: {
                            sessionId: sessionIdRef.current ?? '',
                            videoUrl: uploadedRef.current?.videoUrl ?? '',
                            localUri: rec.result?.videoUri ?? '',
                            durationMs: String(Math.round(rec.result?.durationMs ?? 0)),
                            syncOffsetMs: String(Math.round(rec.result?.syncOffsetMs ?? 0)),
                            jobId: jobIdRef.current ?? '',
                            analysisError: flow.message,
                          },
                        })
                      }
                    />
                  </View>
                </>
              ) : flow.phase === 'done' ? (
                <Text style={styles.metaHint}>报告已生成，正在打开…</Text>
              ) : (
                <Text style={styles.metaHint}>录完会自动开始分析，不需要手动上传。</Text>
              )}
            </Card>

            <View style={styles.rowGap}>
              <Button label="重录" variant="secondary" small onPress={onReset} disabled={running} />
              <Button label="删除这段" variant="danger" small onPress={onDelete} disabled={running} />
            </View>
          </>
        ) : null}

        <SectionTitle title="不想录？" />
        <Card style={styles.tipCard}>
          <Text style={styles.tipTitle}>直接看示例报告</Text>
          <Text style={styles.tipText}>
            用内置的 2 分 30 秒示例视频走一遍：两条标记轨、点 02:13 跳转、两个列表、3–5 秒练习卡循环。
            标记点是示例数据，不代表你的真实表现。
          </Text>
          <Button
            label="打开示例报告"
            variant="secondary"
            onPress={() => router.push({ pathname: '/recording-report', params: { demo: '1' } })}
          />
        </Card>

        <Text style={styles.footer}>
          本期没有做：实时对错提示、拍手对齐、骨骼关键点追踪（当前是按帧看画面）。声音和画面各自分析，报告里分开标注。
        </Text>
        <View style={styles.bottomPad} />
      </ScrollView>
    </SafeView>
  );
}

const styles = StyleSheet.create({
  flipBtn: {
    position: 'absolute',
    top: 10,
    right: 10,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  flipBtnOff: { opacity: 0.4 },
  flipText: { ...typography.caption, color: palette.text, fontSize: 12 },
  page: { padding: spacing.md, gap: spacing.md },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingTop: spacing.sm },
  backBtn: { paddingVertical: 6, paddingRight: 4 },
  backText: { ...typography.caption, color: palette.textDim },
  headerText: { flex: 1 },
  title: { ...typography.h1 },
  subtitle: { ...typography.caption, marginTop: 2 },
  noticeCard: { gap: 6 },
  noticeTitle: { fontSize: 13, fontWeight: '700', color: palette.amber },
  noticeText: { fontSize: 12, lineHeight: 18, color: palette.textDim },
  cameraWrap: {
    width: '100%',
    aspectRatio: 3 / 4,
    borderRadius: radius.lg,
    overflow: 'hidden',
    backgroundColor: '#000',
  },
  camera: { flex: 1 },
  /* ---- 取景引导框（纯视觉参考，不做判定）---- */
  guideLayer: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  guideFrame: {
    width: '78%',
    height: '62%',
    borderWidth: 1,
    borderColor: 'rgba(244,239,230,0.28)',
    borderStyle: 'dashed',
    borderRadius: 12,
  },
  guideCorner: {
    position: 'absolute',
    width: 18,
    height: 18,
    borderColor: palette.amber,
  },
  cornerTL: { top: -2, left: -2, borderTopWidth: 3, borderLeftWidth: 3, borderTopLeftRadius: 10 },
  cornerTR: { top: -2, right: -2, borderTopWidth: 3, borderRightWidth: 3, borderTopRightRadius: 10 },
  cornerBL: { bottom: -2, left: -2, borderBottomWidth: 3, borderLeftWidth: 3, borderBottomLeftRadius: 10 },
  cornerBR: { bottom: -2, right: -2, borderBottomWidth: 3, borderRightWidth: 3, borderBottomRightRadius: 10 },
  guideCenterLine: {
    position: 'absolute',
    left: '50%',
    top: 0,
    bottom: 0,
    width: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(244,239,230,0.18)',
  },
  guideHint: {
    marginTop: 10,
    fontSize: 12,
    color: 'rgba(244,239,230,0.75)',
    backgroundColor: 'rgba(11,10,8,0.45)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 10,
    overflow: 'hidden',
  },
  overlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(11,10,8,0.55)',
    gap: spacing.sm,
  },
  countdown: { fontSize: 72, fontWeight: '800', color: palette.amber },
  overlayHint: { fontSize: 13, color: palette.text },
  recBar: {
    position: 'absolute',
    left: spacing.md,
    right: spacing.md,
    bottom: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: 'rgba(11,10,8,0.72)',
    borderRadius: radius.full,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  recDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: palette.danger },
  recTime: { ...typography.mono, color: palette.text, fontVariant: ['tabular-nums'] },
  recRemain: { flex: 1, textAlign: 'right', fontSize: 12, color: palette.textDim },
  tipCard: { gap: spacing.sm },
  tipTitle: { ...typography.subtitle },
  tipText: { fontSize: 13, lineHeight: 20, color: palette.textDim },
  warnText: { fontSize: 12, color: palette.amber },
  dangerCard: { gap: 6, backgroundColor: 'rgba(232,101,75,0.08)', borderColor: 'rgba(232,101,75,0.32)' },
  dangerTitle: { fontSize: 13, fontWeight: '700', color: palette.danger },
  dangerText: { fontSize: 12, lineHeight: 18, color: palette.textDim },
  metaCard: { gap: 6 },
  metaTitle: { fontSize: 13, fontWeight: '700', color: palette.text },
  metaRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  metaKey: { fontSize: 12, color: palette.textDim },
  metaValue: { ...typography.mono, fontVariant: ['tabular-nums'] },
  metaHint: { fontSize: 11, lineHeight: 17, color: palette.textMuted },
  uploadStage: { fontSize: 13, color: palette.amber, fontWeight: '600' },
  rowGap: { flexDirection: 'row', gap: spacing.sm },
  chipRow: { gap: spacing.sm, paddingVertical: 2 },
  chip: {
    paddingHorizontal: spacing.md,
    paddingVertical: 8,
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: palette.border,
    backgroundColor: palette.bgCard,
  },
  chipOn: { borderColor: palette.amber, backgroundColor: 'rgba(240,168,49,0.14)' },
  chipText: { fontSize: 12, color: palette.textDim },
  chipTextOn: { color: palette.amber, fontWeight: '700' },
  bpmRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  bpmValue: { ...typography.mono, fontVariant: ['tabular-nums'] },
  stepBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: palette.border,
  },
  stepText: { fontSize: 12, color: palette.textDim },
  footer: { fontSize: 11, color: palette.textMuted, lineHeight: 17, marginTop: spacing.md },
  bottomPad: { height: spacing.xxl },
});
