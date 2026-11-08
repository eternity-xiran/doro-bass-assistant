/**
 * 录像历史：本机最近 20 条录像复盘。
 *
 * 为什么要有这一页：录像报告以前只能在录完那一刻打开，退出就再也回不去——
 * 而报告本身（含重新签名所需的 videoPath）其实一直存在云端。
 * 这里把「找回来」补上：列表 → 点开 → 报告页按 videoPath 重新签名播放。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import SafeView from '../components/SafeView';
import { Button, Card, EmptyState, SectionTitle, Tag } from '../components/ui';
import { Icon } from '../components/icons';
import { palette, radius, spacing, typography } from '../constants/theme';
import { deleteRecordingJob, listRecordingJobs } from '../services/recording/job';
import {
  canOpenReport,
  formatJobTime,
  jobStatusLabel,
  jobSummaryLine,
  sortJobsNewestFirst,
} from '../services/recording/job-view';
import type { RecordingJob } from '../types/session';

export default function RecordingHistoryScreen() {
  const router = useRouter();
  const [jobs, setJobs] = useState<RecordingJob[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  /** 登录时以云端为准并合并本机；未登录只看本机 */
  const refresh = useCallback(() => {
    setLoading(true);
    void listRecordingJobs()
      .then((list) => setJobs(sortJobsNewestFirst(list)))
      .catch(() => setJobs([]))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const openJob = useCallback(
    (job: RecordingJob) => {
      if (!canOpenReport(job)) return;
      router.push({ pathname: '/recording-report', params: { jobId: job.id } });
    },
    [router],
  );

  const confirmDelete = useCallback(
    (job: RecordingJob) => {
      Alert.alert(
        '删除这条录像复盘？',
        '会删掉云端的录像、独立录音与缩略图，以及本机的这条记录。删除后无法恢复。',
        [
          { text: '取消', style: 'cancel' },
          {
            text: '删除',
            style: 'destructive',
            onPress: () => {
              setBusyId(job.id);
              void deleteRecordingJob(job)
                .then((res) => {
                  refresh();
                  if (!res.cloudOk) Alert.alert('云端没删干净', res.message);
                })
                .catch((e: unknown) => {
                  Alert.alert('删除失败', e instanceof Error ? e.message : String(e));
                })
                .finally(() => setBusyId(null));
            },
          },
        ],
      );
    },
    [refresh],
  );

  const counts = useMemo(() => {
    const done = jobs.filter((j) => j.status === 'done').length;
    const failed = jobs.filter((j) => j.status === 'failed').length;
    return { done, failed };
  }, [jobs]);

  return (
    <SafeView edges={['top', 'bottom']}>
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <View style={styles.header}>
          <Pressable onPress={() => router.back()} hitSlop={12}>
            <Icon name="close" size={20} color={palette.textDim} />
          </Pressable>
          <Text style={styles.title}>录像历史</Text>
          <Tag label={`${jobs.length} 条`} tone="neutral" />
        </View>

        {loading ? (
          <View style={styles.loadingBox}>
            <ActivityIndicator color={palette.amber} />
            <Text style={styles.loadingText}>正在读取历史…</Text>
          </View>
        ) : jobs.length === 0 ? (
          <EmptyState
            title="还没有录像复盘"
            hint="去「录制」录一段 3 分钟以内的练习，分析完会自动出现在这里。"
          />
        ) : (
          <>
            <SectionTitle
              title="本机记录"
              action={counts.failed > 0 ? `已完成 ${counts.done} · 失败 ${counts.failed}` : `已完成 ${counts.done}`}
            />
            {jobs.map((job) => {
              const status = jobStatusLabel(job);
              const openable = canOpenReport(job);
              return (
                <Card key={job.id} style={styles.rowCard}>
                  <Pressable
                    onPress={() => openJob(job)}
                    disabled={!openable}
                    style={({ pressed }) => [styles.rowBody, pressed && openable ? styles.rowPressed : null]}
                  >
                    <View style={styles.rowHead}>
                      <Text style={styles.rowTime}>{formatJobTime(job.createdAt)}</Text>
                      <Tag label={status.label} tone={status.tone} />
                      <View style={styles.grow} />
                      {openable ? (
                        <Text style={styles.openHint}>点开查看 ›</Text>
                      ) : (
                        <Text style={styles.openHintDim}>暂不可打开</Text>
                      )}
                    </View>
                    <Text style={styles.rowSummary}>{jobSummaryLine(job)}</Text>
                  </Pressable>

                  <View style={styles.rowActions}>
                    {openable ? (
                      <Button label="打开报告" variant="secondary" small onPress={() => openJob(job)} />
                    ) : null}
                    <Button
                      label={busyId === job.id ? '删除中…' : '删除'}
                      variant="danger"
                      small
                      onPress={() => confirmDelete(job)}
                    />
                  </View>
                </Card>
              );
            })}
            <Text style={styles.footnote}>
              只保留本机最近 20 条记录；云端报告本身会一直在，重新登录后仍可从这里打开。
            </Text>
          </>
        )}
      </ScrollView>
    </SafeView>
  );
}

const styles = StyleSheet.create({
  scroll: { padding: spacing.lg, paddingBottom: spacing.xxl },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.sm },
  title: { ...typography.h1, color: palette.text, flex: 1 },
  rowCard: { gap: spacing.sm, marginBottom: spacing.sm },
  rowBody: { gap: 4 },
  rowPressed: { opacity: 0.75 },
  rowHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  rowTime: {
    ...typography.body,
    color: palette.text,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  rowSummary: { ...typography.caption, color: palette.textDim, lineHeight: 18 },
  openHint: { ...typography.caption, color: palette.amber, fontWeight: '600' },
  openHintDim: { ...typography.caption, color: palette.textMuted },
  rowActions: { flexDirection: 'row', gap: spacing.sm },
  grow: { flex: 1 },
  footnote: { ...typography.caption, color: palette.textMuted, marginTop: spacing.md, lineHeight: 18 },
  loadingBox: { paddingVertical: spacing.xxl, alignItems: 'center', gap: spacing.sm },
  loadingText: { ...typography.caption, color: palette.textDim },
});
