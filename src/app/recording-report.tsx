/**
 * 双轨录像报告页。
 *
 * 一条视频、两条**互相独立**的标记轨（音频橙 / 姿势蓝）、两个**分开列**的清单。
 * 刻意不做任何「综合结论」或评分：音频问题只进音频列表，姿势问题只进姿势列表。
 *
 * 数据来源（按优先级）：
 *   1. `demo=1` → 内置示例报告，顶部明示「示例数据」；
 *   2. `jobId` → 从 `recording_jobs.report_json` 读回真实分析结果；
 *   3. 都没有/读不到 → 打开一份空报告并**写明原因**（绝不画成「没有问题」）。
 *
 * 「跳转误差」不是写死的数字：seek 之后 300ms 回读播放器真实位置算出来的。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import SafeView from '../components/SafeView';
import { Button, Card, EmptyState, SectionTitle, Tag } from '../components/ui';
import { EventCard } from '../components/recording/EventCard';
import { FrameStrip } from '../components/recording/FrameStrip';
import { TimelineTracks } from '../components/recording/TimelineTracks';
import { VideoStage } from '../components/recording/VideoStage';
import type { VideoStageHandle } from '../components/recording/VideoStage';
import { buildMockReport } from '../services/recording/mock-report';
import { emptyPostureCopy, remedyFor } from '../services/recording/remedy';
import { buildEmptyReport } from '../services/recording/empty-report';
import { getLocalReport } from '../services/recording/local-report-store';
import { POSTURE_LABEL_TEXT, POSTURE_PART_TEXT, describePostureEvidence, isFrameIssue } from '../services/recording/posture-labels';
import { advanceDrillLoop, startDrillLoop } from '../services/recording/timeline';
import type { DrillLoop } from '../services/recording/timeline';
import { getRecordingJob, loadRecordingReport } from '../services/recording/job';
import { signRecordingVideo } from '../services/recording/upload';
import { getCurrentUserId } from '../services/cloud';
import { canRefreshVideoUrl, chooseVideoSource, deriveVideoPath } from '../services/recording/video-source';
import { validateReport } from '../types/session';
import type { AudioEvent, Drill, RecordingJob, SessionReport } from '../types/session';
import { palette, radius, spacing, typography } from '../constants/theme';
import DEMO_VIDEO from '../../assets/demo-report.mp4';

const AUDIO_TITLE: Record<AudioEvent['type'], string> = {
  pitch_low: '这一段偏低',
  pitch_high: '这一段偏高',
  miss: '这一段没听清有效音高',
  onset_early: '起音偏早',
  onset_late: '起音偏晚',
};

const JOB_LABEL: Record<RecordingJob['status'], string> = {
  queued: '排队中',
  processing: '分析中',
  done: '已完成',
  failed: '失败',
};

const FAIL_STAGE_TEXT: Record<string, string> = {
  extract: '抽帧',
  upload: '缩略图上传',
  analyze: '逐帧分析',
  unknown: '未知环节',
};

const RATES = [1, 0.75, 0.5];

function pad(n: number, len = 2): string {
  return String(Math.max(0, Math.floor(n))).padStart(len, '0');
}

/** 02:13 */
function fmtClock(ms: number): string {
  const total = Math.max(0, Math.round(ms));
  return `${pad(total / 60000)}:${pad((total % 60000) / 1000)}`;
}

/** 02:13.060 */
function fmtMs(ms: number): string {
  const total = Math.max(0, Math.round(ms));
  return `${fmtClock(total)}.${pad(total % 1000, 3)}`;
}

function pick(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? '';
  return value ?? '';
}

type Params = {
  demo?: string;
  sessionId?: string;
  videoUrl?: string;
  localUri?: string;
  durationMs?: string;
  syncOffsetMs?: string;
  jobId?: string;
  jobMessage?: string;
  analysisError?: string;
  /** '1' = 本地降级报告（无上传、只含音频轨） */
  local?: string;
  /** 进页后自动定位到的毫秒位置（从练习报告点问题跳过来时用） */
  atMs?: string;
};

