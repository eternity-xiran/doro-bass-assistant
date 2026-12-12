/**
 * 练习生成器：把「音阶 / 琶音 / 根音-五度」这三类基本功，按调与把位生成成 Lesson。
 *
 * ============================================================
 * 为什么不"收集谱子"而要"生成练习"
 * ============================================================
 *   1. 版权：网上能直接拿来用的贝斯谱几乎都有版权。公有领域的古典曲可行，
 *      但数量少、难度也不适合新手。音阶琶音是"乐理"不是"作品"，没有版权问题。
 *   2. 规模：12 个调 × 5 种音阶 × 5 个把位 = 300 节，写死做不到。
 *   3. 适配：以后可以按用户的 noteResults 选出错最多的音型，这是死谱子做不到的。
 *
 * ============================================================
 * 一个必须知道的引擎约束
 * ============================================================
 *   当前练习引擎是「**一拍一个音**」（见 practice-engine: `beatIdx % pattern.length`），
 *   所以 pattern 数组里每一项 = 一拍。这带来两个限制：
 *     - 表达不了十六分音符、附点、延音（需要引擎支持时值）
 *     - 表达不了休止（休止会被当成"该弹没弹"记 missed）
 *   所以这里只生成"每拍一个音"的音型；要练时值必须先改引擎。
 */

import type { CourseUnit, Lesson } from '../types/bass';
import {
  MIN_FRET,
  OPEN_MIDI,
  isPlayable,
  midiToName,
  pitchClassOf,
  positionFor,
  type FretNote,
  type StringNumber,
} from './fretboard';

/** 音阶：相对主音的半音偏移（含高八度） */
export const SCALE_MODES = {
  major: { name: '大调', intervals: [0, 2, 4, 5, 7, 9, 11, 12] },
  minor: { name: '自然小调', intervals: [0, 2, 3, 5, 7, 8, 10, 12] },
  minorPentatonic: { name: '小调五声', intervals: [0, 3, 5, 7, 10, 12] },
  majorPentatonic: { name: '大调五声', intervals: [0, 2, 4, 7, 9, 12] },
  blues: { name: '布鲁斯', intervals: [0, 3, 5, 6, 7, 10, 12] },
  /*
   * 以下四种调式按《流行与爵士和声学（基础）》p54–55 的写法定义：
   * 都写成「大调基础上升降某几级」，所以直接用绝对音程列出来，
   * 与另抄一套全半结构等价，但不容易抄错。
   */
  dorian: { name: '多利亚', intervals: [0, 2, 3, 5, 7, 9, 10, 12] },
  phrygian: { name: '弗里吉亚', intervals: [0, 1, 3, 5, 7, 8, 10, 12] },
  lydian: { name: '利底亚', intervals: [0, 2, 4, 6, 7, 9, 11, 12] },
  mixolydian: { name: '混合利底亚', intervals: [0, 2, 4, 5, 7, 9, 10, 12] },
} as const;

export type ScaleMode = keyof typeof SCALE_MODES;

/** 琶音：和弦音相对根音的半音偏移（含高八度） */
export const ARPEGGIOS = {
  major: { name: '大三和弦', intervals: [0, 4, 7, 12] },
  minor: { name: '小三和弦', intervals: [0, 3, 7, 12] },
  dom7: { name: '属七和弦', intervals: [0, 4, 7, 10, 12] },
  min7: { name: '小七和弦', intervals: [0, 3, 7, 10, 12] },
  /* 半减与减七的差别在 7 度（小七度 vs 减七度），必须分开（摸透电贝司 p59–61） */
  min7b5: { name: '半减七和弦', intervals: [0, 3, 6, 10, 12] },
  dim7: { name: '减七和弦', intervals: [0, 3, 6, 9, 12] },
} as const;

export type ArpeggioType = keyof typeof ARPEGGIOS;

/**
 * 在指定把位里找主音。
 *
 * @param spanFret 窗口宽度。调用方一律传生成时用的那个 span（音阶/琶音都是 7），
 *                 默认值 4 只是兜底 —— 两者不一致会导致「根音在窗口外、
 *                 音阶被截断成三个音」这种不报错的错误。
 *
 * 思路：从最粗的弦开始试，找一个「空弦 + 起始品」正好等于目标音级的位置。
 * 找不到就往下移一品（0..11 内必有一解，因为一个八度含全部 12 个音级）。
 */
