/**
 * 教材驱动的补课（备课产物）。
 *
 * ============================================================
 * 这里每一节课都有出处，页码写在 sourceRef 里
 * ============================================================
 * 三个来源：
 *   ① 调性网格 24 节 ——《伯克利现代吉他教程 第一册》p5–p6 的编排方式
 *      （每调"音阶/合奏/伴奏/右手专项"四件套）+《96条音阶练习》p3–p7 的
 *      「一个调练完 8 条才换调」矩阵。我们取每调 4 件套里的三件能自动生成的：
 *      音阶、根音-五度、八度图形、琶音。
 *   ② Walking Bass 5 节 ——《摸透电贝司》p126–p128 的五步阶梯：
 *      只弹根音 → 加五度 → 换成三度 → R-3-5-7 → 不规则排列。
 *   ③ 布吉乌吉 3 节 ——《跟我学电贝司》p88–p90 的前三种低音型（纯四分单音）。
 *
 * ============================================================
 * 为什么只有这些（没有把 14 种布吉乌吉、30 种摇滚技巧都搬进来）
 * ============================================================
 * 因为引擎是「一拍一个音 + 固定 4/4」：
 *   · 布吉乌吉第 4 种起有双音、第 5 种起有八分音符 → 表达不了；
 *   · 摇滚技巧 30 种绝大多数依赖八分/十六分/三连音/休止 → 表达不了；
 *   · 填充句与模式库同理。
 * 与其把谱子改写成"能塞进引擎"的样子（那就不是教材里的东西了），
 * 不如只做能如实表达的，其余留给"看谱自己练"的引导。
 */
import type { CourseUnit, Lesson } from '../types/bass';
import { isPlayable, midiToName, pitchClassOf, positionFor } from '../services/fretboard';
import {
  buildArpeggioLesson,
  buildOctaveLesson,
  buildRootFifthLesson,
  buildScaleLesson,
  rootMidiAt,
} from '../services/lesson-gen';

type Pattern = Lesson['pattern'];

/** midi 序列 → pattern（与 lesson-gen 内部同一套映射） */
function toPattern(midis: number[], minFret: number, maxFret: number): Pattern {
  const out: Pattern = [];
  for (const midi of midis) {
    const pos = positionFor(midi, minFret, maxFret);
    if (!pos) continue;
    out.push({ midi, name: midiToName(midi), string: pos.string, fret: pos.fret });
  }
  return out;
}

type LinearSpec = {
  id: string;
  unitId: string;
  root: string;
  /** 相对根音的半音偏移，按拍排列 */
  degrees: number[];
  startFret?: number;
  spanFret?: number;
  bpmRange: [number, number];
  title: string;
  summary: string;
  points: string[];
  pitfalls: string[];
  taskTitle: string;
  sourceRef: string;
  stage: Lesson['stage'];
  track: Lesson['track'];
  loops?: number;
  minutes?: number;
};

/** 生成"按拍排列的半音型"课（Walking Bass / 布吉乌吉 都用它） */
function buildLinear(spec: LinearSpec): Lesson | null {
  const startFret = spec.startFret ?? 0;
  const span = spec.spanFret ?? 7;
  const rootMidi = rootMidiAt(pitchClassOf(spec.root), startFret, span);
  if (rootMidi == null) return null;

  const midis = spec.degrees.map((d) => rootMidi + d).filter((m) => isPlayable(m));
  if (midis.length === 0) return null;

  const pattern = toPattern(midis, startFret, startFret + span);
  if (pattern.length === 0) return null;

  return {
    id: spec.id,
    unitId: spec.unitId,
    title: spec.title,
    summary: spec.summary,
    points: spec.points,
    pitfalls: spec.pitfalls,
    taskTitle: spec.taskTitle,
    bpmRange: spec.bpmRange,
    minutes: spec.minutes ?? 5,
    pattern,
    loops: spec.loops ?? 2,
    stage: spec.stage,
    track: spec.track,
    sourceRef: spec.sourceRef,
  };
}

/* ============================================================
 * ① 阶段 2 · 调性网格（6 调 × 4 件套 = 24 节）
 * ============================================================ */

const KEYS: Array<{
  root: string;
  label: string;
  mode: 'major' | 'minor';
  arp: 'major' | 'minor';
}> = [
  { root: 'C', label: 'C 调', mode: 'major', arp: 'major' },
  { root: 'G', label: 'G 调', mode: 'major', arp: 'major' },
  { root: 'F', label: 'F 调', mode: 'major', arp: 'major' },
  { root: 'A', label: 'a 小调', mode: 'minor', arp: 'minor' },
  { root: 'E', label: 'e 小调', mode: 'minor', arp: 'minor' },
  { root: 'D', label: 'd 小调', mode: 'minor', arp: 'minor' },
];

