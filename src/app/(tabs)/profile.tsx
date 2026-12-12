import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, Modal, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import Svg, { Circle, Line, Path } from 'react-native-svg';
import { useRouter } from 'expo-router';
import SafeView from '../../components/SafeView';
import { Button, Card, SectionTitle, Segmented, Tag } from '../../components/ui';
import { Icon } from '../../components/icons';
import PitchTuningPanel from '../../components/PitchTuningPanel';
import AiSettingsPanel from '../../components/AiSettingsPanel';
import { ScoreRing } from '../../components/ScoreRing';
import { listSessions } from '../../services/local-store';
import { flushUnsynced, getCurrentUserId } from '../../services/cloud';
import { loadSettings, saveSettings } from '../../services/practice-engine';
import { cancelDailyReminder, scheduleDailyReminder } from '../../services/reminder';
import { loadProgress } from '../../services/progress-store';
import { subscribeScope, syncScopeNow } from '../../services/account-scope';
import { purgeAllRecords } from '../../services/data-purge';
import { exportAndShareLocalData } from '../../services/data-export';
import { track } from '../../services/telemetry';
import { ALL_LESSONS } from '../../constants/course-data';
import { palette, radius, scoreColor, spacing, typography } from '../../constants/theme';
import type { AlertLevel, LearningStyle, LessonProgress, PracticeSessionRecord, UserSettings } from '../../types/bass';
import { STYLE_PROFILES, styleNameOf, STYLE_MIN_HIT_RATE, STYLE_MIN_MAIN_RATIO, styleReadiness } from '../../services/style-prefs';

