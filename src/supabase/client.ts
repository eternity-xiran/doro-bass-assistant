/**
 * Supabase 客户端（项目自己维护）。
 *
 * 配置**只来自构建期环境变量**：
 *   EXPO_PUBLIC_SUPABASE_URL / EXPO_PUBLIC_SUPABASE_ANON_KEY
 *   本地：复制 .env.example 为 .env 后填写
 *   CI  ：GitHub → Settings → Secrets and variables → Actions 里加同名的两个
 *
 * 这里刻意不再内置任何回退地址或 anon key：
 * 仓库是要推到 GitHub 的，源码里带着别人项目的 anon key 就等于把凭据公开。
 * 未配置时直接抛错——比悄悄连到别的实例更安全，也比"能打开但每个请求都失败"更好排查。
 */
import { Platform } from 'react-native';
import { createClient } from '@supabase/supabase-js';
import type { Database } from './types';
import { OfflineBackendError, isOffline } from '../services/backend-mode';

if (Platform.OS !== 'web') {
  require('react-native-url-polyfill/auto');
}

const envUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
const envKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;

export const BACKEND_CONFIGURED = Boolean(envUrl && envKey);

if (!BACKEND_CONFIGURED) {
  // 不抛异常：release 包在模块初始化阶段抛错会直接闪退，用户看不到任何说明。
  // 这里退到一个必然连不上的占位地址，让 App 能启动、由各页面显示自己的"请求失败"，
  // 同时把原因打到日志里，便于排查。
  console.error(
    '[supabase] 未配置后端：缺少 EXPO_PUBLIC_SUPABASE_URL / EXPO_PUBLIC_SUPABASE_ANON_KEY。' +
      '请复制 .env.example 为 .env 后填写；CI 构建请在仓库 Actions Secrets 里配置。' +
      '在此之前所有网络请求都会失败。',
  );
}

export const supabaseUrl = envUrl || 'https://unconfigured.supabase.invalid';
export const supabaseAnonKey = envKey || 'unconfigured-anon-key';

/** 页面可以据此提示"还没配后端"，而不是让用户猜为什么全是网络错误 */
export const usingOwnBackend = BACKEND_CONFIGURED;

export function backendLabel(): string {
  return BACKEND_CONFIGURED ? '自有后端' : '尚未配置后端';
}

const PlatformStorageAdapter = {
  getItem: (key: string): Promise<string | null> => {
    if (Platform.OS === 'web') {
      try {
        return Promise.resolve(
          typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null
        );
      } catch {
        return Promise.resolve(null);
      }
    }
    const SecureStore = require('expo-secure-store');
    return SecureStore.getItemAsync(key);
  },
  setItem: (key: string, value: string): Promise<void> => {
    if (Platform.OS === 'web') {
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(key, value);
      } catch {
        // Ignore unavailable browser storage.
      }
      return Promise.resolve();
    }
    const SecureStore = require('expo-secure-store');
    return SecureStore.setItemAsync(key, value);
  },
  removeItem: (key: string): Promise<void> => {
    if (Platform.OS === 'web') {
      try {
        if (typeof localStorage !== 'undefined') localStorage.removeItem(key);
      } catch {
        // Ignore unavailable browser storage.
      }
      return Promise.resolve();
    }
    const SecureStore = require('expo-secure-store');
    return SecureStore.deleteItemAsync(key);
  },
};

/**
 * 云端请求的统一闸门。
 *
 * 探测判定为「本地模式」后，这里立刻抛错而不是发请求——
 * 目的不是拦功能（调用方本来就有失败分支），而是**不让用户等几十秒超时**。
 * 弱网/被墙时一次 fetch 可能挂 20 秒以上，界面会像卡死一样。
 */
const guardedFetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  if (isOffline()) {
    return Promise.reject(new OfflineBackendError());
  }
  return fetch(input as RequestInfo, init);
};

export const supabase = createClient<Database>(supabaseUrl, supabaseAnonKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    storage: PlatformStorageAdapter,
  },
  global: {
    fetch: guardedFetch,
  },
});
