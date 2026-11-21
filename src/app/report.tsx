import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import SafeView from '../components/SafeView';
import { Button, Card, SectionTitle, Tag } from '../components/ui';
import { Icon } from '../components/icons';
import { MiniScore, ScoreRing } from '../components/ScoreRing';
import { ProgressCompare } from '../components/ProgressCompare';
import TabStrip from '../components/TabStrip';
import { ALL_LESSONS, findLesson } from '../constants/course-data';
import { countBad, marksFromNoteResults } from '../services/report-marks';
import { getLocalReport } from '../services/recording/local-report-store';
import { getPreviousSession, getSession, updateSessionAdvice } from '../services/local-store';
import { requestPostureReview } from '../services/cloud';
import { palette, radius, scoreColor, spacing, typography } from '../constants/theme';
import { explainScore } from '../services/score-explain';
import type { NoteResult, PostureLogEntry, PracticeIssue, PracticeSessionRecord } from '../types/bass';

const ISSUE_LABEL: Record<PracticeIssue['type'], string> = {
  left_hand: '左手按弦',
  right_hand: '右手拨弦',
  both_hands: '两只手',
  body: '持琴姿态',
  wrong_note: '错音',
  rush: '抢拍',
  drag: '拖拍',
  silence: '无声段',
  camera: '取景/镜头',
  environment: '环境太吵',
};

/** 姿势观察部位文案（新版时间线） */
const PART_LABEL: Record<PostureLogEntry['part'], string> = {
  left_hand: '左手按弦',
  right_hand: '右手拨弦',
  both_hands: '两只手',
  body: '持琴姿态',
};

const SEVERITY_LABEL: Record<PostureLogEntry['severity'], string> = {
  major: '需立即纠正',
  minor: '留意即可',
  none: '未见异常',
};

const VERDICT_LABEL: Record<string, string> = {
  hit: '命中',
  off_pitch: '偏差',
  wrong_note: '错音',
  missed: '漏音',
};

const VERDICT_COLOR: Record<string, string> = {
  hit: palette.lime,
  off_pitch: palette.amber,
  wrong_note: palette.danger,
  missed: palette.textDim,
};

/** 持续监听模式下的命中档位文案（按拍窗口模式不产出 grade） */
const GRADE_LABEL: Record<NonNullable<NoteResult['grade']>, string> = {
  perfect: '完美',
  good: '不错',
  loose: '偏了',
};