export default function ProfileScreen() {
  const router = useRouter();
  const [userId, setUserId] = useState<string | null>(null);
  const [sessions, setSessions] = useState<PracticeSessionRecord[]>([]);
  const [settings, setSettings] = useState<UserSettings>(() => loadSettings());
  /** 用户在本次进入页面后刚选的风格：用来给一次「看来你很感兴趣」的确认，不写库 */
  const [justPicked, setJustPicked] = useState<LearningStyle | null>(null);
  const [showLogin, setShowLogin] = useState(false);
  const [showTuning, setShowTuning] = useState(false);
  const [showAi, setShowAi] = useState(false);
    const [progress, setProgress] = useState<LessonProgress[]>(() => loadProgress());
  const [purging, setPurging] = useState(false);

  const refresh = useCallback(async () => {
    setSessions(await listSessions(100));
    setProgress(loadProgress());
    setUserId(await getCurrentUserId());
  }, []);

  useEffect(() => {
    void refresh();
    // 登录/退出后作用域变了，记录与进度都要重新读
    return subscribeScope(() => void refresh());
  }, [refresh]);

  const stats = useMemo(() => computeStats(sessions), [sessions]);
  const pitchTrend = useMemo(() => computePitchTrend(sessions), [sessions]);

  const updateSettings = (patch: Partial<UserSettings>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    saveSettings(next);
  };

  /*
   * 这里原来有 doSync()（把未上传记录刷到 Supabase）。
   * 后端在当前网络下连不通，调用只会弹「同步失败」，按钮已移除，函数一并删掉。
   */


  /** 删除我的数据：两步确认，避免误触；账号本身保留 */
  const confirmPurge = () => {
    Alert.alert(
      '删除我的数据？',
      '会清空练习记录、问答历史、抓拍帧和课程进度。账号会保留，之后仍可继续登录使用；但删掉的内容无法恢复。',
      [
        { text: '取消', style: 'cancel' },
        {
          text: '我确认删除',
          style: 'destructive',
          onPress: () => {
            Alert.alert('最后确认一次', '这一步不可撤销，确定要清空吗？', [
              { text: '取消', style: 'cancel' },
              { text: '清空', style: 'destructive', onPress: () => void runPurge() },
            ]);
          },
        },
      ],
    );
  };

  const runPurge = async () => {
    setPurging(true);
    try {
      const report = await purgeAllRecords(userId);
      if (report.cloudPending) {
        Alert.alert(
          '云端没删干净，本机记录先留着',
          `云端返回：${report.cloudError ?? '未知原因'}\n本机记录一条都没动。检查网络后再点一次「删除我的数据」，会接着把剩下的删完。`,
        );
        return;
      }
      setSessions([]);
      setProgress([]);
      Alert.alert(
        '已删除',
        `本机清空 ${report.localSessions} 条练习、${report.localMessages} 条问答、${report.localFiles} 个本机文件；` +
          (userId
            ? `云端清空 ${report.cloudSessions} 条练习、${report.cloudMessages} 条问答、${report.cloudProgress} 条课程进度、${report.cloudFiles} 个抓拍帧文件。`
            : '未登录，没有云端数据需要删除。') +
          '账号仍可正常使用。',
      );
      void refresh();
    } catch (e) {
      Alert.alert('删除失败', e instanceof Error ? e.message : String(e));
    } finally {
      setPurging(false);
    }
  };

  /** 开关每日提醒：失败必须如实告诉用户，不能显示成已开启 */
  const toggleReminder = async (next: boolean) => {
    if (!next) {
      await cancelDailyReminder();
      updateSettings({ reminderOn: false });
      return;
    }
    const ok = await scheduleDailyReminder(settings.reminderHour);
    if (!ok) {
      updateSettings({ reminderOn: false });
      Alert.alert(
        '没能设置提醒',
        '系统没有给出通知权限。可以到手机「设置 → 通知」允许本应用通知，再回来打开这个开关。',
      );
      return;
    }
    updateSettings({ reminderOn: true });
  };

  /** 调整提醒时间：已开启时立刻按新时间重排 */
  const changeReminderHour = async (delta: number) => {
    const hour = Math.min(23, Math.max(6, settings.reminderHour + delta));
    updateSettings({ reminderHour: hour });
    if (!settings.reminderOn) return;
    const ok = await scheduleDailyReminder(hour);
    if (!ok) {
      updateSettings({ reminderOn: false });
      Alert.alert('提醒被关掉了', '重新安排提醒时系统没给通知权限，开关已自动关闭。');
    }
  };

  return (
    <SafeView edges={['top']}>
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        {/* 账号卡 */}
        <Card style={styles.accountCard}>
          <View style={styles.avatar}>
            <Icon name="person" size={28} color={palette.textDim} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.accountTitle}>本机模式</Text>
            <Text style={styles.accountSub}>
              练习记录、录音都只保存在这台设备上，不上传任何服务器。
            </Text>
          </View>
          <Tag label="离线可用" tone="neutral" />
        </Card>
        {/*
          这里原来有「登录 / 注册」按钮，走的是 Supabase 账号体系。
          而 Supabase 的域名在常见网络下解析不到，点了必然失败 ——
          属于"看得见但点不通"的入口，已移除。数据层本来就是本机优先，
          去掉登录对功能没有任何影响。
        */}

        {/* 统计概览 */}
        <SectionTitle title="练习概览" />
        <View style={styles.statsRow}>
          <StatCard value={`${stats.totalMinutes}`} unit="分钟" label="累计练习" />
          <StatCard value={`${stats.sessionCount}`} unit="次" label="练习次数" />
          <StatCard value={`${stats.streak}`} unit="天" label="连续打卡" />
        </View>
        <Card style={styles.trendCard}>
          <View style={styles.trendHead}>
            <Text style={styles.trendLabel}>平均综合得分</Text>
            <Text style={[styles.trendScore, { color: scoreColor(stats.avgScore) }]}>{Math.round(stats.avgScore)}</Text>
          </View>
          <TrendBars sessions={sessions.slice(0, 10).reverse()} />
          <Text style={styles.trendHint}>
            已掌握 {progress.filter((p) => p.status === 'mastered').length}/{ALL_LESSONS.length} 课 · 最近 10 次趋势
          </Text>
        </Card>

        {/* 音准趋势：仅统计启用实时听音的练习 */}
        <SectionTitle title="音准趋势" />
        <Card style={styles.trendCard}>
          {pitchTrend.items.length === 0 ? (
            <Text style={styles.emptyText}>
              还没有可统计的记录。开启实时听音完成一次练习后，这里会显示音符命中率与平均音分偏差。
            </Text>
          ) : (
            <>
              <View style={styles.pitchHeadRow}>
                <View style={styles.pitchStat}>
                  <Text style={styles.pitchStatValue}>{pitchTrend.lastHitRate}%</Text>
                  <Text style={styles.pitchStatLabel}>最近一次命中率</Text>
                </View>
                <View style={styles.pitchStat}>
                  <Text style={[styles.pitchStatValue, { color: pitchCentsColor(pitchTrend.lastCents) }]}>
                    ±{pitchTrend.lastCents}
                  </Text>
                  <Text style={styles.pitchStatLabel}>最近一次音分偏差</Text>
                </View>
                <View style={styles.pitchStat}>
                  <Text style={styles.pitchStatValue}>{pitchTrend.items.length}</Text>
                  <Text style={styles.pitchStatLabel}>可统计次数</Text>
                </View>
              </View>
              <PitchTrendChart items={pitchTrend.items} />
              <Text style={styles.trendHint}>
                仅统计启用实时听音（逐音符检测）的练习；跟拍估算的记录不计入，避免口径混淆。
              </Text>
              {pitchTrend.modeNote ? (
                <View style={styles.legendRow}>
                  <View style={styles.legendSwatch} />
                  <Text style={styles.legendText}>{pitchTrend.modeNote}</Text>
                </View>
              ) : null}
            </>
          )}
        </Card>

        {/* 打卡日历 */}
        <SectionTitle title="打卡日历" />
        <Card>
          <CheckInGrid sessions={sessions} />
        </Card>

        {/* 练习记录 */}
        <SectionTitle title="练习记录" action={sessions.length > 0 ? `${sessions.length} 条` : undefined} />
        {sessions.length === 0 ? (
          <Card>
            <Text style={styles.emptyText}>还没有练习记录。</Text>
            <View style={{ height: spacing.md }} />
            <Button small label="去陪练" onPress={() => router.push('/practice')} />
          </Card>
        ) : (
          <FlatList
            data={sessions.slice(0, 30)}
            keyExtractor={(item) => item.id}
            scrollEnabled={false}
            renderItem={({ item }) => (
              <Pressable style={({ pressed }) => [styles.recordRow, pressed && styles.pressed]} onPress={() => router.push({ pathname: '/report', params: { id: item.id } })}>
                <View style={[styles.recordDot, { backgroundColor: scoreColor(item.overallScore) }]} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.recordTitle}>{item.taskTitle}</Text>
                  <Text style={styles.recordSub}>
                    {formatDate(item.startedAt)} · {Math.floor(item.durationSec / 60)}分 · {item.targetBpm} BPM
                    {item.synced ? ' · 已同步' : ''}
                  </Text>
                </View>
                <Text style={[styles.recordScore, { color: scoreColor(item.overallScore) }]}>{item.overallScore == null ? '—' : Math.round(item.overallScore)}</Text>
              </Pressable>
            )}
          />
        )}

        {/* 录像复盘 */}
        <SectionTitle title="录像复盘" />
        <Card style={styles.settingsCard}>
          <SettingRow label="双轨录像报告" hint="录一段静音视频 + 独立录音，生成音频/姿势两条标记轨">
            <Button label="打开" small variant="secondary" onPress={() => router.push('/recording')} />
          </SettingRow>
          <SettingRow label="录像历史" hint="找回之前录过的复盘报告">
            <Button
              label="查看"
              small
              variant="secondary"
              onPress={() => router.push('/recording-history')}
            />
          </SettingRow>
        </Card>

        {/* 设置 */}
        {/* 长按标题 1 秒打开音准调试面板：真机上要调阈值，但不该出现在普通用户面前 */}
        <Pressable onLongPress={() => setShowTuning(true)} delayLongPress={1000}>
          <SectionTitle title="陪练设置" />
        </Pressable>
        <Card style={styles.settingsCard}>
          {/* 三个选项需要整行宽度，放进 SettingRow 的右侧窄栏会挤成一团 */}
          <View style={styles.settingBlock}>
            <Text style={styles.settingLabel}>即时提醒频率</Text>
            <Text style={styles.settingHint}>决定 AI 什么时候打断你</Text>
            <Segmented<AlertLevel>
              value={settings.alertLevel}
              onChange={(v) => updateSettings({ alertLevel: v })}
              options={[
                { value: 'severe', label: '仅严重' },
                { value: 'key', label: '关键' },
                { value: 'eager', label: '积极' },
              ]}
            />
          </View>
          <SettingRow label="语音播报" hint="开始时用语音提示任务与速度">
            <Switch value={settings.voiceOn} onValueChange={(v) => updateSettings({ voiceOn: v })} trackColor={{ true: palette.amber, false: 'rgba(244,239,230,0.15)' }} thumbColor="#F4EFE6" />
          </SettingRow>
          <SettingRow label="默认速度（BPM）" hint={`当前 ${settings.defaultBpm}`}>
            <View style={styles.bpmCtrl}>
              <StepBtn label="−" onPress={() => updateSettings({ defaultBpm: Math.max(40, settings.defaultBpm - 5) })} />
              <Text style={styles.bpmValue}>{settings.defaultBpm}</Text>
              <StepBtn label="+" onPress={() => updateSettings({ defaultBpm: Math.min(180, settings.defaultBpm + 5) })} />
            </View>
          </SettingRow>
          <SettingRow label="每日目标（分钟）" hint={`当前 ${settings.dailyMinutes} 分钟`}>
            <View style={styles.bpmCtrl}>
              <StepBtn label="−" onPress={() => updateSettings({ dailyMinutes: Math.max(5, settings.dailyMinutes - 5) })} />
              <Text style={styles.bpmValue}>{settings.dailyMinutes}</Text>
              <StepBtn label="+" onPress={() => updateSettings({ dailyMinutes: Math.min(120, settings.dailyMinutes + 5) })} />
            </View>
          </SettingRow>
          {/* 风格偏好：只是「倾向」，命中率不够时生成器会先练基础 */}
          <View style={styles.settingBlock}>
            <Text style={styles.settingLabel}>风格偏好</Text>
            <Text style={styles.settingHint}>
              {settings.learningStyle
                ? `当前偏向「${styleNameOf(settings.learningStyle)}」。只是倾向：命中率低于 ${Math.round(STYLE_MIN_HIT_RATE * 100)}% 时会先练基础`
                : '不选也行。选了会让 AI 生成的练习朝那个风格偏一点，随时可改'}
            </Text>
            <Segmented<'none' | LearningStyle>
              value={settings.learningStyle ?? 'none'}
              onChange={(v) => {
                const next = v === 'none' ? null : v;
                updateSettings({ learningStyle: next });
                setJustPicked(next);
              }}
              options={[
                { value: 'none', label: '不限' },
                ...STYLE_PROFILES.map((p) => ({ value: p.id as LearningStyle, label: p.name })),
              ]}
            />
          </View>

          {justPicked ? (
            <View style={styles.settingBlock}>
              <Text style={styles.settingLabel}>
                看来你对「{styleNameOf(justPicked)}」挺感兴趣
              </Text>
              <Text style={styles.settingHint}>
                {STYLE_PROFILES.find((x) => x.id === justPicked)?.oneLiner}
              </Text>
              <Text style={styles.settingHint}>
                {(() => {
                  const done = progress.filter((p) => p.status === 'mastered').length;
                  const r = styleReadiness({
                    style: justPicked,
                    hitRate: 1,
                    doneMainLessons: done,
                    totalMainLessons: ALL_LESSONS.length,
                  });
                  return r.ready
                    ? '接下来 AI 生成的练习会朝它偏一点。想更系统地学，可以等「跟着 App 学」——这一项等风格课程做完。'
                    : `先说一句实话：${r.reason}。教材把风格课放在最后教，不是没有道理——`
                      + '底子没稳就追风格，容易把动作练歪。**你也可以现在就试**，'
                      + '生成时会把长度和速度压住；觉得吃力就换回「不限」。';
                })()}
              </Text>
              <View style={{ flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm }}>
                <Button small label="先去练一条试试" variant="secondary" onPress={() => router.push('/practice')} />
                <Button small label="知道了" variant="ghost" onPress={() => setJustPicked(null)} />
              </View>
            </View>
          ) : null}

          <SettingRow
            label="每天提醒我练一会儿"
            hint={
              settings.reminderOn
                ? `每天 ${settings.reminderHour}:00 提醒。手机省电策略可能让通知晚几分钟到`
                : '只在本机预约，不联网、不上传任何数据'
            }
          >
            <Switch
              value={settings.reminderOn}
              onValueChange={(v) => void toggleReminder(v)}
              trackColor={{ true: palette.amber, false: 'rgba(244,239,230,0.15)' }}
              thumbColor="#F4EFE6"
            />
          </SettingRow>
          {settings.reminderOn ? (
            <SettingRow label="提醒时间" hint={`每天 ${settings.reminderHour}:00`}>
              <View style={styles.bpmCtrl}>
                <StepBtn label="−" onPress={() => void changeReminderHour(-1)} />
                <Text style={styles.bpmValue}>{String(settings.reminderHour).padStart(2, '0')}:00</Text>
                <StepBtn label="+" onPress={() => void changeReminderHour(1)} />
              </View>
            </SettingRow>
          ) : null}
          <SettingRow label="AI 设置" hint="填自己的模型 key；不填则「看画面」不可用，其余功能正常">
            <Button small label="配置" variant="secondary" onPress={() => setShowAi(true)} />
          </SettingRow>
          {__DEV__ ? (
            <SettingRow label="音准检测调试" hint="真机练习后微调清晰度阈值与窗口取样比例">
              <Button small label="打开面板" variant="secondary" onPress={() => setShowTuning(true)} />
            </SettingRow>
          ) : null}
          <SettingRow label="四弦调音器" hint="练前先把 E1 A1 D2 G2 调准，检测才可信">
            <Button small label="去调音" variant="secondary" onPress={() => router.push('/tuner')} />
          </SettingRow>
        </Card>

        <View style={styles.actions}>
          {/* 云同步按钮已移除：后端连不上，点了只会弹"同步失败"，属于假入口 */}
          <Button
            label="导出本机数据（JSON）"
            variant="secondary"
            onPress={() => {
              void exportAndShareLocalData().then((res) => {
        if (res.ok) track('export_done', { sessions: res.counts.sessions, liveRuns: res.counts.liveRuns });
                if (res.ok) {
                  Alert.alert(
                    '已导出',
                    `练习 ${res.counts.sessions} 条 · 实时练习 ${res.counts.liveRuns} 条 · 进度 ${res.counts.progress} 条`,
                  );
                } else {
                  Alert.alert('导出失败', res.message);
                }
              });
            }}
          />
          {/* 「退出登录」已移除：没有登录入口时它永远不渲染，留着只会让人以为还有账号体系 */}
        </View>

        {/* 条款与数据 */}
        <SectionTitle title="关于与条款" />
        <Card style={styles.settingsCard}>
          <SettingRow label="隐私政策" hint="收集什么、存在哪里、怎样删除">
            <Button small label="查看" variant="secondary" onPress={() => router.push({ pathname: '/legal', params: { doc: 'privacy' } })} />
          </SettingRow>
          <SettingRow label="用户协议" hint="服务内容、使用规范与责任范围">
            <Button small label="查看" variant="secondary" onPress={() => router.push({ pathname: '/legal', params: { doc: 'terms' } })} />
          </SettingRow>
        </Card>

        <SectionTitle title="数据" />
        <Card style={styles.settingsCard}>
          <Text style={styles.dangerHint}>
            删除后，本机与云端的练习记录、问答历史、抓拍帧和课程进度都会清空，账号保留。删除不可恢复。
          </Text>
          <Button
            label={purging ? '正在删除…' : '删除我的数据'}
            variant="danger"
            loading={purging}
            disabled={purging}
            onPress={confirmPurge}
          />
        </Card>
      </ScrollView>

      {/*
        登录弹窗保留但**已无触发入口**：Supabase 在当前网络下解析不到，
        登录必然失败。以后若换可达后端，把入口加回来即可。
      */}
      <LoginModal
        visible={showLogin}
        onClose={() => setShowLogin(false)}
        onSuccess={() => {
          setShowLogin(false);
          // 登录成功后先切作用域，再刷新，避免先按游客读到空数据
          void syncScopeNow().then(() => refresh());
        }}
      />
      <PitchTuningPanel visible={showTuning} onClose={() => setShowTuning(false)} />
      <AiSettingsPanel visible={showAi} onClose={() => setShowAi(false)} />
    </SafeView>
  );
}