export function rootMidiAt(rootPc: number, startFret: number, spanFret = 4): number | null {
  /*
   * 目标是「窗口内最低的那个主音」。
   *
   * 【为什么不能取第一个匹配到的】
   *   最初的实现按「偏移量 0..11 × 弦 4..1」遍历，G 大调在 offset=0 时
   *   就命中了 1 弦 0 品（G2, midi 43）——那是最细的弦。
   *   从 43 往上一个八度要到 55（1 弦 12 品），早已出了把位窗口，
   *   于是音阶被截断成 3 个音、全挤在一根弦上。
   *
   *   取最低的那个（G1, 4 弦 3 品, midi 31）才能让音阶自然跨弦上行，
   *   这也是教材里的标准按法。
   */
  let best: number | null = null;
  for (let offset = 0; offset <= spanFret; offset += 1) {
    const fret = startFret + offset;
    for (const s of [4, 3, 2, 1] as StringNumber[]) {
      const midi = OPEN_MIDI[s] + fret;
      if (((midi % 12) + 12) % 12 !== rootPc) continue;
      if (!isPlayable(midi)) continue;
      if (best == null || midi < best) best = midi;
    }
  }
  return best;
}

/** 把「主音 + 音程列表」展开成 midi 序列 */
export function intervalsToMidis(rootMidi: number, intervals: readonly number[]): number[] {
  return intervals.map((i) => rootMidi + i).filter((m) => isPlayable(m));
}

/** 加一个下行回程：上行 + 下行（去掉首尾重复），练音阶时更完整 */
export function withDescending(midis: number[]): number[] {
  if (midis.length < 2) return midis;
  return [...midis, ...midis.slice(0, -1).reverse()];
}

/**
 * 把 midi 序列映射成音型；映射不了的音（超出把位窗口）会被跳过，
 * 但**跳过会让 pattern 变短**，所以生成后要检查长度是否符合预期。
 */
function toPattern(midis: number[], minFret: number, maxFret: number): Lesson['pattern'] {
  const out: Lesson['pattern'] = [];
  for (const midi of midis) {
    const pos = positionFor(midi, minFret, maxFret);
    if (!pos) continue;
    const note: FretNote = {
      midi,
      name: midiToName(midi),
      string: pos.string,
      fret: pos.fret,
    };
    out.push(note);
  }
  return out;
}

export type BuildScaleOptions = {
  id: string;
  unitId: string;
  /** 主音音名，如 "E" "A" "C#" */
  root: string;
  mode: ScaleMode;
  /** 把位起始品（0 = 空弦把位） */
  startFret: number;
  /** 把位宽度（默认 7 品：一个八度从 D 弦空弦起要走到 1 弦 7 品，4 品装不下） */
  spanFret?: number;
  bpmRange?: [number, number];
  loops?: number;
  /** 是否加下行回程 */
  descending?: boolean;
};

/** 生成一节音阶练习 */
export function buildScaleLesson(opts: BuildScaleOptions): Lesson | null {
  const mode = SCALE_MODES[opts.mode];
  const rootPc = pitchClassOf(opts.root);
  // 先定窗口，再在窗口里找主音：否则会出现「根音在窗口外、音阶被截断」
  const span = opts.spanFret ?? 7;
  const rootMidi = rootMidiAt(rootPc, opts.startFret, span);
  if (rootMidi == null) return null;

  const ascending = intervalsToMidis(rootMidi, mode.intervals);
  const midis = opts.descending ? withDescending(ascending) : ascending;
  const pattern = toPattern(midis, opts.startFret, opts.startFret + span);
  // 一个音都没生成出来说明把位选错了（比如起始品太高）
  if (pattern.length === 0) return null;

  const rootName = midiToName(rootMidi);
  const positionText = opts.startFret === 0 ? '空弦把位' : `第 ${opts.startFret} 品把位`;

  return {
    id: opts.id,
    unitId: opts.unitId,
    title: `${rootName} ${mode.name}音阶（${positionText}）`,
    summary: `在 ${positionText}里弹 ${rootName} ${mode.name}，每拍一个音，先慢速把音弹准再提速。`,
    points: [
      `主音 ${rootName} 落在 ${describeRootPosition(rootMidi, opts.startFret, opts.startFret + span)}`,
      '左手：一指一品，手指尽量贴近指板，不要抬太高',
      '右手：食指/中指交替，每个音力度一致',
      '先用 60 BPM，连续两遍不出错再加速 5 BPM',
    ],
    pitfalls: [
      '换弦时手指提前松开，导致音断掉',
      '为了跟上节拍而抢拍——宁可放慢速度，也不要追节拍器',
      '按弦位置太靠后（品丝之间偏左），音会发闷',
    ],
    taskTitle: `${rootName} ${mode.name}音阶`,
    bpmRange: opts.bpmRange ?? [60, 90],
    minutes: 8,
    pattern,
    loops: opts.loops ?? 2,
  };
}

