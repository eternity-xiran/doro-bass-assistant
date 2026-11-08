/**
 * 通用 UI 基础件：卡片、按钮、标签、分段选择、空态。
 * 统一遵循深色舞台感配色（近黑底 + 琥珀主色 + 青柠辅助）。
 */
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { ReactNode } from 'react';
import { palette, radius, spacing, typography } from '../constants/theme';

export function Card({
  children,
  style,
  onPress,
}: {
  children: ReactNode;
  style?: object;
  onPress?: () => void;
}) {
  const content = <View style={[styles.card, style]}>{children}</View>;
  if (!onPress) return content;
  return (
    <Pressable
      onPress={onPress}
      android_ripple={{ color: 'rgba(240,168,49,0.12)' }}
      style={({ pressed }) => [pressed && styles.pressed]}
    >
      {content}
    </Pressable>
  );
}

export function SectionTitle({ title, action, onAction }: { title: string; action?: string; onAction?: () => void }) {
  return (
    <View style={styles.sectionTitleRow}>
      <Text style={styles.sectionTitle}>{title}</Text>
      {action ? (
        <Pressable onPress={onAction} hitSlop={8}>
          <Text style={styles.sectionAction}>{action}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

export function Button({
  label,
  onPress,
  variant = 'primary',
  disabled = false,
  loading = false,
  small = false,
  icon,
}: {
  label: string;
  onPress: () => void;
  variant?: ButtonVariant;
  disabled?: boolean;
  loading?: boolean;
  small?: boolean;
  icon?: ReactNode;
}) {
  const inactive = disabled || loading;
  return (
    <Pressable
      onPress={inactive ? undefined : onPress}
      style={({ pressed }) => [
        styles.button,
        small ? styles.buttonSmall : null,
        buttonStyle(variant),
        pressed && !inactive ? styles.buttonPressed : null,
        inactive ? styles.buttonDisabled : null,
      ]}
    >
      {icon ? <View style={styles.buttonIcon}>{icon}</View> : null}
      <Text style={[styles.buttonText, small ? styles.buttonTextSmall : null, buttonText(variant)]}>
        {loading ? '处理中…' : label}
      </Text>
    </Pressable>
  );
}

function buttonStyle(variant: ButtonVariant) {
  if (variant === 'primary') return styles.btnPrimary;
  if (variant === 'secondary') return styles.btnSecondary;
  if (variant === 'danger') return styles.btnDanger;
  return styles.btnGhost;
}

function buttonText(variant: ButtonVariant) {
  if (variant === 'primary') return styles.btnPrimaryText;
  if (variant === 'danger') return styles.btnDangerText;
  if (variant === 'secondary') return styles.btnSecondaryText;
  return styles.btnGhostText;
}

export function Tag({ label, tone = 'neutral' }: { label: string; tone?: 'neutral' | 'amber' | 'lime' | 'danger' }) {
  return (
    <View style={[styles.tag, tone === 'amber' ? styles.tagAmber : null, tone === 'lime' ? styles.tagLime : null, tone === 'danger' ? styles.tagDanger : null]}>
      <Text
        style={[
          styles.tagText,
          tone === 'amber' ? styles.tagAmberText : null,
          tone === 'lime' ? styles.tagLimeText : null,
          tone === 'danger' ? styles.tagDangerText : null,
        ]}
      >
        {label}
      </Text>
    </View>
  );
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <View style={styles.segmented}>
      {options.map((opt) => (
        <Pressable
          key={opt.value}
          onPress={() => onChange(opt.value)}
          style={[styles.segmentedItem, opt.value === value ? styles.segmentedActive : null]}
        >
          <Text style={[styles.segmentedText, opt.value === value ? styles.segmentedTextActive : null]}>{opt.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export function EmptyState({ title, hint, icon }: { title: string; hint?: string; icon?: ReactNode }) {
  return (
    <View style={styles.empty}>
      {icon ? icon : null}
      <Text style={styles.emptyTitle}>{title}</Text>
      {hint ? <Text style={styles.emptyHint}>{hint}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: palette.bgCard,
    borderRadius: radius.lg,
    padding: spacing.lg,
    borderWidth: 1,
    borderColor: 'rgba(244,239,230,0.06)',
  },
  pressed: { opacity: 0.85, transform: [{ scale: 0.99 }] },
  sectionTitleRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    marginTop: spacing.xl,
    marginBottom: spacing.sm,
  },
  sectionTitle: { ...typography.h2, color: palette.text },
  sectionAction: { ...typography.caption, color: palette.amber },
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.md,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.md,
    minHeight: 48,
  },
  buttonSmall: { minHeight: 36, paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
  buttonPressed: { opacity: 0.85, transform: [{ scale: 0.98 }] },
  buttonDisabled: { opacity: 0.4 },
  buttonIcon: { marginRight: spacing.sm },
  buttonText: { ...typography.button, color: palette.bg },
  buttonTextSmall: { fontSize: 14 },
  btnPrimary: { backgroundColor: palette.amber },
  btnPrimaryText: { color: '#17130A' },
  btnSecondary: { backgroundColor: 'rgba(244,239,230,0.08)', borderWidth: 1, borderColor: 'rgba(244,239,230,0.16)' },
  btnSecondaryText: { color: palette.text },
  btnGhost: { backgroundColor: 'transparent' },
  btnGhostText: { color: palette.textDim },
  btnDanger: { backgroundColor: 'rgba(232,101,75,0.14)', borderWidth: 1, borderColor: 'rgba(232,101,75,0.4)' },
  btnDangerText: { color: palette.danger },
  tag: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 3,
    borderRadius: radius.full,
    backgroundColor: 'rgba(244,239,230,0.08)',
    marginRight: spacing.xs,
  },
  tagText: { fontSize: 11, color: palette.textDim, fontWeight: '600' },
  tagAmber: { backgroundColor: 'rgba(240,168,49,0.16)' },
  tagAmberText: { color: palette.amber },
  tagLime: { backgroundColor: 'rgba(183,217,76,0.16)' },
  tagLimeText: { color: palette.lime },
  tagDanger: { backgroundColor: 'rgba(232,101,75,0.16)' },
  tagDangerText: { color: palette.danger },
  segmented: {
    flexDirection: 'row',
    backgroundColor: 'rgba(244,239,230,0.06)',
    borderRadius: radius.md,
    padding: 4,
  },
  segmentedItem: { flex: 1, alignItems: 'center', paddingVertical: spacing.sm, borderRadius: radius.sm },
  segmentedActive: { backgroundColor: palette.amber },
  segmentedText: { ...typography.caption, color: palette.textDim },
  segmentedTextActive: { color: '#17130A', fontWeight: '700' },
  empty: { alignItems: 'center', paddingVertical: spacing.xxl * 2, gap: spacing.sm },
  emptyTitle: { ...typography.body, color: palette.textDim },
  emptyHint: { ...typography.caption, color: 'rgba(244,239,230,0.4)', textAlign: 'center' },
});
