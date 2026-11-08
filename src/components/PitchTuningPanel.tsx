/**
 * 音准检测调试面板：真机练习后微调清晰度阈值、窗口取样比例等参数。
 * 改完立即持久化，下一次音符窗口分析即生效（pitch-tracker 每次分析都重读）。
 */
import { useCallback, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { Button, Card, Tag } from './ui';
import { Icon } from './icons';
import { palette, radius, spacing, typography } from '../constants/theme';
import {
  clearPitchShadow,
  pitchShadowSummary,
  setPitchShadowEnabled,
  usePitchShadow,
} from '../services/pitch-shadow';
import {
  DEFAULT_TUNING,
  JUDGMENT_MODES,
  TUNING_PRESETS,
  clampTuningValue,
  findPreset,
  loadJudgmentMode,
  loadTuning,
  saveJudgmentMode,
  saveTuning,
  type PitchTuning,
} from '../services/pitch-tuning';
import type { JudgmentMode } from '../types/bass';

interface FieldDef {
  key: keyof PitchTuning;
  label: string;
  hint: string;
  min: number;
  max: number;
  step: number;
  unit: string;
  /** 显示倍数（如 0.55 → 55%） */
  scale?: number;
  decimals?: number;
  /** 仅持续监听模式使用，切到「按拍窗口」时置灰 */
  continuousOnly?: boolean;
  /** 仅按拍窗口模式使用，切到「持续监听」时置灰 */
  windowOnly?: boolean;
}

const FIELDS: FieldDef[] = [
  {
    key: 'minClarity',
    label: '清晰度阈值',
    hint: '越高越严格：错判少了但容易漏检；环境嘈杂时建议调高',
    min: 0.2,
    max: 0.95,
    step: 0.05,
    unit: '',
    scale: 100,
    decimals: 0,
  },
  {
    key: 'missRatio',
    label: '漏音判定比例',
    hint: '窗口内有效帧占比低于此值判为「没听到」；拾音弱时调低',
    min: 0.05,
    max: 0.8,
    step: 0.05,
    unit: '',
    scale: 100,
    decimals: 0,
  },
  {
    key: 'hitCents',
    label: '命中音分容差',
    hint: '±多少音分算弹准；贝斯按弦偏差大可适当放宽（仅「按拍窗口」模式使用）',
    min: 10,
    max: 100,
    step: 5,
    unit: ' 音分',
    windowOnly: true,
  },
  {
    key: 'windowSkipRatio',
    label: '窗口取样起点',
    hint: '跳过拍头多少比例再开始测频，用来避开拨弦瞬态与上一音余振（仅「按拍窗口」模式使用）',
    min: 0,
    max: 0.7,
    step: 0.05,
    unit: '',
    scale: 100,
    decimals: 0,
    windowOnly: true,
  },
  {
    key: 'frameMs',
    label: '单帧长度',
    hint: '低频需要长帧：E1≈41Hz 周期约 24ms，建议 ≥120ms',
    min: 60,
    max: 400,
    step: 10,
    unit: ' ms',
  },
  {
    key: 'hopRatio',
    label: '帧重叠率',
    hint: '越大采样越密、结果越稳，但计算量上升',
    min: 0.25,
    max: 0.9,
    step: 0.05,
    unit: '',
    scale: 100,
    decimals: 0,
  },
  {
    key: 'minRms',
    label: '静音门限',
    hint: 'RMS 低于此值视为无声；离麦远或音量小就调低',
    min: 0.002,
    max: 0.1,
    step: 0.002,
    unit: '',
    decimals: 3,
  },
  {
    key: 'perfectCents',
    label: '「完美」音分上限',
    hint: '持续监听模式：偏差小于它记为完美命中（网页版口径是 5 音分）',
    min: 2,
    max: 30,
    step: 1,
    unit: ' 音分',
    continuousOnly: true,
  },
  {
    key: 'goodCents',
    label: '「不错」音分上限',
    hint: '持续监听模式：介于完美与此值之间记「不错」，再大只算「音名对但偏了」',
    min: 5,
    max: 60,
    step: 1,
    unit: ' 音分',
    continuousOnly: true,
  },
];

function formatValue(v: number, f: FieldDef): string {
  const shown = f.scale ? v * f.scale : v;
  const digits = f.decimals ?? (f.scale ? 0 : v % 1 === 0 ? 0 : 2);
  return `${shown.toFixed(digits)}${f.unit}${f.scale && !f.unit ? '%' : ''}`;
}

export default function PitchTuningPanel({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const [tuning, setTuning] = useState<PitchTuning>(() => loadTuning());
  const [mode, setMode] = useState<JudgmentMode>(() => loadJudgmentMode());
  const shadow = usePitchShadow();

  const update = useCallback((key: keyof PitchTuning, value: number) => {
    setTuning((prev) => {
      const next = { ...prev, [key]: clampTuningValue(key, value) };
      saveTuning(next);
      return next;
    });
  }, []);

  const switchMode = useCallback((next: JudgmentMode) => {
    saveJudgmentMode(next);
    setMode(next);
  }, []);

  const applyPreset = useCallback((values: PitchTuning) => {
    const next = { ...values };
    saveTuning(next);
    setTuning(next);
  }, []);

  const reset = useCallback(() => {
    saveTuning(DEFAULT_TUNING);
    setTuning({ ...DEFAULT_TUNING });
  }, []);

  const activePreset = findPreset(tuning);
  const isDefault = activePreset?.key === 'default';
  const activeModeHint = JUDGMENT_MODES.find((m) => m.key === mode)?.hint ?? '';

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <View style={styles.sheet} onStartShouldSetResponder={() => true}>
          <View style={styles.head}>
            <View>
              <Text style={styles.title}>音准检测调试</Text>
              <Text style={styles.sub}>改完立即保存，下一拍生效。仅影响本机检测口径。</Text>
            </View>
            <Tag label={activePreset ? activePreset.label : '已自定义'} tone={activePreset ? 'neutral' : 'amber'} />
          </View>

          <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
            <Text style={styles.groupLabel}>判定模式</Text>
            <View style={styles.modeRow}>
              {JUDGMENT_MODES.map((m) => {
                const on = mode === m.key;
                return (
                  <Pressable
                    key={m.key}
                    onPress={() => switchMode(m.key)}
                    style={({ pressed }) => [styles.modeBtn, on && styles.modeBtnOn, pressed && styles.presetPressed]}
                  >
                    <Text style={[styles.modeLabel, on && styles.modeLabelOn]}>{m.label}</Text>
                  </Pressable>
                );
              })}
            </View>
            <Text style={styles.presetHint}>{activeModeHint}</Text>

            <Text style={styles.groupLabel}>场景预设</Text>
            <View style={styles.presetRow}>
              {TUNING_PRESETS.map((p) => {
                const on = activePreset?.key === p.key;
                return (
                  <Pressable
                    key={p.key}
                    onPress={() => applyPreset(p.values)}
                    style={({ pressed }) => [styles.presetBtn, on && styles.presetBtnOn, pressed && styles.presetPressed]}
                  >
                    <Text style={[styles.presetLabel, on && styles.presetLabelOn]}>{p.label}</Text>
                  </Pressable>
                );
              })}
            </View>
            <Text style={styles.presetHint}>
              {activePreset ? activePreset.hint : '当前为手动微调的组合，点任一预设可回到成套取值。'}
            </Text>
            <Text style={styles.groupLabel}>音高算法影子对照</Text>
            <Card style={styles.field}>
              <View style={styles.fieldHead}>
                <Text style={styles.fieldLabel}>同帧并行跑 pitchy（不改判定）</Text>
                <Switch
                  value={shadow.enabled}
                  onValueChange={setPitchShadowEnabled}
                  trackColor={{ true: palette.amber, false: 'rgba(244,239,230,0.15)' }}
                  thumbColor="#F4EFE6"
                />
              </View>
              <Text style={styles.fieldHint}>
                每一帧在现有算法之外再跑一遍开源 pitchy（McLeod MPM），只记录两者差异。
                命中、失准、分数与历史记录全部仍由现有算法决定，这一层不参与任何判定。
                攒一两节课的样本，再看下面的数字决定要不要换算法。
              </Text>
              <View style={styles.shadowGrid}>
                {[
                  ['对照帧', String(shadow.stats.frames)],
                  ['一致率', shadow.stats.both > 0 ? `${Math.round((shadow.stats.nearAgree / shadow.stats.both) * 100)}%` : '—'],
                  ['八度分歧', `${shadow.stats.octaveGaps} 帧`],
                  ['平均差', `${shadow.stats.meanAbsCents}¢`],
                  ['p95', `${shadow.stats.p95AbsCents}¢`],
                  ['仅旧算法检出', String(shadow.stats.legacyOnly)],
                ].map(([k, v]) => (
                  <View key={k} style={styles.shadowCell}>
                    <Text style={styles.shadowKey}>{k}</Text>
                    <Text style={styles.shadowVal}>{v}</Text>
                  </View>
                ))}
              </View>
              <Text style={styles.shadowFoot}>{pitchShadowSummary(shadow.stats)}</Text>
              <Button small label="清空对照数据" variant="secondary" onPress={clearPitchShadow} />
            </Card>

            <Text style={styles.groupLabel}>逐项参数</Text>
            {FIELDS.map((f) => {
              const value = tuning[f.key];
              const atMin = value <= f.min + 1e-9;
              const atMax = value >= f.max - 1e-9;
              const dimmed = (f.continuousOnly && mode !== 'continuous') || (f.windowOnly && mode !== 'window');
              return (
                <Card key={f.key} style={[styles.field, dimmed ? styles.fieldDim : null]}>
                  <View style={styles.fieldHead}>
                    <Text style={styles.fieldLabel}>{f.label}</Text>
                    <Text style={styles.fieldValue}>{formatValue(value, f)}</Text>
                  </View>
                  <Text style={styles.fieldHint}>{f.hint}</Text>
                  <View style={styles.stepper}>
                    <StepBtn label="−" disabled={atMin} onPress={() => update(f.key, value - f.step)} />
                    <View style={styles.track}>
                      <View
                        style={[
                          styles.fill,
                          { width: `${((value - f.min) / (f.max - f.min)) * 100}%` },
                        ]}
                      />
                    </View>
                    <StepBtn label="+" disabled={atMax} onPress={() => update(f.key, value + f.step)} />
                  </View>
                </Card>
              );
            })}

            <Card style={styles.tipCard}>
              <Icon name="info" size={14} color={palette.amber} />
              <Text style={styles.tipText}>
                校准建议：先用一节课慢速练完看复盘明细。若大量「没听到」就把清晰度阈值和静音门限往下调；
                若明明弹错却判成命中，就把命中音分容差收紧。取样起点一般在 0.2–0.5 之间试。
              </Text>
            </Card>
          </ScrollView>

          <View style={styles.actions}>
            <Button label="恢复默认" variant="secondary" onPress={reset} disabled={isDefault} />
            <Button label="完成" onPress={onClose} />
          </View>
        </View>
      </Pressable>
    </Modal>
  );
}

function StepBtn({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [styles.stepBtn, pressed && styles.stepPressed, disabled ? styles.stepDisabled : null]}
    >
      <Text style={styles.stepBtnText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' },
  sheet: {
    maxHeight: '88%',
    backgroundColor: palette.bg,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    padding: spacing.lg,
    gap: spacing.md,
  },
  head: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: spacing.md },
  title: { ...typography.h2, color: palette.text },
  sub: { ...typography.caption, color: palette.textDim, marginTop: 4, lineHeight: 17 },
  scroll: { gap: spacing.sm, paddingBottom: spacing.md },
  groupLabel: { fontSize: 12, fontWeight: '700', color: palette.textMuted, letterSpacing: 1.2, marginTop: spacing.xs },
  presetRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  presetBtn: {
    paddingHorizontal: spacing.md,
    paddingVertical: 9,
    borderRadius: radius.full,
    backgroundColor: 'rgba(244,239,230,0.07)',
    borderWidth: 1,
    borderColor: 'rgba(244,239,230,0.12)',
  },
  presetBtnOn: { backgroundColor: palette.amberDim, borderColor: palette.amber },
  presetPressed: { opacity: 0.75 },
  presetLabel: { fontSize: 13, fontWeight: '600', color: palette.textDim },
  presetLabelOn: { color: palette.amber },
  presetHint: { fontSize: 11, color: palette.textDim, lineHeight: 16 },
  shadowGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  shadowCell: {
    flexGrow: 1,
    minWidth: '30%',
    gap: 2,
    backgroundColor: 'rgba(244,239,230,0.05)',
    borderRadius: radius.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: 6,
  },
  shadowKey: { fontSize: 10, color: palette.textDim },
  shadowVal: { fontSize: 13, fontWeight: '700', color: palette.text, fontVariant: ['tabular-nums'] },
  shadowFoot: { fontSize: 11, color: palette.textDim, lineHeight: 16 },
  modeRow: { flexDirection: 'row', gap: spacing.sm },
  modeBtn: {
    flex: 1,
    paddingVertical: 11,
    borderRadius: radius.md,
    backgroundColor: 'rgba(244,239,230,0.07)',
    borderWidth: 1,
    borderColor: 'rgba(244,239,230,0.12)',
    alignItems: 'center',
  },
  modeBtnOn: { backgroundColor: palette.limeDim, borderColor: palette.lime },
  modeLabel: { fontSize: 13.5, fontWeight: '700', color: palette.textDim },
  modeLabelOn: { color: palette.lime },
  field: { gap: 6 },
  fieldDim: { opacity: 0.42 },
  fieldHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  fieldLabel: { fontSize: 14, fontWeight: '700', color: palette.text },
  fieldValue: { fontSize: 15, fontWeight: '800', color: palette.lime, fontVariant: ['tabular-nums'] },
  fieldHint: { fontSize: 11, color: palette.textDim, lineHeight: 16 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, marginTop: 2 },
  track: { flex: 1, height: 6, borderRadius: 3, backgroundColor: 'rgba(244,239,230,0.1)', overflow: 'hidden' },
  fill: { height: '100%', borderRadius: 3, backgroundColor: palette.amber },
  stepBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: 'rgba(244,239,230,0.08)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepPressed: { backgroundColor: palette.amber },
  stepDisabled: { opacity: 0.3 },
  stepBtnText: { fontSize: 18, color: palette.text, fontWeight: '700' },
  tipCard: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  tipText: { flex: 1, fontSize: 12, color: palette.textDim, lineHeight: 18 },
  actions: { flexDirection: 'row', gap: spacing.sm },
});
