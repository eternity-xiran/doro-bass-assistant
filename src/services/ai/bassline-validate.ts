/**
 * 贝斯线校验层。
 *
 * ============================================================
 * 为什么要有这一层
 * ============================================================
 * AI 生成的音符是「不可信输入」。项目历史上出过三次静默事故：
 *   1. 调弦表把 E1 写成 MIDI 40 → 每根弦都判错，准确率恒为 0；
 *   2. 生成式练习的根音落到把位窗口外 → 音阶被截断成两三个音而不报错；
 *   3. `patternOf` 少产出 string/fret → 练习页与 TAB 静默空白。
 * 这三次的共同点是：**代码不报错，只是结果错了**。
 *
 * 所以校验层是「唯一 100% 可控」的地方：任何一条不满足就整体拒绝，
 * 由调用方回退到规则生成的课程，绝不放一个"看起来还行"的音符上练习页。
 *
 * ============================================================
 * 一条容易被忽略的硬约束：beats 必须恒为 1
 * ============================================================
 * 引擎目前是「一拍一个音」，没有时值概念——十六分音符、附点、休止都画不出来
 * （见 AGENTS.md）。如果放一个 beats=2 的音进去，练习页照常弹，
 * 但 TAB 与时间轴会错位，而且**不报错**。所以这里直接拒绝 beats ≠ 1。
 */
import { BASS_MAX_MIDI, BASS_MIN_MIDI, midiToName, positionFor } from '../fretboard';
import type { FretNote } from '../fretboard';

/** 拒绝原因。每个 code 都能直接对应一句给用户/日志看的话 */
export type BasslineRejectCode =
  | 'not_array'
  | 'empty'
  | 'bad_note'
  | 'beats_not_one'
  | 'bar_length'
  | 'out_of_range'
  | 'out_of_window'
  | 'not_in_scale'
  | 'first_beat_not_root'
  | 'no_root';

export type BasslineResult =
  | { ok: true; notes: FretNote[] }
  | { ok: false; code: BasslineRejectCode; message: string };

/** 生成目标：调性 + 长度 + 把位窗口 */
export type BasslineSpec = {
  /** 根音音级 0–11（C=0） */
  rootPc: number;
  /** 小节数；每小节 4 拍、每拍 1 音 */
  bars: number;
  /** 把位窗口下界（含），默认 0 品 */
  startFret?: number;
  /** 把位窗口跨度，默认 7 品（与决策文档 5.3 一致） */
  spanFret?: number;
  /**
   * 允许出现的音级（0–11）。不给就不检查。
   *
   * 生成侧用它把模型约束在某个音阶里（例如小三度五声音阶），
   * 比"事后看它跑没跑调"更省事——生成时就框住，校验只负责确认。
   */
  allowedPcs?: number[];
};

/** 输入音符：只认 midi + 可选 beats（模型常把 beats 写进来） */
export type BasslineNoteInput = { midi: number; beats?: number };

export const DEFAULT_SPAN_FRET = 7;

const fail = (code: BasslineRejectCode, message: string): BasslineResult => ({
  ok: false,
  code,
  message,
});

/** 音级（0–11），负 midi 也安全 */
const pcOf = (midi: number): number => ((midi % 12) + 12) % 12;

/**
 * 校验一条待用的贝斯线。
 *
 * 返回 ok 时给出**已经补齐 string/fret 的 FretNote[]**，
 * 调用方可以直接塞进 Lesson.pattern —— 不需要再映射一次，也就不存在
 * "映射时被悄悄跳过"的机会。
 */
