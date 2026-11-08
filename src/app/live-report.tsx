/**
 * 实时练习报告：读 `live_runs` 一张行，把这次练习完整讲清楚。
 *
 * 只展示测量到的东西：
 *   - 最后一次命中率（不是最好一次——用户要的是"我现在怎么样"）；
 *   - 中断次数、弹了几段；
 *   - 反复错的位置 + 如实的历史文案 + 一键回到那里重练。
 * 不出现"诊断""你错了"这类措辞。
 */
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import SafeView from '../components/SafeView';
import { Button, Card, SectionTitle, Tag } from '../components/ui';
import { Icon } from '../components/icons';
import { palette, radius, spacing, typography } from '../constants/theme';
import { getLiveRun, type LiveRunRecord } from '../services/live-store';
import { describePositionHistory } from '../services/recording/live-run';

export default function LiveReportScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ id?: string }>();
  const [record, setRecord] = useState<LiveRunRecord | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const rec = params.id ? await getLiveRun(params.id) : null;
      if (!alive) return;
      setRecord(rec);
      setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, [params.id]);

  const practiceAgain = useCallback(() => {
    if (!record) return;
    router.push({
      pathname: '/live-practice',
      params: {
        ...(record.lessonId ? { lessonId: record.lessonId } : {}),
        bpm: String(record.bpm),
      },
    });
  }, [record, router]);

  const practicePosition = useCallback(
    (index: number) => {
      if (!record) return;
      router.push({
        pathname: '/live-practice',
        params: {
          ...(record.lessonId ? { lessonId: record.lessonId } : {}),
          bpm: String(record.bpm),
          start: String(index),
        },
      });
    },
    [record, router],
  );

  if (loading) {
    return (
      <SafeView edges={['top', 'bottom']} style={styles.center}>
        <ActivityIndicator color={palette.amber} />
        <Text style={styles.dim}>正在读取本次练习…</Text>
      </SafeView>
    );
  }

  if (!record) {
    return (
      <SafeView edges={['top', 'bottom']} style={styles.center}>
        <Text style={styles.dim}>没有找到这条练习记录</Text>
        <Button label="回到首页" variant="secondary" onPress={() => router.replace('/')} />
      </SafeView>
    );
  }

  return (
    <SafeView edges={['top', 'bottom']}>
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <View style={styles.topBar}>
          <Text style={styles.title}>本次练习</Text>
          <Tag label={`${record.bpm} BPM`} tone="amber" />
        </View>

        <Text style={styles.sub}>
          {record.taskTitle} · {formatDateTime(record.createdAt)} · {formatDuration(record.durationSec)}
        </Text>

        <Card style={styles.metricCard}>
          <View style={styles.metricRow}>
            <Metric
              value={record.lastAccuracy != null ? `${record.lastAccuracy}%` : '—'}
              label="最后一次命中率"
            />
            <Metric value={String(record.interruptions)} label="中断次数" />
            <Metric value={String(record.attemptCount)} label="弹了几段" />
          </View>
          <Text style={styles.note}>
            命中率取最后一次；中断不计入节奏分，单独统计。
          </Text>
        </Card>

        <SectionTitle
          title="反复出错的位置"
          action={record.repeatPositions.length > 0 ? `${record.repeatPositions.length} 处` : undefined}
        />
        {record.repeatPositions.length === 0 ? (
          <Card>
            <Text style={styles.note}>
              这次没有反复出错的位置——只错一次的点不单独出加练卡。
            </Text>
          </Card>
        ) : (
          record.repeatPositions.map((pos) => {
            const history = describePositionHistory(pos, record.attempts);
            const wrongs = record.attempts.reduce(
              (sum, a) =>
                sum +
                a.results.filter((r, i) => {
                  const at = a.startIndex + i;
                  if (at !== pos) return false;
                  return r.verdict === 'wrong_note' || r.verdict === 'missed';
                }).length,
              0,
            );
            return (
              <Card key={pos} style={styles.issueCard}>
                <View style={styles.issueHead}>
                  <Text style={styles.issuePos}>第 {pos + 1} 个音</Text>
                  <View style={styles.grow} />
                  <Text style={styles.issueCount}>错 {wrongs} 次</Text>
                </View>
                {history ? <Text style={styles.note}>{history}</Text> : null}
                <Button
                  label="回到这里练"
                  variant="secondary"
                  small
                  onPress={() => practicePosition(pos)}
                />
              </Card>
            );
          })
        )}

        <SectionTitle title="各次尝试" />
        {record.attempts.length === 0 ? (
          <Card>
            <Text style={styles.note}>这次没有留下尝试记录。</Text>
          </Card>
        ) : (
          record.attempts.map((a) => {
            const accuracy =
              a.results.length > 0 ? Math.round((a.hits / a.results.length) * 100) : 0;
            return (
              <View key={`${a.seq}`} style={styles.attemptRow}>
                <Text style={styles.attemptIndex}>第 {a.seq + 1} 段</Text>
                <Text style={styles.attemptMeta}>
                  从第 {a.startIndex + 1} 音起 · {a.noteCount} 音 · 命中 {a.hits} · 错 {a.wrongs}
                </Text>
                <View style={styles.grow} />
                <Text style={styles.attemptAcc}>{accuracy}%</Text>
              </View>
            );
          })
        )}

        <View style={styles.actions}>
          <Button
            label="再做一次"
            icon={<Icon name="play" size={18} color="#17130A" />}
            onPress={practiceAgain}
          />
        </View>
      </ScrollView>
    </SafeView>
  );
}

function Metric({ value, label }: { value: string; label: string }) {
  return (
    <View style={styles.metric}>
      <Text style={styles.metricValue}>{value}</Text>
      <Text style={styles.metricLabel}>{label}</Text>
    </View>
  );
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.max(0, Math.round(sec % 60));
  return m > 0 ? `${m} 分 ${s} 秒` : `${s} 秒`;
}

function formatDateTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const styles = StyleSheet.create({
  scroll: { padding: spacing.lg, paddingBottom: spacing.xxl },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md },
  topBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { ...typography.h1, color: palette.text },
  sub: { ...typography.caption, color: palette.textDim, marginTop: spacing.xs },
  metricCard: { gap: spacing.md, marginTop: spacing.md },
  metricRow: { flexDirection: 'row', justifyContent: 'space-between' },
  metric: { alignItems: 'center', flex: 1, gap: 2 },
  metricValue: { ...typography.h1, color: palette.text, fontVariant: ['tabular-nums'] },
  metricLabel: { ...typography.caption, color: palette.textDim },
  note: { ...typography.caption, color: palette.textDim, lineHeight: 18 },
  issueCard: { gap: spacing.sm, marginBottom: spacing.sm },
  issueHead: { flexDirection: 'row', alignItems: 'center' },
  issuePos: { ...typography.body, color: palette.text, fontWeight: '700' },
  issueCount: { ...typography.caption, color: palette.danger },
  attemptRow: {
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
  attemptIndex: { ...typography.caption, color: palette.amber, fontWeight: '700', width: 56 },
  attemptMeta: { ...typography.caption, color: palette.textDim, flex: 1 },
  attemptAcc: { ...typography.body, color: palette.text, fontVariant: ['tabular-nums'] },
  grow: { flex: 1 },
  actions: { marginTop: spacing.lg },
  dim: { ...typography.body, color: palette.textDim },
});