export type BuildArpeggioOptions = {
  id: string;
  unitId: string;
  root: string;
  type: ArpeggioType;
  startFret: number;
  spanFret?: number;
  bpmRange?: [number, number];
  loops?: number;
};

/** 生成一节琶音练习（和弦音上下行） */
export function buildArpeggioLesson(opts: BuildArpeggioOptions): Lesson | null {
  const chord = ARPEGGIOS[opts.type];
  const rootPc = pitchClassOf(opts.root);
  const span = opts.spanFret ?? 7;
  const rootMidi = rootMidiAt(rootPc, opts.startFret, span);
  if (rootMidi == null) return null;

  const midis = withDescending(intervalsToMidis(rootMidi, chord.intervals));
  const pattern = toPattern(midis, opts.startFret, opts.startFret + span);
  if (pattern.length === 0) return null;

  const rootName = midiToName(rootMidi);

  return {
    id: opts.id,
    unitId: opts.unitId,
    title: `${rootName} ${chord.name}琶音`,
    summary: `把 ${rootName} ${chord.name} 的音从低到高再回到低，练换弦与音程感。`,
    points: [
      '琶音是很多 bass line 的骨架，弹熟了即兴时手指会自动找到和弦音',
      '上行时注意最后一个音（高八度）不要弹重',
      '下行回程最容易出错，慢下来单独练',
    ],
    pitfalls: [
      '跨弦时拨片/手指蹭到相邻弦，出现杂音',
      '只记指型不记音名，换个调就找不到',
    ],
    taskTitle: `${rootName} ${chord.name}琶音`,
    bpmRange: opts.bpmRange ?? [55, 85],
    minutes: 8,
    pattern,
    loops: opts.loops ?? 2,
  };
}

export type BuildRootFifthOptions = {
  id: string;
  unitId: string;
  root: string;
  startFret: number;
  bpmRange?: [number, number];
  loops?: number;
};

/**
 * 生成「根音 - 五度 - 八度」交替练习。
 *
 * 为什么练这个：bass 最常见的职责是"稳住根音"。
 * 根音与五度的交替能同时练到 换弦、音程记忆、右手稳定。
 */
export function buildRootFifthLesson(opts: BuildRootFifthOptions): Lesson | null {
  const rootPc = pitchClassOf(opts.root);
  const rootMidi = rootMidiAt(rootPc, opts.startFret, 7);
  if (rootMidi == null) return null;

  const fifth = rootMidi + 7;
  const octave = rootMidi + 12;
  const cycle = [rootMidi, fifth, rootMidi, octave].filter((m) => isPlayable(m));
  if (cycle.length < 2) return null;

  // 一遍循环 = 4 拍，重复 4 次
  const midis: number[] = [];
  for (let i = 0; i < 4; i += 1) midis.push(...cycle);

  const pattern = toPattern(midis, opts.startFret, opts.startFret + 7);
  if (pattern.length === 0) return null;

  const rootName = midiToName(rootMidi);

  return {
    id: opts.id,
    unitId: opts.unitId,
    title: `${rootName} 根音-五度-八度`,
    summary: '在一根弦附近来回跳三个音，练换弦准确度和右手的稳定。',
    points: [
      '这根弦上的三个音（根音、五度、八度）是最常用的伴奏材料',
      '先保证每个音都"干净"（没有蹭弦声），再谈速度',
      '闭眼弹一遍：如果还能弹对，说明手指记住了位置',
    ],
    pitfalls: [
      '五度音按不到位，听起来像"半音偏低的音"',
      '为了跳得快而提前松开前一个音',
    ],
    taskTitle: `${rootName} 根音五度`,
    bpmRange: opts.bpmRange ?? [60, 90],
    minutes: 6,
    pattern,
    loops: opts.loops ?? 2,
  };
}

export type BuildOctaveOptions = {
  id: string;
  unitId: string;
  /** 主音音名，如 "E" "A" "C#" */
  root: string;
  /** 把位起始品 */
  startFret: number;
  bpmRange?: [number, number];
  loops?: number;
};

/**
 * 八度图形练习：根音与高八度来回。
 *
 * 【依据】《轻松自学电贝司》下篇第六课「来了一些图形」(p66)：
 * 「需知道最重要的图形就是八度……每个音的上面或下面（或两者）都有一个八度」
 * 谱例 37「Easy Octave」1=G ♩=126 就是根音与八度的交替。
 *
 * 【为什么值得单独成一课】它只用两个音，却同时练到三件事：
 * 左手在同一根弦（或相邻弦）上精确定位、右手跨弦/换弦的稳定、
 * 以及对"八度=频率翻倍"这件事的听觉记忆。比三音以上的句子更适合入门。
 */