export function validateBassline(input: unknown, spec: BasslineSpec): BasslineResult {
  if (!Array.isArray(input)) {
    return fail('not_array', '模型返回的不是数组，无法当作音符序列');
  }
  if (input.length === 0) {
    return fail('empty', '音符序列为空');
  }

  const startFret = Math.max(0, Math.floor(spec.startFret ?? 0));
  const spanFret = Math.max(1, Math.floor(spec.spanFret ?? DEFAULT_SPAN_FRET));
  const maxFret = startFret + spanFret;
  const expectedLen = Math.max(1, Math.floor(spec.bars)) * 4;

  // ① 长度：每小节 4 拍、每拍 1 音
  if (input.length !== expectedLen) {
    return fail(
      'bar_length',
      `音符数 ${input.length} 与 ${spec.bars} 小节 × 4 拍 = ${expectedLen} 不符`,
    );
  }

  const notes: FretNote[] = [];
  const midis: number[] = [];

  for (let i = 0; i < input.length; i += 1) {
    const raw = input[i] as Partial<BasslineNoteInput> | null;
    if (!raw || typeof raw !== 'object' || !Number.isFinite(raw.midi)) {
      return fail('bad_note', `第 ${i + 1} 个音缺少有效的 midi`);
    }
    const midi = Math.round(Number(raw.midi));

    // ② 时值：引擎没有时值概念，只接受一拍一个音
    // 注意 "未提供" 视为 1；显式写了别的值就拒绝
    if (raw.beats !== undefined && raw.beats !== null) {
      const beats = Number(raw.beats);
      if (!Number.isFinite(beats) || Math.abs(beats - 1) > 1e-6) {
        return fail(
          'beats_not_one',
          `第 ${i + 1} 个音的时值是 ${raw.beats} 拍；当前引擎只支持一拍一音`,
        );
      }
    }

    // ③ 音域：贝斯 E1(28) 到 G 弦 20 品(63)
    if (midi < BASS_MIN_MIDI || midi > BASS_MAX_MIDI) {
      return fail(
        'out_of_range',
        `第 ${i + 1} 个音 ${midiToName(midi)} (MIDI ${midi}) 超出贝斯音域 ${BASS_MIN_MIDI}–${BASS_MAX_MIDI}`,
      );
    }

    // ④ 把位窗口：同一个音有多个按法，但必须有一个落在本句的窗口内，
    //    否则手要在同一句里跳把位——练的不是目标技巧
    const pos = positionFor(midi, startFret, maxFret);
    if (!pos) {
      return fail(
        'out_of_window',
        `第 ${i + 1} 个音 ${midiToName(midi)} (MIDI ${midi}) 不在 ${startFret}–${maxFret} 品窗口内`,
      );
    }

    // ⑤ 强制补齐 string/fret：缺字段会让练习页与 TAB 静默空白
    notes.push({ midi, name: midiToName(midi), string: pos.string, fret: pos.fret });
    midis.push(midi);
  }

  // ⑥ 音阶约束（可选）：模型被要求只从允许音级里挑，越界就是它没照做
  if (spec.allowedPcs && spec.allowedPcs.length > 0) {
    const allowed = new Set(spec.allowedPcs.map((p) => pcOf(p)));
    const bad = midis.find((m) => !allowed.has(pcOf(m)));
    if (bad !== undefined) {
      return fail(
        'not_in_scale',
        `${midiToName(bad)} 不在允许的音级里（${[...allowed].sort((a, b) => a - b).join(', ')}）`,
      );
    }
  }

  /*
   * ⑥⑦ 根音的两种失败模式，顺序要紧：
   *   先看"整句有没有根音"，再看"首拍是不是根音"。
   *
   *   反过来写的话，一旦首拍＝根音，第二条就永远不可能触发——变成死代码。
   *   现在两条都可达，且给出的错误信息不同（一个说"整句没有"，一个说"位置不对"），
   *   排查时能直接区分是模型跑调了，还是把根音放错拍了。
   */
  const rootPc = pcOf(spec.rootPc);

  if (!midis.some((m) => pcOf(m) === rootPc)) {
    return fail('no_root', `整句里没有出现根音（应在音级 ${rootPc}）`);
  }

  if (pcOf(midis[0]) !== rootPc) {
    return fail(
      'first_beat_not_root',
      `整句有根音，但首拍是 ${midiToName(midis[0])}；首拍应当是根音`,
    );
  }

  return { ok: true, notes };
}

/**
 * 从模型回复里取出音符数组（宽松一点，只做结构剥离）。
 *
 * 真正的合法性判断交给 `validateBassline`：这里只负责
 * 「把可能长得奇怪的 JSON 变成候选数组」，不做任何放宽。
 */
export function extractBasslineCandidates(parsed: unknown): unknown {
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === 'object') {
    const o = parsed as Record<string, unknown>;
    // 常见包装：{notes: [...]} / {bassline: [...]} / {pattern: [...]}
    for (const key of ['notes', 'bassline', 'pattern', 'line', 'melody']) {
      if (Array.isArray(o[key])) return o[key];
    }
  }
  return null;
}