const GRID_REF = '伯克利现代吉他教程 第一册 p5–p6（调性 × 四件套）；96条音阶练习 p3–p7（句型 × 全调）';

function buildKeyGrid(): Lesson[] {
  const out: Lesson[] = [];
  for (const k of KEYS) {
    const slug = k.root.toLowerCase() + (k.mode === 'minor' ? 'm' : '');
    const base = { unitId: 'p2', stage: 2 as const, track: 'main' as const, sourceRef: GRID_REF };

    const scale = buildScaleLesson({
      id: `p2-${slug}-scale`,
      unitId: 'p2',
      root: k.root,
      mode: k.mode,
      startFret: 0,
      descending: true,
    });
    if (scale) {
      out.push({
        ...scale,
        ...base,
        title: `${k.label}音阶（第一把位，上下行）`,
        summary: '一个调的第一件套：先把这一调的音阶在把位里走通，再谈别的。',
        points: [
          '记住主音在第几弦第几品——这是这个调的地基',
          '上下行都要走：下行比上行更容易蒙混过去',
          '弹的时候默念音级（1 2 3 4 5 6 7），不要只记音名',
        ],
        pitfalls: ['上行靠位置、下行靠猜', '换弦时右手提前松开，出现断音'],
      });
    }

    const rf = buildRootFifthLesson({ id: `p2-${slug}-root5`, unitId: 'p2', root: k.root, startFret: 0 });
    if (rf) {
      out.push({
        ...rf,
        ...base,
        title: `${k.label}根音-五度`,
        summary: '第二件套：根音与五度是这个调最稳的伴奏骨架。',
        points: ['绝大多数歌的贝斯线，一半以上是根音与五度', '五度按不实会听起来"偏低半个音"'],
        pitfalls: ['为了快而提前松开根音，两个音叠在一起响', '只弹根音不换弦，右手变得僵'],
      });
    }

    const oct = buildOctaveLesson({ id: `p2-${slug}-oct`, unitId: 'p2', root: k.root, startFret: 0 });
    if (oct) {
      out.push({
        ...oct,
        ...base,
        title: `${k.label}八度图形`,
        summary: '第三件套：根音与高八度来回，练定位与换弦。',
        points: [
          '八度就是频率翻倍，指板上这个音上下各有一个',
          '这条练稳后把手型整体平移，就换成了别的调',
        ],
        pitfalls: ['八度按不实，一拨就成闷音', '手腕僵住只靠手指够八度'],
      });
    }

    const arp = buildArpeggioLesson({
      id: `p2-${slug}-arp`,
      unitId: 'p2',
      root: k.root,
      type: k.arp,
      startFret: 0,
    });
    if (arp) {
      out.push({
        ...arp,
        ...base,
        title: `${k.label}三和弦琶音`,
        summary: '第四件套：和弦音上下行，为即兴与编配打底。',
        points: ['三和弦是根音 + 三度 + 五度，三度决定大小', '琶音练熟了，伴奏就不再只有根音'],
        pitfalls: ['把三度弹成二度（按错一品）', '上行快下行慢，节奏不匀'],
      });
    }
  }
  return out;
}

/* ============================================================
 * ② 阶段 5 · Walking Bass 五步（摸透电贝司 p126–p128）
 * ============================================================ */

const WALK_REF = '摸透电贝司 p126–p128（Walking Bass 五步阶梯）';

