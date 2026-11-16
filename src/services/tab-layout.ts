/**
 * TAB 的布局计算（纯函数，不含 React，可在 Node 里断言）。
 *
 * 为什么单独抽出来：TAB 最容易错的地方不是"画得像不像"，
 * 而是**弦号与行的对应关系**——把 E 弦画到最上面一行，
 * 屏幕上看起来完全正常，但谱子读出来是错的（等于把所有音符升高两个八度）。
 * 这种错渲染不会报错，只能靠断言锁住。
 */

/** 行序从细到粗：G(1) / D(2) / A(3) / E(4)，和教材一致 */
export const TAB_ROWS: Array<{ label: string; string: number }> = [
  { label: 'G', string: 1 },
  { label: 'D', string: 2 },
  { label: 'A', string: 3 },
  { label: 'E', string: 4 },
];

/** 一行占的高度（像素） */
export const TAB_ROW_HEIGHT = 24;
/** 一格（一拍）的宽度 */
export const TAB_CELL_WIDTH = 30;

export type TabCell = {
  /** 在 pattern 里的下标（从 0 开始，代表第几拍） */
  index: number;
  midi: number;
  string: number;
  fret: number;
  /** 行号：0 = G 弦（最上），3 = E 弦（最下） */
  row: number;
  left: number;
  /** 该行弦线的 y 坐标（音符要压在这条线上） */
  lineY: number;
};

/** 弦号 → 行号。找不到返回 -1（调用方要跳过，不能画到第 0 行） */
export function rowForString(stringNumber: number | undefined): number {
  if (stringNumber == null) return -1;
  return TAB_ROWS.findIndex((r) => r.string === stringNumber);
}

/**
 * 计算每个音符落在哪一行、哪一列。
 *
 * 没有弦号/品位的音符会被跳过 —— 宁可少画一个音，也不能画到错误的位置上，
 * 因为 TAB 是"照着弹"的东西，画错比不画更糟。
 */
export function layoutTab(
  pattern: Array<{ midi: number; string?: number; fret?: number }>,
  cellWidth = TAB_CELL_WIDTH,
  rowHeight = TAB_ROW_HEIGHT,
): TabCell[] {
  const out: TabCell[] = [];
  pattern.forEach((note, index) => {
    const row = rowForString(note.string);
    if (row < 0 || note.fret == null) return;
    out.push({
      index,
      midi: note.midi,
      string: note.string as number,
      fret: note.fret,
      row,
      left: index * cellWidth,
      lineY: row * rowHeight + rowHeight / 2,
    });
  });
  return out;
}

/** 整段 TAB 需要的宽度（用于横向滚动容器） */
export function tabWidth(count: number, cellWidth = TAB_CELL_WIDTH): number {
  return Math.max(1, count) * cellWidth;
}

/** 小节线位置：每 beatsPerBar 拍一条 */
export function barLines(count: number, beatsPerBar = 4): number[] {
  const bars: number[] = [];
  for (let bar = 0; bar <= Math.floor(count / beatsPerBar); bar += 1) bars.push(bar);
  return bars;
}