/* ---------- 子组件 ---------- */

/** 双序列音准趋势：命中率折线 + 平均音分偏差柱 */
function PitchTrendChart({ items }: { items: PitchTrendItem[] }) {
  const [width, setWidth] = useState(0);
  const H = 96;
  const n = items.length;
  const xOf = (i: number) => (n <= 1 ? width / 2 : (i / (n - 1)) * (width - 12) + 6);
  // 命中率 0..100 → 纵轴（上=高）
  const yOfHit = (v: number) => 8 + (1 - Math.max(0, Math.min(100, v)) / 100) * (H - 24);
  // 音分偏差 0..60 → 从中线向下的高度
  const centsH = (v: number) => Math.min(34, (Math.max(0, Math.min(60, v)) / 60) * 34);

  let line = '';
  items.forEach((it, i) => {
    line += `${i === 0 ? 'M' : 'L'} ${xOf(i).toFixed(1)} ${yOfHit(it.hitRate).toFixed(1)} `;
  });

  return (
    <View style={{ width: '100%' }} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      {width > 0 ? (
        <Svg width={width} height={H}>
          <Line x1={0} y1={yOfHit(50)} x2={width} y2={yOfHit(50)} stroke="rgba(244,239,230,0.1)" strokeWidth={1} strokeDasharray="4 4" />
          {items.map((it, i) => (
            <Line
              key={`bar-${it.id}`}
              x1={xOf(i)}
              y1={H - 6}
              x2={xOf(i)}
              y2={H - 6 - centsH(it.avgCents)}
              stroke={pitchCentsColor(it.avgCents)}
              strokeWidth={4}
              strokeLinecap="round"
              opacity={0.75}
            />
          ))}
          {line ? <Path d={line} stroke={palette.amber} strokeWidth={2} fill="none" strokeLinejoin="round" strokeLinecap="round" /> : null}
          {items.map((it, i) => (
            <Circle key={`dot-${it.id}`} cx={xOf(i)} cy={yOfHit(it.hitRate)} r={2.6} fill={palette.amber} />
          ))}
        </Svg>
      ) : (
        <View style={{ height: H }} />
      )}
      <View style={styles.legendRow}>
        <View style={styles.legendItem}>
          <View style={[styles.legendSwatch, { backgroundColor: palette.amber }]} />
          <Text style={styles.legendText}>音符命中率（%）</Text>
        </View>
        <View style={styles.legendItem}>
          <View style={[styles.legendSwatch, { backgroundColor: palette.info }]} />
          <Text style={styles.legendText}>平均音分偏差（柱越长越偏）</Text>
        </View>
      </View>
    </View>
  );
}