export default function ReportScreen() {
  const router = useRouter();

  const params = useLocalSearchParams<{ id?: string }>();

  /*
   * 这次练习有没有配套录像。
   *
   * 只有存在录像时，"点问题跳到那一秒"才有意义；没有录像就不给入口，
   * 免得点了跳到空页面。查本地报告而不是走网络：录制完成就写进缓存，
   * 离线也判断得出来。
   */
  const jumpableSessionId = useMemo(
    () => (params.id && getLocalReport(params.id) ? params.id : null),
    [params.id],
  );
  const [record, setRecord] = useState<PracticeSessionRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [adviceLoading, setAdviceLoading] = useState(false);
  /** 同一课上一次练习：用来算「比上次好不好」 */
  const [previous, setPrevious] = useState<PracticeSessionRecord | null>(null);
  const [prevLoaded, setPrevLoaded] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      if (!params.id) {
        setLoading(false);
        return;
      }
      const rec = await getSession(params.id);
      if (!alive) return;
      setRecord(rec);
      setLoading(false);
      if (rec) {
        setPrevious(rec.lessonId ? await getPreviousSession(rec.lessonId, rec.startedAt) : null);
        setPrevLoaded(true);
        if (rec.adviceStatus === 'pending') void generateAdvice(rec);
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.id]);

  const generateAdvice = useCallback(async (rec: PracticeSessionRecord) => {
    setAdviceLoading(true);
    try {
      const advice = await requestPostureReview({
        lessonTitle: rec.taskTitle,
        bpm: rec.targetBpm,
        durationSec: rec.durationSec,
        accuracyScore: Math.round(rec.accuracyScore),
        noteHits: rec.noteHits,
        noteTotal: rec.noteTotal,
        // 没测到的指标一律不传：缺省 = 未测量，模型不得据此评价
        ...(rec.rhythmScore != null ? { rhythmScore: Math.round(rec.rhythmScore) } : {}),
        ...(rec.avgOffsetMs != null ? { avgOffsetMs: rec.avgOffsetMs } : {}),
        issues: rec.issues.map((i) => `${formatTime(i.t)} ${i.label}`),
      });
      /*
       * 只有真看了照片，才把「左手/右手/坐姿」三句拼进去。
       * 没照片时这三句是空的（由 prompt 保证不会编），拼进去也只会留下空行。
       */
      const text = advice
        ? [
            ...(advice.sawImage ? [advice.leftHand, advice.rightHand, advice.body] : []),
            ...advice.advice,
            advice.encourage,
            advice.nextDrill,
          ]
            .filter(Boolean)
            .join('\n')
        : null;
      await updateSessionAdvice(rec.id, text, text ? 'done' : 'failed');
      setRecord({ ...rec, aiAdvice: text, adviceStatus: text ? 'done' : 'failed' });
    } catch (e) {
      console.warn('[report] AI 复盘失败', e);
      await updateSessionAdvice(rec.id, null, 'failed');
      setRecord({ ...rec, adviceStatus: 'failed' });
    } finally {
      setAdviceLoading(false);
    }
  }, []);


  if (loading) {
    return (
      <SafeView edges={['top', 'bottom']} style={styles.center}>
        <Text style={styles.loadingText}>正在生成本次复盘…</Text>
      </SafeView>
    );
  }

  if (!record) {
    return (
      <SafeView edges={['top', 'bottom']} style={styles.center}>
        <Text style={styles.loadingText}>没有找到这条练习记录</Text>
        <Button label="返回首页" variant="secondary" onPress={() => router.replace('/')} />
      </SafeView>
    );
  }

  const majorIssues = record.issues.filter((i) => i.severity === 'major');
  const nextLessonHint = majorIssues.some((i) => i.type === 'left_hand')
    ? '下次练习前，先做 2 分钟「拇指贴颈、指尖立起」的空弦热身。'
    : majorIssues.some((i) => i.type === 'right_hand')
      ? '下次练习前，把右手支点固定在第 24 品附近，慢速空弦 1 分钟。'
      : '可以按原计划继续下一课，保持当前速度稳定重复两遍再提速。';

  /*
   * 复盘用的两样东西：
   *   thisLesson —— 从 lessonId 找回这一课，拿到音型（TAB 要画它）
   *   marks      —— 把逐音符结果压成「每拍好/坏」，喂给 TAB 上色
   * 两者都可能没有（老记录没有 lessonId、麦克风没启动），所以下面都要判空。
   */
  const thisLesson = findLesson(record.lessonId);
  const marks = thisLesson
    ? marksFromNoteResults(record.noteResults, thisLesson.pattern.length)
    : null;
  const badBeats = countBad(marks);

  /*
   * 下一课：课程是线性数组，取当前课的下一节。
   * 找不到（老记录没有 lessonId、或已经是最后一课）就退回"再练一遍"。
   */
  const lessonIndex = record?.lessonId
    ? ALL_LESSONS.findIndex((l) => l.id === record.lessonId)
    : -1;
  const nextLesson = lessonIndex >= 0 ? (ALL_LESSONS[lessonIndex + 1] ?? null) : null;
  /*
   * 不按分数卡「能不能进入下一课」。
   * 理由：总分是"这一次"的采样（还可能没测到），拿它当"你够不够格"的依据太强；
   * 而且 AI 判定本身有误差，用它阻止用户前进只会让人困惑。
   * 现在两个选项并列摆出来，由用户自己决定——App 只负责把下一课指出来。
   */

  return (
    <SafeView edges={['top', 'bottom']} style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <View style={styles.topBar}>
          <Text style={styles.screenTitle}>练习复盘</Text>
          <Tag label={record.synced ? '已同步' : '仅本机'} tone={record.synced ? 'lime' : 'neutral'} />
        </View>

        {/* 总分 */}
        <Card style={styles.overallCard}>
          <ScoreRing score={record.overallScore} size={128} strokeWidth={10} label="综合得分" />
          <View style={styles.overallInfo}>
            <Text style={styles.overallTitle}>{record.taskTitle}</Text>
            <Text style={styles.overallSub}>
              {formatDuration(record.durationSec)} · {record.targetBpm} BPM
            </Text>
            <Text style={styles.overallSub}>{formatDateTime(record.startedAt)}</Text>
            <Text style={[styles.verdict, { color: scoreColor(record.overallScore) }]}>
              {verdictText(record.overallScore)}
            </Text>
          </View>
        </Card>

        {/*
          分数怎么算的：这是用户最容易卡住的地方。
          文案由 explainScore 生成，而它内部直接调用 computeOverall——
          说明与算法同源，不会出现页面算一套、解释说另一套。
          缺测的维度会单独列出，并说明不按 0 分计。
        */}
        {(() => {
          const explained = explainScore({
            accuracy: record.accuracyScore,
            rhythm: record.rhythmScore,
            noteHits: record.noteHits,
            noteTotal: record.noteTotal,
          });
          return (
            <Card style={{ marginTop: spacing.md }}>
              <Text style={styles.overallSub}>分数怎么算的</Text>
              {explained.lines.map((line, idx) => (
                <Text
                  key={idx}
                  style={[styles.overallSub, { marginTop: idx === 0 ? 6 : 4 }]}
                >
                  {line}
                </Text>
              ))}
            </Card>
          );
        })()}

        {/* 和上次比：比分数更能让人感到「在变好」 */}
        {prevLoaded ? (
          <View style={styles.compareWrap}>
            <ProgressCompare current={record} previous={previous} />
          </View>
        ) : null}

        {/* 分项表现（新版不再给姿势打分，只保留两项可量化指标） */}
        <SectionTitle title="分项表现" />
        <View style={styles.scoresRow}>
          <ScoreItem
            score={record.accuracyScore}
            label="弹对的比例"
            hint={record.pitchSource === 'acoustic' ? '麦克风逐音听' : '跟拍估算'}
          />
          <ScoreItem
            score={record.rhythmScore}
            label="节奏稳定度"
            hint={
              record.avgOffsetMs == null
                ? '这次没测到节拍偏差（未测量）'
                : `平均偏差 ${Math.round(record.avgOffsetMs)}ms`
            }
          />
        </View>

        <Card style={styles.noteCard}>
          <View style={styles.noteRow}>
            <Text style={styles.noteLabel}>弹对的音</Text>
            <Text style={styles.noteValue}>
              {record.noteHits} / {record.noteTotal}
            </Text>
          </View>
          {record.pitchSource === 'acoustic' && (record.noteResults?.length ?? 0) > 0 ? (
            <View style={styles.noteRow}>
              <Text style={styles.noteLabel}>平均音高偏差</Text>
              <Text style={styles.centsValue}>±{Math.round(record.avgCentsError ?? 0)} 音分</Text>
            </View>
          ) : null}
          {record.pitchSource === 'acoustic' ? (
            <View style={styles.streakRow}>
              <View style={styles.streakCell}>
                <Text style={styles.streakValue}>{record.bestStreak ?? 0}</Text>
                <Text style={styles.streakLabel}>最长连对</Text>
              </View>
              <View style={styles.streakCell}>
                <Text style={styles.streakValue}>{record.perfectCount ?? 0}</Text>
                <Text style={styles.streakLabel}>完美命中</Text>
              </View>
              <View style={styles.streakCell}>
                <Text style={[styles.streakValue, { fontSize: 14, color: palette.textDim }]}>
                  {record.judgmentMode === 'continuous' ? '一直听' : '按拍取样'}
                </Text>
                <Text style={styles.streakLabel}>判分方式</Text>
              </View>
            </View>
          ) : null}
          <View style={styles.warnBox}>
            <Icon name="info" size={14} color={palette.amber} />
            <Text style={styles.warnText}>
              {record.pitchSource === 'acoustic'
                ? record.judgmentMode === 'continuous'
                  ? '这次用的是「麦克风一直听」：弹到的音对上了就算过，偏差 5 音分以内算完美。这个标准比「按拍取样」宽松，两次分数只有在同一方式下才好比。'
                  : '这次用的是「按拍取样」：每一拍只听一小段，标准更严，不能和「麦克风一直听」的分数直接比高低。'
                : '这次麦克风没启动，弹对的比例和跟拍都由「跟着拍子点」估算；姿势是 AI 看照片给的。'}
            </Text>
          </View>
        </Card>

        {/*
          这次弹的音型（TAB）。
          为什么放这里：上面是"弹对几成"的数字，下面是逐音符明细，
          中间缺一个「到底是哪几个音出问题」的整体视图，TAB 正好填这个空。
        */}
        {thisLesson ? (
          <>
            <SectionTitle
              title="这次弹的音型"
              action={marks ? (badBeats > 0 ? `${badBeats} 拍出过问题` : '全部命中') : undefined}
            />
            <Card style={styles.tabCard}>
              <TabStrip
                pattern={thisLesson.pattern}
                marks={marks ?? undefined}
                background={palette.bgCard}
              />
              <Text style={styles.tabHint}>
                {marks
                  ? '红色的拍是这次「弹错音」或「没弹」的地方（多遍里只要有一遍出问题就标红）。音名对、只是音分偏的情况不标红，看上面「平均音高偏差」。'
                  : '这次没有逐音判定（麦克风没启动或没测到），音型只作对照，不代表弹得对错。'}
              </Text>
            </Card>
          </>
        ) : null}

        {/* 逐音符明细 */}
        {record.pitchSource === 'acoustic' && (record.noteResults?.length ?? 0) > 0 ? (
          <>
            <SectionTitle
              title="逐音符明细"
              action={`${record.noteResults?.length ?? 0} 个音符`}
            />
            <Card style={styles.noteList}>
              <View style={styles.noteHeadRow}>
                <Text style={[styles.noteHead, { width: 42 }]}>目标</Text>
                <Text style={[styles.noteHead, { flex: 1 }]}>听到（·后者为和弦）</Text>
                <Text style={[styles.noteHead, { width: 58, textAlign: 'right' }]}>偏差</Text>
                <Text style={[styles.noteHead, { width: 52, textAlign: 'right' }]}>判定</Text>
              </View>
              {(record.noteResults ?? []).slice(-40).map((n, i) => (
                <View key={`${n.loop}-${n.step}-${i}`} style={styles.noteItemRow}>
                  <Text style={[styles.noteCell, { width: 42, color: palette.text }]}>{n.expectedName}</Text>
                  <Text style={[styles.noteCell, { flex: 1 }]}>
                    {n.detectedName ?? '未检出'}
                    {n.detectedMidi != null && n.detectedMidi !== n.expectedMidi ? ` · 差${n.detectedMidi - n.expectedMidi}半音` : ''}
                    {/* 这一拍识别出的和弦。置信度偏低时加问号，避免说得太满 */}
                    {n.chord ? ` · ${n.chord.name}${n.chord.confidence < 0.8 ? '?' : ''}` : ''}
                  </Text>
                  <Text style={[styles.noteCell, { width: 58, textAlign: 'right' }]}>
                    {n.cents == null ? '--' : `${n.cents > 0 ? '+' : ''}${n.cents}`}
                  </Text>
                  <Text style={[styles.noteCell, { width: 52, textAlign: 'right', color: VERDICT_COLOR[n.verdict] }]}>
                    {n.verdict === 'hit' && n.grade ? GRADE_LABEL[n.grade] : VERDICT_LABEL[n.verdict]}
                  </Text>
                </View>
              ))}
              {(record.noteResults?.length ?? 0) > 40 ? (
                <Text style={styles.noteMore}>仅展示最近 40 个音符</Text>
              ) : null}
            </Card>
          </>
        ) : null}

        {/*
          姿势观察：**只在真有数据时显示**。
          练习模式不开摄像头，所以 postureLog 一直是空的 ——
          以前这里永远渲染一句"本次未使用摄像头，没有姿势观察"，
          等于给一个不存在的能力留了个空壳，反而让人以为"是不是坏了"。
        */}
        {(record.postureLog?.length ?? 0) > 0 || record.postureScore != null ? (
          <SectionTitle
            title="姿势观察"
            action={
              record.postureChecks
                ? `${record.postureChecks} 次观察 · ${record.postureIssuesFound ?? 0} 项待矫正`
                : undefined
            }
          />
        ) : null}
        {(record.postureLog?.length ?? 0) > 0 ? (
          <Card style={styles.timeline}>
            {(record.postureLog ?? []).map((p, idx) => (
              <View key={`${p.t}-${idx}`} style={styles.timelineItem}>
                <View style={styles.timelineLeft}>
                  <Text style={styles.timelineTime}>{formatTime(p.t)}</Text>
                  <View style={[styles.timelineDot, p.severity === 'major' ? styles.dotMajor : styles.dotMinor]} />
                  {idx < (record.postureLog?.length ?? 0) - 1 ? <View style={styles.timelineLine} /> : null}
                </View>
                <View style={styles.timelineBody}>
                  <View style={styles.timelineHead}>
                    <Tag label={PART_LABEL[p.part] ?? '姿势'} tone={p.severity === 'major' ? 'danger' : 'amber'} />
                    <Text style={styles.timelineSeverity}>{SEVERITY_LABEL[p.severity] ?? '留意即可'}</Text>
                  </View>
                  <Text style={styles.timelineLabel}>{p.label}</Text>
                </View>
              </View>
            ))}
            </Card>
        ) : record.postureScore != null ? (
          <Card style={styles.oldScoreCard}>
            <Text style={styles.oldScoreValue}>{Math.round(record.postureScore)}</Text>
            <View style={{ flex: 1 }}>
              <Text style={styles.oldScoreLabel}>手型姿势分（旧版评分口径）</Text>
              <Text style={styles.oldScoreHint}>
                这条记录产生于扣分制版本，当时 AI 每 8 拍检查一次并按问题扣分。新版本不再打分，只保留「时间点 + 部位 + 严重程度」的观察清单，两者不可比较。
              </Text>
            </View>
          </Card>
        ) : null}

        {/* 问题时间轴 */}
        <SectionTitle title="问题时间轴" action={record.issues.length > 0 ? `${record.issues.length} 处` : undefined} />
        {record.issues.length === 0 ? (
          <Card>
            <Text style={styles.emptyText}>本次没有捕捉到明显问题，保持这个状态继续提速即可。</Text>
          </Card>
        ) : (
          <Card style={styles.timeline}>
            {record.issues.slice(0, 20).map((issue, idx) => (
              <Pressable
                key={`${issue.t}-${idx}`}
                style={styles.timelineItem}
                disabled={!jumpableSessionId}
                onPress={() => {
                  if (!jumpableSessionId) return;
                  router.push({
                    pathname: '/recording-report',
                    params: {
                      sessionId: jumpableSessionId,
                      atMs: String(Math.round(issue.t * 1000)),
                    },
                  });
                }}
              >
                <View style={styles.timelineLeft}>
                  <Text style={styles.timelineTime}>{formatTime(issue.t)}</Text>
                  <View style={[styles.timelineDot, issue.severity === 'major' ? styles.dotMajor : styles.dotMinor]} />
                  {idx < Math.min(record.issues.length, 20) - 1 ? <View style={styles.timelineLine} /> : null}
                </View>
                <View style={styles.timelineBody}>
                  <View style={styles.timelineHead}>
                    <Tag
                      label={ISSUE_LABEL[issue.type] ?? '姿势'}
                      tone={issue.type === 'environment' ? 'neutral' : issue.severity === 'major' ? 'danger' : 'amber'}
                    />
                    <Text style={styles.timelineSeverity}>
                      {issue.type === 'environment'
                        ? '不是你的问题'
                        : issue.severity === 'major'
                          ? '需立即纠正'
                          : '留意'}
                    </Text>
                  </View>
                  <Text style={styles.timelineLabel}>{issue.label}</Text>
                </View>
                {jumpableSessionId ? (
                  <Text style={styles.timelineSeverity}>看录像 ›</Text>
                ) : null}
              </Pressable>
            ))}
          </Card>
        )}

        {/* AI 建议 */}
        <SectionTitle title="AI 教练建议" action={record.adviceStatus !== 'done' ? '重新生成' : undefined} onAction={() => void generateAdvice(record)} />
        <Card style={styles.adviceCard}>
          {adviceLoading ? (
            <Text style={styles.emptyText}>教练正在回看你的练习数据…</Text>
          ) : record.aiAdvice ? (
            record.aiAdvice.split('\n').map((line, i) => (
              <View key={i} style={styles.adviceLine}>
                <View style={styles.adviceBullet} />
                <Text style={styles.adviceText}>{line}</Text>
              </View>
            ))
          ) : record.adviceStatus === 'failed' ? (
            <>
              <Text style={styles.emptyText}>AI 点评暂时不可用（网络或服务异常），可稍后点击右上角重新生成。</Text>
              <View style={{ height: spacing.md }} />
              <Text style={styles.adviceText}>{nextLessonHint}</Text>
            </>
          ) : (
            <Text style={styles.emptyText}>正在等待点评结果…</Text>
          )}
        </Card>

        <Card style={styles.nextCard}>
          <Text style={styles.nextLabel}>下一步</Text>
          <Text style={styles.adviceText}>{nextLessonHint}</Text>
        </Card>

        {/* 操作 */}
        <View style={styles.actions}>
          {/*
            不按分数卡「能不能进入下一课」：总分只代表这一次的采样（还可能没测到），
            拿它当"够不够格"的依据太强；AI 判定本身有误差，用它阻止用户前进只会让人困惑。
            两个选项并列摆出来，由用户自己决定。
          */}
          {nextLesson ? (
            <Button
              label={`进入下一课：${nextLesson.title}`}
              icon={<Icon name="play" size={18} color="#17130A" />}
              onPress={() =>
                router.replace({ pathname: '/practice', params: { lessonId: nextLesson.id } })
              }
            />
          ) : null}
          <Button
            label={nextLesson ? '再练一遍这节' : '再练一遍'}
            variant={nextLesson ? 'secondary' : 'primary'}
            icon={<Icon name="refresh" size={18} color={nextLesson ? palette.text : '#17130A'} />}
            onPress={() => router.replace({ pathname: '/practice', params: { lessonId: record.lessonId ?? '' } })}
          />

          {/* 练习里看不到手型；要看姿势必须去录像复盘，所以这里给一个直达入口 */}
          <Button
            label="去录像复盘（看手型）"
            variant="secondary"
            onPress={() => router.push('/recording')}
          />

          <Button label="返回首页" variant="ghost" onPress={() => router.replace('/')} />
        </View>
      </ScrollView>
    </SafeView>
  );
}

