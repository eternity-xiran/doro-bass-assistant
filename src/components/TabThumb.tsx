/**
 * TAB 缩略图 —— 课程列表里用来"一眼看出这首要弹什么"。
 *
 * 和 TabStrip 的区别：
 *   - 不滚动、不标小节号、不限拍数（超出部分截断并提示"还有 N 拍"）
 *   - 行距和字号都压到最小，只保留可读性下限
 *
 * 复用 services/tab-layout.ts 的 layoutTab：弦号→行的映射必须和详细视图完全一致，
 * 否则会出现"列表里画在 G 弦、点进去变成 E 弦"这种自相矛盾。
 */
import { StyleSheet, Text, View } from 'react-native';
import { palette, typography } from '../constants/theme';
import { TAB_ROWS, layoutTab, type TabCell } from '../services/tab-layout';
import type { TabNote } from './TabStrip';

const ROW_HEIGHT = 11;
const LABEL_WIDTH = 10;
const DEFAULT_CELL = 15;
const VISIBLE_BEATS = 12;

type Props = {
  pattern: TabNote[];
  /** 最多显示几拍，超出截断 */
  maxBeats?: number;
  background?: string;
};

export default function TabThumb({ pattern, maxBeats = VISIBLE_BEATS, background }: Props) {
  const visible = pattern.slice(0, maxBeats);
  const hidden = pattern.length - visible.length;
  const cells = layoutTab(visible, DEFAULT_CELL, ROW_HEIGHT);

  if (cells.length === 0) return null;

  return (
    <View style={styles.wrap}>
      <View style={{ width: LABEL_WIDTH }}>
        {TAB_ROWS.map((r) => (
          <View key={r.label} style={{ height: ROW_HEIGHT, justifyContent: 'center' }}>
            <Text style={styles.label}>{r.label}</Text>
          </View>
        ))}
      </View>

      <View style={[styles.grid, { width: visible.length * DEFAULT_CELL, height: ROW_HEIGHT * TAB_ROWS.length }]}>
        {TAB_ROWS.map((r, rowIndex) => (
          <View key={r.label} style={[styles.line, { top: rowIndex * ROW_HEIGHT + ROW_HEIGHT / 2 }]} />
        ))}

        {cells.map((cell: TabCell) => (
          <View
            key={`${cell.midi}-${cell.index}`}
            style={[
              styles.fretCell,
              {
                left: cell.left,
                top: cell.lineY,
                width: DEFAULT_CELL,
                backgroundColor: background ?? palette.bgCard,
              },
            ]}
          >
            <Text style={styles.fretText}>{cell.fret}</Text>
          </View>
        ))}
      </View>

      {hidden > 0 ? <Text style={styles.more}>+{hidden} 拍</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flexDirection: 'row', alignItems: 'center', marginTop: 8 },
  label: { ...typography.caption, fontSize: 8, color: palette.textMuted, lineHeight: 10 },
  grid: { position: 'relative' },
  line: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(244,239,230,0.12)',
  },
  fretCell: {
    position: 'absolute',
    height: 10,
    marginTop: -5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fretText: { fontSize: 8.5, fontWeight: '600', color: palette.textDim, fontVariant: ['tabular-nums'] },
  more: { ...typography.caption, fontSize: 9, color: palette.textMuted, marginLeft: 6 },
});
