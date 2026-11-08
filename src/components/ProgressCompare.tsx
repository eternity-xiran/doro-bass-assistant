/**
 * 「和上次比」卡片（B1）。
 *
 * 学乐器最大的流失点是「练了两周听不出变化」。
 * 分数是绝对值，进步感来自差值——所以这里只讲相对上一同课练习的变化。
 */
import { StyleSheet, Text, View } from 'react-native';
import { Card, Tag } from './ui';
import { Icon } from './icons';
import { palette, radius, spacing, typography } from '../constants/theme';
import type { PracticeSessionRecord } from '../types/bass';

function hitRate(s: PracticeSessionRecord): number {
  return s.noteTotal > 0 ? Math.round((s.noteHits / s.noteTotal) * 100) : 0;
}

function Delta({ value, unit }: { value: number; unit: string }) {
  if (!Number.isFinite(value) || value === 0) {
    return <Text style={styles.deltaFlat}>持平</Text>;
  }
  const up = value > 0;
  return (
    <Text style={[styles.delta, { color: up ? palette.lime : palette.danger }]}>
      {up ? '▲' : '▼'} {Math.abs(value)}
      {unit}
    </Text>
  );
}

function Row({
  label,
  now,
  delta,
  unit,
}: {
  label: string;
  now: string;
  delta: number | null;
  unit: string;
}) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowNow}>{now}</Text>
      <View style={styles.rowDelta}>
        {delta == null ? <Text style={styles.deltaFlat}>—</Text> : <Delta value={delta} unit={unit} />}
      </View>
    </View>
  );
}

export function ProgressCompare({
  current,
  previous,
}: {
  current: PracticeSessionRecord;
  previous: PracticeSessionRecord | null;
}) {
  if (!previous) {
    return (
      <Card style={styles.card}>
        <View style={styles.head}>
          <Tag label="第一次" tone="lime" />
          <Text style={styles.title}>这一课你第一次练</Text>
        </View>
        <Text style={styles.hint}>
          下次练同一课，这里会告诉你「比上次好了多少」——连对次数、完美命中、速度，都能看出来。
        </Text>
        <View style={styles.highlightRow}>
          <View style={styles.highlight}>
            <Text style={styles.highlightValue}>{current.bestStreak ?? 0}</Text>
            <Text style={styles.highlightLabel}>最长连对</Text>
          </View>
          <View style={styles.highlight}>
            <Text style={styles.highlightValue}>{current.perfectCount ?? 0}</Text>
            <Text style={styles.highlightLabel}>完美命中</Text>
          </View>
          <View style={styles.highlight}>
            <Text style={styles.highlightValue}>{hitRate(current)}%</Text>
            <Text style={styles.highlightLabel}>弹对比例</Text>
          </View>
        </View>
      </Card>
    );
  }

  const diff = current.overallScore != null && previous.overallScore != null ? Math.round(current.overallScore - previous.overallScore) : null;
  const headline =
    diff == null
      ? '这次没有可比的分数'
      : diff > 0
        ? `比上次好 ${diff} 分`
        : diff < 0
          ? `比上次低 ${Math.abs(diff)} 分`
          : '和上次持平';

  return (
    <Card style={styles.card}>
      <View style={styles.head}>
        <Tag label="和上次比" tone={diff == null ? 'neutral' : diff >= 0 ? 'lime' : 'amber'} />
        <Text style={styles.title}>{headline}</Text>
      </View>

      <Row label="综合得分" now={current.overallScore == null ? '未评分' : `${Math.round(current.overallScore)} 分`} delta={diff} unit=" 分" />
      <Row
        label="弹对的比例"
        now={`${hitRate(current)}%`}
        delta={hitRate(current) - hitRate(previous)}
        unit="%"
      />
      <Row
        label="最长连对"
        now={`${current.bestStreak ?? 0} 个`}
        delta={(current.bestStreak ?? 0) - (previous.bestStreak ?? 0)}
        unit=" 个"
      />
      <Row
        label="完美命中"
        now={`${current.perfectCount ?? 0} 个`}
        delta={(current.perfectCount ?? 0) - (previous.perfectCount ?? 0)}
        unit=" 个"
      />
      <Row
        label="练习速度"
        now={`${current.targetBpm} BPM`}
        delta={current.targetBpm - previous.targetBpm}
        unit=" BPM"
      />

      <View style={styles.foot}>
        <Icon name="info" size={13} color={palette.textMuted} />
        <Text style={styles.footText}>
          两次判定方式要一致才好比较（都在「麦克风一直听」或都在「按拍取样」下）。
        </Text>
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing.sm, borderColor: 'rgba(183,217,76,0.26)' },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginBottom: 2 },
  title: { ...typography.h2, color: palette.text, flex: 1 },
  hint: { ...typography.caption, color: palette.textDim, lineHeight: 18 },
  highlightRow: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.xs },
  highlight: {
    flex: 1,
    alignItems: 'center',
    backgroundColor: 'rgba(244,239,230,0.05)',
    borderRadius: radius.sm,
    paddingVertical: spacing.sm,
  },
  highlightValue: { fontSize: 19, fontWeight: '800', color: palette.lime },
  highlightLabel: { fontSize: 11, color: palette.textDim, marginTop: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: 5 },
  rowLabel: { flex: 1, fontSize: 13, color: palette.textDim },
  rowNow: { fontSize: 13, color: palette.text, fontWeight: '600', minWidth: 72, textAlign: 'right' },
  rowDelta: { width: 72, alignItems: 'flex-end' },
  delta: { fontSize: 13, fontWeight: '800' },
  deltaFlat: { fontSize: 12, color: palette.textMuted },
  foot: { flexDirection: 'row', gap: 5, alignItems: 'flex-start', marginTop: 2 },
  footText: { flex: 1, fontSize: 11, color: palette.textMuted, lineHeight: 16 },
});