function buildWalking(): Lesson[] {
  const common = {
    unitId: 'pw',
    root: 'C',
    stage: 5 as const,
    track: 'main' as const,
    sourceRef: WALK_REF,
  };
  const specs: LinearSpec[] = [
    {
      ...common,
      id: 'pw-1-root',
      degrees: [0, 0, 0, 0],
      bpmRange: [50, 70],
      title: '走低音 ① 只弹根音',
      summary: '教材的第一步：先只弹根音，把和弦进行记熟。',
      points: [
        '教材原本是"每小节只弹一次根音"，App 没有休止符，改成每拍一次来练稳',
        '这一步的目标不是好听，是"不假思索地找到根音"',
      ],
      pitfalls: ['一上来就加装饰音，根音反而找不准'],
      taskTitle: 'C 根音四分',
    },
    {
      ...common,
      id: 'pw-2-fifth',
      degrees: [0, 7, 0, 7],
      bpmRange: [50, 70],
      title: '走低音 ② 加五度',
      summary: '第二步：在第 3 拍加五度，线条立刻有了方向。',
      points: ['根音与五度是走低音最稳的两块砖', '第 1 拍必须是根音——这是"和声的地基"'],
      pitfalls: ['五度位置靠猜，导致换把位时断掉'],
      taskTitle: 'C 根五根五',
    },
    {
      ...common,
      id: 'pw-3-third',
      degrees: [0, 4, 0, 4],
      bpmRange: [50, 70],
      title: '走低音 ③ 换成三度',
      summary: '第三步：把五度换成三度，和声色彩更明确。',
      points: ['三度决定和弦是大是小', '大小三度只差一品，容易按错'],
      pitfalls: ['把大三度按成小三度，听起来"调变了"'],
      taskTitle: 'C 根三根三',
    },
    {
      ...common,
      id: 'pw-4-arpeggio',
      degrees: [0, 4, 7, 11],
      bpmRange: [45, 65],
      title: '走低音 ④ R-3-5-7 上行',
      summary: '第四步：一拍一个和弦音，构成完整的走低音句子。',
      points: ['R-3-5-7 是上行，反过来 R-7-5-3 是下行', '这一步开始要求"每个音都落在拍上"'],
      pitfalls: ['七度找不准，句子结尾发虚'],
      taskTitle: 'C 走低音上行',
    },
    {
      ...common,
      id: 'pw-5-free',
      degrees: [0, 7, 4, 11],
      bpmRange: [45, 65],
      title: '走低音 ⑤ 不规则排列',
      summary: '第五步：和弦音不按顺序，练"移位不断、不抢拍"。',
      points: ['教材原话：移位要尽量平顺，音不断、不脱拍', '可以用滑音或空弦来争取时间'],
      pitfalls: ['为了换把位而抢拍', '手型散了，落点全靠找'],
      taskTitle: 'C 走低音自由',
    },
  ];

  const out: Lesson[] = [];
  for (const s of specs) {
    const l = buildLinear(s);
    if (l) out.push(l);
  }
  return out;
}

/* ============================================================
 * ③ 阶段 5 · 布吉乌吉前三种（跟我学电贝司 p88–p90）
 * ============================================================ */

const BOOGIE_REF = '跟我学电贝司 p88–p90（布吉乌吉第 1–3 种低音型）';

function buildBoogie(): Lesson[] {
  const common = {
    unitId: 'pbg',
    root: 'C',
    stage: 5 as const,
    // 布吉乌吉是 blues 的低音型，属于风格分支：不计入主线进度（见 docs/备课与课程输入.md）
    track: 'style' as const,
    sourceRef: BOOGIE_REF,
  };
  const specs: LinearSpec[] = [
    {
      ...common,
      id: 'pbg-1-five',
      degrees: [0, 2, 4, 5, 7, 5, 4, 2],
      bpmRange: [60, 90],
      title: '布吉乌吉 ① 大调前五音（1 2 3 4 | 5 4 3 2）',
      summary: '教材第一种：用大调音阶里该和弦的前五个音，上下行。',
      points: ['两小节一条，第一小节上行、第二小节下行', '教材要求先背下来，再换速度与力度练'],
      pitfalls: ['第 4 音到第 5 音是大二度，容易少弹一格'],
      taskTitle: '布吉 1-2-3-4-5',
      loops: 2,
    },
    {
      ...common,
      id: 'pbg-2-chord',
      degrees: [0, 4, 7, 4],
      bpmRange: [60, 90],
      title: '布吉乌吉 ② 和弦音（1 3 5 3）',
      summary: '教材第二种：只用和弦音，反复。',
      points: ['这是最"稳"的一种，适合当热身', '教材建议反复时换力度（f / p）练'],
      pitfalls: ['四个音一样重，听起来像节拍器'],
      taskTitle: '布吉 1-3-5-3',
    },
    {
      ...common,
      id: 'pbg-3-blue',
      degrees: [0, 3, 3, 7],
      bpmRange: [55, 85],
      title: '布吉乌吉 ③ 加蓝调三音（1 ♭3 ♭3 5）',
      summary: '教材第三种：和弦音加蓝调三音，味道一下就出来了。',
      points: ['♭3 与 3 是并存的（蓝调三音的定义），这条只用 ♭3', '♭3 比 3 低一品，别按错'],
      pitfalls: ['把 ♭3 弹成 3，整条变成大调味'],
      taskTitle: '布吉 1-b3-b3-5',
    },
  ];

  const out: Lesson[] = [];
  for (const s of specs) {
    const l = buildLinear(s);
    if (l) out.push(l);
  }
  return out;
}

