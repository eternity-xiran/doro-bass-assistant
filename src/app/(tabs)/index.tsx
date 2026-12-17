import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import SafeView from '../../components/SafeView';
import { Button, Card, SectionTitle, Tag } from '../../components/ui';
import { Icon } from '../../components/icons';
import { ALL_LESSONS, pickTodayLesson, MASTER_THRESHOLD } from '../../constants/course-data';
import { findLesson } from '../../constants/course-data';
import { StartGuide } from '../../components/StartGuide';
import { MilestoneCard } from '../../components/MilestoneCard';
import { dailySteps, drillLessons, lessonPosition } from '../../constants/plain-language';
import { storage } from '../../utils/storage';
import { hasCheckedInToday, listSessions } from '../../services/local-store';
import { loadProgressMap } from '../../services/progress-store';
import { subscribeScope } from '../../services/account-scope';
import { loadSettings } from '../../services/practice-engine';
import { palette, radius, scoreColor, spacing, typography } from '../../constants/theme';
import type { LessonProgress, PracticeSessionRecord } from '../../types/bass';

/** 新手引导是否已看过/跳过：只影响首页这张卡，不拦截任何操作 */
const START_GUIDE_KEY = 'bass.startGuideSeen';

export default function HomeScreen() {
  const router = useRouter();
  const [progress, setProgress] = useState<Map<string, LessonProgress>>(new Map());
  const [recent, setRecent] = useState<PracticeSessionRecord[]>([]);
  const [checkedIn, setCheckedIn] = useState(false);
  const [guideSeen, setGuideSeen] = useState(() => storage.get<boolean>(START_GUIDE_KEY, false));
  const settings = useMemo(() => loadSettings(), []);

  const refresh = useCallback(async () => {
    setProgress(loadProgressMap());
    setRecent(await listSessions(5));
    setCheckedIn(await hasCheckedInToday());
  }, []);

  useEffect(() => {
    void refresh();
    const onShow = () => void refresh();
    const t = setTimeout(onShow, 300);
    // 登录/退出后作用域变了，本机数据要重新读一遍
    const unsubscribe = subscribeScope(() => void refresh());
    return () => {
      clearTimeout(t);
      unsubscribe();
    };
  }, [refresh]);

  const today = useMemo(() => pickTodayLesson(progress), [progress]);
  const lesson = today ?? ALL_LESSONS[0];
  const masteredCount = useMemo(
    () => [...progress.values()].filter((p) => p.status === 'mastered').length,
    [progress],
  );
  const streakDays = useMemo(() => computeStreak(recent), [recent]);
  const position = useMemo(() => lessonPosition(lesson.id), [lesson.id]);
  const steps = useMemo(() => dailySteps(lesson), [lesson]);
  const drills = useMemo(() => drillLessons(), []);

  return (
    <SafeView edges={['top']}>
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <View style={styles.header}>
          <View>
            <Text style={styles.greeting}>今天也来练一会儿</Text>
            <Text style={styles.subGreeting}>
              连续打卡 {streakDays} 天 · 已掌握 {masteredCount}/{ALL_LESSONS.length} 课
            </Text>
          </View>
          <View style={[styles.checkin, checkedIn ? styles.checkinDone : null]}>
            <Icon name={checkedIn ? 'check' : 'flame'} size={20} color={checkedIn ? palette.lime : palette.amber} />
            <Text style={[styles.checkinText, checkedIn ? { color: palette.lime } : null]}>
              {checkedIn ? '已打卡' : '待打卡'}
            </Text>
          </View>
        </View>

        {!guideSeen && recent.length === 0 ? (
          <View style={styles.guideWrap}>
            <StartGuide
              onStart={() => {
                storage.set(START_GUIDE_KEY, true);
                setGuideSeen(true);
                router.push({ pathname: '/practice', params: { lessonId: lesson.id } });
              }}
              onSkip={() => {
                storage.set(START_GUIDE_KEY, true);
                setGuideSeen(true);
              }}
            />
          </View>
        ) : null}

        {/* 新手上手入口：第一次打开 App 的人不该被直接丢进一个音阶练习 */}
        <Pressable
          onPress={() => router.push('/tutorial')}
          style={({ pressed }) => [styles.tutorialBanner, pressed && { opacity: 0.85 }]}
        >
          <View style={{ flex: 1 }}>
            <Text style={styles.tutorialTitle}>第一次拿贝斯？</Text>
            <Text style={styles.tutorialSub}>7 步上手：持琴 · 拨弦 · 按弦 · 调音 · 看 TAB</Text>
          </View>
          <Text style={styles.tutorialArrow}>去看 ›</Text>
        </Pressable>

        <Card style={styles.todayCard}>
          <View style={styles.todayTop}>
            <Tag label="今天只做这一件事" tone="amber" />
            <Text style={styles.todayBpm}>
              第 {position.index}/{position.total} 课
            </Text>
          </View>
          <Text style={styles.todayTitle}>{lesson.taskTitle}</Text>
          <Text style={styles.todaySummary}>{lesson.summary}</Text>
          <View style={styles.todayMeta}>
            <MetaItem icon="clock" text={`约 ${lesson.minutes} 分钟`} />
            <MetaItem icon="music" text={`${lesson.bpmRange[0]}-${lesson.bpmRange[1]} BPM`} />
            <MetaItem icon="target" text={`过关线 ${MASTER_THRESHOLD} 分`} />
          </View>

          <View style={styles.pathBox}>
            {steps.map((s, i) => (
              <View key={s.title} style={styles.pathStep}>
                <View style={styles.pathIndex}>
                  <Text style={styles.pathIndexText}>{i + 1}</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.pathTitle}>{s.title}</Text>
                  <Text style={styles.pathDetail}>{s.detail}</Text>
                </View>
              </View>
            ))}
          </View>

          <Button
            label="开始今天的练习"
            icon={<Icon name="play" size={18} color="#17130A" />}
            onPress={() => router.push({ pathname: '/practice', params: { lessonId: lesson.id } })}
          />
        </Card>

        <View style={styles.sectionGap}>
          <MilestoneCard
            drills={drills}
            progress={progress}
            onPractice={(id) => router.push({ pathname: '/practice', params: { lessonId: id } })}
          />
        </View>

        <SectionTitle title="最近练习" action="全部记录" onAction={() => router.push('/profile')} />
        {recent.length === 0 ? (
          <Card>
            <Text style={styles.emptyText}>还没有练习记录，点上方「开始今天的练习」完成第一次。</Text>
          </Card>
        ) : (
          recent.map((s) => (
            <Pressable key={s.id} onPress={() => router.push({ pathname: '/report', params: { id: s.id } })} style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}>
              <View style={[styles.scoreDot, { backgroundColor: scoreColor(s.overallScore) }]} />
              <View style={styles.rowBody}>
                <Text style={styles.rowTitle}>{s.taskTitle}</Text>
                <Text style={styles.rowSub}>
                  {formatDuration(s.durationSec)} · {s.targetBpm} BPM · {formatDate(s.startedAt)}
                </Text>
              </View>
              <Text style={[styles.rowScore, { color: scoreColor(s.overallScore) }]}>{s.overallScore == null ? '—' : Math.round(s.overallScore)}</Text>
            </Pressable>
          ))
        )}

        <SectionTitle title="快速进入" />
        <View style={styles.quickRow}>
          <QuickTile icon="book" label="系统课程" onPress={() => router.push('/courses')} />
          <QuickTile icon="chat" label="问教练" onPress={() => router.push('/coach')} />
          <QuickTile icon="tuner" label="调音器" onPress={() => router.push('/tuner')} />
        </View>

        <View style={styles.liveRow}>
          <View style={styles.liveText}>
            <Text style={styles.liveTitle}>实时练习（新）</Text>
            <Text style={styles.liveSub}>
              跟着你走：弹对变绿、明显弹错变红，停下来会等你
            </Text>
          </View>
          <Button
            label="开始"
            small
            icon={<Icon name="play" size={14} color="#17130A" />}
            onPress={() => router.push('/live-practice')}
          />
        </View>
      </ScrollView>
    </SafeView>
  );
}

