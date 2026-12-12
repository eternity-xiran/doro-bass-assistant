/**
 * AI 贝斯线生成：提示词 + 请求组装 + 回复解析（纯逻辑）。
 *
 * ============================================================
 * 为什么这一层里不出现 aiChat
 * ============================================================
 * `aiChat` 会经 `config → storage → expo-secure-store`，在 Node 里 import 就挂。
 * 所以这里只做「怎么问」和「怎么读」，真正发请求留给上层（`bassline-run.ts`）。
 * 好处是这一层可以在断言里跑：提示词拼得对不对、模型乱回时守不守得住，
 * 都能在没有任何网络与原生模块的情况下验证。
 *
 * ============================================================
 * 两条设计选择
 * ============================================================
 * ① **把可选音直接列给它看。** 与其事后校验"跑没跑调"，不如请求时就把
 *    允许的 MIDI 编号列全。实测里模型对"给你一个具体集合"的遵守程度，
 *    明显高于"请用 C 小调五声音阶"这种抽象描述。
 * ② **首拍必须是根音、一拍一音写进提示词。** 这两条最常被违反，
 *    写进提示词能把重试率降下来；但它们仍然要在校验层再挡一次——
 *    提示词是"尽量"，校验层是"必须"。
 */
import { positionFor } from '../fretboard';
import type { FretNote } from '../fretboard';
import { styleBiasForPrompt } from '../style-prefs';
import { midiToName } from '../fretboard';
import { extractBasslineCandidates, validateBassline } from './bassline-validate';
import { extractJsonObject } from './json';

/** 生成目标 */
export type BasslineSpec = {
  /** 根音音级 0–11（C = 0） */
  rootPc: number;
  /** 小节数；每小节 4 拍、每拍 1 音 */
  bars: number;
  /** 把位窗口下界 */
  startFret: number;
  /** 把位窗口跨度，默认 7 品 */
  spanFret?: number;
  /** 速度，只写进提示词做参考，不影响校验 */
  bpm?: number;
  /**
   * 风格倾向（可选）。
   *
   * 只影响提示词里的一句「倾向说明」，**不改变允许音级与节奏**。
   * 调用方必须先判断命中率够不够（style-prefs.shouldApplyStyle），
   * 不够就别传——先保证弹得下来，再谈像不像。
   */
  style?: 'blues' | 'rock' | 'pop';
};

/** 小三度五声音阶（相对根音的半音数）：根、小三度、四度、五度、小七度 */
const MINOR_PENTATONIC = [0, 3, 5, 7, 10] as const;

/**
 * 蓝调音阶：小调五声 + b5（《摸透电贝司》p71、《跟我学电贝司》p84 的对照表）。
 *
 * 【为什么要单独一套】以前所有练习都用小调五声，生成蓝调时缺了 b5，
 * 那个音正是「布鲁斯味」的来源之一；少了它，线条会偏成普通小调。
 */
const BLUES_SCALE = [0, 3, 5, 6, 7, 10] as const;

/** 基于根音算出允许的音级集合 */
export function allowedPcsFor(rootPc: number, style?: 'blues' | 'rock' | 'pop'): number[] {
  const root = ((Math.round(rootPc) % 12) + 12) % 12;
  const scale = style === 'blues' ? BLUES_SCALE : MINOR_PENTATONIC;
  return scale.map((s) => (root + s) % 12);
}

/**
 * 在当前把位窗口内、属于允许音级的全部可弹 MIDI。
 *
 * 这是提示词里要列给模型看的集合：它照着挑，就不会跑到音阶外，
 * 也不会挑到窗口外按不出来的音。
 */
export function allowedMidisFor(spec: BasslineSpec): number[] {
  const span = Math.max(1, Math.floor(spec.spanFret ?? 7));
  const lo = Math.max(0, Math.floor(spec.startFret));
  const hi = lo + span;
  const pcs = new Set(allowedPcsFor(spec.rootPc, spec.style));
  const out: number[] = [];
  for (let midi = 28; midi <= 63; midi += 1) {
    if (!pcs.has(((midi % 12) + 12) % 12)) continue;
    if (positionFor(midi, lo, hi)) out.push(midi);
  }
  return out;
}

export const BASSLINE_GEN_SYSTEM_PROMPT = `你是一位电贝斯编曲助手，为初学者生成单声部贝斯线练习。

硬性要求（必须全部满足）：
1. 只输出一个 JSON 对象，不要任何解释、不要 Markdown 代码围栏。
2. 格式固定为 {"notes":[{"midi":33},{"midi":33},...]}，每个元素只有 midi 一个字段。
3. 音符总数必须等于「小节数 × 4」，一拍一个音，不要写休止、不要写连音。
4. 第一个音必须是根音。
5. 每个 midi 必须来自用户给出的「可用音符」列表，不得自创。
6. 相邻音的音程尽量不超过七度；整句至少出现三次根音。

音乐性建议（不是硬性）：
- 以根音与五度交替为骨架，偶尔用四度或小七度做经过音；
- 每两拍换一次音高，避免同一个音连敲四拍；
- 第 1 拍与第 3 拍落在根音或五度上，听起来更稳。`;

