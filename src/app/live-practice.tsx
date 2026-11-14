/**
 * 实时练习：节拍器自由走，练习进度跟着用户走。
 *
 * 界面构成（对应需求）：
 *   - 一条完整的练习轨，音符按小节分组；
 *   - 弹对变绿、弹成别的音变红、音名对但有偏差留灰（不上红）；
 *   - 节拍器按 BPM 打点；用户停下来就暂停，重新起音就续播；
 *   - 回退重弹点一下格子即可，位置立刻跟上；
 *   - 结束后给出：最后一次命中率、中断次数、反复错的位置 + 一键回到那里加练。
 *
 * 实时显示可以被后一遍覆盖，但 attempts 全程累积；报告里的"如实写"取自那里。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { setAudioModeAsync, useAudioPlayer } from 'expo-audio';
import SafeView from '../components/SafeView';
import { Button, Card, SectionTitle, Tag } from '../components/ui';
import { Icon } from '../components/icons';
import { NoteTrack } from '../components/recording/NoteTrack';
import { ALL_LESSONS, findLesson } from '../constants/course-data';
import { palette, radius, spacing, typography } from '../constants/theme';
import { useLivePracticeRun } from '../hooks/useLivePracticeRun';
import { ensureMetronomeTrack } from '../services/recording/metronome-file';
import { fetchLiveRunsFromCloud, listLiveRuns, newLiveRunId, saveLiveRun } from '../services/live-store';
import type { LiveRunRecord } from '../services/live-store';
import { getScopeUserId } from '../services/account-scope';
import { track } from '../services/telemetry';
import {
  describePositionHistory,
  maskStatesForMode,
  pickRepeatErrorPositions,
  summarizeBar,
} from '../services/recording/live-run';
import type { BarSummary, FeedbackMode } from '../services/recording/live-run';
import clickSound from '../../assets/metronome-click.wav';

export default function LivePracticeScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ lessonId?: string; bpm?: string; start?: string }>();

  const [lessonId, setLessonId] = useState<string>(
    params.lessonId || ALL_LESSONS[0]?.id || '',
  );
  const lesson = useMemo(() => findLesson(lessonId) ?? ALL_LESSONS[0] ?? null, [lessonId]);

  const [bpm, setBpm] = useState<number>(() => {
    const fromParam = Number(params.bpm);
    if (Number.isFinite(fromParam) && fromParam >= 40) return Math.round(fromParam);
    return lesson ? Math.round((lesson.bpmRange[0] + lesson.bpmRange[1]) / 2) : 70;
  });
  const [mode, setMode] = useState<'bar' | 'full'>('bar');
  const [metronomeOn, setMetronomeOn] = useState(true);
  const [beatPulse, setBeatPulse] = useState(false);
  const [savedId, setSavedId] = useState<string | null>(null);
  /** 最近练过的几条，方便回头再看（本机优先，没有就去云端捞） */
  const [recent, setRecent] = useState<LiveRunRecord[]>([]);
  const startedAtRef = useRef(0);
  const savedRef = useRef(false);

  const run = useLivePracticeRun({ lesson, bpm, barBeats: 4 });

  /**
   * 反馈模式：
   *   live 跟弹——判完立刻上色；
   *   bar  评估——判定照常，但颜色要等整小节弹完才亮（Blanco: 每帧即时反馈会伤音质）。
   * 只影响实时显示，不影响判定、尝试记录与报告。
   */
  const [feedbackMode, setFeedbackMode] = useState<FeedbackMode>('live');
  /** 刚弹完那一小节的汇总（评估模式下才有值） */
  const [barFeedback, setBarFeedback] = useState<BarSummary | null>(null);
  const lastBarRef = useRef(-1);

  /** 该给用户看的颜色：评估模式下未完成的小节一律 pending */
  const visibleStates = useMemo(
    () => maskStatesForMode(run.states, run.index, feedbackMode, 4),
    [run.states, run.index, feedbackMode],
  );

  /** 当前走到第几小节（用未截断的 index 算，最后一小节也能正常「完成」） */
  const indexBar = Math.floor(run.index / 4);

  /**
   * 评估模式：跨过小节边界时，把刚弹完那一小节的结果一次性亮出来。
   * 这是双模式的全部意义——注意力从「刚才那一下」拉回「这一小节整体」。
   */
  useEffect(() => {
    if (feedbackMode !== 'bar') {
      lastBarRef.current = indexBar;
      return;
    }
    if (lastBarRef.current < 0) {
      lastBarRef.current = indexBar;
      return;
    }
    if (indexBar > lastBarRef.current) {
      const finished = summarizeBar(run.states, indexBar - 1, 4);
      lastBarRef.current = indexBar;
      setBarFeedback(finished);
      void Haptics.notificationAsync(
        finished.wrongs === 0
          ? Haptics.NotificationFeedbackType.Success
          : Haptics.NotificationFeedbackType.Warning,
      ).catch(() => {});
    }
  }, [indexBar, feedbackMode, run.states]);

  /** 预生成的一小节节拍音轨；生成失败时退回单拍播放 */
  const [trackUri, setTrackUri] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setTrackUri(null);
    void ensureMetronomeTrack(bpm).then((uri) => {
      if (alive) setTrackUri(uri);
    });
    return () => {
      alive = false;
    };
  }, [bpm]);

  const loopPlayer = useAudioPlayer(trackUri ? { uri: trackUri } : undefined);
  const clickPlayer = useAudioPlayer(clickSound);

  const labels = useMemo(
    () => (lesson ? lesson.pattern.map((n) => n.name) : []),
    [lesson],
  );

  /**
   * 节拍器：优先 loop 预生成的一小节音轨（节拍由采样点数保证，不受定时器抖动影响）；
   * 生成失败时退回"每拍播一次短咔哒"。
   */
  useEffect(() => {
    if (run.phase !== 'running' || !metronomeOn) {
      try {
        loopPlayer.pause();
      } catch {
        // 未初始化
      }
      return;
    }

    void setAudioModeAsync({ playsInSilentMode: true }).catch(() => {});

    if (trackUri) {
      try {
        loopPlayer.loop = true;
        void loopPlayer.seekTo(0).then(() => loopPlayer.play());
      } catch {
        // 播放器还没就绪，下一轮 effect 会重试
      }
      return () => {
        try {
          loopPlayer.pause();
        } catch {
          // 已停
        }
      };
    }

    const periodMs = 60_000 / Math.max(40, Math.min(180, bpm));
    const fire = () => {
      try {
        void clickPlayer.seekTo(0).then(() => clickPlayer.play());
      } catch {
        // 播放失败不影响练习推进
      }
    };
    fire();
    const timer = setInterval(fire, periodMs);
    return () => clearInterval(timer);
  }, [run.phase, metronomeOn, trackUri, bpm, loopPlayer, clickPlayer]);

  /** 视觉节拍 + 触觉：与音频解耦，只负责闪一下 */
  useEffect(() => {
    if (run.phase !== 'running') return;
    const periodMs = 60_000 / Math.max(40, Math.min(180, bpm));
    const pulse = () => {
      setBeatPulse(true);
      setTimeout(() => setBeatPulse(false), 90);
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    };
    pulse();
    const timer = setInterval(pulse, periodMs);
    return () => clearInterval(timer);
  }, [run.phase, bpm]);

  const onStart = useCallback(async () => {
    startedAtRef.current = Date.now();
    savedRef.current = false;
    setSavedId(null);
    lastBarRef.current = -1;
    setBarFeedback(null);
    const ok = await run.start();
    if (!ok) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
      return;
    }
    // 从报告页点「回到这里练」进来时，直接跳到指定音符
    const startAt = Number(params.start);
    if (Number.isFinite(startAt) && startAt > 0) run.rewindTo(startAt);
  }, [run, params.start]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const local = await listLiveRuns(5).catch(() => [] as LiveRunRecord[]);
      let list = local;
      if (list.length === 0) list = await fetchLiveRunsFromCloud(5);
      if (alive) setRecent(list.slice(0, 5));
    })();
    return () => {
      alive = false;
    };
  }, [savedId]);

  /** 练习结束：落一条 live_runs；报告页按 id 读回来 */
  useEffect(() => {
    if (run.phase !== 'done' || savedRef.current) return;
    if (run.summary.attempts.length === 0) return;
    savedRef.current = true;
    const id = newLiveRunId();
    const durationSec = Math.max(0, Math.round((Date.now() - startedAtRef.current) / 1000));
    void saveLiveRun({
      id,
      userId: getScopeUserId(),
      lessonId: lesson?.id ?? null,
      taskTitle: lesson?.title ?? '实时练习',
      bpm,
      durationSec,
      interruptions: run.summary.interruptions,
      attemptCount: run.summary.attempts.length,
      lastAccuracy: run.summary.lastAccuracy,
      repeatPositions: pickRepeatErrorPositions(run.summary),
      attempts: run.summary.attempts,
      createdAt: Date.now(),
    })
      .then(() => {
        setSavedId(id);
        // 埋点：只记次数与结果，不记任何内容
        track('live_practice_done', {
          interruptions: run.summary.interruptions,
          attempts: run.summary.attempts.length,
          accuracy: run.summary.lastAccuracy ?? 0,
        });
      })
      .catch((e: unknown) => console.warn('[live] 保存本次练习失败', e));
  }, [run.phase, run.summary, lesson, bpm]);

  const changeBpm = (delta: number) => {
    setBpm((prev) => Math.max(40, Math.min(180, prev + delta)));
  };

  const finished = run.phase === 'done';
  const repeatPositions = useMemo(
    () => pickRepeatErrorPositions(run.summary),
    [run.summary],
  );

  return (
    <SafeView edges={['top', 'bottom']}>
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <View style={styles.header}>
          <Pressable onPress={() => router.back()} hitSlop={12}>
            <Icon name="close" size={20} color={palette.textDim} />
          </Pressable>
          <Text style={styles.title}>实时练习</Text>
          <View style={[styles.pulse, beatPulse ? styles.pulseOn : null]} />
        </View>

        <Card style={styles.setupCard}>
          <Text style={styles.lessonTitle}>{lesson?.title ?? '没有可用课程'}</Text>
          <Text style={styles.lessonSub}>
            {lesson?.pattern.length ?? 0} 个音 · 循环 {lesson?.loops ?? 1} 遍
          </Text>

          <View style={styles.row}>
            <Text style={styles.rowLabel}>速度</Text>
            <Pressable onPress={() => changeBpm(-5)} style={styles.stepBtn}>
              <Text style={styles.stepText}>−5</Text>
            </Pressable>
            <Text style={styles.bpm}>{bpm}</Text>
            <Pressable onPress={() => changeBpm(5)} style={styles.stepBtn}>
              <Text style={styles.stepText}>+5</Text>
            </Pressable>
            <Text style={styles.rowHint}>BPM</Text>
          </View>

          <View style={styles.row}>
            <Text style={styles.rowLabel}>尺度</Text>
            <SegBtn
              label="一小节"
              active={mode === 'bar'}
              onPress={() => setMode('bar')}
            />
            <SegBtn
              label="整曲滚动"
              active={mode === 'full'}
              onPress={() => setMode('full')}
            />
            <View style={styles.grow} />
            <SegBtn
              label={metronomeOn ? '节拍器 开' : '节拍器 关'}
              active={metronomeOn}
              onPress={() => setMetronomeOn((v) => !v)}
            />
          </View>

          <View style={styles.row}>
            <Text style={styles.rowLabel}>反馈</Text>
            <SegBtn
              label="跟弹 · 即时"
              active={feedbackMode === 'live'}
              onPress={() => {
                setFeedbackMode('live');
                setBarFeedback(null);
              }}
            />
            <SegBtn
              label="评估 · 按小节"
              active={feedbackMode === 'bar'}
              onPress={() => {
                setFeedbackMode('bar');
                setBarFeedback(null);
                lastBarRef.current = run.currentBar;
              }}
            />
          </View>
        </Card>

        <SectionTitle
          title="练习轨"
          action={`第 ${Math.min(run.index + 1, Math.max(run.total, 1))}/${run.total} 音 · 第 ${run.currentBar + 1} 小节`}
        />
        <Card>
          <NoteTrack
            states={visibleStates}
            index={run.index}
            barBeats={4}
            mode={mode}
            labels={labels}
            onPressIndex={(i) => {
              lastBarRef.current = Math.floor(i / 4);
              setBarFeedback(null);
              run.rewindTo(i);
            }}
          />
          <View style={styles.statusRow}>
            {run.phase === 'paused' ? (
              <Tag label="已暂停 · 开始弹就继续" tone="amber" />
            ) : run.phase === 'running' ? (
              <Tag label="正在听" tone="lime" />
            ) : finished ? (
              <Tag label="本次结束" tone="neutral" />
            ) : (
              <Tag label="未开始" tone="neutral" />
            )}
            <Text style={styles.statusText}>中断 {run.interruptions} 次</Text>
            {feedbackMode === 'live' && run.lastJudgedIndex >= 0 ? (
              <Text
                style={[
                  styles.statusText,
                  {
                    color:
                      run.lastVerdict === 'green'
                        ? palette.lime
                        : run.lastVerdict === 'red'
                          ? palette.danger
                          : palette.textDim,
                  },
                ]}
              >
                {run.lastVerdict === 'green'
                  ? '刚弹对'
                  : run.lastVerdict === 'red'
                    ? '刚弹错'
                    : '有偏差'}
              </Text>
            ) : null}
            {feedbackMode === 'bar' && barFeedback ? (
              <Text
                style={[
                  styles.statusText,
                  { color: barFeedback.wrongs > 0 ? palette.danger : palette.lime },
                ]}
              >
                第 {barFeedback.bar + 1} 小节：对 {barFeedback.hits} · 错 {barFeedback.wrongs}
                {barFeedback.ignored > 0 ? ` · 偏差 ${barFeedback.ignored}` : ''}
              </Text>
            ) : null}
            {feedbackMode === 'bar' && !barFeedback ? (
              <Text style={styles.statusText}>颜色会在整小节弹完后亮出来</Text>
            ) : null}
          </View>
        </Card>

        {recent.length > 0 && run.phase !== 'running' && run.phase !== 'paused' ? (
          <>
            <SectionTitle title="最近练过的" action={`${recent.length} 条`} />
            {recent.map((item) => (
              <Pressable
                key={item.id}
                onPress={() => router.push({ pathname: '/live-report', params: { id: item.id } })}
                style={({ pressed }) => [styles.recentRow, pressed ? styles.recentRowPressed : null]}
              >
                <Text style={styles.recentTime}>{formatRecentTime(item.createdAt)}</Text>
                <Text style={styles.recentMeta}>
                  {item.interruptions} 次中断 · {item.attemptCount} 段
                </Text>
                <View style={styles.grow} />
                <Text style={styles.recentScore}>
                  {item.lastAccuracy == null ? '—' : `${item.lastAccuracy}%`}
                </Text>
              </Pressable>
            ))}
          </>
        ) : null}

        <View style={styles.actions}>
          {run.phase === 'running' || run.phase === 'paused' ? (
            <Button label="结束练习" variant="secondary" onPress={run.stop} />
          ) : (
            <Button
              label={finished ? '再来一遍' : '开始练习'}
              icon={<Icon name="play" size={18} color="#17130A" />}
              onPress={() => void onStart()}
            />
          )}
        </View>

        {finished ? (
          <>
            <SectionTitle title="本次结果" />
            <Card style={styles.resultCard}>
              <View style={styles.resultRow}>
                <Metric
                  value={run.summary.lastAccuracy != null ? `${run.summary.lastAccuracy}%` : '—'}
                  label="最后一次命中率"
                />
                <Metric value={`${run.interruptions}`} label="中断次数" />
                <Metric value={`${run.summary.attempts.length}`} label="弹了几段" />
              </View>
              <Text style={styles.resultNote}>
                命中率取最后一次；中断不计入节奏分，但单独统计。
              </Text>
              {savedId ? (
                <Button
                  label="查看完整报告"
                  variant="secondary"
                  small
                  onPress={() => router.push({ pathname: '/live-report', params: { id: savedId } })}
                />
              ) : null}
            </Card>

            {repeatPositions.length > 0 ? (
              <>
                <SectionTitle
                  title="反复出错的位置"
                  action={`${repeatPositions.length} 处 · 错 ≥2 次`}
                />
                {repeatPositions.map((pos) => {
                  const history = describePositionHistory(pos, run.attempts);
                  return (
                    <Card key={pos} style={styles.issueCard}>
                      <View style={styles.issueHead}>
                        <Text style={styles.issuePos}>第 {pos + 1} 个音</Text>
                        <Text style={styles.issueName}>{labels[pos] ?? ''}</Text>
                        <View style={styles.grow} />
                        <Text style={styles.issueCount}>
                          错 {run.summary.errorCounts.get(pos) ?? 0} 次
                        </Text>
                      </View>
                      {history ? <Text style={styles.issueText}>{history}</Text> : null}
                      <Button
                        label="回到这里加练"
                        variant="secondary"
                        small
                        onPress={() => run.rewindTo(pos)}
                      />
                    </Card>
                  );
                })}
              </>
            ) : (
              <Card>
                <Text style={styles.resultNote}>
                  这次没有反复出错的位置——单次出错的点不单独出加练卡。
                </Text>
              </Card>
            )}
          </>
        ) : null}
      </ScrollView>
    </SafeView>
  );
}

function formatRecentTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function Metric({ value, label }: { value: string; label: string }) {
  return (
    <View style={styles.metric}>
      <Text style={styles.metricValue}>{value}</Text>
      <Text style={styles.metricLabel}>{label}</Text>
    </View>
  );
}

function SegBtn({
  label,
  active,
  onPress,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={[styles.segBtn, active ? styles.segBtnActive : null]}
    >
      <Text style={[styles.segText, active ? styles.segTextActive : null]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  scroll: { padding: spacing.lg, paddingBottom: spacing.xxl },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  title: { ...typography.h2, color: palette.text, flex: 1 },
  pulse: { width: 10, height: 10, borderRadius: 5, backgroundColor: 'rgba(244,239,230,0.12)' },
  pulseOn: { backgroundColor: palette.amber },
  setupCard: { gap: spacing.md, marginTop: spacing.md },
  lessonTitle: { ...typography.h2, color: palette.text },
  lessonSub: { ...typography.caption, color: palette.textDim },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  rowLabel: { ...typography.caption, color: palette.textDim, width: 36 },
  rowHint: { ...typography.caption, color: palette.textDim },
  grow: { flex: 1 },
  stepBtn: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 4,
    borderRadius: radius.sm,
    backgroundColor: 'rgba(244,239,230,0.06)',
  },
  stepText: { color: palette.text, fontSize: 13, fontWeight: '700' },
  bpm: {
    ...typography.h2,
    color: palette.amber,
    minWidth: 44,
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
  },
  segBtn: {
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderRadius: radius.full,
    backgroundColor: 'rgba(244,239,230,0.06)',
  },
  segBtnActive: { backgroundColor: 'rgba(240,168,49,0.18)' },
  segText: { fontSize: 12, color: palette.textDim, fontWeight: '600' },
  segTextActive: { color: palette.amber },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginTop: spacing.sm,
  },
  statusText: { ...typography.caption, color: palette.textDim },
  actions: { marginTop: spacing.lg },
  resultCard: { gap: spacing.md },
  resultRow: { flexDirection: 'row', justifyContent: 'space-between' },
  metric: { alignItems: 'center', flex: 1, gap: 2 },
  metricValue: { ...typography.h2, color: palette.text, fontVariant: ['tabular-nums'] },
  metricLabel: { ...typography.caption, color: palette.textDim, fontSize: 11 },
  resultNote: { ...typography.caption, color: palette.textDim, lineHeight: 18 },
  issueCard: { gap: spacing.sm, marginBottom: spacing.sm },
  issueHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  issuePos: { ...typography.body, color: palette.text, fontWeight: '700' },
  issueName: { ...typography.caption, color: palette.amber, fontWeight: '700' },
  issueCount: { ...typography.caption, color: palette.danger },
  issueText: { ...typography.caption, color: palette.textDim, lineHeight: 18 },
  recentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    backgroundColor: palette.bgCard,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: 'rgba(244,239,230,0.06)',
    marginBottom: spacing.xs,
  },
  recentRowPressed: { opacity: 0.75 },
  recentTime: { ...typography.caption, color: palette.text, fontWeight: '600', fontVariant: ['tabular-nums'] },
  recentMeta: { ...typography.caption, color: palette.textDim },
  recentScore: { ...typography.body, color: palette.amber, fontWeight: '700', fontVariant: ['tabular-nums'] },
});