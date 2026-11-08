/**
 * 双轨标记：同一时间轴上，音频一条（橙）、姿势一条（蓝）。
 *
 * 两条轨只共享时间刻度，不共享结论——音频问题不会因为姿势轨有标记就变成「综合问题」。
 * 点轨道空白处按比例跳转，点标记跳事件起点，两种都能用。
 */
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { GestureResponderEvent, LayoutChangeEvent } from 'react-native';
import { markerPercent, markerWidthPercent, clampMs } from '../../services/recording/timeline';
import { palette, radius, spacing } from '../../constants/theme';

export type TrackMarker = { id: string; startMs: number; endMs: number };

export type TimelineTracksProps = {
  durationMs: number;
  currentMs: number;
  audioMarkers: TrackMarker[];
  postureMarkers: TrackMarker[];
  onSeekMs: (ms: number) => void;
};

export function TimelineTracks({
  durationMs,
  currentMs,
  audioMarkers,
  postureMarkers,
  onSeekMs,
}: TimelineTracksProps) {
  return (
    <View style={styles.wrap}>
      <TrackRow
        label="音频"
        color={palette.amber}
        markers={audioMarkers}
        durationMs={durationMs}
        currentMs={currentMs}
        onSeekMs={onSeekMs}
      />
      <TrackRow
        label="姿势"
        color={palette.info}
        markers={postureMarkers}
        durationMs={durationMs}
        currentMs={currentMs}
        onSeekMs={onSeekMs}
      />
    </View>
  );
}

function TrackRow({
  label,
  color,
  markers,
  durationMs,
  currentMs,
  onSeekMs,
}: {
  label: string;
  color: string;
  markers: TrackMarker[];
  durationMs: number;
  currentMs: number;
  onSeekMs: (ms: number) => void;
}) {
  const [width, setWidth] = useState(0);

  const handleLayout = (e: LayoutChangeEvent) => {
    setWidth(e.nativeEvent.layout.width);
  };

  const handlePress = (e: GestureResponderEvent) => {
    if (width <= 0 || !(durationMs > 0)) return;
    const ratio = e.nativeEvent.locationX / width;
    onSeekMs(clampMs(ratio * durationMs, durationMs));
  };

  return (
    <View style={styles.row}>
      <Text style={[styles.rowLabel, { color }]}>{label}</Text>
      <Pressable
        onLayout={handleLayout}
        onPress={handlePress}
        accessibilityRole="button"
        accessibilityLabel={`${label}标记轨，共 ${markers.length} 个标记`}
        style={({ pressed }) => [styles.track, pressed ? styles.trackPressed : null]}
      >
        {markers.map((m) => (
          <View
            key={m.id}
            style={[
              styles.marker,
              {
                left: `${markerPercent(m.startMs, durationMs)}%`,
                width: `${markerWidthPercent(m.startMs, m.endMs, durationMs)}%`,
                backgroundColor: color,
              },
            ]}
          />
        ))}
        <View
          pointerEvents="none"
          style={[styles.playhead, { left: `${markerPercent(currentMs, durationMs)}%` }]}
        />
        {markers.length === 0 ? <Text style={styles.emptyHint}>无</Text> : null}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  rowLabel: { width: 34, fontSize: 11, fontWeight: '700' },
  track: {
    flex: 1,
    height: 18,
    borderRadius: radius.sm,
    backgroundColor: 'rgba(244,239,230,0.07)',
    overflow: 'hidden',
    justifyContent: 'center',
  },
  trackPressed: { opacity: 0.85 },
  marker: {
    position: 'absolute',
    top: 3,
    bottom: 3,
    borderRadius: 3,
    opacity: 0.85,
    minWidth: 3,
  },
  playhead: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 2,
    marginLeft: -1,
    backgroundColor: palette.text,
    opacity: 0.9,
  },
  emptyHint: { fontSize: 9, color: 'rgba(244,239,230,0.28)', paddingLeft: 6 },
});