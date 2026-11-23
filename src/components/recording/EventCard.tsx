/**
 * 可复盘点卡片。
 *
 * 措辞纪律：只写「可复盘点 / 供参考」，不出现「你错了」「诊断」，也不给分数。
 * 音频卡与姿势卡共用一套布局，但标记色不同（橙 = 音频，蓝 = 姿势），
 * 两张卡之间没有任何合并结论。
 */
import { Image, StyleSheet, Text, View } from 'react-native';
import { Button } from '../ui';
import { palette, radius, spacing, typography } from '../../constants/theme';
import type { Drill } from '../../types/session';

export type EventCardProps = {
  kind: 'audio' | 'posture';
  kindLabel: string;
  timeLabel: string;
  title: string;
  detail: string;
  confidence: number;
  /** 置信度标签默认「置信度」；姿势事件用「模型自评」以免被当成测量 */
  confidenceLabel?: string;
  unclear?: boolean;
  unclearReason?: string;
  /** 「没测到」时要给出的下一步动作。有 unclear 就必须有它（见 tests/remedy.test.ts） */
  remedy?: string;
  thumbnailUrl?: string;
  drill?: Drill;
  /** 这一条已经完整练过几遍（来自报告页的练习循环） */
  practicedCount?: number;
  /** 当前是否正在循环这一段的练习 */
  drillActive: boolean;
  onSeek: () => void;
  onDrill: () => void;
  onStopDrill: () => void;
};

export function EventCard(props: EventCardProps) {
  const { kind, kindLabel, timeLabel, title, detail, confidence, confidenceLabel, unclear, unclearReason, remedy, thumbnailUrl, drill } = props;
  const tint = kind === 'audio' ? palette.amber : palette.info;

  return (
    <View style={styles.card}>
      <View style={styles.head}>
        <View style={[styles.kindTag, { backgroundColor: kind === 'audio' ? 'rgba(240,168,49,0.16)' : 'rgba(111,182,201,0.16)' }]}>
          <Text style={[styles.kindText, { color: tint }]}>{kindLabel}</Text>
        </View>
        <Text style={styles.time}>{timeLabel}</Text>
        <View style={styles.grow} />
        <Text style={styles.confidence}>{confidenceLabel ?? '置信度'} {Math.round(confidence * 100)}%</Text>
      </View>

      <Text style={styles.title}>{title}</Text>
      <Text style={styles.detail}>{detail}</Text>

      {unclear ? (
        <View style={styles.unclearBox}>
          <Text style={styles.unclearTitle}>看不清，仅供参考</Text>
          {unclearReason ? <Text style={styles.unclearText}>{unclearReason}</Text> : null}
        </View>
      ) : null}

      {thumbnailUrl ? (
        <Image source={{ uri: thumbnailUrl }} style={styles.thumb} resizeMode="cover" />
      ) : kind === 'posture' ? (
        <View style={styles.thumbPlaceholder}>
          <Text style={styles.thumbPlaceholderText}>姿势缩略图待接入（服务端分析尚未接通）</Text>
        </View>
      ) : null}

      <View style={styles.actions}>
        <Button label="跳到这一段" variant="secondary" small onPress={props.onSeek} />
        {drill ? (
          <Button
            label={props.drillActive ? `停止练习（${drill.reps} 遍）` : `练这一段（${drill.reps} 遍）`}
            variant={props.drillActive ? 'danger' : 'primary'}
            small
            onPress={props.drillActive ? props.onStopDrill : props.onDrill}
          />
        ) : null}
      </View>

      {drill ? (
        <Text style={styles.drillMeta}>
          建议 {drill.bpm} BPM · {((drill.endMs - drill.startMs) / 1000).toFixed(1)} 秒循环
          {props.drillActive ? ' · 正在循环' : ''}
          {(props.practicedCount ?? 0) > 0 ? ` · 已练 ${props.practicedCount} 遍` : ''}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  remedyText: {
    ...typography.caption,
    color: palette.lime,
    lineHeight: 17,
    marginTop: 2,
  },
  card: {
    backgroundColor: palette.bgCard,
    borderRadius: radius.lg,
    padding: spacing.lg,
    borderWidth: 1,
    borderColor: 'rgba(244,239,230,0.06)',
    gap: spacing.sm,
  },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  kindTag: { paddingHorizontal: spacing.sm, paddingVertical: 3, borderRadius: radius.full },
  kindText: { fontSize: 11, fontWeight: '700' },
  time: { fontSize: 12, color: palette.text, fontVariant: ['tabular-nums'], fontWeight: '600' },
  grow: { flex: 1 },
  confidence: { fontSize: 11, color: palette.textDim },
  title: { ...typography.body, color: palette.text, fontWeight: '600' },
  detail: { fontSize: 13, color: palette.textDim, lineHeight: 19 },
  unclearBox: {
    backgroundColor: 'rgba(240,168,49,0.08)',
    borderRadius: radius.sm,
    padding: spacing.sm,
    gap: 2,
  },
  unclearTitle: { fontSize: 12, color: palette.amber, fontWeight: '700' },
  unclearText: { fontSize: 12, color: palette.textDim, lineHeight: 17 },
  thumb: { width: '100%', height: 140, borderRadius: radius.md, backgroundColor: '#000' },
  thumbPlaceholder: {
    height: 72,
    borderRadius: radius.md,
    backgroundColor: 'rgba(244,239,230,0.05)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
  },
  thumbPlaceholderText: { fontSize: 11, color: 'rgba(244,239,230,0.4)', textAlign: 'center' },
  actions: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.xs },
  drillMeta: { fontSize: 11, color: palette.textDim },
});