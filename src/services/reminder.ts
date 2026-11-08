/**
 * 每日练习提醒（B4）：只用设备本地通知，不涉及远程推送。
 *
 * 平台限制：固定壳只支持本地通知，不能由服务端主动推送；
 * 预约时间也受系统省电策略影响，因此文案只承诺「大概这个点」，不承诺精确到秒。
 */
import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import { storage } from '../utils/storage';

const CHANNEL_ID = 'practice-reminder';
const REMINDER_ID_KEY = 'bass.reminderId';
let handlerReady = false;

function ensureHandler(): void {
  if (handlerReady || Platform.OS === 'web') return;
  try {
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: false,
        shouldSetBadge: false,
      }),
    });
    handlerReady = true;
  } catch (e) {
    console.warn('[reminder] 通知处理器初始化失败', e);
  }
}

/** 取消上一次预约；没有预约时静默返回 */
export async function cancelDailyReminder(): Promise<void> {
  const id = storage.get<string | null>(REMINDER_ID_KEY, null);
  storage.remove(REMINDER_ID_KEY);
  if (!id || Platform.OS === 'web') return;
  try {
    await Notifications.cancelScheduledNotificationAsync(id);
  } catch (e) {
    console.info('[reminder] 取消旧提醒失败（可能已被系统清理）', e);
  }
}

/**
 * 设置每天固定时间的提醒。
 * 返回 false 表示权限被拒或平台不支持——调用方必须如实告诉用户，不能假装已设置。
 */
export async function scheduleDailyReminder(hour: number): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  try {
    ensureHandler();
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
        name: '练习提醒',
        importance: Notifications.AndroidImportance.DEFAULT,
      });
    }

    let permission = await Notifications.getPermissionsAsync();
    const provisional = permission.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL;
    if (!permission.granted && !provisional) {
      permission = await Notifications.requestPermissionsAsync();
    }
    // 部分厂商在弹窗关闭时返回结果滞后，再读一次当前权限
    if (!permission.granted) permission = await Notifications.getPermissionsAsync();
    const granted =
      permission.granted || permission.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL;
    if (!granted) return false;

    await cancelDailyReminder();
    const id = await Notifications.scheduleNotificationAsync({
      content: {
        title: '今天还没练贝斯',
        body: '10 分钟就够：先把上次卡住的那两拍过一遍。',
        data: { url: '/' },
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DAILY,
        hour: Math.max(0, Math.min(23, Math.round(hour))),
        minute: 0,
      },
    });
    storage.set(REMINDER_ID_KEY, id);
    return true;
  } catch (e) {
    console.warn('[reminder] 设置每日提醒失败', e);
    return false;
  }
}
