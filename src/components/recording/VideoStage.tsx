/**
 * 报告页播放器：expo-video 的一层薄封装。
 *
 * 只暴露报告页真正需要的东西：跳转（毫秒）、播放/暂停、当前时间与总时长回读。
 * 当前时间回读是「跳转误差」这唯一验收指标的测量手段，不能省。
 */
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import { VideoView, useVideoPlayer } from 'expo-video';
import { palette } from '../../constants/theme';

export type VideoStageHandle = {
  seekToMs: (ms: number) => void;
  play: () => void;
  pause: () => void;
  /** 读回实际播放位置（毫秒）——用来量「点了 02:13 到底跳到哪」 */
  getCurrentTimeMs: () => number;
  /** 读回播放器解析出的真实时长（毫秒），0 表示还没加载好 */
  getDurationMs: () => number;
  /** 播放倍速（1 = 原速，0.75 = 慢放看手型） */
  setRate: (rate: number) => void;
};

export type VideoStageProps = {
  /** 远程/本机 uri（string）或打包内的示例视频（require 返回的 number） */
  source: string | number;
  /** 播放位置更新，约 100ms 一次 */
  onTimeMs?: (ms: number) => void;
  /** 播放器解析出真实时长（毫秒）时回调一次 */
  onReady?: (durationMs: number) => void;
  onError?: (message: string) => void;
  style?: StyleProp<ViewStyle>;
};

export const VideoStage = forwardRef<VideoStageHandle, VideoStageProps>(function VideoStage(
  { source, onTimeMs, onReady, onError, style },
  ref,
) {
  const player = useVideoPlayer(source, (instance) => {
    instance.timeUpdateEventInterval = 0.1;
    instance.loop = false;
  });

  // 回调放进 ref：避免每次父组件重渲染都重建监听
  const timeCb = useRef(onTimeMs);
  timeCb.current = onTimeMs;
  const readyCb = useRef(onReady);
  readyCb.current = onReady;
  const errorCb = useRef(onError);
  errorCb.current = onError;

  useEffect(() => {
    const sub = player.addListener('timeUpdate', (payload) => {
      timeCb.current?.(Math.round(payload.currentTime * 1000));
    });
    return () => sub.remove();
  }, [player]);

  useEffect(() => {
    let reported = false;
    const sub = player.addListener('statusChange', (payload) => {
      if (payload.status === 'error') {
        errorCb.current?.(payload.error?.message ?? '视频加载失败');
        return;
      }
      if (payload.status === 'readyToPlay' && !reported) {
        const durationMs = Math.round((player.duration || 0) * 1000);
        if (durationMs > 0) {
          reported = true;
          readyCb.current?.(durationMs);
        }
      }
    });
    return () => sub.remove();
  }, [player]);

  useImperativeHandle(
    ref,
    () => ({
      seekToMs: (ms: number) => {
        // 这个 SDK 版本没有 seekTo()：给 currentTime 赋值就是精确 seek
        // （seekTolerance 默认 0，即请求多少就落到多少）
        player.currentTime = Math.max(0, ms) / 1000;
      },
      play: () => player.play(),
      pause: () => player.pause(),
      getCurrentTimeMs: () => Math.round(player.currentTime * 1000),
      getDurationMs: () => Math.round((player.duration || 0) * 1000),
      setRate: (rate: number) => {
        player.playbackRate = rate;
      },
    }),
    [player],
  );

  return (
    <View style={[styles.stage, style]}>
      <VideoView
        style={styles.video}
        player={player}
        nativeControls={false}
        contentFit="contain"
        surfaceType="textureView"
      />
    </View>
  );
});

const styles = StyleSheet.create({
  stage: {
    width: '100%',
    aspectRatio: 16 / 9,
    backgroundColor: '#000',
    borderRadius: 12,
    overflow: 'hidden',
  },
  video: {
    width: '100%',
    height: '100%',
    backgroundColor: '#000',
  },
  // 占位以保持 theme 引用（后续可视化调色时统一从这里取）
  _hint: {
    color: palette.text,
  },
});