export function buildOctaveLesson(opts: BuildOctaveOptions): Lesson | null {
  const rootPc = pitchClassOf(opts.root);
  const rootMidi = rootMidiAt(rootPc, opts.startFret, 7);
  if (rootMidi == null) return null;

  const upper = rootMidi + 12;
  if (!isPlayable(upper)) return null;

  // 一拍一个音：根、八度、根、八度
  const cycle = [rootMidi, upper, rootMidi, upper];
  const midis: number[] = [];
  for (let i = 0; i < 4; i += 1) midis.push(...cycle);

  const pattern = toPattern(midis, opts.startFret, opts.startFret + 7);
  if (pattern.length === 0) return null;

  const rootName = midiToName(rootMidi);

  return {
    id: opts.id,
    unitId: opts.unitId,
    title: `${rootName} 八度图形`,
    summary: '根音与高八度来回，只两个音，却把左手定位和右手换弦一起练了。',
    points: [
      '八度就是这个音高一个八度（频率翻倍），指板上"上下各有一个"',
      '先把两个音都按实：八度按不实听起来会"发闷"',
      '这条练稳了，再把手型整体上下移动，就换成了别的调（图形可移动）',
    ],
    pitfalls: [
      '八度按不实，右手一拨就成了闷音',
      '手腕僵住不动，只靠手指够八度',
      '为了快而提前松开根音，两个音叠在一起响',
    ],
    taskTitle: `${rootName} 八度`,
    bpmRange: opts.bpmRange ?? [60, 90],
    minutes: 5,
    pattern,
    loops: opts.loops ?? 2,
  };
}

/** 描述主音落在哪根弦的几品，用于课程讲解文案 */
function describeRootPosition(rootMidi: number, minFret: number, maxFret: number): string {
  const pos = positionFor(rootMidi, minFret, maxFret) ?? positionFor(rootMidi, MIN_FRET, 20);
  if (!pos) return '指板上';
  return `${pos.string} 弦 ${pos.fret} 品`;
}

/**
 * 生成「进阶基本功」单元。
 *
 * 全部由代码产出，没有版权问题；调与把位可以按需要继续加。
 */
export function generateBasicUnits(): CourseUnit[] {
  const unitId = 'gen-basics';

  const specs: Array<{ root: string; mode: ScaleMode; fret: number }> = [
    { root: 'E', mode: 'minorPentatonic', fret: 0 },
    { root: 'A', mode: 'minorPentatonic', fret: 0 },
    { root: 'G', mode: 'major', fret: 0 },
    { root: 'C', mode: 'major', fret: 5 },
    { root: 'E', mode: 'blues', fret: 0 },
    { root: 'A', mode: 'blues', fret: 0 },
  ];

  const lessons: Lesson[] = [];
  specs.forEach((spec, i) => {
    const lesson = buildScaleLesson({
      id: `gen-scale-${spec.root.toLowerCase()}-${spec.mode}-${spec.fret}`,
      unitId,
      root: spec.root,
      mode: spec.mode,
      startFret: spec.fret,
      descending: true,
      bpmRange: i < 2 ? [55, 75] : [60, 90],
      loops: 2,
    });
    if (lesson) lessons.push(lesson);
  });

  const arps: Array<{ root: string; type: ArpeggioType; fret: number }> = [
    { root: 'E', type: 'major', fret: 0 },
    { root: 'A', type: 'minor', fret: 0 },
    { root: 'G', type: 'dom7', fret: 0 },
  ];
  arps.forEach((spec) => {
    const lesson = buildArpeggioLesson({
      id: `gen-arp-${spec.root.toLowerCase()}-${spec.type}-${spec.fret}`,
      unitId,
      root: spec.root,
      type: spec.type,
      startFret: spec.fret,
    });
    if (lesson) lessons.push(lesson);
  });

  const roots: Array<{ root: string; fret: number }> = [
    { root: 'E', fret: 0 },
    { root: 'A', fret: 0 },
  ];
  roots.forEach((spec) => {
    const lesson = buildRootFifthLesson({
      id: `gen-rf-${spec.root.toLowerCase()}-${spec.fret}`,
      unitId,
      root: spec.root,
      startFret: spec.fret,
    });
    if (lesson) lessons.push(lesson);
  });

  return [
    {
      id: unitId,
      title: '基本功生成练习',
      blurb: '音阶 · 琶音 · 根音五度，按调与把位自动生成，可以反复练',
      lessons,
    },
  ];
}
