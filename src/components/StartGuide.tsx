/**
 * 新手引导卡（A2）。
 *
 * 首次打开 App 的人不知道「要不要有音箱」「手机放哪」「第一步做什么」。
 * 这里用三步回答这三个问题，并明确「不用登录、音频不上传」，降低第一道门槛。
 */
import { StyleSheet, Text, View } from 'react-native';
import { Button, Card, Tag } from './ui';
import { Icon } from './icons';
import { palette, radius, spacing, typography } from '../constants/theme';

const STEPS: { title: string; detail: string }[] = [
  {
    title: '有一把贝斯就能开始',
    detail: '四根弦、能出声就行。没有音箱、没有声卡也不影响练习。',
  },
  {
    title: '手机放在右前方 40–100cm',
    detail: '练习时放 40–60cm，能看清屏幕上的红绿提示；要录像就放到约 1 米，让两只手都进画面。建议戴耳机：手机外放的声音会被麦克风收进去，让判断变乱。',
  },
  {
    title: '第一次只练 30 秒',
    detail: '四根空弦各拨一下，听 App 说「弹对了」就算入门。不用先学乐理。',
  },
];

export function StartGuide({
  onStart,
  onSkip,
}: {
  onStart: () => void;
  onSkip: () => void;
}) {
  return (
    <Card style={styles.card}>
      <View style={styles.head}>
        <Tag label="第一次来" tone="amber" />
        <Text style={styles.title}>三步就能开始</Text>
      </View>

      {STEPS.map((s, i) => (
        <View key={s.title} style={styles.step}>
          <View style={styles.index}>
            <Text style={styles.indexText}>{i + 1}</Text>
          </View>
          <View style={styles.stepBody}>
            <Text style={styles.stepTitle}>{s.title}</Text>
            <Text style={styles.stepDetail}>{s.detail}</Text>
          </View>
        </View>
      ))}

      <View style={styles.note}>
        <Icon name="info" size={14} color={palette.lime} />
        <Text style={styles.noteText}>
          不用登录也能练。你弹的声音只在本机判断，不会上传；只有手型抓拍图会交给 AI 看姿势。
        </Text>
      </View>

      <Button label="知道了，开始第一次练习" onPress={onStart} />
      <Button label="先自己看看" variant="ghost" onPress={onSkip} />
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing.md, borderColor: 'rgba(240,168,49,0.32)' },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  title: { ...typography.h2, color: palette.text },
  step: { flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' },
  index: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: 'rgba(240,168,49,0.16)',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  indexText: { fontSize: 13, fontWeight: '800', color: palette.amber },
  stepBody: { flex: 1, gap: 2 },
  stepTitle: { ...typography.body, color: palette.text, fontWeight: '700' },
  stepDetail: { ...typography.caption, color: palette.textDim, lineHeight: 18 },
  note: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
    backgroundColor: palette.limeDim,
    borderRadius: radius.sm,
    padding: spacing.sm,
  },
  noteText: { flex: 1, fontSize: 12, color: palette.textDim, lineHeight: 17 },
});