function ScoreItem({ score, label, hint }: { score: number | null; label: string; hint: string }) {
  return (
    <View style={styles.scoreItem}>
      <MiniScore score={score} label="" />
      <Text style={styles.scoreLabel}>{label}</Text>
      <Text style={styles.scoreHint}>{hint}</Text>
    </View>
  );
}

function verdictText(score: number | null): string {
  if (score == null) return '这次没有可用的评分数据';
  if (score >= 85) return '非常稳，可以进入下一课了';
  if (score >= 70) return '达标，注意细节还能更好';
  if (score >= 55) return '基本成型，重点纠正标记的问题';
  return '别急，先把速度降下来打稳每一拍';
}

function formatTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}分${s}秒` : `${s}秒`;
}

function formatDateTime(ts: number): string {
  const d = new Date(ts);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

const styles = StyleSheet.create({
  scroll: { padding: spacing.lg, paddingBottom: spacing.xxl * 3 },
  center: { alignItems: 'center', justifyContent: 'center', gap: spacing.md },
  loadingText: { ...typography.body, color: palette.textDim },
  topBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.md },
  screenTitle: { ...typography.h1, color: palette.text },
  overallCard: { flexDirection: 'row', alignItems: 'center', gap: spacing.lg },
  overallInfo: { flex: 1, gap: 2 },
  overallTitle: { ...typography.h2, color: palette.text },
  overallSub: { ...typography.caption, color: palette.textDim },
  verdict: { ...typography.body, marginTop: spacing.sm, fontWeight: '600' },
  compareWrap: { marginTop: spacing.md },
  scoresRow: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm },
  oldScoreCard: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md },
  oldScoreValue: { fontSize: 28, fontWeight: '800', color: palette.textDim, minWidth: 44, textAlign: 'center' },
  oldScoreLabel: { ...typography.body, color: palette.text },
  oldScoreHint: { fontSize: 11, color: palette.textDim, marginTop: 4, lineHeight: 17 },
  scoreItem: { flex: 1, alignItems: 'center', backgroundColor: palette.bgCard, borderRadius: radius.md, paddingVertical: spacing.md, borderWidth: 1, borderColor: 'rgba(244,239,230,0.06)' },
  scoreLabel: { fontSize: 13, color: palette.text, fontWeight: '600', marginTop: spacing.sm },
  scoreHint: { fontSize: 11, color: palette.textDim, marginTop: 2, textAlign: 'center', paddingHorizontal: 4 },
  tabCard: { gap: spacing.sm },
  tabHint: { fontSize: 12, color: palette.textDim, lineHeight: 18 },
  noteCard: { gap: spacing.sm },
  noteRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  noteLabel: { ...typography.body, color: palette.textDim },
  noteValue: { fontSize: 20, fontWeight: '800', color: palette.lime },
  centsValue: { fontSize: 16, fontWeight: '800', color: palette.amber },
  streakRow: { flexDirection: 'row', gap: spacing.sm },
  streakCell: {
    flex: 1,
    alignItems: 'center',
    backgroundColor: 'rgba(244,239,230,0.05)',
    borderRadius: radius.sm,
    paddingVertical: spacing.sm,
    borderWidth: 1,
    borderColor: 'rgba(244,239,230,0.07)',
  },
  streakValue: { fontSize: 19, fontWeight: '800', color: palette.lime },
  streakLabel: { fontSize: 11, color: palette.textDim, marginTop: 2 },
  noteList: { gap: 2, paddingVertical: spacing.md },
  noteHeadRow: { flexDirection: 'row', gap: 6, paddingBottom: spacing.sm, borderBottomWidth: 1, borderBottomColor: 'rgba(244,239,230,0.08)' },
  noteHead: { fontSize: 11, color: palette.textDim, fontWeight: '700' },
  noteItemRow: { flexDirection: 'row', gap: 6, paddingVertical: 5, alignItems: 'center' },
  noteCell: { fontSize: 12, color: palette.textDim, fontVariant: ['tabular-nums'] },
  noteMore: { fontSize: 11, color: palette.textDim, marginTop: spacing.sm, textAlign: 'center' },
  warnBox: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, backgroundColor: 'rgba(240,168,49,0.08)', borderRadius: radius.sm, padding: spacing.sm },
  warnText: { flex: 1, fontSize: 12, color: palette.textDim, lineHeight: 17 },
  timeline: { paddingVertical: spacing.md },
  verifyCard: { gap: 4, borderColor: 'rgba(240,168,49,0.3)' },
  verifyLine: { ...typography.body, color: palette.text, lineHeight: 20 },
  verifyMeta: { fontSize: 11, color: palette.textDim },
  timelineItem: { flexDirection: 'row', gap: spacing.md },
  timelineLeft: { width: 44, alignItems: 'center' },
  timelineTime: { fontSize: 11, color: palette.textDim, fontVariant: ['tabular-nums'] },
  timelineDot: { width: 10, height: 10, borderRadius: 5, marginVertical: 6 },
  dotMajor: { backgroundColor: palette.danger },
  dotMinor: { backgroundColor: palette.amber },
  timelineLine: { width: 1, flex: 1, backgroundColor: 'rgba(244,239,230,0.1)' },
  timelineBody: { flex: 1, paddingBottom: spacing.md },
  timelineHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  timelineSeverity: { fontSize: 11, color: palette.textDim },
  timelineLabel: { ...typography.body, color: palette.text, marginTop: 4, lineHeight: 19 },
  emptyText: { ...typography.body, color: palette.textDim },
  adviceCard: { gap: spacing.sm },
  adviceLine: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  adviceBullet: { width: 6, height: 6, borderRadius: 3, backgroundColor: palette.amber, marginTop: 7 },
  adviceText: { flex: 1, fontSize: 14, color: palette.text, lineHeight: 21 },
  nextCard: { gap: 4 },
  nextLabel: { fontSize: 12, fontWeight: '700', color: palette.lime },
  actions: { marginTop: spacing.xl, gap: spacing.sm },
});