/* ============================================================
 * ④ 阶段 4 · 同调第二把位（6 节）
 * ============================================================ */

const POS_REF = '摸透电贝司 p28（每个调至少两种把位）；伯克利一册 p7–p20（把位扩展）';

function buildSecondPosition(): Lesson[] {
  const out: Lesson[] = [];
  for (const k of KEYS) {
    const slug = k.root.toLowerCase() + (k.mode === 'minor' ? 'm' : '');
    const meta = {
      unitId: 'p4',
      stage: 4 as const,
      track: 'main' as const,
      sourceRef: POS_REF,
      keyPc: pitchClassOf(k.root),
    };

    // ① 音阶
    const scale = buildScaleLesson({
      id: `p4-${slug}-scale-5`,
      unitId: 'p4',
      root: k.root,
      mode: k.mode,
      startFret: 5,
      descending: true,
    });
    if (scale) {
      out.push({
        ...scale,
        ...meta,
        title: `${k.label}音阶·第二把位（5 品起）`,
        summary: '同一个调换到 5 品起弹：音没变，位置变了，手指要重新找。',
        points: [
          '把位编号的约定：食指在第几品，就是第几把位',
          '先慢速换把，换的时候音不能断、不能脱拍',
          '能把第一把位与第二把位连起来，才算真的记住这个调',
        ],
        pitfalls: ['换把时手一起抬起来，导致中间空一拍', '把第二把位当成另一条音阶来背，而不是同一个调的位置'],
      });
    }

    // ② 根音-五度
    const rf = buildRootFifthLesson({ id: `p4-${slug}-root5-5`, unitId: 'p4', root: k.root, startFret: 5 });
    if (rf) {
      out.push({
        ...rf,
        ...meta,
        title: `${k.label}根音-五度·第二把位`,
        summary: '同一个调的伴奏骨架，换到 5 品起再走一遍。',
        points: ['音名没变、位置变了——这才能证明你记的是音，不是手的位置'],
        pitfalls: ['沿用第一把位的指型，按出一堆错音'],
      });
    }

    // ③ 八度图形
    const oct = buildOctaveLesson({ id: `p4-${slug}-oct-5`, unitId: 'p4', root: k.root, startFret: 5 });
    if (oct) {
      out.push({
        ...oct,
        ...meta,
        title: `${k.label}八度图形·第二把位`,
        summary: '八度手型整体平移到 5 品，练换位置后还能找到八度。',
        points: ['八度手型是可移动的：换根音就是整体平移'],
        pitfalls: ['手的跨度没变，但按的位置偏了一品'],
      });
    }

    // ④ 三和弦琶音
    const arp = buildArpeggioLesson({
      id: `p4-${slug}-arp-5`,
      unitId: 'p4',
      root: k.root,
      type: k.arp,
      startFret: 5,
    });
    if (arp) {
      out.push({
        ...arp,
        ...meta,
        title: `${k.label}三和弦琶音·第二把位`,
        summary: '和弦音换到高把位再走一遍，为高把位伴奏打底。',
        points: ['高把位的三度更密，按错一品就变成二度'],
        pitfalls: ['把位高、弦更细，右手容易拨空'],
      });
    }
  }
  return out;
}

/** 三个新单元，追加到课程表末尾（不改动原有 8 个单元） */
export function buildPathUnits(): CourseUnit[] {
  const grid = buildKeyGrid();
  const walk = buildWalking();
  const boogie = buildBoogie();
  const positions = buildSecondPosition();

  const units: CourseUnit[] = [];
  if (grid.length > 0) {
    units.push({
      id: 'p2',
      title: '调性网格（六调）',
      blurb: '每个调四件套：音阶、根音五度、八度、琶音。练完一个调再换下一个。',
      lessons: grid,
    });
  }
  if (walk.length > 0) {
    units.push({
      id: 'pw',
      title: '走低音五步',
      blurb: '从只弹根音到一拍一个和弦音，走低音的入门阶梯。',
      lessons: walk,
    });
  }
  if (positions.length > 0) {
    units.push({
      id: 'p4',
      title: '第二把位（五品起）',
      blurb: '每个调的四件套换到 5 品起再走一遍，练换把不断音。',
      lessons: positions,
    });
  }
  if (boogie.length > 0) {
    units.push({
      id: 'pbg',
      title: '布吉乌吉（三种）',
      blurb: '布鲁斯最常用的低音型，先练能弹的这三种。',
      lessons: boogie,
    });
  }
  return units;
}