function StatCard({ value, unit, label }: { value: string; unit: string; label: string }) {
  return (
    <View style={styles.statCard}>
      <View style={styles.statValueRow}>
        <Text style={styles.statValue}>{value}</Text>
        <Text style={styles.statUnit}>{unit}</Text>
      </View>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

function TrendBars({ sessions }: { sessions: PracticeSessionRecord[] }) {
  if (sessions.length === 0) return <View style={styles.trendEmpty}><Text style={styles.trendHint}>至少完成一次练习后显示趋势</Text></View>;
  return (
    <View style={styles.trendBars}>
      {sessions.map((s, i) => (
        <View key={s.id} style={styles.trendCol}>
          <View style={[styles.trendBar, { height: Math.max(6, ((s.overallScore ?? 0) / 100) * 72), backgroundColor: scoreColor(s.overallScore), opacity: 0.4 + (i / Math.max(1, sessions.length)) * 0.6 }]} />
        </View>
      ))}
    </View>
  );
}

/** 最近 35 天打卡热力格 */
function CheckInGrid({ sessions }: { sessions: PracticeSessionRecord[] }) {
  const days = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of sessions) {
      if (s.durationSec >= 300) {
        const d = new Date(s.startedAt);
        const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
        map.set(key, (map.get(key) ?? 0) + s.durationSec);
      }
    }
    return map;
  }, [sessions]);

  const cells = useMemo(() => {
    const out: { key: string; minutes: number; label: string }[] = [];
    const today = new Date();
    for (let i = 34; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(today.getDate() - i);
      const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
      out.push({ key, minutes: Math.round((days.get(key) ?? 0) / 60), label: `${d.getMonth() + 1}/${d.getDate()}` });
    }
    return out;
  }, [days]);

  return (
    <View>
      <View style={styles.grid}>
        {cells.map((c) => (
          <View key={c.key} style={[styles.gridCell, cellStyle(c.minutes)]} />
        ))}
      </View>
      <Text style={styles.gridHint}>每格一天（最近 35 天），颜色越亮表示当天练习时间越长；单次满 5 分钟计为打卡</Text>
    </View>
  );
}

