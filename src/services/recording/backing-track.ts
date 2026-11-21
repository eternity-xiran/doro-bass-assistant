/**
 * 伴奏音轨：一小节的「根音 + 五度 + 鼓点」，循环播放。
 *
 * ============================================================
 * 为什么是根音 + 五度
 * ============================================================
 * 空五度不含三度，因此**不决定大小调**——配大和弦、小和弦都不冲突。
 * 低频区又因为「根音的三次泛音 ≈ 五度的二次泛音」，叠上去是变厚而不是变浑。
 * 对生成侧的好处：不需要先判断和弦性质，就能给出一个"像伴奏"的东西。
 *
 * 律动取最朴素的一种（每拍一个音）：
 *   第 1 拍  根音（重）
 *   第 2 拍  五度（轻）
 *   第 3 拍  根音（重）
 *   第 4 拍  五度（轻）
 * 鼓点：底鼓落在 1、3 拍，军鼓落在 2、4 拍。
 *
 * ============================================================
 * 与节拍器的关系
 * ============================================================
 * 两者共用同一套合成管线（44.1kHz / 16-bit / 单声道 / 44 字节头），
 * 都用「预生成一小节 + loop」而不是"每拍触发一次"——节拍由采样点数保证，
 * 不依赖定时器精度。
 */
import { midiToFreq } from '../../utils/pitch';

/** 采样率，与节拍器保持一致 */
export const BACKING_RATE = 44_100;
/** 一小节 4 拍（4/4） */
export const BACKING_BEATS_PER_BAR = 4;

const WAV_HEADER_BYTES = 44;

/** 五度 = 根音 + 7 个半音 */
const FIFTH_SEMITONES = 7;
/** 根音锚点：空弦 E1 = MIDI 28，音级 4 */
const BASS_ANCHOR_MIDI = 28;
const BASS_ANCHOR_PC = 4;

/** 各声部音量（合计峰值控制在 0.85 以内，避免削波） */
const BASS_AMP = 0.34;
const KICK_AMP = 0.42;
const SNARE_AMP = 0.2;

function clamp16(v: number): number {
  return Math.max(-32_767, Math.min(32_767, Math.round(v)));
}

/** 确定性伪随机（不用 Math.random：同样的输入必须生成同样的音轨） */
function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

/** 把 e 参数夹到合法范围，保证同一 BPM 只对应一条音轨 */
function safeBpm(bpm: number): number {
  return Math.max(30, Math.min(240, Math.round(Number.isFinite(bpm) ? bpm : 70)));
}

/**
 * 合成一小节的伴奏。
 *
 * @param bpm     速度
 * @param rootPc  根音音级 0–11（C = 0）；默认 A（9），贝斯最常练的调
 * @param beatsPerBar 每小节拍数，默认 4
 * @param rate    采样率
 */