export default function RecordingReportScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<Params>();

  const demo = pick(params.demo) === '1';
  const sessionId = pick(params.sessionId) || 'local-session';
  const signedUrl = pick(params.videoUrl);
  const localUri = pick(params.localUri);
  const jobId = pick(params.jobId);
  const jobMessage = pick(params.jobMessage);
  const analysisError = pick(params.analysisError);
  const isLocal = pick(params.local) === '1';
  const reportedDuration = Number(pick(params.durationMs)) || 0;
  const reportedSync = Number(pick(params.syncOffsetMs)) || 0;

  const [report, setReport] = useState<SessionReport>(() =>
    demo
      ? buildMockReport({ sessionId: 'demo-session', videoUrl: 'demo' })
      : buildEmptyReport({
          sessionId,
          videoUrl: signedUrl || localUri,
          durationMs: reportedDuration,
          syncOffsetMs: reportedSync,
          reason: '正在读取分析结果…',
        }),
  );
  const [loadingReport, setLoadingReport] = useState(!demo);
  const [reportIssue, setReportIssue] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  /** 读回真实报告；读不到就保留空报告并写明原因 */
  useEffect(() => {
    if (demo) return;
    let alive = true;
    setLoadingReport(true);

    void (async () => {
      // 本地降级报告：上传/画面分析没做成，只含音频轨，存在内存暂存区里
      if (isLocal) {
        const local = getLocalReport(sessionId);
        if (!alive) return;
        if (local) {
          setReport(local);
          setReportIssue('');
          setLoadingReport(false);
          return;
        }
      }
      const remote = jobId ? await loadRecordingReport(jobId) : null;
      if (!alive) return;
      if (remote) {
        setReport(remote);
        setReportIssue('');
        setLoadingReport(false);
        return;
      }
      const reason =
        analysisError ||
        (jobId ? '分析结果还没存回来：可能还在跑，或者写入云端失败。' : '这次录像没有做画面分析。');
      setReport(
        buildEmptyReport({
          sessionId,
          videoUrl: signedUrl || localUri,
          durationMs: reportedDuration,
          syncOffsetMs: reportedSync,
          reason,
        }),
      );
      setReportIssue(reason);
      setLoadingReport(false);
    })();

    return () => {
      alive = false;
    };
  }, [demo, jobId, sessionId, signedUrl, localUri, reportedDuration, reportedSync, analysisError, isLocal, reloadKey]);

  const stageRef = useRef<VideoStageHandle | null>(null);
  const drillRef = useRef<{ drill: Drill; loop: DrillLoop } | null>(null);
  const awaitingSeekRef = useRef(false);
  const seekTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const durationRef = useRef(report.durationMs);

  const [durationMs, setDurationMs] = useState(report.durationMs);
  const [currentMs, setCurrentMs] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [playerKey, setPlayerKey] = useState(0);
  const [seekCheck, setSeekCheck] = useState<{ targetMs: number; actualMs: number | null } | null>(null);
  const [drillState, setDrillState] = useState<{ drill: Drill; loop: DrillLoop } | null>(null);
  const [practiced, setPracticed] = useState<Record<string, number>>({});
  const [job, setJob] = useState<RecordingJob | null>(null);

  durationRef.current = durationMs;

  useEffect(() => {
    setDurationMs(report.durationMs);
    setCurrentMs(0);
    drillRef.current = null;
    setDrillState(null);
  }, [report]);

  useEffect(
    () => () => {
      if (seekTimerRef.current) clearTimeout(seekTimerRef.current);
    },
    [],
  );

  /** 任务状态轮询：最多 6 次、10 秒一次，done/failed 立刻停 */
  useEffect(() => {
    if (!jobId) return;
    let alive = true;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const tick = async () => {
      const next = await getRecordingJob(jobId);
      if (!alive) return;
      if (next) setJob(next);
      tries += 1;
      if (tries >= 6) return;
      if (next && (next.status === 'done' || next.status === 'failed')) return;
      timer = setTimeout(() => void tick(), 10_000);
    };

    void tick();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [jobId]);

  const visibleAudio = useMemo(
    () => report.audioEvents.filter((e) => e.endMs <= durationMs + 1),
    [report, durationMs],
  );
  const visiblePosture = useMemo(() => {
    if (!Array.isArray(report.postureEvents)) return [];
    return report.postureEvents.filter((e) => e.endMs <= durationMs + 1);
  }, [report, durationMs]);
  /** 姿势段挂在哪个音频可复盘点上的反查表：卡片上要写出「对应音频 02:13 那一下」 */
  const audioStartById = useMemo(() => {
    const map = new Map<string, number>();
    for (const e of report.audioEvents) map.set(e.id, e.startMs);
    return map;
  }, [report.audioEvents]);
  const frames = report.frames ?? [];
  const labeledFrames = frames.filter((f) => f.label != null).length;
  const hiddenCount =
    report.audioEvents.length + report.postureEvents.length - visibleAudio.length - visiblePosture.length;

  const selfCheck = useMemo(
    () => validateReport({ ...report, durationMs: report.durationMs }),
    [report],
  );

  /** 播放器时间回调：顺带驱动练习卡循环，并记下「练完几遍」 */
  const handleTime = useCallback((ms: number) => {
    setCurrentMs(ms);
    const active = drillRef.current;
    if (!active || active.loop.done) return;

    const loop = active.loop;
    if (awaitingSeekRef.current) {
      // 回跳还没落地时不要重复记一遍
      if (ms < loop.endMs) awaitingSeekRef.current = false;
      return;
    }

    const tick = advanceDrillLoop(loop, ms);
    if (tick.seekToMs !== null) {
      const next = { drill: active.drill, loop: tick.loop };
      drillRef.current = next;
      setDrillState(next);
      awaitingSeekRef.current = true;
      stageRef.current?.seekToMs(tick.seekToMs);
      stageRef.current?.play();
      setIsPlaying(true);
      return;
    }
    if (tick.finished) {
      const next = { drill: active.drill, loop: tick.loop };
      drillRef.current = next;
      setDrillState(next);
      stageRef.current?.pause();
      setIsPlaying(false);
      const drillId = active.drill.id;
      setPracticed((prev) => ({ ...prev, [drillId]: (prev[drillId] ?? 0) + 1 }));
    }
  }, []);

  /**
   * 跳转 + 真实回读。seek 之后等 300ms 再读播放器位置，
   * 显示的误差就是「这条路径在真机上的实际误差」，不是估算值。
   */
  const seekTo = useCallback((targetMs: number) => {
    const max = durationRef.current > 0 ? durationRef.current : targetMs;
    const clamped = Math.max(0, Math.min(targetMs, max));
    stageRef.current?.seekToMs(clamped);
    setSeekCheck({ targetMs: clamped, actualMs: null });
    if (seekTimerRef.current) clearTimeout(seekTimerRef.current);
    seekTimerRef.current = setTimeout(() => {
      const actual = stageRef.current?.getCurrentTimeMs() ?? 0;
      setSeekCheck({ targetMs: clamped, actualMs: actual });
    }, 300);
  }, []);

  /*
   * 从练习报告跳过来时带一个 atMs，进页直接定位到那一秒。
   *
   * 为什么用 setTimeout：播放器在子组件挂载后才可用，立刻 seek 会被丢掉。
   * 为什么用 ref 守着：这个 effect 依赖 report 与 seekTo，页面内任何重渲染
   * 都可能再触发；只有第一次该生效，否则用户手动拖进度条会被拽回去。
   */
  const initialSeekDoneRef = useRef(false);
  useEffect(() => {
    if (initialSeekDoneRef.current) return;
    const target = Number(pick(params.atMs));
    if (!Number.isFinite(target) || target <= 0) return;
    if (!report) return;
    initialSeekDoneRef.current = true;
    const id = setTimeout(() => seekTo(target), 500);
    return () => clearTimeout(id);
  }, [params.atMs, report, seekTo]);

  const togglePlay = useCallback(() => {
    if (isPlaying) {
      stageRef.current?.pause();
      setIsPlaying(false);
      return;
    }
    if (!drillRef.current || drillRef.current.loop.done) {
      drillRef.current = null;
      setDrillState(null);
    }
    stageRef.current?.play();
    setIsPlaying(true);
  }, [isPlaying]);

  const changeRate = useCallback((next: number) => {
    setRate(next);
    stageRef.current?.setRate(next);
  }, []);

  const startDrill = useCallback((drill: Drill) => {
    const loop = startDrillLoop(drill.startMs, drill.endMs, drill.reps);
    const next = { drill, loop };
    drillRef.current = next;
    setDrillState(next);
    awaitingSeekRef.current = true;
    stageRef.current?.seekToMs(drill.startMs);
    stageRef.current?.play();
    setIsPlaying(true);
    setSeekCheck({ targetMs: drill.startMs, actualMs: null });
    if (seekTimerRef.current) clearTimeout(seekTimerRef.current);
    seekTimerRef.current = setTimeout(() => {
      const actual = stageRef.current?.getCurrentTimeMs() ?? 0;
      setSeekCheck({ targetMs: drill.startMs, actualMs: actual });
    }, 300);
  }, []);

  const stopDrill = useCallback(() => {
    awaitingSeekRef.current = false;
    drillRef.current = null;
    setDrillState(null);
    stageRef.current?.pause();
    setIsPlaying(false);
  }, []);

  /**
   * 播放地址：签名 URL 只有 1 小时有效期，落库之后必然过期。
   * 所以报告里存的是 `videoPath`，每次打开都现场重签一次。
   *
   * 老报告（修复前落库的）没有 videoPath，只有过期的 videoUrl。
   * 它们不是没救：对象键是按 `{userId}/{sessionId}/video.mp4` 固定布局的，
   * 直接按布局反推一次就能重新签名——省掉"只能重录"。
   */
  const [videoSrc, setVideoSrc] = useState<string | null>(null);
  const [signingVideo, setSigningVideo] = useState(false);
  /** 最终拿到的对象路径（可能是反推出来的），错误提示据此判断能不能刷新 */
  const [videoPathResolved, setVideoPathResolved] = useState<string | null>(null);

  const resolveVideoSrc = useCallback(async () => {
    if (report.source === 'mock') {
      setVideoSrc(chooseVideoSource({ source: 'mock' }));
      return;
    }

    let path: string | null = report.videoPath ?? null;
    if (!canRefreshVideoUrl(path)) {
      const uid = await getCurrentUserId();
      path = deriveVideoPath(uid, report.sessionId);
    }
    setVideoPathResolved(path);

    let fresh: string | null = null;
    if (canRefreshVideoUrl(path)) {
      setSigningVideo(true);
      try {
        fresh = await signRecordingVideo(path as string);
      } finally {
        setSigningVideo(false);
      }
    }
    setVideoSrc(
      chooseVideoSource({
        source: report.source,
        videoUrl: report.videoUrl,
        videoPath: path,
        localUri,
        freshSignedUrl: fresh,
      }),
    );
    if (fresh) setVideoError(null);
  }, [report, localUri]);

  useEffect(() => {
    void resolveVideoSrc();
  }, [resolveVideoSrc]);

  const retryVideo = useCallback(() => {
    setVideoError(null);
    setPlayerKey((k) => k + 1);
    void resolveVideoSrc();
  }, [resolveVideoSrc]);

  const retryReport = useCallback(() => {
    setReportIssue('');
    setReloadKey((k) => k + 1);
  }, []);

  const source = videoSrc === 'demo' ? DEMO_VIDEO : videoSrc || localUri;
  const seekDelta =
    seekCheck && seekCheck.actualMs !== null ? Math.abs(seekCheck.actualMs - seekCheck.targetMs) : null;
  const drillOf = (eventId: string): Drill | undefined => report.drills.find((d) => d.eventId === eventId);
  /**
   * 三态徽标：不能再用"有没有事件"来判断分析是否完成——
   * 一次真实分析完全可能一个可复盘点都没有（那次弹得很好），
   * 那会被误显示成"分析未完成"。真正的判据是 audioStatus：
   *   judged      = 分析跑完了（哪怕 0 条）
   *   unavailable = 抽取/判定失败，空报告（buildEmptyReport 产出的就是这种）
   */
  const analysisDone = report.audioStatus === 'judged';
  const badge =
    report.source === 'mock'
      ? { label: '示例数据', tone: 'amber' as const }
      : !analysisDone
        ? { label: '分析未完成', tone: 'neutral' as const }
        : // 没有帧 = 画面根本没看（本地降级报告就是这样），不能标成「真实分析」
          frames.length === 0
          ? { label: '仅音频分析', tone: 'amber' as const }
          : { label: '真实分析', tone: 'lime' as const };

  return (
    <SafeView edges={['top']}>
      <ScrollView contentContainerStyle={styles.page} showsVerticalScrollIndicator={false}>
        <View style={styles.header}>
          <Pressable onPress={() => router.back()} hitSlop={10} style={styles.backBtn}>
            <Text style={styles.backText}>返回</Text>
          </Pressable>
          <View style={styles.headerText}>
            <Text style={styles.title}>双轨录像报告</Text>
            <Text style={styles.subtitle}>
              音频 {visibleAudio.length} 条 · 姿势 {visiblePosture.length} 条 · 检查 {frames.length} 帧
            </Text>
          </View>
          <Tag label={badge.label} tone={badge.tone} />
        </View>

        {report.source === 'mock' ? (
          <Card style={styles.noticeCard}>
            <Text style={styles.noticeTitle}>当前展示的是示例分析结果</Text>
            <Text style={styles.noticeText}>
              这一份是内置的示例报告，标记点不代表这条录像的真实表现。播放、跳转、双轨、练习循环都是真实可用的。
            </Text>
          </Card>
        ) : null}

        {reportIssue ? (
          <Card style={styles.noticeCard}>
            <Text style={styles.noticeTitle}>这次没有完整的分析结果</Text>
            <Text style={styles.noticeText}>{reportIssue}</Text>
            {(() => {
              const copy = emptyPostureCopy({
                frameCount: frames.length,
                audioEventCount: visibleAudio.length,
              });
              return (
                <>
                  <Text style={styles.noticeText}>为什么空：{copy.why}</Text>
                  <Text style={styles.noticeText}>仍然可信：{copy.stillTrustworthy}</Text>
                  <Text style={styles.noticeText}>{copy.nextTime}</Text>
                </>
              );
            })()}
            <View style={styles.rowGap}>
              {jobId ? <Button label="重新读取" small onPress={retryReport} /> : null}
              <Button label="回到录制页重录" variant="secondary" small onPress={() => router.replace('/recording')} />
            </View>
          </Card>
        ) : null}

        {loadingReport ? (
          <Card style={styles.noticeCard}>
            <Text style={styles.noticeText}>正在读取分析结果…</Text>
          </Card>
        ) : null}

        {jobMessage ? (
          <Card style={styles.noticeCard}>
            <Text style={styles.noticeText}>{jobMessage}</Text>
          </Card>
        ) : null}

        {report.syncFailed ? (
          <Card style={styles.dangerCard}>
            <Text style={styles.dangerTitle}>音视频同步偏差偏大</Text>
            <Text style={styles.dangerText}>
              两条轨起点相差 {Math.round(report.syncOffsetMs)}ms，超过 500ms 容差。
              时间轴可能整体错位，建议重录一次；本期没有做拍手/提示音对齐。
            </Text>
          </Card>
        ) : null}

        {selfCheck.length > 0 ? (
          <Card style={styles.dangerCard}>
            <Text style={styles.dangerTitle}>报告自检未通过（前 3 条）</Text>
            {selfCheck.slice(0, 3).map((p) => (
              <Text key={p} style={styles.dangerText}>
                · {p}
              </Text>
            ))}
          </Card>
        ) : null}

        {videoError ? (
          <Card style={styles.dangerCard}>
            <Text style={styles.dangerTitle}>视频加载失败</Text>
            <Text style={styles.dangerText}>{videoError}</Text>
            <View style={styles.rowGap}>
              <Button label="重新加载" small onPress={retryVideo} />
              <Button label="回到录制页" variant="secondary" small onPress={() => router.replace('/recording')} />
            </View>
          </Card>
        ) : null}

        {/*
          示例报告要让人一眼看出"这不是我的录像"。
          内置的 demo 素材是彩条测试图，技术上标准，但在手机上看很像花屏/乱码，
          所以示例数据时把画面压暗，并明确盖上「示例画面」。
        */}
        <View>
          <VideoStage
            key={playerKey}
            ref={stageRef}
            source={source}
            onTimeMs={handleTime}
            onReady={(actual) => {
              if (actual > 0 && Math.abs(actual - durationMs) > 500) setDurationMs(actual);
            }}
            onError={(message) => {
              setVideoError(message);
              console.warn('[recording-report] 视频加载失败', message);
            }}
          />
          {report.source === 'mock' ? (
            <View pointerEvents="none" style={styles.mockOverlay}>
              {/* 一条斜置的"琴颈"示意，让占位画面不至于是一块纯黑 */}
              <View style={styles.mockNeck}>
                {[0, 1, 2, 3, 4, 5].map((k) => (
                  <View key={k} style={styles.mockFret} />
                ))}
              </View>
              <Text style={styles.mockOverlayTitle}>示例画面</Text>
              <Text style={styles.mockOverlayHint}>不是你的录像</Text>
              <Text style={styles.mockTimecode}>{fmtClock(currentMs)} / {fmtClock(durationMs)}</Text>
            </View>
          ) : null}
        </View>

        {videoError ? (
          <Card style={styles.videoErrorCard}>
            <Text style={styles.videoErrorText}>
              视频没加载出来：{videoError}
              {canRefreshVideoUrl(videoPathResolved)
                ? '（多半是链接过期了，刷新一下就好）'
                : '（这条报告没有存对象路径，只能重录）'}
            </Text>
            <View style={styles.videoErrorActions}>
              <Button
                label={signingVideo ? '刷新中…' : '刷新链接重试'}
                variant="secondary"
                small
                onPress={retryVideo}
              />
              <Button
                label="回到录制页重录"
                variant="secondary"
                small
                onPress={() => router.replace('/recording')}
              />
            </View>
          </Card>
        ) : signingVideo ? (
          <Text style={styles.signingHint}>正在刷新播放链接…</Text>
        ) : null}

        <View style={styles.controls}>
          <Button label={isPlaying ? '暂停' : '播放'} small onPress={togglePlay} />
          <Text style={styles.clock}>
            {fmtClock(currentMs)} / {fmtClock(durationMs)}
          </Text>
        </View>

        <View style={styles.rateRow}>
          <Text style={styles.rateLabel}>倍速</Text>
          {RATES.map((r) => (
            <Pressable
              key={r}
              onPress={() => changeRate(r)}
              style={[styles.rateBtn, rate === r ? styles.rateOn : null]}
            >
              <Text style={[styles.rateText, rate === r ? styles.rateTextOn : null]}>{r}×</Text>
            </Pressable>
          ))}
          <View style={styles.grow} />
          <Text style={styles.rateHint}>慢放看手型更清楚</Text>
        </View>

        <Card style={styles.trackCard}>
          <Text style={styles.trackTitle}>时间轴标记（点轨道任意位置也会跳转）</Text>
          <TimelineTracks
            durationMs={durationMs}
            currentMs={currentMs}
            audioMarkers={visibleAudio.map((e) => ({ id: e.id, startMs: e.startMs, endMs: e.endMs }))}
            postureMarkers={visiblePosture.map((e) => ({ id: e.id, startMs: e.startMs, endMs: e.endMs }))}
            onSeekMs={seekTo}
          />
          <View style={styles.legendRow}>
            <View style={[styles.legendDot, { backgroundColor: palette.amber }]} />
            <Text style={styles.legendText}>音频</Text>
            <View style={[styles.legendDot, { backgroundColor: palette.info }]} />
            <Text style={styles.legendText}>姿势</Text>
            <View style={styles.grow} />
            <Text style={styles.legendText}>同步偏差 {Math.round(report.syncOffsetMs)}ms</Text>
          </View>
        </Card>

        <Card style={styles.checkCard}>
          <Text style={styles.checkTitle}>跳转自检（seek 后回读播放器真实位置）</Text>
          {seekCheck ? (
            <View style={styles.checkRow}>
              <Text style={styles.checkItem}>目标 {fmtMs(seekCheck.targetMs)}</Text>
              <Text style={styles.checkItem}>
                实际 {seekCheck.actualMs === null ? '读取中…' : fmtMs(seekCheck.actualMs)}
              </Text>
              <Text
                style={[
                  styles.checkItemStrong,
                  seekDelta !== null && seekDelta > 500 ? styles.checkBad : styles.checkGood,
                ]}
              >
                {seekDelta === null ? '误差 —' : `误差 ${seekDelta}ms`}
              </Text>
            </View>
          ) : (
            <Text style={styles.checkHint}>点标记或卡片上的「跳到这一段」后，这里会显示实际落点与误差。</Text>
          )}
        </Card>

        {jobId ? (
          <Card style={styles.jobCard}>
            <View style={styles.jobHead}>
              <Text style={styles.jobTitle}>分析任务</Text>
              <Tag
                label={job ? JOB_LABEL[job.status] : '查询中'}
                tone={job?.status === 'done' ? 'lime' : job?.status === 'failed' ? 'danger' : 'neutral'}
              />
            </View>
            <Text style={styles.jobText}>任务号 {jobId.slice(0, 8)}</Text>
            {job ? (
              <Text style={styles.jobText}>
                已处理 {job.analyzedFrames ?? 0}/{job.totalFrames ?? 0} 帧
                {job.failureStage ? ` · 卡在「${FAIL_STAGE_TEXT[job.failureStage] ?? job.failureStage}」` : ''}
              </Text>
            ) : null}
            {job?.errorMessage ? <Text style={styles.jobText}>错误：{job.errorMessage}</Text> : null}
          </Card>
        ) : null}

        {frames.length > 0 ? (
          <Card style={styles.trackCard}>
            <Text style={styles.trackTitle}>
              画面检查（{frames.length} 帧，{labeledFrames} 帧有结果，点一下跳到那一刻）
            </Text>
            <FrameStrip frames={frames} currentMs={currentMs} onSeek={seekTo} />
          </Card>
        ) : null}

        {hiddenCount > 0 ? (
          <Text style={styles.hint}>有 {hiddenCount} 条标记超出本条视频时长，已隐藏。</Text>
        ) : null}

        <SectionTitle title="音频可复盘点" action={`${visibleAudio.length} 条`} />
        {report.audioStatus === 'unavailable' ? (
          <Card style={styles.noticeCard}>
            <Text style={styles.noticeTitle}>这次没有判音准</Text>
            <Text style={styles.noticeText}>
              {report.audioStatusReason ?? '录音期间没有采到可用于判定的音频。'}
            </Text>
            <Text style={styles.noticeText}>音频轨是空的，不代表这段弹得没问题。</Text>
          </Card>
        ) : visibleAudio.length === 0 ? (
          <Card>
            <Text style={styles.emptyLine}>这次没有出现明显偏差。</Text>
          </Card>
        ) : (
          visibleAudio.map((event) => {
            const drill = drillOf(event.id);
            return (
              <EventCard
                key={event.id}
                kind="audio"
                kindLabel="音频"
                timeLabel={fmtClock(event.startMs)}
                title={AUDIO_TITLE[event.type]}
                detail={event.detail}
                confidence={event.confidence}
                drill={drill}
                practicedCount={drill ? practiced[drill.id] : 0}
                drillActive={Boolean(drillState && drill && drillState.drill.id === drill.id && !drillState.loop.done)}
                onSeek={() => seekTo(event.startMs)}
                onDrill={() => drill && startDrill(drill)}
                onStopDrill={stopDrill}
              />
            );
          })
        )}

        <SectionTitle title="姿势可复盘点" action={`${visiblePosture.length} 条`} />
        {visiblePosture.length === 0 ? (
          <Card>
            <Text style={styles.emptyLine}>
              {frames.length > 0
                ? `这次检查了 ${frames.length} 帧，其中 ${labeledFrames} 帧有结果，没有发现需要单独标出的动作。`
                : '这次没有做画面分析，姿势轨是空的。'}
            </Text>
          </Card>
        ) : (
          visiblePosture.map((event) => {
            const drill = drillOf(event.id);
            const part = POSTURE_PART_TEXT[event.part] ?? '身体姿态';
            const relatedMs = event.relatedAudioEventId
              ? audioStartById.get(event.relatedAudioEventId)
              : undefined;
            const related =
              relatedMs != null ? ` · 对应音频 ${fmtClock(relatedMs)} 那一下` : '';
            return (
              <EventCard
                key={event.id}
                kind="posture"
                kindLabel={part}
                timeLabel={fmtClock(event.startMs)}
                title={`AI 观察：${POSTURE_LABEL_TEXT[event.label] ?? '这一处可以再调整一下'}`}
                detail={`${describePostureEvidence(event)} · 观察部位：${part}${related}${isFrameIssue(event) ? ' · 这一处是画面本身的问题，不是你的动作' : ''}`}
                confidence={event.confidence}
                confidenceLabel="模型自评"
                unclear={event.unclear}
                unclearReason={event.unclearReason}
                thumbnailUrl={event.thumbnailUrl}
                drill={drill}
                practicedCount={drill ? practiced[drill.id] : 0}
                drillActive={Boolean(drillState && drill && drillState.drill.id === drill.id && !drillState.loop.done)}
                onSeek={() => seekTo(event.startMs)}
                onDrill={() => drill && startDrill(drill)}
                onStopDrill={stopDrill}
              />
            );
          })
        )}

        {report.audioStatus !== 'unavailable' &&
        visibleAudio.length === 0 &&
        visiblePosture.length === 0 &&
        frames.length === 0 ? (
          <EmptyState
            title="这次没有可复盘点"
            hint="两条轨都是空的：可以换一段更长的录像，或者继续按现在的状态练习。"
          />
        ) : null}

        <Text style={styles.footer}>
          说明：这里只给「可复盘点」和可跳转的片段，不给结论也不评分。音频与姿势各自独立判定，不做合并判断。
        </Text>
        <View style={styles.bottomPad} />
      </ScrollView>
    </SafeView>
  );
}

