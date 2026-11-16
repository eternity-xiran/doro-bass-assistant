import 'expo-sqlite/localStorage/install';

type Listener = () => void;

const listeners = new Map<string, Set<Listener>>();
const snapshots = new Map<string, { raw: string | null; value: unknown }>();

export const storage = {
  get<T>(key: string, defaultValue: T): T {
    try {
      const raw = localStorage.getItem(key);
      const previous = snapshots.get(key);
      if (previous && previous.raw === raw) return previous.value as T;
      const value = raw ? (JSON.parse(raw) as T) : defaultValue;
      snapshots.set(key, { raw, value });
      return value;
    } catch {
      return defaultValue;
    }
  },

  set<T>(key: string, value: T): void {
    const raw = JSON.stringify(value);
    if (raw === undefined) throw new TypeError('storage.set requires a JSON value');
    if (localStorage.getItem(key) === raw) return;
    localStorage.setItem(key, raw);
    snapshots.set(key, { raw, value: JSON.parse(raw) as T });
    listeners.get(key)?.forEach((fn) => fn());
  },

  remove(key: string): void {
    localStorage.removeItem(key);
    snapshots.delete(key);
    listeners.get(key)?.forEach((fn) => fn());
  },

  subscribe(key: string, listener: Listener): () => void {
    if (!listeners.has(key)) listeners.set(key, new Set());
    listeners.get(key)!.add(listener);
    return () => listeners.get(key)?.delete(listener);
  },
};

export const STORAGE_KEYS = {
  settings: 'bass.settings',
  progress: 'bass.progress',
  guestSessions: 'bass.guest.sessions',
  lastSyncAt: 'bass.lastSyncAt',
  pitchTuning: 'bass.pitchTuning',
  pitchJudgmentMode: 'bass.pitchJudgmentMode',
  postureInferTuning: 'bass.postureInferTuning',
  postureInferStats: 'bass.postureInferStats',
  postureInferSamples: 'bass.postureInferSamples',
  pitchShadow: 'bass.pitchShadow',
  recordingJobs: 'bass.recordingJobs',
  recordingMedia: 'bass.recordingMedia',
  // AI 直连配置：设置里填过就存本地，没填回落到构建期环境变量
  aiApiKey: 'bass.ai.apiKey',
  aiChatUrl: 'bass.ai.chatUrl',
  aiModel: 'bass.ai.model',
  // 匿名设备 id（埋点用，随机生成，不含任何硬件信息）
  deviceId: 'bass.telemetry.deviceId',
  // 激活记录（16 位身份码兑换成功后写入，之后启动不再联网）
  activation: 'bass.activation',
} as const;
