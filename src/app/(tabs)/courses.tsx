import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import SafeView from '../../components/SafeView';
import { Card, Tag } from '../../components/ui';
import { Icon } from '../../components/icons';
import TabThumb from '../../components/TabThumb';
import { COURSE_UNITS, MASTER_THRESHOLD } from '../../constants/course-data';
import { loadProgressMap } from '../../services/progress-store';
import { subscribeScope } from '../../services/account-scope';
import { palette, radius, scoreColor, spacing, typography } from '../../constants/theme';
import type { Lesson, LessonProgress } from '../../types/bass';
import { aiChat } from '../../services/ai/client';
import { generateBasslineLesson, rootNameOf } from '../../services/ai/bassline-run';
import { adaptSpecFromHistory, summarize } from '../../services/adaptive-spec';
import { listSessions } from '../../services/local-store';
import { loadSettings } from '../../services/practice-engine';
import { STYLE_UNREADY_BPM_CAP, styleNameOf, styleReadiness } from '../../services/style-prefs';

export default function CoursesScreen() {
  const router = useRouter();
  const [progress, setProgress] = useState<Map<string, LessonProgress>>(new Map());
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const refresh = useCallback(() => setProgress(loadProgressMap()), []);
  useEffect(() => {
    refresh();
    const t = setTimeout(refresh, 300);
    const unsubscribe = subscribeScope(refresh);
    return () => {
      clearTimeout(t);
      unsubscribe();
    };
  }, [refresh]);

  const doneCount = useMemo(
    () => [...progress.values()].filter((p) => p.status === 'mastered').length,
    [progress],
  );
  const totalLessons = useMemo(() => COURSE_UNITS.reduce((s, u) => s + u.lessons.length, 0), []);

  /*
   * 按阶段统计进度。
   *
   * 【为什么要在课程页放这个】课程表现在有 73 节，平铺下来用户看不出
   * 「我在哪、下一步练什么」——这正是当初要重做路径视图的原因。
   * 完整的时间线视图改动大，先做一条只读的阶段条：
   * 每段显示 完成/总数，让位置感先回来。
   *
   * 风格分支（track === 'style'）单独一段、不计入主线比例——
   * 这是产品原则：练风格不该拖慢主线，也不该被主线卡住。
   */
  const stageStats = useMemo(() => {
    const main = COURSE_UNITS.flatMap((u) => u.lessons).filter((l) => l.track !== 'style');
    const style = COURSE_UNITS.flatMap((u) => u.lessons).filter((l) => l.track === 'style');
    const names = ['上手', '一把位', '调性网格', '节奏型', '把位扩展', '曲目'];
    const rows = names.map((name, stage) => {
      const list = main.filter((l) => l.stage === stage);
      const done = list.filter((l) => progress.get(l.id)?.status === 'mastered').length;
      return { stage, name, done, total: list.length };
    });
    const styleDone = style.filter((l) => progress.get(l.id)?.status === 'mastered').length;
    const unclassified = main.filter((l) => typeof l.stage !== 'number').length;
    return { rows, style: { done: styleDone, total: style.length }, unclassified };
  }, [progress]);

  /**
   * 临时生成一条练习。
   *
   * 为什么不进课程表：生成内容是一次性的，塞进静态表会让"已掌握/进度"统计失真。
   * 走内存注册表，练完就失效，界面也不会把它算进课程总数。
   * 模型失败时自动退回规则练习，并在提示里如实说明来源——不假装是 AI 生成的。
   */
  const [generating, setGenerating] = useState(false);
  const [genHint, setGenHint] = useState<string | null>(null);

  const onGenerate = useCallback(async () => {
    if (generating) return;
    setGenerating(true);
    setGenHint(null);
    try {
      // 先按最近几次练习的表现决定难度：调、把位、长度、速度
      const recent = await listSessions(12);
      const adapted = adaptSpecFromHistory(recent);

      /*
       * 风格是「倾向」不是「任务」：命中率不够就**不给风格**，先打基础。
       *
       * 理由不是保守，是怕练歪：一个还没弹稳的人为了"像 Blues"去弹超出能力的
       * 句子，会把错误动作练成习惯——这比没学过风格更难改。
       * 所以门槛放在这里，界面上也要如实说明这次为什么没偏向。
       */
      const wanted = loadSettings().learningStyle ?? null;
      /*
       * 双门槛：命中率够 + 主线练得够。
       *
       * 依据《轻松自学电贝司》：风格课在全书倒数第三课，前面 21 课全是音阶、
       * 和弦、节奏型与合奏。也就是说「怎么弹」与「弹什么」同等重要，
       * 这话只有弹得动之后才成立。所以只满足命中率还不够。
       */
      const totalMain = COURSE_UNITS.filter((u) => !u.id.startsWith('style')).reduce(
        (n, u) => n + u.lessons.length,
        0,
      );
      const doneMain = COURSE_UNITS.filter((u) => !u.id.startsWith('style')).reduce(
        // 熟练度只认 mastered：练习过但没过关不算
        (n, u) => n + u.lessons.filter((l) => progress.get(l.id)?.status === 'mastered').length,
        0,
      );
      const readiness = styleReadiness({
        style: wanted,
        hitRate: adapted.hitRate,
        doneMainLessons: doneMain,
        totalMainLessons: totalMain,
      });
      /*
       * 门槛只劝不拦：用户选过风格就照做，**不阻止**。
       * 但未就绪时把长度与速度压住——不能让"想试试风格"变成被迫弹更快更难。
       */
      const spec = {
        rootPc: adapted.rootPc,
        startFret: adapted.startFret,
        spanFret: adapted.spanFret,
        bars: readiness.ready ? adapted.bars : Math.min(adapted.bars, 1),
        bpm: readiness.ready ? adapted.bpm : Math.min(adapted.bpm, STYLE_UNREADY_BPM_CAP),
        style: wanted ?? undefined,
      };
      const pct = Math.round(adapted.hitRate * 100);
      setGenHint(
        wanted && !readiness.ready
          ? `本次：${summarize(adapted)}｜按「${styleNameOf(wanted)}」偏向，但提醒：${readiness.reason}。已把长度与速度压住，练着吃力就回到「不限」`
          : wanted
            ? `本次：${summarize(adapted)}｜${styleNameOf(wanted)}倾向（命中率 ${pct}%）`
            : `本次：${summarize(adapted)}`,
      );
      const out = await generateBasslineLesson({
        spec,
        rootName: rootNameOf(spec.rootPc),
        note: adapted.reason.join('；'),
        chat: async ({ system, user }) => {
          const r = await aiChat({ system, userText: user });
          return r.ok ? { ok: true, text: r.text } : { ok: false, error: r.error };
        },
      });
      if (out.source === 'rule-fallback') {
        setGenHint(`模型这次没给出可用的线（${out.failCode ?? '未知原因'}），已退回规则练习`);
      }
      router.push({ pathname: '/practice', params: { lessonId: out.lesson.id } });
    } catch (e) {
      setGenHint('生成失败：' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setGenerating(false);
    }
  }, [generating, router]);

  return (
    <SafeView edges={['top']}>
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <Text style={styles.title}>系统课程</Text>
        <Text style={styles.subTitle}>
          {COURSE_UNITS.length} 个单元 · {totalLessons} 节课 · 已掌握 {doneCount}
        </Text>
        <View style={styles.progressBar}>
          <View style={[styles.progressFill, { width: `${Math.round((doneCount / totalLessons) * 100)}%` }]} />
        </View>

        {/* 阶段条：只读，告诉用户现在在哪一段 */}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: spacing.sm, marginBottom: spacing.md }}>
          {stageStats.rows.map((r) => {
            const active = r.total > 0 && r.done < r.total && stageStats.rows
              .filter((x) => x.stage < r.stage)
              .every((x) => x.total === 0 || x.done === x.total);
            const finished = r.total > 0 && r.done === r.total;
            return (
              <View
                key={r.stage}
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  borderRadius: radius.sm,
                  borderWidth: 1,
                  borderColor: finished ? palette.lime : active ? palette.amber : 'rgba(244,239,230,0.15)',
                  backgroundColor: active ? 'rgba(240,168,49,0.12)' : 'transparent',
                }}
              >
                <Text
                  style={{
                    fontSize: 11,
                    color: finished ? palette.lime : active ? palette.amber : palette.textDim,
                  }}
                >
                  {finished ? '✓ ' : active ? '▸ ' : ''}
                  {r.name} {r.done}/{r.total}
                </Text>
              </View>
            );
          })}
          {stageStats.style.total > 0 ? (
            <View
              style={{
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderRadius: radius.sm,
                borderWidth: 1,
                borderColor: 'rgba(244,239,230,0.15)',
              }}
            >
              <Text style={{ fontSize: 11, color: palette.textDim }}>
                风格分支 {stageStats.style.done}/{stageStats.style.total}
              </Text>
            </View>
          ) : null}
        </View>
        {stageStats.unclassified > 0 ? (
          <Text style={{ color: palette.textDim, fontSize: 11, marginTop: -spacing.sm, marginBottom: spacing.md }}>
            另有 {stageStats.unclassified} 节早期课程尚未归入阶段
          </Text>
        ) : null}

        <Pressable onPress={onGenerate} disabled={generating} style={{ marginBottom: spacing.md }}>
          <Card>
            <Text style={{ color: palette.amber, fontWeight: '700', marginBottom: 4 }}>
              {generating ? '正在生成…' : 'AI 生成一条练习'}
            </Text>
            <Text style={{ color: palette.textDim, fontSize: 12, lineHeight: 17 }}>
              {genHint ?? '按当前把位临时出一条贝斯线，练完即弃；模型不给力时退回根音五度练习'}
            </Text>
          </Card>
        </Pressable>

        {COURSE_UNITS.map((unit, unitIndex) => (
          <View key={unit.id} style={styles.unitBlock}>
            <View style={styles.unitHeader}>
              <View style={styles.unitBadge}>
                <Text style={styles.unitBadgeText}>{unitIndex + 1}</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.unitTitle}>{unit.title}</Text>
                <Text style={styles.unitDesc}>{unit.blurb}</Text>
              </View>
            </View>
            {unit.lessons.map((lesson, lessonIndex) => (
              <LessonRow
                key={lesson.id}
                lesson={lesson}
                index={lessonIndex}
                progressItem={progress.get(lesson.id)}
                expanded={expandedId === lesson.id}
                onToggle={() => setExpandedId(expandedId === lesson.id ? null : lesson.id)}
                onStart={() => router.push({ pathname: '/practice', params: { lessonId: lesson.id } })}
              />
            ))}
          </View>
        ))}
      </ScrollView>
    </SafeView>
  );
}