const styles = StyleSheet.create({
  mockOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(11,10,8,0.94)',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  mockOverlayTitle: {
    ...typography.h2,
    color: palette.text,
    letterSpacing: 4,
  },
  mockNeck: {
    position: 'absolute',
    width: '120%',
    height: 54,
    backgroundColor: 'rgba(120,88,52,0.35)',
    transform: [{ rotate: '-16deg' }],
    flexDirection: 'row',
    justifyContent: 'space-around',
    alignItems: 'center',
  },
  mockFret: {
    width: 2,
    height: 54,
    backgroundColor: 'rgba(220,200,170,0.35)',
  },
  mockTimecode: {
    ...typography.caption,
    color: palette.textDim,
    fontVariant: ['tabular-nums'],
  },
  mockOverlayHint: {
    ...typography.caption,
    color: palette.amber,
  },
  videoErrorCard: { marginTop: spacing.sm, gap: spacing.sm },
  videoErrorText: { ...typography.caption, color: palette.danger, lineHeight: 18 },
  videoErrorActions: { flexDirection: 'row', gap: spacing.sm },
  signingHint: { ...typography.caption, color: palette.textDim, marginTop: spacing.xs },
  page: { padding: spacing.md, gap: spacing.md },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingTop: spacing.sm },
  backBtn: { paddingVertical: 6, paddingRight: 4 },
  backText: { ...typography.caption, color: palette.textDim },
  headerText: { flex: 1 },
  title: { ...typography.h1 },
  subtitle: { ...typography.caption, marginTop: 2 },
  rowGap: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
  noticeCard: { backgroundColor: 'rgba(240,168,49,0.09)', borderColor: 'rgba(240,168,49,0.28)', gap: 4 },
  noticeTitle: { fontSize: 13, fontWeight: '700', color: palette.amber },
  noticeText: { fontSize: 12, lineHeight: 18, color: palette.textDim },
  dangerCard: { backgroundColor: 'rgba(232,101,75,0.08)', borderColor: 'rgba(232,101,75,0.32)', gap: 4 },
  dangerTitle: { fontSize: 13, fontWeight: '700', color: palette.danger },
  dangerText: { fontSize: 12, lineHeight: 18, color: palette.textDim },
  controls: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  clock: { ...typography.mono, fontVariant: ['tabular-nums'] },
  rateRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  rateLabel: { fontSize: 12, color: palette.textDim },
  rateBtn: {
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: palette.border,
  },
  rateOn: { borderColor: palette.amber, backgroundColor: 'rgba(240,168,49,0.14)' },
  rateText: { fontSize: 12, color: palette.textDim, fontVariant: ['tabular-nums'] },
  rateTextOn: { color: palette.amber, fontWeight: '700' },
  rateHint: { fontSize: 11, color: palette.textMuted },
  trackCard: { gap: spacing.sm },
  trackTitle: { fontSize: 12, color: palette.textDim },
  legendRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 },
  legendDot: { width: 8, height: 8, borderRadius: 4 },
  legendText: { fontSize: 11, color: palette.textDim },
  grow: { flex: 1 },
  checkCard: { gap: 6 },
  checkTitle: { fontSize: 12, fontWeight: '700', color: palette.text },
  checkRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  checkItem: { ...typography.mono, fontVariant: ['tabular-nums'] },
  checkItemStrong: { ...typography.mono, fontWeight: '700' },
  checkGood: { color: palette.lime },
  checkBad: { color: palette.danger },
  checkHint: { fontSize: 12, color: palette.textDim, lineHeight: 18 },
  jobCard: { gap: 4 },
  jobHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  jobTitle: { fontSize: 13, fontWeight: '700', color: palette.text },
  jobText: { fontSize: 12, color: palette.textDim, lineHeight: 18 },
  hint: { fontSize: 11, color: palette.textMuted, lineHeight: 17 },
  emptyLine: { fontSize: 13, color: palette.textDim, lineHeight: 19 },
  footer: { fontSize: 11, color: palette.textMuted, lineHeight: 17, marginTop: spacing.md },
  bottomPad: { height: spacing.xxl },
});
