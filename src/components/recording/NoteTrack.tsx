/**
 * 一整条练习轨：所有音符排成一条，用颜色表示这一次的结果。
 *
 * 两种尺度：
 *   - bar：只显示当前小节，不滚动（片段练习用，一小节一小节过）；
 *   - full：整条横向滚动，光标自动居中（整曲练习用）。
 *
 * 措辞纪律：绿 = 这次弹对了；红 = 这次明显弹错（弹成别的音 / 该弹没弹）；
 * 灰 = 音名对但有音分偏差，实时不判错，留给报告。点任意格子可回到那里重弹。
 */
import { useEffect, useRef } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { palette, radius, spacing, typography } from '../../constants/theme';
import type { NoteState } from '../../services/recording/live-run';

export type NoteTrackProps = {
  states: NoteState[];
  /** 当前等待弹奏的音符（绝对序号） */
  index: number;
  barBeats: number;
  mode: 'bar' | 'full';
  /** 每个音符对应的音名，用于格子上的小字 */
  labels?: string[];
  onPressIndex?: (index: number) => void;
};

const CELL = 26;
const GAP = 4;

function colorOf(state: NoteState, isCursor: boolean): { bg: string; border: string } {
  if (isCursor) return { bg: 'rgba(240,168,49,0.22)', border: palette.amber };
  switch (state) {
    case 'hit':
      return { bg: 'rgba(183,217,76,0.28)', border: palette.lime };
    case 'wrong':
      return { bg: 'rgba(255,99,99,0.28)', border: palette.danger };
    case 'ignored':
      return { bg: 'rgba(244,239,230,0.08)', border: 'rgba(244,239,230,0.18)' };
    default:
      return { bg: 'rgba(244,239,230,0.04)', border: 'rgba(244,239,230,0.10)' };
  }
}

export function NoteTrack({
  states,
  index,
  barBeats,
  mode,
  labels,
  onPressIndex,
}: NoteTrackProps) {
  const scrollRef = useRef<ScrollView | null>(null);
  const total = states.length;

  const window = (() => {
    if (total === 0) return { from: 0, to: 0 };
    if (mode === 'full') return { from: 0, to: total };
    const perBar = Math.max(1, Math.round(barBeats));
    const bar = Math.floor(Math.min(index, total - 1) / perBar);
    return { from: bar * perBar, to: Math.min(total, (bar + 1) * perBar) };
  })();

  useEffect(() => {
    if (mode !== 'full' || !scrollRef.current) return;
    const x = Math.max(0, (index - 2) * (CELL + GAP));
    scrollRef.current.scrollTo({ x, animated: true });
  }, [index, mode]);

  if (total === 0) {
    return (
      <View style={styles.emptyBox}>
        <Text style={styles.emptyText}>这条练习还没有音符</Text>
      </View>
    );
  }

  return (
    <View style={styles.wrap}>
      <ScrollView
        ref={scrollRef}
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.track}
      >
        {Array.from({ length: window.to - window.from }).map((_, offset) => {
          const i = window.from + offset;
          const isCursor = i === index;
          const { bg, border } = colorOf(states[i] ?? 'pending', isCursor);
          const barStart = i % Math.max(1, Math.round(barBeats)) === 0;
          return (
            <Pressable
              key={i}
              onPress={() => onPressIndex?.(i)}
              style={[
                styles.cell,
                { backgroundColor: bg, borderColor: border },
                barStart ? styles.cellBarStart : null,
              ]}
            >
              <Text style={[styles.cellText, isCursor ? styles.cellTextActive : null]}>
                {labels?.[i] ?? String(i + 1)}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
      <View style={styles.legend}>
        <LegendDot color={palette.lime} label="弹对" />
        <LegendDot color={palette.danger} label="明显错" />
        <LegendDot color="rgba(244,239,230,0.28)" label="有偏差（留给报告）" />
      </View>
    </View>
  );
}

function LegendDot({ color, label }: { color: string; label: string }) {
  return (
    <View style={styles.legendItem}>
      <View style={[styles.legendDot, { backgroundColor: color }]} />
      <Text style={styles.legendText}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: spacing.sm },
  track: { flexDirection: 'row', alignItems: 'center', paddingVertical: spacing.xs, gap: GAP },
  cell: {
    width: CELL,
    height: CELL,
    borderRadius: radius.sm,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cellBarStart: { marginLeft: spacing.sm },
  cellText: { fontSize: 9, color: 'rgba(244,239,230,0.55)', fontWeight: '600' },
  cellTextActive: { color: palette.amber, fontWeight: '800' },
  legend: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  legendDot: { width: 8, height: 8, borderRadius: 4 },
  legendText: { ...typography.caption, color: palette.textDim, fontSize: 11 },
  emptyBox: {
    paddingVertical: spacing.lg,
    alignItems: 'center',
    backgroundColor: palette.bgCard,
    borderRadius: radius.md,
  },
  emptyText: { ...typography.caption, color: palette.textDim },
});
