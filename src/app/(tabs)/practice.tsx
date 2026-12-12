import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import {
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioPlayer,
  useAudioRecorder,
  useAudioRecorderState,
} from 'expo-audio';
import * as Speech from 'expo-speech';
import * as Haptics from 'expo-haptics';
import SafeView from '../../components/SafeView';
import { Button, Card, Tag } from '../../components/ui';
import { Icon } from '../../components/icons';
import { findLesson, pickTodayLesson } from '../../constants/course-data';
import { findGeneratedLesson } from '../../services/generated-lessons';
import { PracticeController, loadSettings, saveSettings, type EngineSnapshot } from '../../services/practice-engine';
import { usePitchTracker } from '../../services/pitch-tracker';
import PitchLiveCurve, { useLiveSamples } from '../../components/PitchLiveCurve';
import TabStrip from '../../components/TabStrip';
import { saveSession } from '../../services/local-store';
import { loadProgressMap, recordSessionProgress } from '../../services/progress-store';
import { adoptMediaFile } from '../../services/account-files';
import { clearDraft, loadDraft, saveDraft } from '../../services/practice-draft';
import { getCurrentUserId, syncPendingQuietly } from '../../services/cloud';
import { computeOverall } from '../../services/rhythm-score';
import { track } from '../../services/telemetry';
import { ensureMetronomeTrack } from '../../services/recording/metronome-file';
import { ensureBackingTrack } from '../../services/recording/backing-file';

/**
 * 伴奏根音：优先用课程声明的 keyPc，其次用第一个音的音级，最后退回 A。
 *
 * 【为什么不能写死】伴奏是根音 + 五度生成的。课程表现在有 C/G/F/a/e/d 六个调，
 * 若伴奏永远在 A 调，用户弹 C 调音阶时听到的是 A 的底——音准判定不受影响，
 * 但听起来完全不对，比没有伴奏更糟。
 */
const DEFAULT_BACKING_ROOT_PC = 9;

function backingRootFor(lesson: { keyPc?: number; pattern: { midi: number }[] } | null): number {
  if (lesson) {
    if (typeof lesson.keyPc === 'number') return lesson.keyPc;
    const first = lesson.pattern[0];
    if (first) return ((first.midi % 12) + 12) % 12;
  }
  return DEFAULT_BACKING_ROOT_PC;
}


import { palette, radius, spacing, typography } from '../../constants/theme';
import type { PracticeDraft, PracticeSessionRecord } from '../../types/bass';

