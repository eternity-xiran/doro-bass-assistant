/**
 * 新手上手教程页。
 *
 * 目的：第一次打开 App 的人，不该被直接丢进一个音阶练习。
 * 先告诉他「琴怎么拿、手怎么放、怎么看谱」，再让他去练。
 *
 * 视频策略：**只做带时间戳的外链**（跳去 B 站对应章节），不内嵌别人的视频。
 * 文案是我们自己写的，视频只作为「看动作」的补充。
 */
import { useCallback } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import SafeView from '../components/SafeView';
import { Button, Card } from '../components/ui';
import { Icon } from '../components/icons';
import TabStrip from '../components/TabStrip';
import { palette, radius, spacing, typography } from '../constants/theme';
import {
  TUTORIAL_STEPS,
  TUTORIAL_VIDEO,
  tutorialUrl,
  type TutorialStep,
} from '../constants/tutorial-data';

/** 看 TAB 这一步的小样例：全是空弦，不涉及按品 */
const DEMO_TAB = [
  { midi: 28, name: 'E1', string: 4, fret: 0 },
  { midi: 28, name: 'E1', string: 4, fret: 0 },
  { midi: 33, name: 'A1', string: 3, fret: 0 },
  { midi: 33, name: 'A1', string: 3, fret: 0 },
  { midi: 38, name: 'D2', string: 2, fret: 0 },
  { midi: 38, name: 'D2', string: 2, fret: 0 },
];

function clock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export default function TutorialScreen() {
  const router = useRouter();

  const openVideo = useCallback((startSec?: number) => {
    void Linking.openURL(tutorialUrl(startSec)).catch(() => {});
  }, []);

  const runAction = useCallback(
    (action: TutorialStep['action']) => {
      if (action === 'tuner') router.push('/tuner');
      else if (action === 'practice') router.push({ pathname: '/practice', params: { lessonId: 'l1-1' } });
    },
    [router],
  );

  return (
    <SafeView edges={['top', 'bottom']}>
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <View style={styles.topBar}>
          <Pressable onPress={() => router.back()} hitSlop={12} style={styles.backBtn}>
            <Icon name="back" size={20} color={palette.text} />
          </Pressable>
          <Text style={styles.screenTitle}>新手上手</Text>
          <View style={{ width: 28 }} />
        </View>

        <Text style={styles.subTitle}>
          第一次拿起贝斯？按下面 7 步来，每一步都告诉你「该怎么做」和「最容易错在哪」。
        </Text>

        <Card style={styles.videoCard}>
          <Text style={styles.videoKicker}>配套视频教程（外部链接）</Text>
          <Text style={styles.videoTitle}>{TUTORIAL_VIDEO.title}</Text>
          <Text style={styles.videoMeta}>
            {TUTORIAL_VIDEO.author} · 全长 {clock(TUTORIAL_VIDEO.durationSec)}
          </Text>
          <Button
            label="打开视频教程"
            variant="secondary"
            onPress={() => openVideo(0)}
            icon={<Icon name="play" size={16} color={palette.text} />}
          />
          <Text style={styles.videoNote}>
            每一步下面的「看视频演示」会直接跳到该段所在的章节时间点。
            App 不保存视频，视频仍在 B 站播放。
          </Text>
        </Card>

        {TUTORIAL_STEPS.map((step, i) => (
          <Card key={step.id} style={styles.stepCard}>
            <View style={styles.stepHead}>
              <View style={styles.stepBadge}>
                <Text style={styles.stepBadgeText}>{i + 1}</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.stepTitle}>{step.title}</Text>
                <Text style={styles.stepGoal}>{step.goal}</Text>
              </View>
            </View>

            <View style={styles.pointsBox}>
              {step.points.map((p, idx) => (
                <View key={idx} style={styles.pointRow}>
                  <Text style={styles.pointDot}>·</Text>
                  <Text style={styles.pointText}>{p}</Text>
                </View>
              ))}
            </View>

            {step.pitfalls.length > 0 ? (
              <View style={styles.pitfallBox}>
                <Text style={styles.pitfallTitle}>常见错误</Text>
                {step.pitfalls.map((p, idx) => (
                  <Text key={idx} style={styles.pitfallText}>
                    · {p}
                  </Text>
                ))}
              </View>
            ) : null}

            {step.action === 'tab' ? (
              <View style={styles.tabDemo}>
                <TabStrip pattern={DEMO_TAB} background={palette.bgCard} />
              </View>
            ) : null}

            <View style={styles.stepActions}>
              {step.videoStartSec != null ? (
                <Button
                  small
                  variant="secondary"
                  label={`看视频演示 · 从 ${clock(step.videoStartSec)} 开始`}
                  onPress={() => openVideo(step.videoStartSec)}
                />
              ) : null}
              {step.action === 'tuner' ? (
                <Button small label="打开调音器" onPress={() => runAction('tuner')} />
              ) : null}
              {step.action === 'practice' ? (
                <Button small label="去练「空弦长音」" onPress={() => runAction('practice')} />
              ) : null}
            </View>
          </Card>
        ))}

        <Text style={styles.footer}>
          视频：《{TUTORIAL_VIDEO.title}》 by {TUTORIAL_VIDEO.author}（哔哩哔哩）。版权归原作者所有，本页仅提供跳转链接。
        </Text>
        <View style={styles.bottomPad} />
      </ScrollView>
    </SafeView>
  );
}

const styles = StyleSheet.create({
  scroll: { padding: spacing.lg, paddingBottom: spacing.xxl },
  topBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.sm },
  backBtn: { padding: 4 },
  screenTitle: { ...typography.h1, color: palette.text },
  subTitle: { ...typography.caption, color: palette.textDim, lineHeight: 18, marginBottom: spacing.md },
  videoCard: { gap: 6, marginBottom: spacing.md },
  videoKicker: { ...typography.caption, color: palette.amber },
  videoTitle: { ...typography.body, color: palette.text, fontWeight: '600' },
  videoMeta: { ...typography.caption, color: palette.textDim, marginBottom: 6 },
  videoNote: { ...typography.caption, color: palette.textMuted, lineHeight: 16 },
  stepCard: { marginBottom: spacing.sm, gap: spacing.sm },
  stepHead: { flexDirection: 'row', gap: spacing.md, alignItems: 'center' },
  stepBadge: {
    width: 30, height: 30, borderRadius: 15, backgroundColor: 'rgba(240,168,49,0.16)',
    alignItems: 'center', justifyContent: 'center',
  },
  stepBadgeText: { fontSize: 14, fontWeight: '800', color: palette.amber },
  stepTitle: { ...typography.body, color: palette.text, fontWeight: '700' },
  stepGoal: { ...typography.caption, color: palette.textDim, marginTop: 2 },
  pointsBox: { gap: 4 },
  pointRow: { flexDirection: 'row', gap: 6 },
  pointDot: { color: palette.amber, fontSize: 14, lineHeight: 20 },
  pointText: { flex: 1, fontSize: 13.5, color: palette.text, lineHeight: 20 },
  pitfallBox: { backgroundColor: 'rgba(240,168,49,0.08)', borderRadius: radius.sm, padding: spacing.md, gap: 2 },
  pitfallTitle: { fontSize: 11, fontWeight: '700', color: palette.amber, marginBottom: 2 },
  pitfallText: { fontSize: 12.5, color: palette.textDim, lineHeight: 18 },
  tabDemo: { marginTop: 4 },
  stepActions: { gap: spacing.sm },
  footer: { ...typography.caption, color: palette.textMuted, lineHeight: 16, marginTop: spacing.md },
  bottomPad: { height: spacing.xl },
});
