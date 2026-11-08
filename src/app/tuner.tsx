/**
 * 贝斯四弦调音器：标准调弦 E1 / A1 / D2 / G2。
 * 端侧实时测频（与陪练同一套算法，取调音专用灵敏度），显示相对目标音的音分偏差；
 * 到位时轻震动一次提示。音频只在本机分析，不上传云端。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { requestRecordingPermissionsAsync, setAudioModeAsync } from 'expo-audio';
import * as Haptics from 'expo-haptics';
import SafeView from '../components/SafeView';
import { Button, Card, Tag } from '../components/ui';
import { Icon } from '../components/icons';
import { useLivePitch } from '../services/pitch-tracker';
import { TUNER_TUNING } from '../services/pitch-tuning';
import { midiToFreq } from '../utils/pitch';
import { palette, radius, spacing, typography } from '../constants/theme';

const STRINGS = [
  { label: '4 弦', name: 'E1', midi: 28, hint: '最粗的一根' },
  { label: '3 弦', name: 'A1', midi: 33, hint: '' },
  { label: '2 弦', name: 'D2', midi: 38, hint: '' },
  { label: '1 弦', name: 'G2', midi: 43, hint: '最细的一根' },
];

/** 表盘满量程 ±50 音分 */
const DIAL_RANGE = 50;