export function synthesizeBackingBar(
  bpm: number,
  rootPc = 9,
  beatsPerBar: number = BACKING_BEATS_PER_BAR,
  rate: number = BACKING_RATE,
): Uint8Array {
  const tempo = safeBpm(bpm);
  const beats = Math.max(1, Math.round(beatsPerBar));
  const beatSamples = Math.round((rate * 60) / tempo);
  const total = beatSamples * beats;

  /*
   * 根音落点：以空弦 E1(28) 为锚，往上取到本八度。
   * 不能写成 `33 + pc`——音级 0 是 C 而不是 A，那样算出来的根音会整体偏一个三全音，
   * 而且五度跟着一起错。`(pc - 4 + 12) % 12` 是"相对 E 的半音距离"。
   */
  const pc = ((Math.round(rootPc) % 12) + 12) % 12;
  const rootMidi = BASS_ANCHOR_MIDI + ((pc - BASS_ANCHOR_PC + 12) % 12);
  const rootHz = midiToFreq(rootMidi);
  const fifthHz = midiToFreq(rootMidi + FIFTH_SEMITONES);

  const mix = new Float64Array(total);

  for (let b = 0; b < beats; b += 1) {
    const offset = b * beatSamples;
    const isRootBeat = b % 2 === 0;
    const hz = isRootBeat ? rootHz : fifthHz;
    const amp = isRootBeat ? BASS_AMP : BASS_AMP * 0.82;

    // —— 贝斯：基频 + 少量二次谐波，音符占满这一拍并自然衰减 ——
    for (let i = 0; i < beatSamples; i += 1) {
      const t = i / rate;
      // 起音很快（5ms），之后缓慢衰减；结尾 30ms 内淡出，避免循环点爆音
      const attack = Math.min(1, t / 0.005);
      const decay = Math.exp(-t * 3.2);
      const tail = Math.min(1, (beatSamples - i) / (rate * 0.03));
      const env = attack * decay * tail;
      const s =
        (Math.sin(2 * Math.PI * hz * t) * 0.78 +
          Math.sin(2 * Math.PI * hz * 2 * t) * 0.18) *
        env *
        amp;
      mix[offset + i] += s;
    }

    // —— 底鼓：1、3 拍，正弦扫频 + 快速衰减 ——
    if (isRootBeat) {
      const kickLen = Math.min(Math.round(rate * 0.14), beatSamples);
      for (let i = 0; i < kickLen; i += 1) {
        const t = i / rate;
        const f = 120 * Math.exp(-t * 26) + 48; // 120Hz 迅速滑到 ~48Hz
        const env = Math.exp(-t * 22);
        mix[offset + i] += Math.sin(2 * Math.PI * f * t) * env * KICK_AMP;
      }
    }

    // —— 军鼓：2、4 拍，确定性白噪声 + 衰减 ——
    if (!isRootBeat) {
      const snareLen = Math.min(Math.round(rate * 0.1), beatSamples);
      const rnd = lcg(9_781 + b * 131);
      for (let i = 0; i < snareLen; i += 1) {
        const t = i / rate;
        const env = Math.exp(-t * 34);
        const n = rnd() * 2 - 1;
        mix[offset + i] += n * env * SNARE_AMP;
      }
    }
  }

  // 限幅，防止多个声部叠加后削波
  let peak = 0;
  for (let i = 0; i < total; i += 1) peak = Math.max(peak, Math.abs(mix[i]));
  const gain = peak > 0.85 ? 0.85 / peak : 1;

  const pcm = new Int16Array(total);
  for (let i = 0; i < total; i += 1) pcm[i] = clamp16(mix[i] * gain * 32_000);

  return encodeWav(pcm, rate);
}

/** 一小节的精确时长（毫秒），与合成出的采样点严格对应 */
export function backingBarMs(
  bpm: number,
  beatsPerBar: number = BACKING_BEATS_PER_BAR,
  rate: number = BACKING_RATE,
): number {
  const beatSamples = Math.round((rate * 60) / safeBpm(bpm));
  return Math.round((beatSamples * Math.max(1, Math.round(beatsPerBar)) * 1000) / rate);
}

/** 音轨文件名：同一 BPM + 同一根音只生成一次 */
export function backingFileName(bpm: number, rootPc = 9): string {
  const pc = ((Math.round(rootPc) % 12) + 12) % 12;
  return `backing-${safeBpm(bpm)}bpm-r${pc}.wav`;
}

/** 16-bit 单声道 WAV 封装 */
function encodeWav(pcm: Int16Array, rate: number): Uint8Array {
  const total = pcm.length;
  const bytes = new Uint8Array(WAV_HEADER_BYTES + total * 2);
  const view = new DataView(bytes.buffer);
  const writeAscii = (at: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) bytes[at + i] = text.charCodeAt(i);
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + total * 2, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // 单声道
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, total * 2, true);
  for (let i = 0; i < total; i += 1) view.setInt16(WAV_HEADER_BYTES + i * 2, pcm[i], true);

  return bytes;
}