function MetaItem({ icon, text }: { icon: 'clock' | 'music' | 'target'; text: string }) {
  return (
    <View style={styles.metaItem}>
      <Icon name={icon} size={14} color={palette.textDim} />
      <Text style={styles.metaText}>{text}</Text>
    </View>
  );
}

function QuickTile({ icon, label, onPress }: { icon: 'book' | 'chat' | 'tuner'; label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.quickTile, pressed && styles.rowPressed]}>
      <Icon name={icon} size={24} color={palette.amber} />
      <Text style={styles.quickLabel}>{label}</Text>
    </Pressable>
  );
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}分${s}秒` : `${s}秒`;
}

function formatDate(ts: number): string {
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

/** 按自然日计算连续打卡天数 */
function computeStreak(sessions: PracticeSessionRecord[]): number {
  if (sessions.length === 0) return 0;
  const days = new Set<number>();
  for (const s of sessions) {
    if (s.durationSec >= 300) {
      const d = new Date(s.startedAt);
      d.setHours(0, 0, 0, 0);
      days.add(d.getTime());
    }
  }
  if (days.size === 0) return 0;
  let streak = 0;
  const cursor = new Date();
  cursor.setHours(0, 0, 0, 0);
  while (days.has(cursor.getTime())) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

const styles = StyleSheet.create({
  scroll: { padding: spacing.lg, paddingBottom: spacing.xxl * 2 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.lg },
  greeting: { ...typography.h1, color: palette.text },
  subGreeting: { ...typography.caption, color: palette.textDim, marginTop: 4 },
  checkin: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.full,
    backgroundColor: 'rgba(240,168,49,0.12)',
  },
  checkinDone: { backgroundColor: 'rgba(183,217,76,0.14)' },
  checkinText: { fontSize: 12, fontWeight: '700', color: palette.amber },
  guideWrap: { marginBottom: spacing.md },
  sectionGap: { marginTop: spacing.md },
  pathBox: {
    gap: spacing.sm,
    backgroundColor: 'rgba(244,239,230,0.04)',
    borderRadius: radius.md,
    padding: spacing.md,
  },
  pathStep: { flexDirection: 'row', gap: spacing.sm, alignItems: 'flex-start' },
  pathIndex: {
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: 'rgba(240,168,49,0.18)',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  pathIndexText: { fontSize: 11, fontWeight: '800', color: palette.amber },
  pathTitle: { fontSize: 13, fontWeight: '700', color: palette.text },
  pathDetail: { fontSize: 11.5, color: palette.textDim, lineHeight: 17, marginTop: 1 },
  tutorialBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(240,168,49,0.10)',
    borderRadius: radius.md,
    padding: spacing.md,
    marginBottom: spacing.sm,
    borderWidth: 1,
    borderColor: 'rgba(240,168,49,0.25)',
    gap: spacing.sm,
  },
  tutorialTitle: { ...typography.body, color: palette.text, fontWeight: '700' },
  tutorialSub: { ...typography.caption, color: palette.textDim, marginTop: 2 },
  tutorialArrow: { ...typography.caption, color: palette.amber, fontWeight: '700' },
  todayCard: { gap: spacing.md },
  todayTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  todayBpm: { ...typography.caption, color: palette.lime, fontWeight: '700' },
  todayTitle: { ...typography.h2, color: palette.text },
  todaySummary: { ...typography.body, color: palette.textDim, lineHeight: 20 },
  todayMeta: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
  metaItem: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  metaText: { fontSize: 12, color: palette.textDim },
  emptyText: { ...typography.body, color: palette.textDim },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: palette.bgCard,
    borderRadius: radius.md,
    padding: spacing.md,
    marginBottom: spacing.sm,
    borderWidth: 1,
    borderColor: 'rgba(244,239,230,0.06)',
  },
  rowPressed: { opacity: 0.8 },
  scoreDot: { width: 10, height: 10, borderRadius: 5, marginRight: spacing.md },
  rowBody: { flex: 1 },
  rowTitle: { ...typography.body, color: palette.text },
  rowSub: { ...typography.caption, color: palette.textDim, marginTop: 2 },
  rowScore: { ...typography.h2 },
  quickRow: { flexDirection: 'row', gap: spacing.md },
  liveRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginTop: spacing.md,
    padding: spacing.md,
    backgroundColor: palette.bgCard,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: 'rgba(244,239,230,0.06)',
  },
  liveText: { flex: 1, gap: 2 },
  liveTitle: { ...typography.body, color: palette.text, fontWeight: '700' },
  liveSub: { ...typography.caption, color: palette.textDim, lineHeight: 16 },
  quickTile: {
    flex: 1,
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.lg,
    backgroundColor: palette.bgCard,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: 'rgba(244,239,230,0.06)',
  },
  quickLabel: { fontSize: 12, color: palette.textDim, fontWeight: '600' },
});