/** 组装要给模型看的那段用户消息 */
export function buildBasslineUserMessage(spec: BasslineSpec): string {
  const styleLine = styleBiasForPrompt(spec.style);
  const root = ((Math.round(spec.rootPc) % 12) + 12) % 12;
  const bars = Math.max(1, Math.floor(spec.bars));
  const span = Math.max(1, Math.floor(spec.spanFret ?? 7));
  const midis = allowedMidisFor(spec);
  const naming = midis.map((m) => `${m}(${midiToName(m)})`).join('、');

  // 根音在当前窗口内的最低一个音：直接给它当成第 1 个音，
  // 比反复强调"首拍必须是根音"有效——实测里模型会照着示例抄结构。
  const rootMidi = midis.find((m) => ((m % 12) + 12) % 12 === root);
  const head = rootMidi === undefined ? '' : String(rootMidi);

  return [
    `调：以音级 ${root} 为根音的小调五声音阶`,
    `小节数：${bars}（共 ${bars * 4} 个音，一拍一个）`,
    `把位：${spec.startFret} 到 ${spec.startFret + span} 品`,
    spec.bpm ? `速度参考：${spec.bpm} BPM` : '',
    styleLine,
    `可用音符（midi(音名)）：${naming}`,
    rootMidi === undefined
      ? `根音在该把位窗口内弹不出来，请从可用音符里选最接近的。`
      : `第 1 个音必须是 ${rootMidi}（根音）。`,
    head
      ? `照这个结构输出（第 1 个音已替你写好）：{"notes":[{"midi":${head}},{"midi":……},……]}`
      : '',
    '只输出 JSON，不要解释。',
  ]
    .filter(Boolean)
    .join('\n');
}

export type BasslinePick =
  | { ok: true; notes: FretNote[] }
  | { ok: false; code: string; message: string };

/**
 * 把模型回复变成可用的音符。
 *
 * 容忍三种常见包装（纯对象 / ```json 围栏 / {notes:[...]}），
 * 但**不做任何放宽**：取到候选后一律交给 `validateBassline` 判定。
 */
export function pickBassline(reply: string, spec: BasslineSpec): BasslinePick {
  const obj = extractJsonObject(reply);

  // 模型有时候直接回一个裸数组 `[...]`。extractJsonObject 只认对象，
  // 这种情况不能判成"无法解析"——它其实给了完整数据，只是少了外层包装。
  let candidates = obj ? extractBasslineCandidates(obj) : null;
  if (candidates == null) candidates = extractJsonArray(reply);

  if (candidates == null) {
    return {
      ok: false,
      code: obj ? 'no_notes' : 'unparsable',
      message: obj ? 'JSON 里没有 notes 数组' : '回复里没有可解析的 JSON',
    };
  }
  const span = Math.max(1, Math.floor(spec.spanFret ?? 7));
  const result = validateBassline(candidates, {
    rootPc: spec.rootPc,
    bars: spec.bars,
    startFret: spec.startFret,
    spanFret: span,
    allowedPcs: allowedPcsFor(spec.rootPc, spec.style),
  });
  if (!result.ok) {
    return { ok: false, code: result.code, message: result.message };
  }
  return { ok: true, notes: result.notes };
}

/** 从文本里抠出第一个完整的 JSON 数组（裸数组回复的兜底） */
function extractJsonArray(text: string): unknown[] | null {
  const start = text.indexOf('[');
  if (start < 0) return null;
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '[') depth += 1;
    else if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        try {
          const value: unknown = JSON.parse(text.slice(start, i + 1));
          return Array.isArray(value) ? value : null;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/**
 * 兜底：模型挂了也要能练。
 *
 * 根音-五度-八度循环，与 `lesson-gen.buildRootFifthLesson` 同一套材料，
 * 但这里只产出音符数组，由调用方决定怎么组装成课并标记来源。
 * 返回空数组表示连兜底都排不出来（窗口过窄），调用方应放弃本次生成。
 */
export function ruleFallbackNotes(spec: BasslineSpec): FretNote[] {
  const span = Math.max(1, Math.floor(spec.spanFret ?? 7));
  const lo = Math.max(0, Math.floor(spec.startFret));
  const hi = lo + span;
  const rootMidi = allowedMidisFor(spec).find((m) => ((m % 12) + 12) % 12 === ((Math.round(spec.rootPc) % 12) + 12) % 12);
  if (rootMidi === undefined) return [];
  const cycle = [rootMidi, rootMidi + 7, rootMidi + 12].filter((m) => positionFor(m, lo, hi));
  if (cycle.length < 2) return [];

  const total = Math.max(1, Math.floor(spec.bars)) * 4;
  const out: FretNote[] = [];
  for (let i = 0; i < total; i += 1) {
    const midi = cycle[i % cycle.length];
    const pos = positionFor(midi, lo, hi);
    if (!pos) return [];
    out.push({ midi, name: midiToName(midi), string: pos.string, fret: pos.fret });
  }
  return out;
}
