/**
 * 激活闸门：App 打开后先要一个 16 位身份码。
 *
 * 设计取舍（为什么是这样一个页面）：
 *   1. **不做"注册/登录"那种流程** —— 用户只有一个动作：输码。
 *      多一步就是多一半人放弃。
 *   2. **键盘就是数字键盘**（keyboardType="number-pad"），
 *      不需要用户切输入法，也不用担心大小写。
 *   3. **边输边分组**（4-4-4-4）：16 位连续数字人眼没法核对，
 *      分组后才看得出"我是不是少输了一位"。
 *   4. **错误信息说人话**：不写 "409 Conflict"，
 *      写"这个身份码已经被使用过了"。
 *   5. 输错不丢内容，只提示；连点也不会重复提交（busy 态）。
 */
import { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Button } from './ui';
import { palette, radius, spacing, typography } from '../constants/theme';
import {
  formatCode,
  isCompleteCode,
  normalizeCode,
  reasonText,
  redeemCode,
  type RedeemReason,
} from '../services/activation';

export default function ActivationGate({ onUnlocked }: { onUnlocked: () => void }) {
  const [raw, setRaw] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>('');
  const inputRef = useRef<TextInput>(null);

  const complete = isCompleteCode(raw);

  const submit = useCallback(async () => {
    if (busy || !isCompleteCode(raw)) return;
    setBusy(true);
    setError('');
    const result = await redeemCode(raw);
    setBusy(false);
    if (result.ok) {
      onUnlocked();
      return;
    }
    setError(reasonText(result.reason as RedeemReason));
    // 失败时保留已输入内容：用户可能只是少输了一位数
  }, [busy, raw, onUnlocked]);

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <Pressable style={styles.flex} onPress={() => inputRef.current?.focus()}>
        <View style={styles.top}>
          <Text style={styles.brand}>doro 贝斯助手</Text>
          <Text style={styles.subtitle}>测试版 · 需要身份码</Text>
        </View>

        <View style={styles.middle}>
          <Text style={styles.label}>输入 16 位身份码</Text>

          {/*
            真正的输入框是隐形的，叠在"分组显示"的文字上面。
            这样做的好处：既能用系统数字键盘，又能自定义显示格式。
          */}
          <Pressable style={styles.codeBox} onPress={() => inputRef.current?.focus()}>
            <Text style={styles.codeText}>
              {formatCode(raw) || '•••• •••• •••• ••••'}
            </Text>
            <TextInput
              ref={inputRef}
              value={raw}
              onChangeText={(t) => {
                setRaw(normalizeCode(t));
                if (error) setError('');
              }}
              keyboardType="number-pad"
              inputMode="numeric"
              maxLength={16}
              autoFocus
              editable={!busy}
              style={styles.hiddenInput}
              caretHidden
              // 让读屏软件仍能念出来，别做成"看不见也读不出"的输入框
              accessibilityLabel="16 位身份码输入框"
            />
          </Pressable>

          <Text style={styles.counter}>{normalizeCode(raw).length} / 16</Text>

          {error ? (
            <View style={styles.errorBox}>
              <Text style={styles.errorText}>{error}</Text>
            </View>
          ) : null}
        </View>

        <View style={styles.bottom}>
          {busy ? (
            <View style={styles.busyRow}>
              <ActivityIndicator size="small" color={palette.amber} />
              <Text style={styles.busyText}>正在验证…</Text>
            </View>
          ) : (
            <Button
              label={complete ? '激活并进入' : '还差几位'}
              onPress={() => void submit()}
              disabled={!complete}
            />
          )}
          <Text style={styles.hint}>
            首次激活需要联网。激活成功后，练琴功能完全离线可用。
          </Text>
        </View>
      </Pressable>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: palette.bg },
  flex: { flex: 1, paddingHorizontal: spacing.lg },
  top: { paddingTop: 96, alignItems: 'center', gap: 6 },
  brand: { ...typography.h1, color: palette.text, letterSpacing: 1 },
  subtitle: { ...typography.caption, color: palette.textMuted },
  middle: { flex: 1, justifyContent: 'center', gap: spacing.sm },
  label: { ...typography.caption, color: palette.textDim, textAlign: 'center' },
  codeBox: {
    backgroundColor: palette.bgCard,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: 'rgba(244,239,230,0.10)',
    paddingVertical: 22,
    paddingHorizontal: spacing.md,
    alignItems: 'center',
  },
  codeText: {
    color: palette.text,
    fontSize: 26,
    letterSpacing: 3,
    fontVariant: ['tabular-nums'],
  },
  // 隐形输入框：只负责唤起键盘和收数字
  hiddenInput: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    opacity: 0,
    color: 'transparent',
  },
  counter: { ...typography.caption, color: palette.textMuted, textAlign: 'center' },
  errorBox: {
    marginTop: spacing.sm,
    backgroundColor: 'rgba(232,101,75,0.12)',
    borderRadius: radius.sm,
    padding: spacing.md,
  },
  errorText: { ...typography.caption, color: palette.danger, lineHeight: 18 },
  bottom: { paddingBottom: 48, gap: spacing.md },
  busyRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
  busyText: { ...typography.caption, color: palette.textDim },
  hint: { ...typography.caption, color: palette.textMuted, textAlign: 'center', lineHeight: 18 },
});
