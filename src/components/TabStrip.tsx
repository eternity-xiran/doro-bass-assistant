/**
 * TAB 谱（四线谱）—— 贝斯教材的标准记谱法。
 *
 * ============================================================
 * 为什么值得做
 * ============================================================
 * 之前界面写的是「4 弦 3 品」——那是坐标，不是谱。
 * 所有教材都用 TAB：
 *
 *     G |----------------|
 *     D |----------------|
 *     A |--------3---3---|
 *     E |--3-3-----------|
 *
 * 一眼能看出「在哪根弦、第几品、节奏怎么排」，这是文字描述做不到的。
 *
 * ============================================================
 * 当前能画什么、不能画什么
 * ============================================================
 * 练习引擎是「一拍一个音」（practice-engine: `beatIdx % pattern.length`），
 * 所以现在画的都是**均匀排列**的音符：一格 = 一拍。
 *
 * 画不了：十六分音符、附点、休止、连音线、滑音/捶勾弦。
 * 这些不是渲染的问题，是**引擎还没有"时值"这个概念** ——
 * 要支持它们必须先改引擎的数据结构（pattern 需要带 duration），
 * 而不是在这里硬画。
 */

import { useEffect, useRef } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { palette, radius, spacing, typography } from '../constants/theme';
import {
  TAB_CELL_WIDTH,
  TAB_ROWS,
  TAB_ROW_HEIGHT,
  barLines,
  layoutTab,
  tabWidth,
} from '../services/tab-layout';

export type TabNote = {
  midi: number;
  name: string;
  string?: number;
  fret?: number;
};

type Props = {
  pattern: TabNote[];
  /** 正在弹的那一拍（0-based），练习中用来高亮 */
  activeIndex?: number;
  /** 每小节几拍，用于画小节线 */
  beatsPerBar?: number;
  /** 遮住弦线用的背景色，要和所在卡片一致 */
  background?: string;
  /** 每格宽度 */
  cellWidth?: number;
  /**
   * 按拍着色（复盘用）：下标对应 pattern 的下标。
   *   'bad' —— 这一拍弹错了/没弹（红）
   *   其余  —— 正常色
   * 没给某个下标就不上色，避免把"没测到"画成"弹得好"。
   */
  marks?: Array<'ok' | 'bad' | undefined>;
};

/* 这几个常量只是给下面的 JSX 用；真值在 services/tab-layout.ts，那里有断言锁住 */
const STRING_ROWS = TAB_ROWS;
const ROW_HEIGHT = TAB_ROW_HEIGHT;
const LABEL_WIDTH = 16;

export default function TabStrip({
  pattern,
  activeIndex,
  beatsPerBar = 4,
  background = palette.bgCard,
  cellWidth = TAB_CELL_WIDTH,
  marks,
}: Props) {
  const scrollRef = useRef<ScrollView>(null);
  const count = Math.max(1, pattern.length);

  // 练习推进时让当前拍保持在视野中间，别让用户自己追着看
  useEffect(() => {
    if (activeIndex == null || activeIndex < 0) return;
    const target = Math.max(0, activeIndex * cellWidth - cellWidth * 3);
    scrollRef.current?.scrollTo({ x: target, animated: true });
  }, [activeIndex, cellWidth]);

  return (
    <View style={styles.wrap}>
      <View style={styles.header}>
        <View style={{ width: LABEL_WIDTH }} />
        <Text style={styles.headerText}>TAB · 每格一拍</Text>
      </View>

      <View style={styles.body}>
        {/* 左侧弦名固定不动，只有音符区滚动 */}
        <View style={{ width: LABEL_WIDTH }}>
          {STRING_ROWS.map((r) => (
            <View key={r.label} style={{ height: ROW_HEIGHT, justifyContent: 'center' }}>
              <Text style={styles.stringLabel}>{r.label}</Text>
            </View>
          ))}
        </View>

        <ScrollView
          ref={scrollRef}
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ width: tabWidth(count, cellWidth) }}
        >
          <View style={{ height: ROW_HEIGHT * STRING_ROWS.length }}>
            {/* 四条弦线 */}
            {STRING_ROWS.map((r, rowIndex) => (
              <View
                key={r.label}
                style={[
                  styles.stringLine,
                  { top: rowIndex * ROW_HEIGHT + ROW_HEIGHT / 2 },
                ]}
              />
            ))}

            {/* 小节线 + 拍号 */}
            {barLines(count, beatsPerBar).map((bar) => (
              <View key={`bar-${bar}`} style={[styles.barLine, { left: bar * beatsPerBar * cellWidth }]}>
                <Text style={styles.barNumber}>{bar + 1}</Text>
              </View>
            ))}

            {/* 音符：行列位置全部由 layoutTab 算，组件只负责画 */}
            {layoutTab(pattern, cellWidth, ROW_HEIGHT).map((cell) => {
              const isActive = activeIndex != null && cell.index % count === activeIndex % count;
              const mark = marks?.[cell.index];
              return (
                <View
                  key={`${cell.midi}-${cell.index}`}
                  style={[
                    styles.fretCell,
                    {
                      left: cell.left,
                      top: cell.lineY,
                      width: cellWidth,
                      backgroundColor: background,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.fretText,
                      mark === 'bad' ? styles.fretTextBad : null,
                      isActive ? styles.fretTextActive : null,
                    ]}
                  >
                    {cell.fret}
                  </Text>
                </View>
              );
            })}
          </View>
        </ScrollView>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    backgroundColor: palette.bg,
    borderRadius: radius.sm,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.sm,
  },
  header: { flexDirection: 'row', alignItems: 'center', marginBottom: 4 },
  headerText: { ...typography.caption, color: palette.textMuted, fontSize: 11 },
  body: { flexDirection: 'row' },
  stringLabel: {
    ...typography.caption,
    color: palette.textDim,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  stringLine: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(244,239,230,0.16)',
  },
  barLine: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(244,239,230,0.22)',
  },
  barNumber: {
    position: 'absolute',
    top: -2,
    left: 2,
    fontSize: 9,
    color: palette.textMuted,
  },
  fretCell: {
    position: 'absolute',
    height: 18,
    marginTop: -9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fretText: {
    fontSize: 13,
    fontWeight: '600',
    color: palette.text,
    fontVariant: ['tabular-nums'],
  },
  fretTextActive: { color: palette.amber },
  // 复盘里的「这一拍弹错了」；比高亮更优先，因为它说的是事实而不是位置
  fretTextBad: { color: palette.danger },
});