export default function PracticeScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ lessonId?: string; reportId?: string }>();
  const lesson = useMemo(
    // 静态课程表优先；生成练习只在内存注册表里，重启即失效——届时返回 null，
    // 页面照常提示"课程不存在"，不会假装还能练。
    () => findLesson(params.lessonId ?? '') ?? findGeneratedLesson(params.lessonId),
    [params.lessonId],
  );
  const settings = useMemo(() => loadSettings(), []);
  const controllerRef = useRef<PracticeController | null>(null);
  const recorder = useAudioRecorder({ ...RecordingPresets.HIGH_QUALITY });
  const recorderState = useAudioRecorderState(recorder);
  const tracker = usePitchTracker();


  const trackerRef = useRef(tracker);
  trackerRef.current = tracker;

  const [snap, setSnap] = useState<EngineSnapshot | null>(null);
  /** 供回调读取"当前是否在练"，避免把 snap 塞进 useCallback 依赖里导致频繁重建 */
  const runningRef = useRef(false);
  /** 预备拍阶段的中途中止标记：用户离开页面时置 true，倒计时循环自己退出 */
  const abortRef = useRef(false);
  /** 正常结束时置 true：跳转复盘页也会触发 blur，但那时不该"中止" */
  const finishedRef = useRef(false);
  /** 供 blur 回调判断"是否在预备拍中"（state 在闭包里会过期） */
  const countInRef = useRef<number | null>(null);
  const getLivePoints = useCallback(() => trackerRef.current.getLivePoints(), []);
  runningRef.current = !!snap?.running;
  const livePoints = useLiveSamples(getLivePoints, !!snap?.running && !!snap?.pitchListening);
  const [bpm, setBpm] = useState(lesson?.bpmRange[0] ?? settings.defaultBpm);

  /**
   * 节拍器音轨。
   *
   * 之前练习页只有触感（Haptics）没有声音，用户反馈「只有震动」。
   * 现在按当前 BPM 预生成一小节的咔哒声循环播放，和实时练习页用的是同一套
   * 合成逻辑（metronome-file），不依赖任何音频资源文件。
   */
  const [metronomeUri, setMetronomeUri] = useState<string | null>(null);
  const metronome = useAudioPlayer(metronomeUri ? { uri: metronomeUri } : undefined);

  /** 节拍器是否应该在响（练习进行中）。换 BPM 时用它决定要不要续播 */
  const metronomeWantedRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    // 换 BPM 时先把旧小节停掉，否则旧节奏还在响、新音轨已经生成，两段会打架
    if (metronomeWantedRef.current) metronome?.pause();
    if (backingWantedRef.current) backing?.pause();
    void ensureMetronomeTrack(bpm)
      .then((uri) => {
        if (!cancelled) setMetronomeUri(uri);
      })
      .catch((e: unknown) => console.warn('[practice] 节拍器音轨生成失败', e));
    return () => {
      cancelled = true;
    };
  }, [bpm]);

  useEffect(() => {
    if (!metronome) return;
    metronome.loop = true;
    metronome.volume = 1;
    // 新音轨就绪：如果练习还在进行，从第 1 拍续播
    if (metronomeWantedRef.current) void metronome.seekTo(0).then(() => metronome.play());
  }, [metronome, metronomeUri]);

  /**
   * 伴奏音轨（根音 + 五度 + 鼓点）。
   *
   * 与节拍器并行的第二条循环音轨：节拍器给"拍点"，伴奏给"和声与律动"。
   * 两者同源——都是预生成一小节交给播放器 loop，所以换 BPM 时一起重建、一起续播，
   * 不会出现一条新一条旧的错位。
   */
  const [backingUri, setBackingUri] = useState<string | null>(null);
  const backing = useAudioPlayer(backingUri ? { uri: backingUri } : undefined);
  const backingWantedRef = useRef(false);

  /** 伴奏开关与音量（持久化到本机设置；老设置缺字段时按"开 / 90%"处理） */
  /** 这次练习该用哪个调的伴奏（课程声明优先，其次第一个音的音级） */
  const backingRootPc = useMemo(() => backingRootFor(lesson), [lesson]);
  const [backingOn, setBackingOn] = useState(settings.backingOn !== false);
  const [backingVolume, setBackingVolume] = useState(settings.backingVolume ?? 0.9);

  useEffect(() => {
    let cancelled = false;
    if (backingWantedRef.current) backing?.pause();
    void ensureBackingTrack(bpm, backingRootPc)
      .then((uri) => {
        if (!cancelled) setBackingUri(uri);
      })
      .catch((e: unknown) => console.warn('[practice] 伴奏音轨生成失败', e));
    return () => {
      cancelled = true;
    };
  }, [bpm, backingRootPc]);

  useEffect(() => {
    if (!backing) return;
    backing.loop = true;
    // 关掉伴奏时把音量归零而不是销毁播放器：再次打开时无需重新生成音轨
    backing.volume = backingOn ? backingVolume : 0;
    if (!backingOn) {
      backingWantedRef.current = false;
      backing.pause();
      return;
    }
    if (backingWantedRef.current) void backing.seekTo(0).then(() => backing.play());
  }, [backing, backingUri, backingOn, backingVolume]);
  const [starting, setStarting] = useState(false);
  const [micReady, setMicReady] = useState(false);
  /** 麦克风不可用的具体原因：之前是静默降级，用户只看到「不可用」不知道为什么 */
  const [micIssue, setMicIssue] = useState<'permission' | 'start_failed' | 'no_frames' | null>(null);
  /** 预备拍剩余拍数；null = 不在预备拍阶段 */
  const [countIn, setCountIn] = useState<number | null>(null);
  // 让 blur 回调能读到最新值（state 在闭包里会过期）
  countInRef.current = countIn;
  /** 跟拍键开关：默认开启（麦克风没开时它是唯一能记节奏的手段） */
  const [tapOn, setTapOn] = useState(true);
  const [finishing, setFinishing] = useState(false);
  /** 上次没练完的草稿：用于「接着上次练」 */
  const [draft, setDraft] = useState<PracticeDraft | null>(null);

  // 课程默认 BPM 区间中值作为初始值
  useEffect(() => {
    if (lesson) setBpm(Math.round((lesson.bpmRange[0] + lesson.bpmRange[1]) / 2));
  }, [lesson]);

  // 中断恢复：同一课 24 小时内有没练完的记录，就给一个「接着上次」的入口
  useEffect(() => {
    if (lesson) setDraft(loadDraft(lesson.id));
  }, [lesson]);

  useEffect(() => {
    return () => {
      metronomeWantedRef.current = false;
      metronome?.pause();
      backingWantedRef.current = false;
      backing?.pause();
      controllerRef.current?.dispose();
      controllerRef.current = null;
      Speech.stop();
    };
  }, []);

  /**
   * 申请麦克风权限并配置音频模式，**返回这次到底能不能用**。
   *
   * 【为什么必须返回值】原来只 `setMicReady(...)`，而 `beginPractice` 里
   * `await ensureMic()` 之后读的是闭包中的 `micReady`——那是本次渲染时的旧值，
   * 首次进入永远是 false。结果是第一次点「开始」时：
   *   · tracker.start() 不执行 → 没有音频输入，一个音也不判；
   *   · 录音不启动；
   *   · 连「麦克风不可用」的提示卡都不会出现（它也在同一个 if 里）。
   * 用户看到的就是「节拍器在响、倒计时在走，但完全没反应」。
   * 第二次点才对——因为状态更新后组件重渲染、闭包拿到新值。
   * 状态更新是异步的，这类"读完状态马上用"的写法必须改成用返回值。
   */
  const ensureMic = useCallback(async (): Promise<boolean> => {
    if (micReady) return true;
    try {
      const status = await requestRecordingPermissionsAsync();
      await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: true });
      setMicReady(status.granted);
      setMicIssue(status.granted ? null : 'permission');
      return status.granted;
    } catch (e) {
      console.warn('[practice] 麦克风准备失败，将退回跟拍估算', e);
      setMicIssue('start_failed');
      return false;
    }
  }, [micReady]);

  /** 真正启动一次陪练会话：只有节拍器 + 麦克风，不开相机 */
  const beginPractice = useCallback(async () => {
    if (!lesson || starting) return;
    // 每次开始都重置中止标记，避免上一次的"已放弃"影响这一次
    abortRef.current = false;
    finishedRef.current = false;
    setStarting(true);
    try {
      // 用返回值判断，别用闭包里的 micReady（那是上一次渲染的值）
      const micOk = await ensureMic();

      /*
       4 拍预备拍（正好一小节 4/4）。
       *
       * 【为什么要有】新手最常犯的错是"还没数清就下手"。
       * 直接开始计时会导致前两拍全是 missed，分数被冤枉地拉低。
       * 给 4 拍让手先跟上速度，再正式计时。
       *
       * 声音 + 触感双通道：音频咔哒声给节奏，第 1 拍重一点触感提示「就是现在」。
       * 这里保持一致，避免两套节拍声打架。第 1 拍重一点，提示"就是现在"。
       */
      const beatMs = 60000 / bpm;
      // 4 拍预备拍（用户反馈 8 拍太长；4 拍正好一小节 4/4）
      void metronome?.seekTo(0);
      metronomeWantedRef.current = true;
      metronome?.play();
      void backing?.seekTo(0);
      backingWantedRef.current = true;
      backing?.play();
      for (let i = 4; i >= 1; i -= 1) {
        // 用户在预备拍期间退出了页面：直接中止，不进入正式练习
        if (abortRef.current) {
          setCountIn(null);
          metronomeWantedRef.current = false;
          metronome?.pause();
          backingWantedRef.current = false;
          backing?.pause();
          return;
        }
        setCountIn(i);
        void Haptics.impactAsync(
          i === 1 ? Haptics.ImpactFeedbackStyle.Heavy : Haptics.ImpactFeedbackStyle.Light,
        ).catch(() => {});
        await new Promise((r) => setTimeout(r, beatMs));
      }
      setCountIn(null);
      // 后面要正式计时了，这里再确认一次没有被中途取消
      if (abortRef.current) return;

      const ctrl = new PracticeController(lesson, bpm, trackerRef.current);
      controllerRef.current = ctrl;
      ctrl.subscribe(setSnap);
      // 启动实时 PCM 采集；失败则引擎自动退回跟拍估算口径
      if (micOk) {
        const ok = await trackerRef.current.start();
        // 麦克风起不来会退回跟拍口径，准确率会掉——这条能解释「分数为什么低」
        if (!ok) track('error', { where: 'mic', code: 'start_failed' });
        if (!ok) setMicIssue('start_failed');
        ctrl.markPitchListening(ok);
        trackerRef.current.reset();

        /*
         * 启动后再确认一次"真有数据进来"。
         *
         * start() 成功只代表底层流起来：某些机型上流能开、回调却一帧都不来，
         * 这时所有音都会被判成 missed，界面上看不出任何异常——用户只会觉得
         * "它不工作"。1.5 秒内样本数仍是 0，就明确告诉他问题出在采集层。
         */
        if (ok) {
          const probe = trackerRef.current;
          setTimeout(() => {
            if (probe.capturedSamples() === 0) {
              setMicIssue('no_frames');
              track('error', { where: 'mic', code: 'no_frames' });
            }
          }, 1500);
        }
      }
      ctrl.start();
      // 埋点：进到这里说明倒计时走完、真的要练了（漏斗第二级）
      track('practice_start', { bpm, mic: micOk ? 1 : 0 });
      if (micOk) {
        try {
          await recorder.prepareToRecordAsync();
          recorder.record();
        } catch (e) {
          console.warn('[practice] 录音启动失败，练习仍继续', e);
        }
      }
      if (settings.voiceOn) {
        Speech.speak(`开始练习，${lesson.taskTitle}，速度 ${bpm}`, { language: 'zh-CN', rate: 1.05 });
      }
    } finally {
      setStarting(false);
    }
  }, [lesson, starting, ensureMic, micReady, recorder, bpm, settings.voiceOn]);

  /** 拍照问教练：走系统相机拍一张，不常驻取景、不做姿势判定 */
  const askCoachWithPhoto = useCallback(async () => {
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        Alert.alert('需要相机权限', '拍一张照片才能问教练。也可以在设置里给相机权限后再试。');
        return;
      }
      const shot = await ImagePicker.launchCameraAsync({ allowsEditing: false, quality: 0.6 });
      if (shot.canceled || !shot.assets?.[0]?.uri) return;
      // 照片落到当前账号目录：换账号看不到，删数据时连文件一起清
      const uri = adoptMediaFile(shot.assets[0].uri, 'frame');
      router.push({ pathname: '/coach', params: { image: uri } });
    } catch (e) {
      console.warn('[practice] 拍照问教练失败', e);
      Alert.alert('相机打不开', '这次没有拍到照片，可以稍后再试。');
    }
  }, [router]);

  const finish = useCallback(async () => {
    if (!lesson || finishing) return;
    setFinishing(true);
    metronomeWantedRef.current = false;
    metronome?.pause();
    backingWantedRef.current = false;
    backing?.pause();
    try {
      const ctrl = controllerRef.current;
      const result = ctrl?.stop();
      trackerRef.current.stop();
      let audioUri: string | null = null;
      try {
        await recorder.stop();
        // 录音归档到当前账号目录，而不是留在公共缓存里
        audioUri = recorder.uri ? adoptMediaFile(recorder.uri, 'audio') : null;
      } catch {
        audioUri = null;
      }
      Speech.stop();

      if (result) {
        // 埋点：短练习也要发，否则"试一下就退"在数据里完全消失
        // （存练习记录的门槛仍然是 3 秒，这里只改统计口径）
        track('practice_done', {
          durationSec: result.elapsedSec,
          accuracy: result.accuracyScore,
          tooShort: result.elapsedSec > 3 ? 0 : 1,
        });
      }

      if (result && result.elapsedSec > 3) {
        // 总分：节奏没测到就只用音准，不拿 0 顶替（避免"没测也扣 40%"）
        const overall = computeOverall(result.accuracyScore, result.rhythmScore);
        const record: PracticeSessionRecord = {
          id: `ps_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          userId: await getCurrentUserId(),
          lessonId: lesson.id,
          taskTitle: lesson.taskTitle,
          targetBpm: bpm,
          durationSec: result.elapsedSec,
          // 新版不产出扣分制姿势分，历史记录仍可能带值
          postureScore: null,
          postureLog: result.postureLog,
          postureChecks: result.postureChecks,
          postureIssuesFound: result.postureIssuesFound,
          postureMajorCount: result.postureMajorCount,
          accuracyScore: result.accuracyScore,
          rhythmScore: result.rhythmScore,
          overallScore: overall,
          noteHits: result.noteHits,
          noteTotal: result.noteTotal,
          avgOffsetMs: ctrl?.avgOffsetMs ?? null,
          offsetStdMs: 0,
          pitchSource: result.pitchSource,
          judgmentMode: result.judgmentMode,
          bestStreak: result.bestStreak,
          perfectCount: result.perfectCount,
          noteResults: ctrl?.noteResults ?? [],
          avgCentsError: ctrl?.avgCentsError ?? null,
          issues: result.issues,
          // 练习过程不再开相机：姿势与坐姿统一放到「录像复盘」里看
          cameraAvailable: false,
          aiAdvice: null,
          adviceStatus: 'pending',
          synced: false,
          startedAt: Date.now() - result.elapsedSec * 1000,
        };
        await saveSession(record);
        // 存完就静默补传：用户无感，失败留在队列里下次再试
        void syncPendingQuietly('save-session');
        // 更新课程进度
        recordSessionProgress(record);
        // 这次练完了，草稿不再需要
        clearDraft();
        // 先标记"这次是正常结束"，否则跳转触发的 blur 会被当成中途放弃
        finishedRef.current = true;
        router.replace({ pathname: '/report', params: { id: record.id, audio: audioUri ?? '' } });
        return;
      }
      controllerRef.current?.dispose();
      controllerRef.current = null;
      setSnap(null);
    } finally {
      setFinishing(false);
    }
  }, [lesson, finishing, recorder, bpm, router]);

  /**
   * 跟拍键。
   *
   * 之前的实现是 `disabled={!running}` —— 没开始练习时按键是灰的、点了没反应，
   * 用起来就像"这个键坏了"。现在改成两种状态都响应：
   *   - 练习中 + 开关打开：按一下记一拍（这是它的本职）
   *   - 练习中 + 长按：关掉跟拍（避免误触时一直在记假拍）
   *   - 未开始：按一下切换开关（先设好再练）
   */
  const tapBeat = useCallback(() => {
    if (!runningRef.current) {
      setTapOn((v) => !v);
      return;
    }
    if (!tapOn) return;
    controllerRef.current?.registerTap();
  }, [tapOn]);

  const toggleTap = useCallback(() => setTapOn((v) => !v), []);

  /**
   * 硬停止：把这次练习彻底收掉，**不保存会话、不生成报告**。
   *
   * 用在两个地方：用户确认退出、以及切到别的页面（页面失焦）。
   * 注意它和 `finish()` 的区别：finish 是"练完了，存记录 + 去复盘"，
   * 这里是"这次不算数"。
   */
  const stopHard = useCallback(async () => {
    try {
      controllerRef.current?.dispose();
    } catch {
      // 引擎已经停了也无所谓
    }
    controllerRef.current = null;
    try {
      trackerRef.current.stop();
    } catch {
      // 追踪器没启动过会抛，忽略
    }
    try {
      await recorder.stop();
    } catch {
      // 没在录时 stop 会抛，忽略
    }
    metronomeWantedRef.current = false;
    metronome?.pause();
    backingWantedRef.current = false;
    backing?.pause();
    Speech.stop();
    setSnap(null);
    setCountIn(null);
  }, [recorder, metronome]);

  /** 把「练到哪、速度多少」记成草稿：下次进来能接着练，但这次不生成报告 */
  const rememberDraft = useCallback(() => {
    if (!lesson) return;
    saveDraft({
      lessonId: lesson.id,
      taskTitle: lesson.taskTitle,
      bpm,
      elapsedSec: snap?.elapsedSec ?? 0,
      updatedAt: Date.now(),
    });
  }, [lesson, bpm, snap?.elapsedSec]);

  /**
   * 用户点「退出」。
   *
   * 之前是直接 `router.back()` —— 练到一半手一滑就出去了，既没有确认、
   * 也没说清"这次算不算数"。现在先问一句，并明确告诉用户：
   * **这次不会生成复盘**，但进度会留着。
   */
  const quit = useCallback(() => {
    const active = runningRef.current || countInRef.current != null;
    if (!active) {
      router.back();
      return;
    }
    Alert.alert(
      '退出这次练习？',
      '这次不会生成复盘报告，已经练的时长会保留，下次进来可以接着练。',
      [
        { text: '继续练', style: 'cancel' },
        {
          text: '退出',
          style: 'destructive',
          onPress: () => {
            abortRef.current = true;
            rememberDraft();
            // 先停干净再离开，避免麦克风/录音在后台还开着
            void stopHard().finally(() => router.back());
          },
        },
      ],
    );
  }, [rememberDraft, stopHard, router]);

  /*
   * 切到别的页面 → 自动停止，且这次不生成报告。
   *
   * 为什么必须有：练习时麦克风、录音、节拍器都在跑，如果用户直接点了底部
   * 其他 Tab（比如去课程页），这些东西会在后台继续占着麦克风和电量，
   * 而且回来时页面状态是"还在练"——用户完全不知道那次算不算数。
   *
   * 规则：正在练或正在预备拍 → 中止 + 留草稿；正常结束时（finishedRef）→ 什么都不做。
   */
  useFocusEffect(
    useCallback(() => {
      return () => {
        if (finishedRef.current) return;
        const active = runningRef.current || countInRef.current != null;
        if (!active) return;
        abortRef.current = true;
        rememberDraft();
        void stopHard();
      };
    }, [rememberDraft, stopHard]),
  );

  if (!lesson) {
    // 从底部「陪练」Tab 直接进来时没有 lessonId：这里不是错误页，而是这次练习的入口
    const recommended = pickTodayLesson(loadProgressMap());
    return (
      <SafeView edges={['top', 'bottom']}>
        <ScrollView contentContainerStyle={styles.entryScroll}>
          <Text style={styles.entryKicker}>开始练习</Text>
          <Text style={styles.entryTitle}>今天练这个</Text>
          <Card style={styles.entryCard}>
            <Text style={styles.entryTask}>{recommended ? recommended.taskTitle : '空弦练习'}</Text>
            {recommended ? (
              <Text style={styles.entryMeta}>
                {recommended.title} · {recommended.bpmRange[0]}–{recommended.bpmRange[1]} BPM
              </Text>
            ) : null}
            <Text style={styles.entryHint}>
              按推荐顺序自动挑一节课；想自己选，就先去课程列表。
            </Text>
          </Card>
          <Button
            label="开始这次练习"
            onPress={() =>
              recommended
                ? router.replace({ pathname: '/practice', params: { lessonId: recommended.id } })
                : router.replace('/courses')
            }
          />
          {/* 两个练习入口的分工要说清楚，否则用户看不出差别 */}
          <Text style={styles.entryHint}>
            想给这一遍打分、留记录 → 用这里；想反复磨卡住的几个音、可停可退 → 用「实时练习」。
          </Text>
          <Button label="自己选一节课" variant="secondary" onPress={() => router.replace('/courses')} />
        </ScrollView>
      </SafeView>
    );
  }

  const running = !!snap?.running;
  const beatInBar = ((snap?.beatIndex ?? 0) % 4) + 1;
  const patternIndex = snap ? snap.beatIndex % Math.max(1, lesson.pattern.length) : 0;
  const currentNote = lesson.pattern[patternIndex];
  return (
    <SafeView edges={['top', 'bottom']} style={{ flex: 1 }}>
      <View style={styles.container}>
        {/*
          预备拍遮罩：盖住整页，避免用户在手忙脚乱时误触。
          用视觉 + 触感报拍（引擎自身的节拍也是这两样，保持同一套反馈）。
        */}
        {countIn != null ? (
          <View style={styles.countOverlay} pointerEvents="auto">
            <Text style={styles.countLabel}>预备拍</Text>
            <Text style={styles.countNumber}>{countIn}</Text>
            <Text style={styles.countHint}>
              {bpm} BPM · {countIn === 1 ? '现在就开始' : '跟着节奏准备'}
            </Text>
          </View>
        ) : null}

        {/* 顶栏：本次练什么 + 现在在听什么。练习过程不开相机 */}
        {/* 麦克风不可用要说明白：是权限被拒，还是被别的应用占着 */}
        {micIssue ? (
          <Card style={{ borderColor: 'rgba(240,168,49,0.32)' }}>
            <Text style={{ color: palette.amber, fontWeight: '700', marginBottom: 4 }}>
              {micIssue === 'permission'
                ? '麦克风权限被拒绝'
                : micIssue === 'no_frames'
                  ? '麦克风开了，但收不到声音'
                  : '麦克风启动失败'}
            </Text>
            <Text style={{ color: palette.textDim, fontSize: 12, lineHeight: 17 }}>
              {micIssue === 'permission'
                ? '这次不判音准，只用节拍和跟拍键。想听音，去手机设置里给本应用开录音权限。'
                : micIssue === 'no_frames'
                  ? '音频通道起来了但一帧数据都没到。先确认没有被别的应用占用（通话/录屏/语音助手），再退出本页重进；仍然如此请把机型告诉我。'
                  : '麦克风可能被其他应用占着（通话、录音、语音输入）。关掉它们，退出本页再进来。'}
            </Text>
          </Card>
        ) : null}

        <View style={styles.hero}>
          <View style={styles.heroTags}>
            <Tag label={lesson.title} tone="amber" />
            {running ? <Tag label={`已练 ${formatTime(snap?.elapsedSec ?? 0)}`} tone="lime" /> : null}
            {running ? (
              <Tag label={snap?.pitchListening ? '麦克风在听' : '跟拍判断'} tone="neutral" />
            ) : null}
          </View>
          <Text style={styles.heroTitle}>{lesson.taskTitle}</Text>
          <Text style={styles.heroHint}>
            {running
              ? snap?.pitchListening
                ? '音准和节奏逐音符判定，弹得对不对当场就知道。手型与坐姿不在这里看——练完去「录像复盘」录一段。'
                : '麦克风没启动，当前只用跟拍判断节奏。手型与坐姿不在这里看——练完去「录像复盘」录一段。'
              : '练习过程只开麦克风：听音准、跟节拍。姿势与坐姿交给「录像复盘」，录完整段视频后按时间点标注给你。'}
          </Text>
        </View>

        <View style={styles.panel}>
          <View style={styles.beatRow}>
            {[1, 2, 3, 4].map((n) => (
              <View key={n} style={[styles.beatDot, running && beatInBar === n ? styles.beatDotActive : null]}>
                <Text style={[styles.beatDotText, running && beatInBar === n ? styles.beatDotTextActive : null]}>{n}</Text>
              </View>
            ))}
          </View>

          <View style={styles.noteRow}>
            <View style={styles.noteBox}>
              <Text style={styles.noteLabel}>该弹的音</Text>
              <Text style={styles.noteValue}>{currentNote ? currentNote.name : '--'}</Text>
              <Text style={styles.noteSub}>
                {bpm} BPM ·{' '}
                {running
                  ? snap?.pitchListening
                    ? snap?.judgmentMode === 'continuous'
                      ? '麦克风一直听 · 弹对就亮'
                      : '按拍取样 · 每拍听一次'
                    : '只用跟拍判断（麦克风没启动）'
                  : '点下面的「跟拍」跟着拍子走'}
              </Text>
              {currentNote?.string != null ? (
                <Text style={styles.fretHint}>
                  {currentNote.string} 弦{currentNote.fret === 0 ? '空弦' : ` ${currentNote.fret} 品`}
                </Text>
              ) : null}
              {running && snap?.lastNoteResult ? (
                <Text style={styles.liveNote}>
                  你弹的：{snap.lastNoteResult.detectedName ?? '没听到'}
                  {snap.lastNoteResult.cents != null
                    ? ` (偏差 ${snap.lastNoteResult.cents > 0 ? '+' : ''}${snap.lastNoteResult.cents} 音分${
                        snap.lastNoteResult.grade === 'perfect'
                          ? ' · 完美'
                          : snap.lastNoteResult.grade === 'good'
                            ? ' · 不错'
                            : snap.lastNoteResult.grade === 'loose'
                              ? ' · 音名对但偏了'
                              : ''
                      })`
                    : ''}
                </Text>
              ) : null}
            </View>
            <Pressable
              onPress={tapBeat}
              onLongPress={toggleTap}
              delayLongPress={500}
              style={({ pressed }) => [
                styles.tapPad,
                pressed && styles.tapPressed,
                tapOn ? styles.tapOn : styles.tapDisabled,
              ]}
            >
              <Icon name="music" size={26} color={tapOn ? '#17130A' : palette.textDim} />
              <Text style={[styles.tapText, tapOn ? { color: '#17130A' } : null]}>
                跟拍{tapOn ? '' : '（关）'}
              </Text>
              <Text style={[styles.tapHint, tapOn ? { color: 'rgba(23,19,10,0.65)' } : null]}>
                {running ? '点=打拍 长按=关' : '点=开关'}
              </Text>
            </Pressable>
          </View>

          {/*
            本课音型用 TAB 画出来。
            为什么放在这里而不是塞进「该弹的音」：
            「该弹的音」回答"这一拍弹什么"，TAB 回答"整段长什么样、现在到第几格"，
            是两个层次的信息，混在一起反而看不清。
          */}
          <TabStrip
            pattern={lesson.pattern}
            activeIndex={running ? patternIndex : undefined}
            background={palette.bgCard}
          />

          {running ? (
            <>
              <PitchLiveCurve points={livePoints} listening={!!snap?.pitchListening} />
              {snap?.judgmentMode === 'continuous' && snap?.streak ? (
                <View style={styles.streakRow}>
                  <Text style={styles.streakValue}>连击 {snap.streak}</Text>
                  <Text style={styles.streakSub}>最佳 {snap.bestStreak} · 完美 {snap.perfectCount}</Text>
                </View>
              ) : null}
              <View style={styles.metricsRow}>
                <Metric label="弹对" value={`${Math.round(snap?.accuracyScore ?? 0)}`} />
                <Metric label="节奏" value={`${Math.round(snap?.rhythmScore ?? 0)}`} />
                <Metric label="音符" value={`${snap?.noteHits ?? 0}/${snap?.noteTotal ?? 0}`} />
                <Metric
                  label="音准口径"
                  value={snap?.pitchSource === 'acoustic' ? '听音' : '跟拍'}
                  sub={snap?.pitchListening ? '实时' : '麦克风未开'}
                />
              </View>
            </>
          ) : (
            <Card style={styles.preCard}>
              <View style={styles.bpmRow}>
                <Text style={styles.bpmLabel}>练习速度</Text>
                <View style={styles.bpmCtrl}>
                  <StepBtn label="−" onPress={() => setBpm((v: number) => Math.max(40, v - 5))} />
                  <Text style={styles.bpmValue}>{bpm}</Text>
                  <StepBtn label="+" onPress={() => setBpm((v: number) => Math.min(180, v + 5))} />
                </View>
              </View>
              <View style={styles.bpmRow}>
                <Text style={styles.bpmLabel}>伴奏</Text>
                <View style={styles.bpmCtrl}>
                  <StepBtn
                    label={backingOn ? '开' : '关'}
                    onPress={() => {
                      const next = !backingOn;
                      setBackingOn(next);
                      saveSettings({ ...settings, backingOn: next, backingVolume });
                      if (!next) {
                        backingWantedRef.current = false;
                        backing?.pause();
                      } else if (snap?.running) {
                        backingWantedRef.current = true;
                        void backing?.seekTo(0).then(() => backing?.play());
                      }
                    }}
                  />
                  <StepBtn
                    label="音量"
                    onPress={() => {
                      // 三档循环：关掉伴奏时也允许先调好，下次打开就生效
                      const steps = [0.5, 0.75, 1];
                      const next = steps.find((v) => v > backingVolume + 1e-6) ?? steps[0];
                      setBackingVolume(next);
                      saveSettings({ ...settings, backingOn, backingVolume: next });
                    }}
                  />
                  <Text style={styles.bpmValue}>{Math.round(backingVolume * 100)}%</Text>
                </View>
              </View>
              <Text style={styles.preHint}>
                建议戴耳机：外放的声音会被麦克风收进去，导致「明明弹对了却说错了」。音准和节奏是逐音符实时判断的；
                手型与坐姿不在练习中抓拍，练完去「录像复盘」录完整段，问题会按时间点在视频里标出来。
              </Text>
            </Card>
          )}

          {!running && draft ? (
            <Card style={styles.resumeCard}>
              <View style={styles.resumeHead}>
                <Icon name="clock" size={16} color={palette.amber} />
                <Text style={styles.resumeTitle}>上次练到 {formatTime(draft.elapsedSec)}</Text>
              </View>
              <Text style={styles.resumeHint}>用同样的 {draft.bpm} BPM 接着练，热身可以短一点。</Text>
              <View style={styles.resumeActions}>
                <Button
                  small
                  label={`用 ${draft.bpm} BPM 继续`}
                  onPress={() => {
                    setBpm(draft.bpm);
                    clearDraft();
                    setDraft(null);
                  }}
                />
                <Button
                  small
                  label="不用了"
                  variant="ghost"
                  onPress={() => {
                    clearDraft();
                    setDraft(null);
                  }}
                />
              </View>
            </Card>
          ) : null}

          <View style={styles.actions}>
            {running ? (
              <>
                <Button label="结束并生成复盘" onPress={() => void finish()} loading={finishing} />
                <Button label="拍照问教练" variant="secondary" onPress={() => void askCoachWithPhoto()} />
              </>
            ) : (
              <Button
                label={starting ? '准备中…' : '开始陪练'}
                icon={<Icon name="play" size={18} color="#17130A" />}
                onPress={() => void beginPractice()}
                loading={starting}
              />
            )}
            <Button label="退出练习" variant="ghost" onPress={quit} />
          </View>

          {running && micReady && recorderState.durationMillis > 0 ? (
            <Text style={styles.recHint}>录音留档中 {Math.floor(recorderState.durationMillis / 1000)}s（仅本机保存，不上传云端）</Text>
          ) : null}
        </View>
      </View>
    </SafeView>
  );
}

function Metric({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <View style={styles.metric}>
      <Text style={styles.metricValue}>{value}</Text>
      <Text style={styles.metricLabel}>{label}</Text>
      {sub ? <Text style={styles.metricSub}>{sub}</Text> : null}
    </View>
  );
}

function StepBtn({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.stepBtn, pressed && styles.tapPressed]}>
      <Text style={styles.stepBtnText}>{label}</Text>
    </Pressable>
  );
}

function formatTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

const styles = StyleSheet.create({
  countOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(11,10,8,0.94)',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 20,
    gap: 8,
  },
  countLabel: { ...typography.caption, color: palette.amber, letterSpacing: 4 },
  countNumber: { fontSize: 96, fontWeight: '800', color: palette.text, fontVariant: ['tabular-nums'] },
  countHint: { ...typography.caption, color: palette.textDim },
  container: { flex: 1, backgroundColor: palette.bg },
  entryScroll: { flexGrow: 1, padding: spacing.lg, paddingTop: spacing.xxl, gap: spacing.sm },
  entryKicker: { ...typography.label, color: palette.amber },
  entryTitle: { ...typography.h1, marginBottom: spacing.sm },
  entryCard: { gap: 6, marginBottom: spacing.md },
  entryTask: { ...typography.title, fontSize: 19 },
  entryMeta: { ...typography.caption, color: palette.textDim },
  entryHint: { ...typography.caption, color: palette.textMuted, lineHeight: 18, marginTop: 4 },
  hero: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.lg,
    gap: spacing.xs,
    backgroundColor: palette.bgCard,
    borderBottomLeftRadius: radius.xl,
    borderBottomRightRadius: radius.xl,
    borderBottomWidth: 1,
    borderColor: 'rgba(244,239,230,0.06)',
  },
  heroTags: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  heroTitle: { ...typography.h2, color: palette.text, marginTop: 2 },
  heroHint: { ...typography.caption, color: palette.textMuted, lineHeight: 18 },
  panel: { flex: 1, padding: spacing.lg, gap: spacing.md, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, backgroundColor: palette.bg },
  beatRow: { flexDirection: 'row', gap: spacing.md, justifyContent: 'center' },
  beatDot: { width: 44, height: 44, borderRadius: 22, backgroundColor: 'rgba(244,239,230,0.07)', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: 'rgba(244,239,230,0.1)' },
  beatDotActive: { backgroundColor: palette.amber, borderColor: palette.amber, transform: [{ scale: 1.1 }] },
  beatDotText: { fontSize: 15, fontWeight: '700', color: palette.textDim },
  beatDotTextActive: { color: '#17130A' },
  noteRow: { flexDirection: 'row', gap: spacing.md, alignItems: 'stretch' },
  noteBox: { flex: 1.4, backgroundColor: palette.bgCard, borderRadius: radius.md, padding: spacing.md, borderWidth: 1, borderColor: 'rgba(244,239,230,0.06)' },
  noteLabel: { fontSize: 11, color: palette.textDim, fontWeight: '600' },
  noteValue: { fontSize: 30, fontWeight: '800', color: palette.lime, marginTop: 2 },
  noteSub: { fontSize: 11, color: palette.textDim, marginTop: 2 },
  liveNote: { fontSize: 12, color: palette.amber, marginTop: 4, fontWeight: '600' },
  fretHint: { fontSize: 12, color: palette.info, marginTop: 3, fontWeight: '700' },
  streakRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    backgroundColor: palette.limeDim,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderWidth: 1,
    borderColor: 'rgba(183,217,76,0.28)',
  },
  streakValue: { fontSize: 17, fontWeight: '800', color: palette.lime },
  streakSub: { fontSize: 11, color: palette.textDim },
  tapPad: { flex: 1, borderRadius: radius.md, backgroundColor: 'rgba(244,239,230,0.08)', alignItems: 'center', justifyContent: 'center', gap: 4, borderWidth: 1, borderColor: 'rgba(244,239,230,0.12)' },
  tapPressed: { backgroundColor: palette.amber, transform: [{ scale: 0.97 }] },
  tapDisabled: { opacity: 0.4 },
  /** 开启态：亮琥珀底，和"正在记拍"这件事对应上 */
  tapOn: { backgroundColor: palette.amber, borderColor: palette.amber },
  tapHint: { fontSize: 10, color: 'rgba(244,239,230,0.45)' },
  tapText: { fontSize: 12, fontWeight: '700', color: palette.textDim },
  metricsRow: { flexDirection: 'row', gap: spacing.sm },
  metric: { flex: 1, alignItems: 'center', backgroundColor: palette.bgCard, borderRadius: radius.sm, paddingVertical: spacing.sm, borderWidth: 1, borderColor: 'rgba(244,239,230,0.06)' },
  metricValue: { fontSize: 17, fontWeight: '800', color: palette.text },
  metricLabel: { fontSize: 11, color: palette.textDim, marginTop: 2 },
  metricSub: { fontSize: 10, color: palette.textMuted, marginTop: 1, textAlign: 'center' },
  preCard: { gap: spacing.sm },
  resumeCard: { gap: spacing.xs, borderColor: 'rgba(240,168,49,0.3)' },
  resumeHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  resumeTitle: { ...typography.body, color: palette.text, fontWeight: '700' },
  resumeHint: { ...typography.caption, color: palette.textDim, lineHeight: 17 },
  resumeActions: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.xs },
  bpmRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  bpmLabel: { ...typography.body, color: palette.textDim },
  bpmCtrl: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  stepBtn: { width: 34, height: 34, borderRadius: 17, backgroundColor: 'rgba(244,239,230,0.08)', alignItems: 'center', justifyContent: 'center' },
  stepBtnText: { fontSize: 18, color: palette.text, fontWeight: '700' },
  bpmValue: { fontSize: 20, fontWeight: '800', color: palette.amber, minWidth: 40, textAlign: 'center' },
  preHint: { fontSize: 12, color: palette.textDim, lineHeight: 18 },
  actions: { gap: spacing.sm },
  recHint: { fontSize: 11, color: 'rgba(244,239,230,0.4)', textAlign: 'center' },
});
