/**
 * 本地模式提示条。
 *
 * 只在探测判定「连不上云端」时出现：说清楚「哪些能用、哪些不能」，
 * 并给一个「重试」按钮（用户可能是切了网络才回来）。
 * 刻意做成一条不遮挡内容的窄条，而不是弹窗——本地功能是能用的，不该被打断。
 */
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import {
  getBackendMode,
  subscribeBackendMode,
  type BackendMode,
} from '../services/backend-mode';
import { retryBackend } from '../services/backend-health';
import { palette, spacing } from '../constants/theme';

export function OfflineBanner() {
  const [mode, setMode] = useState<BackendMode>(() => getBackendMode());
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    const unsub = subscribeBackendMode(setMode);
    return unsub;
  }, []);

  if (mode !== 'offline') return null;

  const onRetry = async () => {
    if (checking) return;
    setChecking(true);
    try {
      const next = await retryBackend();
      if (next === 'online') setMode('online');
    } finally {
      setChecking(false);
    }
  };

  return (
    <View style={styles.bar}>
      <View style={styles.dot} />
      <View style={styles.textBox}>
        <Text style={styles.title}>本地模式</Text>
        <Text style={styles.desc} numberOfLines={2}>
          连不上云端：陪练、录音、实时练习正常；登录、云同步、AI 点评不可用。
        </Text>
      </View>
      <Pressable onPress={() => void onRetry()} style={styles.btn} disabled={checking}>
        {checking ? (
          <ActivityIndicator size="small" color={palette.amber} />
        ) : (
          <Text style={styles.btnText}>重试</Text>
        )}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    backgroundColor: 'rgba(240,168,49,0.12)',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(240,168,49,0.35)',
  },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: palette.amber },
  textBox: { flex: 1 },
  title: { fontSize: 11, fontWeight: '700', color: palette.amber },
  desc: { fontSize: 10, color: palette.textDim, lineHeight: 14 },
  btn: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: 'rgba(240,168,49,0.18)',
    minWidth: 44,
    alignItems: 'center',
  },
  btnText: { fontSize: 11, fontWeight: '700', color: palette.amber },
});