function cellStyle(minutes: number) {
  if (minutes <= 0) return styles.cellNone;
  if (minutes < 10) return styles.cellLow;
  if (minutes < 25) return styles.cellMid;
  return styles.cellHigh;
}

function SettingRow({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <View style={styles.settingRow}>
      <View style={{ flex: 1 }}>
        <Text style={styles.settingLabel}>{label}</Text>
        {hint ? <Text style={styles.settingHint}>{hint}</Text> : null}
      </View>
      <View>{children}</View>
    </View>
  );
}

function StepBtn({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.stepBtn, pressed && styles.pressed]}>
      <Text style={styles.stepBtnText}>{label}</Text>
    </Pressable>
  );
}

/** 把 Supabase 的英文错误翻成用户能照着做的中文；认不出来的原样带上，方便反馈 */
function describeAuthError(msg: string): string {
  if (/Invalid login credentials/i.test(msg)) return '邮箱或密码不正确';
  if (/already registered|already been registered/i.test(msg)) return '这个邮箱已经注册过了，直接登录即可';
  if (/Password should be at least/i.test(msg)) return '密码太短，至少 6 位';
  if (/Email not confirmed/i.test(msg)) return '邮箱还没确认：先去点邮件里的确认链接，再回来登录';
  if (/rate limit|too many requests|email rate/i.test(msg)) return '验证邮件发得太频繁，等几分钟再试';
  if (/Network request failed|network|timeout/i.test(msg)) return '网络没连上，检查网络后重试';
  return `操作失败：${msg}`;
}

