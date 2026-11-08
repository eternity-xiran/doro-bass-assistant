/**
 * 「整段弹完」里程碑。
 *
 * 30 个训练条目都是片段，用户练很久也拿不到「我把一整段弹下来了」这个成就。
 * 整段练习条目（isDrill）就是为此存在的：这里单独把它们的完成度露出来。
 */
import { StyleSheet, Text, View } from 'react-native';
import { Button, Card, Tag } from './ui';
import { palette, radius, spacing, typography } from '../constants/theme';
import type { Lesson, LessonProgress } from '../types/bass';

export function MilestoneCard({
  drills,
  progress,
  onPractice,
}: {
  drills: Lesson[];
  progress: Map<string, LessonProgress>;
  onPractice: (lessonId: string) => void;
}) {
  if (drills.length === 0) return null;

  const done = drills.filter((d) => progress.get(d.id)?.status === 'mastered').length;
  const next = drills.find((d) => progress.get(d.id)?.status !== 'mastered') ?? null;
  const ratio = done / drills.length;

  return (
    <Card style={styles.card}>
      <View style={styles.head}>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>整段弹下来</Text>
          <Text style={styles.sub}>
            整段练习已完整弹下 {done}/{drills.length} 段
          </Text>
        </View>
        <Tag label={done > 0 ? '有进展' : '还没开始'} tone={done > 0 ? 'lime' : 'neutral'} />
      </View>

      <View style={styles.track}>
        <View style={[styles.trackFill, { width: `${Math.max(4, Math.round(ratio * 100))}%` }]} />
      </View>

      {next ? (
        <>
          <Text style={styles.nextLine}>
            下一段：{next.title.replace(/^整段[一二三四五] · /, '')}
          </Text>
          <Text style={styles.hint}>
            片段练得再好，也要过「从头到尾不断」这一关。过关线 70 分，弹完这一段就记上。
          </Text>
          <Button small label="练这一首" onPress={() => onPractice(next.id)} />
        </>
      ) : (
        <Text style={styles.hint}>五段整段练习全部过关了。可以挑最顺的一段录下来，作为第一份作品。</Text>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing.sm },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  title: { ...typography.h2, color: palette.text },
  sub: { ...typography.caption, color: palette.textDim, marginTop: 2 },
  track: {
    height: 8,
    borderRadius: radius.full,
    backgroundColor: 'rgba(244,239,230,0.08)',
    overflow: 'hidden',
  },
  trackFill: { height: 8, borderRadius: radius.full, backgroundColor: palette.lime },
  nextLine: { ...typography.body, color: palette.text, fontWeight: '600' },
  hint: { ...typography.caption, color: palette.textDim, lineHeight: 18 },
});
