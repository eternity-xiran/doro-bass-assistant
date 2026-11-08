/**
 * 逐帧画面检查条。
 *
 * 这里展示的是**分析时真正抽出来的那几帧**，不是按时间轴猜的：
 * 每张图就是送去模型看的那一帧，点一下跳到视频对应时刻。
 * label 为 null 的帧表示「这一帧没判出来」，必须明示，不能画成没问题。
 */
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { FramePostureLabel, PostureFrame } from '../../types/session';
import { palette, radius, spacing } from '../../constants/theme';

function pad(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, '0');
}

function fmt(ms: number): string {
  const total = Math.max(0, Math.round(ms));
  return `${pad(total / 60000)}:${pad((total % 60000) / 1000)}`;
}

/** 一帧的短标签：只说画面里看得见的现象 */
export function frameTag(label: FramePostureLabel | null): string {
  if (!label) return '没判出来';
  if (label.unclear) return '没看清';
  if (!label.handsInFrame) return '手不在画面';

  const tags: string[] = [];
  if (label.rightHand.wrist === 'large' || label.leftHand.wrist === 'large') tags.push('手腕翘');
  if (label.rightHand.wrist === 'small' || label.leftHand.wrist === 'small') tags.push('手腕塌');
  if (label.rightHand.thumb === 'over_neck' || label.leftHand.thumb === 'over_neck') tags.push('拇指压琴颈');
  if (label.body.shoulder === 'shrugged') tags.push('耸肩');
  if (label.body.torso === 'leaning') tags.push('前倾');
  return tags.length > 0 ? tags.join(' · ') : '这一刻没有问题';
}

export type FrameStripProps = {
  frames: PostureFrame[];
  currentMs: number;
  onSeek: (ms: number) => void;
};

export function FrameStrip({ frames, currentMs, onSeek }: FrameStripProps) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
      {frames.map((frame) => {
        const active = Math.abs(currentMs - frame.tMs) < 1200;
        const tag = frameTag(frame.label);
        const issue = !frame.label || frame.label.unclear || tag !== '这一刻没有问题';
        return (
          <Pressable key={frame.index} onPress={() => onSeek(frame.tMs)} style={[styles.item, active && styles.itemActive]}>
            {frame.thumbnailUrl ? (
              <Image source={{ uri: frame.thumbnailUrl }} style={styles.thumb} resizeMode="cover" />
            ) : (
              <View style={[styles.thumb, styles.thumbEmpty]}>
                <Text style={styles.thumbEmptyText}>无图</Text>
              </View>
            )}
            <Text style={styles.time}>{fmt(frame.tMs)}</Text>
            <Text style={[styles.tag, issue ? styles.tagWarn : styles.tagOk]} numberOfLines={2}>
              {tag}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  row: { gap: spacing.sm, paddingVertical: 2 },
  item: {
    width: 96,
    gap: 2,
    padding: 6,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: 'transparent',
    backgroundColor: 'rgba(244,239,230,0.03)',
  },
  itemActive: { borderColor: palette.info, backgroundColor: 'rgba(111,182,201,0.12)' },
  thumb: { width: '100%', height: 60, borderRadius: radius.sm, backgroundColor: '#000' },
  thumbEmpty: { alignItems: 'center', justifyContent: 'center' },
  thumbEmptyText: { fontSize: 10, color: 'rgba(244,239,230,0.35)' },
  time: { fontSize: 11, color: palette.text, fontVariant: ['tabular-nums'], fontWeight: '600' },
  tag: { fontSize: 10, lineHeight: 14 },
  tagWarn: { color: palette.info },
  tagOk: { color: palette.textMuted },
});