/** 邮箱+密码 登录/注册弹窗（basic_auth） */
function LoginModal({ visible, onClose, onSuccess }: { visible: boolean; onClose: () => void; onSuccess: () => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [username, setUsername] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (busy) return;
    if (!email.includes('@')) {
      setError('请输入有效邮箱');
      return;
    }
    if (password.length < 6) {
      setError('密码至少 6 位');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { supabase } = await import('../../supabase/client');
      if (mode === 'register') {
        const { data, error: e } = await supabase.auth.signUp({
          email: email.trim().toLowerCase(),
          password,
          options: { data: { username: username.trim() || email.split('@')[0] } },
        });
        if (e) throw e;
        // 自动确认开着时 signUp 直接返回 session；关着时返回 user、session 为空，等用户点邮件
        if (data.session) {
          console.info('[auth] 注册后已直接登录');
          onSuccess();
          return;
        }
        if (data.user) {
          console.info('[auth] 注册成功，等待邮箱确认');
          setError('账号已创建。还差一步：去邮箱点确认链接（没收到就看垃圾邮件），再回来登录。');
          setMode('login');
          return;
        }
        setError('注册没有返回账号信息，请稍后重试；若反复失败，请联系我们。');
      } else {
        const { error: e } = await supabase.auth.signInWithPassword({ email: email.trim().toLowerCase(), password });
        if (e) throw e;
        onSuccess();
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.warn('[auth] 提交失败', msg);
      setError(describeAuthError(msg));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.modalMask} onPress={onClose}>
        <Pressable style={styles.modalSheet} onPress={(e) => e.stopPropagation()}>
          <View style={styles.modalHandle} />
          <Text style={styles.modalTitle}>{mode === 'login' ? '登录账号' : '注册账号'}</Text>
          <Text style={styles.modalSub}>登录后练习记录、课程进度与问答历史会同步保存，仅本人可见。</Text>

          <Segmented<'login' | 'register'>
            value={mode}
            onChange={(v) => { setMode(v); setError(null); }}
            options={[{ value: 'login', label: '登录' }, { value: 'register', label: '注册' }]}
          />

          {mode === 'register' ? (
            <TextInput style={styles.field} placeholder="昵称（可选）" placeholderTextColor="rgba(244,239,230,0.35)" value={username} onChangeText={setUsername} maxLength={20} />
          ) : null}
          <TextInput style={styles.field} placeholder="邮箱" placeholderTextColor="rgba(244,239,230,0.35)" value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" autoComplete="email" maxLength={80} />
          <TextInput style={styles.field} placeholder="密码（至少 6 位）" placeholderTextColor="rgba(244,239,230,0.35)" value={password} onChangeText={setPassword} secureTextEntry autoComplete={mode === 'login' ? 'password' : 'new-password'} maxLength={64} />

          {error ? <Text style={styles.modalError}>{error}</Text> : null}

          <Button label={mode === 'login' ? '登录' : '注册'} loading={busy} onPress={() => void submit()} />
          <Button label="先以游客身份使用" variant="ghost" onPress={onClose} />
        </Pressable>
      </Pressable>
    </Modal>
  );
}

/* ---------- 工具 ---------- */

interface PitchTrendItem {
  id: string;
  hitRate: number;
  avgCents: number;
}

/** 音分偏差配色：≤20 视为干净，≤40 尚可，再大偏飘 */
function pitchCentsColor(cents: number): string {
  if (cents <= 20) return palette.lime;
  if (cents <= 40) return palette.amber;
  return palette.danger;
}

/** 只统计实时听音（逐音符检测）的记录，避免与跟拍估算口径混在一起 */
function computePitchTrend(sessions: PracticeSessionRecord[]) {
  const acoustic = sessions.filter((s) => s.pitchSource === 'acoustic' && s.noteTotal > 0);
  const items: PitchTrendItem[] = acoustic
    .map((s) => ({
      id: s.id,
      hitRate: Math.round((s.noteHits / s.noteTotal) * 100),
      avgCents: Math.round(s.avgCentsError ?? 0),
    }))
    .reverse()
    .slice(-12);
  const last = items[items.length - 1];
  // 口径标注：持续监听比按拍窗口宽松，两种模式的结果不能直接对比
  const modes = new Set(acoustic.map((s) => (s.judgmentMode === 'continuous' ? 'continuous' : 'window')));
  let modeNote = '';
  if (modes.size > 1) {
    modeNote = '这里同时包含「持续监听」与「按拍窗口」两种判定模式的记录，两者宽严不同，趋势仅供大致参考。';
  } else if (modes.has('continuous')) {
    modeNote = '当前统计口径：持续监听（弹到的音名与目标一致即命中，偏差 ≤5 音分记完美）。';
  } else {
    modeNote = '当前统计口径：按拍窗口（只在每拍的取样窗内判定），与持续监听的分数不可直接比较。';
  }
  return {
    items,
    lastHitRate: last?.hitRate ?? 0,
    lastCents: last?.avgCents ?? 0,
    modeNote,
  };
}

function computeStats(sessions: PracticeSessionRecord[]) {
  const totalMinutes = Math.round(sessions.reduce((s, x) => s + x.durationSec, 0) / 60);
  const sessionCount = sessions.length;
  const avgScore = sessionCount > 0 ? sessions.reduce((s, x) => s + (x.overallScore ?? 0), 0) / sessionCount : 0;
  // 连续天数
  const daySet = new Set<number>();
  for (const s of sessions) {
    if (s.durationSec >= 300) {
      const d = new Date(s.startedAt);
      d.setHours(0, 0, 0, 0);
      daySet.add(d.getTime());
    }
  }
  let streak = 0;
  const cursor = new Date();
  cursor.setHours(0, 0, 0, 0);
  if (!daySet.has(cursor.getTime())) cursor.setDate(cursor.getDate() - 1);
  while (daySet.has(cursor.getTime())) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return { totalMinutes, sessionCount, avgScore, streak };
}

function formatDate(ts: number): string {
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

const styles = StyleSheet.create({
  scroll: { padding: spacing.lg, paddingBottom: spacing.xxl * 3 },
  accountCard: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  avatar: { width: 52, height: 52, borderRadius: 26, backgroundColor: 'rgba(244,239,230,0.07)', alignItems: 'center', justifyContent: 'center' },
  accountTitle: { ...typography.h2, color: palette.text },
  accountSub: { ...typography.caption, color: palette.textDim, marginTop: 2 },
  statsRow: { flexDirection: 'row', gap: spacing.sm },
  statCard: { flex: 1, backgroundColor: palette.bgCard, borderRadius: radius.md, padding: spacing.md, borderWidth: 1, borderColor: 'rgba(244,239,230,0.06)' },
  statValueRow: { flexDirection: 'row', alignItems: 'baseline', gap: 2 },
  statValue: { fontSize: 22, fontWeight: '800', color: palette.text },
  statUnit: { fontSize: 11, color: palette.textDim },
  statLabel: { fontSize: 11, color: palette.textDim, marginTop: 2 },
  trendCard: { gap: spacing.sm },
  trendHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  trendLabel: { ...typography.body, color: palette.textDim },
  trendScore: { fontSize: 24, fontWeight: '800' },
  trendBars: { flexDirection: 'row', alignItems: 'flex-end', gap: 6, height: 78 },
  trendCol: { flex: 1, alignItems: 'center', justifyContent: 'flex-end', height: 78 },
  trendBar: { width: '100%', borderRadius: 3 },
  trendEmpty: { height: 78, alignItems: 'center', justifyContent: 'center' },
  pitchHeadRow: { flexDirection: 'row', gap: spacing.sm },
  pitchStat: {
    flex: 1,
    alignItems: 'center',
    backgroundColor: 'rgba(244,239,230,0.04)',
    borderRadius: radius.sm,
    paddingVertical: spacing.sm,
  },
  pitchStatValue: { fontSize: 19, fontWeight: '800', color: palette.text, fontVariant: ['tabular-nums'] },
  pitchStatLabel: { fontSize: 10.5, color: palette.textMuted, marginTop: 2 },
  legendRow: { flexDirection: 'row', gap: spacing.md, marginTop: 2 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  legendSwatch: { width: 8, height: 8, borderRadius: 2 },
  legendText: { fontSize: 10.5, color: palette.textMuted },
  trendHint: { fontSize: 11, color: 'rgba(244,239,230,0.4)' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 5 },
  gridCell: { width: 22, height: 22, borderRadius: 4 },
  cellNone: { backgroundColor: 'rgba(244,239,230,0.06)' },
  cellLow: { backgroundColor: 'rgba(183,217,76,0.3)' },
  cellMid: { backgroundColor: 'rgba(183,217,76,0.6)' },
  cellHigh: { backgroundColor: palette.lime },
  gridHint: { fontSize: 11, color: 'rgba(244,239,230,0.4)', marginTop: spacing.sm, lineHeight: 16 },
  emptyText: { ...typography.body, color: palette.textDim },
  recordRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, backgroundColor: palette.bgCard, borderRadius: radius.md, padding: spacing.md, marginBottom: spacing.sm, borderWidth: 1, borderColor: 'rgba(244,239,230,0.06)' },
  pressed: { opacity: 0.8 },
  recordDot: { width: 8, height: 8, borderRadius: 4 },
  recordTitle: { ...typography.body, color: palette.text },
  recordSub: { ...typography.caption, color: palette.textDim, marginTop: 2 },
  recordScore: { fontSize: 18, fontWeight: '800' },
  settingsCard: { gap: spacing.lg },
  settingRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  settingLabel: { ...typography.body, color: palette.text },
  settingBlock: { gap: spacing.sm },
  settingHint: { ...typography.caption, color: palette.textDim, marginTop: 2 },
  bpmCtrl: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  stepBtn: { width: 32, height: 32, borderRadius: 16, backgroundColor: 'rgba(244,239,230,0.08)', alignItems: 'center', justifyContent: 'center' },
  stepBtnText: { fontSize: 17, color: palette.text, fontWeight: '700' },
  bpmValue: { fontSize: 16, fontWeight: '800', color: palette.amber, minWidth: 32, textAlign: 'center' },
  actions: { marginTop: spacing.xl, gap: spacing.sm },
  dangerHint: { fontSize: 11.5, lineHeight: 18, color: palette.textMuted },
  modalMask: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' },
  modalSheet: { backgroundColor: palette.bg, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, padding: spacing.xl, gap: spacing.md, paddingBottom: spacing.xxl * 1.5 },
  modalHandle: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: 'rgba(244,239,230,0.2)', marginBottom: spacing.sm },
  modalTitle: { ...typography.h1, color: palette.text },
  modalSub: { ...typography.caption, color: palette.textDim, lineHeight: 18 },
  field: { borderRadius: radius.md, paddingHorizontal: spacing.md, paddingVertical: 12, fontSize: 15, color: palette.text, backgroundColor: 'rgba(244,239,230,0.06)', borderWidth: 1, borderColor: 'rgba(244,239,230,0.1)' },
  modalError: { fontSize: 13, color: palette.danger },
});
