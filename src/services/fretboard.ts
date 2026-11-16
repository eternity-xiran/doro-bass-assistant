/**
 * 指板：弦号 / 品位 / MIDI 的换算 —— 全项目唯一来源。
 *
 * ============================================================
 * 为什么要有这个文件（一个真实的坑）
 * ============================================================
 * 之前的 `course-data.ts` 里写的是：
 *
 *     E1 = MIDI 40，A1 = 45，D2 = 50，G2 = 55
 *
 * 但 **MIDI 40 是 82.41Hz，也就是 E2**。真正的贝斯低音 E 是 41.20Hz，
 * 对应 MIDI **28**。整张表高了整整一个八度。
 *
 * 后果：用户弹对低音 E，检测器输出 28，而目标写的是 40，
 * 音分差 = (28-40)*100 = -1200 → 判定成「低了 12 个半音 = 弹错」。
 * 也就是说 **每一根弦都永远判错**。
 *
 * 这个错误能潜伏这么久，是因为 App 一直没在真贝斯上测过。
 * 所以现在把换算集中到这一个文件，并加上回归断言（tests/fretboard.test.ts），
 * 用「41.2Hz 的正弦波必须被认成空弦 E」把结论钉死。
 *
 * ============================================================
 * 标准四弦贝斯调弦（EADG）
 * ============================================================
 *   4 弦（最粗）  E1 = MIDI 28 = 41.20 Hz
 *   3 弦          A1 = MIDI 33 = 55.00 Hz
 *   2 弦          D2 = MIDI 38 = 73.42 Hz
 *   1 弦（最细）  G2 = MIDI 43 = 98.00 Hz
 */

/** 弦号：4=最粗的 E 弦，1=最细的 G 弦（和教材写法一致，不是数组下标） */
export type StringNumber = 1 | 2 | 3 | 4;

export type OpenString = {
  midi: number;
  name: string;
  string: StringNumber;
};

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** 四根空弦，从粗到细 */
export const BASS_TUNING: OpenString[] = [
  { midi: 28, name: 'E1', string: 4 },
  { midi: 33, name: 'A1', string: 3 },
  { midi: 38, name: 'D2', string: 2 },
  { midi: 43, name: 'G2', string: 1 },
];

/** 弦号 → 空弦 MIDI */
export const OPEN_MIDI: Record<StringNumber, number> = { 4: 28, 3: 33, 2: 38, 1: 43 };

/** 可弹范围：空弦 E1 到 1 弦 20 品 */
export const MIN_FRET = 0;
export const MAX_FRET = 20;
export const BASS_MIN_MIDI = 28;
export const BASS_MAX_MIDI = 43 + MAX_FRET; // 63

/** MIDI → 音名（如 28 → "E1"） */
export function midiToName(midi: number): string {
  const rounded = Math.round(midi);
  return `${NOTE_NAMES[((rounded % 12) + 12) % 12]}${Math.floor(rounded / 12) - 1}`;
}

/**
 * 音名 → 音级（C=0 … B=11），用于生成器按「调」构音阶。
 *
 * 支持两种写法：
 *   - 升号：'C#' 'F#' …
 *   - 降号：'Db' 'Bb' …（同音异名，教材里两种都会用，不认会静默算成 C）
 * 解析不出来时返回 0 并在控制台留一条警告 —— 不抛异常，
 * 因为课程数据是常量，崩掉整个页面比弹错一个音更糟糕。
 */
export function pitchClassOf(name: string): number {
  const text = (name || '').trim();
  const letter = text.charAt(0).toUpperCase();
  const accidental = text.slice(1);
  const base = NOTE_NAMES.indexOf(letter);
  if (base < 0) return fallback(name);
  if (!accidental) return base;
  if (accidental === '#') return (base + 1) % 12;
  if (accidental === 'b') return (base + 11) % 12;
  return fallback(name);
}

function fallback(name: string): number {
  if (typeof console !== 'undefined') console.warn('[fretboard] 无法解析的音名：', name);
  return 0;
}

export type FretNote = { midi: number; name: string; string: StringNumber; fret: number };

/** 按「弦号 + 品位」生成一个音 */
export function noteAt(string: StringNumber, fret: number): FretNote {
  const midi = OPEN_MIDI[string] + fret;
  return { midi, name: midiToName(midi), string, fret };
}

export type Position = { string: StringNumber; fret: number };

/**
 * 给一个音高找「在指定把位内」的按法。
 *
 * 为什么要限制把位：同一个音高在贝斯上常有 2–3 个按法。
 * 如果生成器图省事每次取最低品，用户就会被迫在同一句里
 * 从 1 品跳到 12 品 —— 手指根本跟不上，练的也不是目标技巧。
 *
 * @param minFret 把位窗口下界（含）
 * @param maxFret 把位窗口上界（含）
 */
export function positionFor(midi: number, minFret = MIN_FRET, maxFret = MAX_FRET): Position | null {
  let best: Position | null = null;
  for (const s of [4, 3, 2, 1] as StringNumber[]) {
    const fret = midi - OPEN_MIDI[s];
    if (fret < minFret || fret > maxFret) continue;
    // 同音高多个按法时，优先「品位更低」的那个（手型更舒展）
    if (!best || fret < best.fret) best = { string: s, fret };
  }
  return best;
}

/** 把一串音高映射成带弦号/品位的音型；找不到按法的音直接跳过（不在可弹范围） */
export function toFretNotes(
  midis: number[],
  minFret = MIN_FRET,
  maxFret = MAX_FRET,
): FretNote[] {
  const out: FretNote[] = [];
  for (const m of midis) {
    const pos = positionFor(m, minFret, maxFret);
    if (!pos) continue;
    out.push({ midi: m, name: midiToName(m), string: pos.string, fret: pos.fret });
  }
  return out;
}

/** 这个音高在贝斯上弹得出来吗 */
export function isPlayable(midi: number): boolean {
  return midi >= BASS_MIN_MIDI && midi <= BASS_MAX_MIDI && positionFor(midi) !== null;
}