export default function TunerScreen() {
  const router = useRouter();
  const [index, setIndex] = useState(0);
  const [micReady, setMicReady] = useState(false);
  const [denied, setDenied] = useState(false);
  const target = STRINGS[index];
  const { reading, listening } = useLivePitch(target.midi, micReady);

  // 首次进入申请麦克风权限
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const status = await requestRecordingPermissionsAsync();
        if (!alive) return;
        if (!status.granted) {
          setDenied(true);
          return;
        }
        await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: true });
        if (alive) setMicReady(true);
      } catch (e) {
        console.warn('[tuner] 麦克风准备失败', e);
        if (alive) setDenied(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  // 到位时给一次轻震动反馈（离开中心区后重新允许触发）
  const inTuneRef = useRef(false);
  useEffect(() => {
    if (!reading.voiced || reading.cents == null) {
      inTuneRef.current = false;
      return;
    }
    const nowIn = Math.abs(reading.cents) <= TUNER_TUNING.hitCents;
    if (nowIn && !inTuneRef.current) {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    }
    inTuneRef.current = nowIn;
  }, [reading]);

  const cents = reading.cents;
  const inTune = reading.voiced && cents != null && Math.abs(cents) <= TUNER_TUNING.hitCents;
  const needleRatio = useMemo(() => {
    if (cents == null) return 0;
    return Math.max(-1, Math.min(1, cents / DIAL_RANGE));
  }, [cents]);

  const pick = useCallback((i: number) => setIndex(i), []);

  return (
    <SafeView edges={['top', 'bottom']} style={{ flex: 1 }}>
      <View style={styles.container}>
        <View style={styles.topBar}>
          <Pressable onPress={() => router.back()} hitSlop={10} style={styles.backBtn}>
            <Icon name="back" size={20} color={palette.text} />
          </Pressable>
          <Text style={styles.pageTitle}>调音器</Text>
          <Tag label={listening ? '聆听中' : '未采集'} tone={listening ? 'lime' : 'neutral'} />
        </View>

        <View style={styles.stringRow}>
          {STRINGS.map((s, i) => (
            <Pressable
              key={s.name}
              onPress={() => pick(i)}
              style={({ pressed }) => [styles.stringBtn, i === index && styles.stringBtnOn, pressed && styles.pressed]}
            >
              <Text style={[styles.stringName, i === index && styles.stringNameOn]}>{s.name}</Text>
              <Text style={styles.stringLabel}>{s.label}</Text>
            </Pressable>
          ))}
        </View>

        <Card style={styles.dialCard}>
          <Text style={styles.targetName}>{target.name}</Text>
          <Text style={styles.targetFreq}>
            标准频率 {midiToFreq(target.midi).toFixed(2)} Hz{target.hint ? ` · ${target.hint}` : ''}
          </Text>

          <View style={styles.dial}>
            <View style={styles.dialTrack} />
            <View style={styles.dialCenterTick} />
            <View style={[styles.dialTick, { left: '20%' }]} />
            <View style={[styles.dialTick, { left: '40%' }]} />
            <View style={[styles.dialTick, { left: '60%' }]} />
            <View style={[styles.dialTick, { left: '80%' }]} />
            <View
              style={[
                styles.needle,
                {
                  left: `${50 + needleRatio * 46}%`,
                  backgroundColor: !reading.voiced ? palette.textMuted : inTune ? palette.lime : Math.abs(cents ?? 0) > 20 ? palette.danger : palette.amber,
                },
              ]}
            />
          </View>

          <View style={styles.readoutRow}>
            <Text style={styles.readoutSide}>偏低</Text>
            <Text style={[styles.readoutValue, inTune ? styles.readoutOk : null]}>
              {!reading.voiced ? '— —' : `${cents! > 0 ? '+' : ''}${Math.round(cents!)}`}
            </Text>
            <Text style={styles.readoutSide}>偏高</Text>
          </View>
          <Text style={styles.readoutUnit}>
            {!reading.voiced ? '拨响这根弦，让指针稳定在中间' : `音分偏差 · 清晰度 ${(reading.clarity * 100).toFixed(0)}%`}
          </Text>

          {inTune ? (
            <View style={styles.okRow}>
              <Icon name="check" size={16} color={palette.lime} />
              <Text style={styles.okText}>已到位，可以换下一根弦</Text>
            </View>
          ) : null}
        </Card>

        <Card style={styles.tipCard}>
          <Text style={styles.tipTitle}>调音顺序建议</Text>
          <Text style={styles.tipText}>
            按 4→3→2→1 弦依次调，每根弦先粗调到接近，再回头复查一遍——贝斯弦之间张力互相影响，第二遍会准很多。指针左右小幅摆动说明音头还没稳，等它停住再判断。
          </Text>
        </Card>

        {denied ? (
          <Card style={styles.errorCard}>
            <Icon name="warning" size={16} color={palette.danger} />
            <Text style={styles.errorText}>没有麦克风权限，调音器无法工作。请在系统设置里允许本应用使用麦克风。</Text>
          </Card>
        ) : null}

        <View style={styles.actions}>
          <Button label="返回" variant="secondary" onPress={() => router.back()} />
        </View>
      </View>
    </SafeView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: spacing.lg, gap: spacing.md, backgroundColor: palette.bg },
  topBar: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  backBtn: { width: 34, height: 34, borderRadius: 17, backgroundColor: 'rgba(244,239,230,0.08)', alignItems: 'center', justifyContent: 'center' },
  pageTitle: { ...typography.h2, color: palette.text, flex: 1 },
  stringRow: { flexDirection: 'row', gap: spacing.sm },
  stringBtn: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: spacing.md,
    borderRadius: radius.md,
    backgroundColor: palette.bgCard,
    borderWidth: 1,
    borderColor: 'rgba(244,239,230,0.08)',
  },
  stringBtnOn: { backgroundColor: palette.amberDim, borderColor: palette.amber },
  pressed: { opacity: 0.8, transform: [{ scale: 0.98 }] },
  stringName: { fontSize: 18, fontWeight: '800', color: palette.textDim },
  stringNameOn: { color: palette.amber },
  stringLabel: { fontSize: 11, color: palette.textMuted, marginTop: 2 },
  dialCard: { alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.xl },
  targetName: { ...typography.display, color: palette.text },
  targetFreq: { fontSize: 12, color: palette.textDim },
  dial: { width: '100%', height: 56, marginTop: spacing.md },
  dialTrack: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 24,
    height: 8,
    borderRadius: 4,
    backgroundColor: 'rgba(244,239,230,0.07)',
  },
  dialCenterTick: {
    position: 'absolute',
    left: '50%',
    top: 8,
    width: 2,
    height: 40,
    marginLeft: -1,
    backgroundColor: palette.lime,
    opacity: 0.8,
  },
  dialTick: { position: 'absolute', top: 16, width: 1, height: 24, backgroundColor: 'rgba(244,239,230,0.18)' },
  needle: {
    position: 'absolute',
    top: 4,
    width: 6,
    height: 48,
    marginLeft: -3,
    borderRadius: 3,
  },
  readoutRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', width: '100%', paddingHorizontal: spacing.lg },
  readoutSide: { fontSize: 11, color: palette.textMuted },
  readoutValue: { fontSize: 30, fontWeight: '800', color: palette.text, fontVariant: ['tabular-nums'] },
  readoutOk: { color: palette.lime },
  readoutUnit: { fontSize: 11, color: palette.textDim },
  okRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: spacing.xs },
  okText: { fontSize: 13, color: palette.lime, fontWeight: '700' },
  tipCard: { gap: 6 },
  tipTitle: { ...typography.subtitle, color: palette.text },
  tipText: { fontSize: 12.5, color: palette.textDim, lineHeight: 19 },
  errorCard: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  errorText: { flex: 1, fontSize: 12, color: palette.danger, lineHeight: 18 },
  actions: { marginTop: spacing.sm },
});