function LessonRow({
  lesson,
  index,
  progressItem,
  expanded,
  onToggle,
  onStart,
}: {
  lesson: Lesson;
  index: number;
  progressItem?: LessonProgress;
  expanded: boolean;
  onToggle: () => void;
  onStart: () => void;
}) {
  const status = progressItem?.status ?? 'todo';
  const best = progressItem?.bestScore ?? null;
  return (
    <Card style={styles.lessonCard}>
      <Pressable onPress={onToggle} style={({ pressed }) => [styles.lessonHead, pressed && styles.pressed]}>
        <View style={styles.lessonIndex}>
          {status === 'mastered' ? (
            <Icon name="check" size={16} color={palette.lime} />
          ) : (
            <Text style={styles.lessonIndexText}>{index + 1}</Text>
          )}
        </View>
        <View style={{ flex: 1 }}>
          <Text style={styles.lessonTitle}>{lesson.title}</Text>
          <View style={styles.lessonMeta}>
            {lesson.isDrill ? <Tag label="整段练习" tone="amber" /> : null}
            <Tag label={`${lesson.minutes} 分钟`} />
            <Tag label={`${lesson.bpmRange[0]}-${lesson.bpmRange[1]} BPM`} tone="lime" />
            {best != null ? <Tag label={`最佳 ${Math.round(best)}`} tone={best >= MASTER_THRESHOLD ? 'lime' : 'amber'} /> : null}
          </View>
          {/* 缩略 TAB：选课之前就能看出"这首大概弹什么"，比读文字快 */}
          <TabThumb pattern={lesson.pattern} />
        </View>
        <Icon name={expanded ? 'close' : 'info'} size={18} color={palette.textDim} />
      </Pressable>

      {expanded ? (
        <View style={styles.lessonBody}>
          <Text style={styles.lessonSummary}>{lesson.summary}</Text>
          <DetailList title="要点" items={lesson.points} icon="target" />
          <DetailList title="易错点" items={lesson.pitfalls} icon="warning" danger />
          <View style={styles.taskBox}>
            <Text style={styles.taskLabel}>本课任务</Text>
            <Text style={styles.taskText}>{lesson.taskTitle}</Text>
          </View>
          <Pressable onPress={onStart} style={({ pressed }) => [styles.startBtn, pressed && styles.pressed]}>
            <Icon name="play" size={16} color="#17130A" />
            <Text style={styles.startBtnText}>开始陪练</Text>
          </Pressable>
        </View>
      ) : null}
    </Card>
  );
}

