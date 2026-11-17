import { useRef, useEffect, useState } from 'react';
import { usePathname, Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { AppState, View, Text, StyleSheet, Platform } from 'react-native';
import { initAccountScope } from '../services/account-scope';
import { syncPendingQuietly } from '../services/cloud';
import { probeBackend } from '../services/backend-health';
import * as Device from 'expo-device';
import { track } from '../services/telemetry';
import ActivationGate from '../components/ActivationGate';
import { activationRequired, isActivated } from '../services/activation';

type WebRuntimeGlobal = typeof globalThis & {
  __ONEDAY_WEB_NATIVE_ERROR_SUPPRESSOR_INSTALLED__?: boolean;
};

const WEB_NATIVE_MODULE_ERROR_PATTERNS = [
  /Native module.*cannot be null/i,
  /Native module.*not available/i,
  /turboModuleProxy/i,
  /TurboModuleRegistry/i,
  /requireNativeModule/i,
];

function formatConsoleArgs(args: unknown[]): string {
  return args
    .map((arg) => {
      if (arg instanceof Error) return `${arg.name}: ${arg.message}`;
      if (typeof arg === 'string') return arg;
      try {
        return JSON.stringify(arg);
      } catch {
        return String(arg);
      }
    })
    .join(' ');
}

function isWebNativeModuleError(args: unknown[]): boolean {
  const message = formatConsoleArgs(args);
  return WEB_NATIVE_MODULE_ERROR_PATTERNS.some((pattern) => pattern.test(message));
}

function installWebNativeErrorSuppressor(): void {
  const runtimeGlobal = globalThis as WebRuntimeGlobal;
  if (runtimeGlobal.__ONEDAY_WEB_NATIVE_ERROR_SUPPRESSOR_INSTALLED__) return;
  runtimeGlobal.__ONEDAY_WEB_NATIVE_ERROR_SUPPRESSOR_INSTALLED__ = true;

  const originalConsoleError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    if (isWebNativeModuleError(args)) {
      console.warn('[web-native-module-unavailable]', ...args);
      return;
    }
    originalConsoleError(...args);
  };
}

// Web 端只降噪“原生模块不可用”这类模板环境问题。
// 普通 React/runtime 错误继续保留 RedBox，避免隐藏真实 bug。
if (Platform.OS === 'web') {
  installWebNativeErrorSuppressor();
}

export function ErrorBoundary({ error }: { error: Error }) {
  const isWeb = Platform.OS === 'web';

  return (
    <View style={styles.fallback}>
      <Text style={styles.emoji}>{isWeb ? '📱' : '🔧'}</Text>
      <Text style={styles.title}>
        {isWeb ? '该功能需要手机硬件支持' : '应用遇到错误'}
      </Text>
      <Text style={styles.msg}>
        {isWeb
          ? '网页端无法展示此功能，请扫码用手机预览完整体验'
          : '出现错误，让AI自动修复'}
      </Text>
      {error?.message && !isWeb && (
        <Text style={styles.errorDetail}>{error.message}</Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0B0A08' },
  content: { flex: 1 },
  fallback: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#fffbeb',
    padding: 32,
    borderWidth: 1,
    borderColor: '#fde68a',
  },
  emoji: { fontSize: 48, marginBottom: 16 },
  title: {
    fontSize: 18,
    fontWeight: '600',
    color: '#92400e',
    marginBottom: 8,
    textAlign: 'center'
  },
  msg: {
    fontSize: 15,
    color: '#b45309',
    textAlign: 'center',
    lineHeight: 22
  },
  errorDetail: {
    marginTop: 16,
    fontSize: 12,
    color: '#9ca3af',
    textAlign: 'center',
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
});

export default function RootLayout() {
  // 激活闸门：构建时配了 EXPO_PUBLIC_ACTIVATION_URL 才启用
  const [unlocked, setUnlocked] = useState(() => isActivated());
  /**
   * 页面访问埋点。
   *
   * 有了它才能回答"用户到底进了哪些页面"——之前只有 app_open，
   * 两个练习入口（练习 / 实时练习）谁在被用完全看不出来。
   */
  const pathname = usePathname();
  const lastPageRef = useRef<string>('');
  useEffect(() => {
    // 归一成一个短标识：/practice → practice；(tabs) 这类分组不参与统计
    const page = (pathname || '/').split('/').filter(Boolean).pop() ?? 'root';
    if (page === lastPageRef.current) return;
    lastPageRef.current = page;
    track('page_view', { page: page === '(tabs)' ? 'tabs' : page });
  }, [pathname]);
  // 启动先确认当前账号作用域，本机练习/问答/进度都按它隔离
  useEffect(() => {
    void initAccountScope();
  }, []);

  // 探一次后端：探不通就进本地模式，后续所有云端请求立刻失败而不是干等超时
  useEffect(() => {
    void probeBackend();
    // 带上机型与系统版本：排查「某机型必崩」时这是唯一线索（不含任何隐私）
    track('app_open', {
      os: typeof Platform.Version === 'number' ? Platform.Version : 0,
      model: Device.modelName ?? '',
    });
  }, []);

  // 静默补传：启动一次，之后每次回到前台一次。
  // 练完就关 App 的记录、上次网络不好的记录，都会在这里补上去。
  useEffect(() => {
    void syncPendingQuietly('app-start');
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void syncPendingQuietly('foreground');
    });
    return () => sub.remove();
  }, []);

  return (
    <View style={styles.root}>
      <StatusBar style="light" />
      {/*
        「本地模式」提示条已移除。
        原因：这个 App 的数据层本来就是「本机 SQLite 优先」，Supabase 只是可选同步，
        而它的域名在部分网络下解析不到。留着这条提示只会让人以为"云端坏了"，
        实际上所有功能（陪练/录像/AI/激活）都不依赖它。
        probeBackend 仍然保留：探测失败后 guardedFetch 会快速失败，
        避免云端请求卡住界面。
      */}
      <View style={styles.content}>
        {/*
          激活闸门：没激活时用闸门替换整个 Stack。
          为什么替换而不是"跳转到某个路由"：
          路由跳转有时间差，期间用户可能已经开始点别的页面了，
          直接不渲染 Stack 就没有这个窗口。
        */}
        {activationRequired() && !unlocked ? (
          <ActivationGate onUnlocked={() => setUnlocked(true)} />
        ) : (
          <Stack
            screenOptions={{
              headerShown: false,
              contentStyle: { backgroundColor: '#0B0A08' },
              animation: 'slide_from_right',
            }}
          />
        )}
      </View>
    </View>
  );
}