function DetailList({ title, items, icon, danger }: { title: string; items: string[]; icon: 'target' | 'warning'; danger?: boolean }) {
  if (!Array.isArray(items) || items.length === 0) return null;
  return (
    <View style={styles.detailBlock}>
      <Text style={styles.detailTitle}>{title}</Text>
      {items.map((it, i) => (
        <View key={i} style={styles.detailItem}>
          <Icon name={icon} size={13} color={danger ? palette.danger : palette.amber} />
          <Text style={styles.detailText}>{it}</Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  scroll: { padding: spacing.lg, paddingBottom: spacing.xxl * 2 },
  title: { ...typography.h1, color: palette.text },
  subTitle: { ...typography.caption, color: palette.textDim, marginTop: 4 },
  progressBar: { height: 6, borderRadius: 3, backgroundColor: 'rgba(244,239,230,0.08)', marginVertical: spacing.md, overflow: 'hidden' },
  progressFill: { height: 6, borderRadius: 3, backgroundColor: palette.lime },
  unitBlock: { marginBottom: spacing.xl },
  unitHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, marginBottom: spacing.sm },
  unitBadge: { width: 32, height: 32, borderRadius: 16, backgroundColor: 'rgba(240,168,49,0.16)', alignItems: 'center', justifyContent: 'center' },
  unitBadgeText: { fontSize: 14, fontWeight: '800', color: palette.amber },
  unitTitle: { ...typography.h2, color: palette.text },
  unitDesc: { ...typography.caption, color: palette.textDim, marginTop: 2 },
  lessonCard: { marginBottom: spacing.sm, padding: spacing.md },
  lessonHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  pressed: { opacity: 0.8 },
  lessonIndex: { width: 28, height: 28, borderRadius: 14, backgroundColor: 'rgba(244,239,230,0.08)', alignItems: 'center', justifyContent: 'center' },
  lessonIndexText: { fontSize: 13, fontWeight: '700', color: palette.textDim },
  lessonTitle: { ...typography.body, color: palette.text, fontWeight: '600' },
  lessonMeta: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 6 },
  lessonBody: { marginTop: spacing.md, gap: spacing.md },
  lessonSummary: { ...typography.body, color: palette.textDim, lineHeight: 20 },
  detailBlock: { gap: 4 },
  detailTitle: { fontSize: 12, fontWeight: '700', color: palette.text, marginBottom: 2 },
  detailItem: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  detailText: { flex: 1, fontSize: 13, color: palette.textDim, lineHeight: 18 },
  taskBox: { backgroundColor: 'rgba(183,217,76,0.08)', borderRadius: radius.sm, padding: spacing.md },
  taskLabel: { fontSize: 11, color: palette.lime, fontWeight: '700' },
  taskText: { ...typography.body, color: palette.text, marginTop: 2 },
  startBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: palette.amber, borderRadius: radius.md, paddingVertical: spacing.md },
  startBtnText: { fontSize: 15, fontWeight: '700', color: '#17130A' },
});
