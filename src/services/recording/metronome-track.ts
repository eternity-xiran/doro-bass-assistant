/**
 * 节拍器音轨：按当前 BPM **预生成一整小节**的咔哒声，循环播放。
 *
 * 为什么不再"每拍 seekTo(0) + play()"：
 *   每次触发都要经过 JS → 原生 → 音频栈，实测会有几十毫秒抖动，
 *   一快就听着不齐。改成生成一条与 BPM 严格等长的小节音轨交给播放器 loop，
 *   节拍由采样点数保证，不依赖定时器精度。
 *
 * 合成与编码是纯函数（可在 Node 里断言），落盘只有最后一步。
 */

/** 节拍器采样率：44.1kHz 足够，文件小 */
export const CLICK_RATE = 44_100;
/** 一小节 4 拍（4/4） */
export const CLICK_BEATS_PER_BAR = 4;
/** 单次咔哒的时长 */
const CLICK_MS = 40;
/** 重拍 / 弱拍的主频 */
const ACCENT_HZ = 2_000;
const BEAT_HZ = 1_400;

/** 16-bit 单声道 PCM 的 WAV 头长度 */
const WAV_HEADER_BYTES = 44;

function clamp16(v: number): number {
  return Math.max(-32_767, Math.min(32_767, Math.round(v)));
}

/**
 * 合成一小节的节拍音轨（16-bit / 单声道 / 44.1kHz）。
 *
 * 长度 = beatsPerBar × (60000/bpm) 毫秒，取整到采样点。
 * 因为循环点总是落在小节边界，播放器 loop 起来不会有累积漂移。
 */
export function synthesizeMetronomeBar(
  bpm: number,
  beatsPerBar: number = CLICK_BEATS_PER_BAR,
  rate: number = CLICK_RATE,
): Uint8Array {
  const safeBpm = Math.max(30, Math.min(240, Math.round(Number.isFinite(bpm) ? bpm : 70)));
  const beats = Math.max(1, Math.round(beatsPerBar));
  const beatSamples = Math.round((rate * 60) / safeBpm);
  const total = beatSamples * beats;
  const clickSamples = Math.min(Math.round((rate * CLICK_MS) / 1000), beatSamples);

  const pcm = new Int16Array(total);
  for (let b = 0; b < beats; b += 1) {
    const isAccent = b === 0;
    const hz = isAccent ? ACCENT_HZ : BEAT_HZ;
    const amp = isAccent ? 0.85 : 0.55;
    const offset = b * beatSamples;
    for (let i = 0; i < clickSamples; i += 1) {
      const t = i / rate;
      const env = Math.exp(-t * 120);
      const s =
        (Math.sin(2 * Math.PI * hz * t) * 0.7 + Math.sin(2 * Math.PI * hz * 2 * t) * 0.3) *
        env *
        amp;
      pcm[offset + i] = clamp16(s * 32_000);
    }
  }

  const bytes = new Uint8Array(WAV_HEADER_BYTES + total * 2);
  const view = new DataView(bytes.buffer);
  const writeAscii = (at: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) bytes[at + i] = text.charCodeAt(i);
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + total * 2, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // fmt 块长度
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // 单声道
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true); // byteRate
  view.setUint16(32, 2, true); // blockAlign
  view.setUint16(34, 16, true); // 位深
  writeAscii(36, 'data');
  view.setUint32(40, total * 2, true);
  for (let i = 0; i < total; i += 1) view.setInt16(WAV_HEADER_BYTES + i * 2, pcm[i], true);

  return bytes;
}

/** 一小节的精确时长（毫秒），与合成出来的采样点严格对应 */
export function metronomeBarMs(
  bpm: number,
  beatsPerBar: number = CLICK_BEATS_PER_BAR,
  rate: number = CLICK_RATE,
): number {
  const safeBpm = Math.max(30, Math.min(240, Math.round(Number.isFinite(bpm) ? bpm : 70)));
  const beats = Math.max(1, Math.round(beatsPerBar));
  const beatSamples = Math.round((rate * 60) / safeBpm);
  return Math.round((beatSamples * beats * 1000) / rate);
}

/** 标准 base64 编码（RN 没有 Buffer） */
export function encodeBase64(bytes: Uint8Array): string {
  const table = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += table[b0 >> 2];
    out += table[((b0 & 0x03) << 4) | (b1 >> 4)];
    out += i + 1 < bytes.length ? table[((b1 & 0x0f) << 2) | (b2 >> 6)] : '=';
    out += i + 2 < bytes.length ? table[b2 & 0x3f] : '=';
  }
  return out;
}

/** 音轨文件名：同一个 BPM 只生成一次 */
export function metronomeFileName(bpm: number, beatsPerBar: number = CLICK_BEATS_PER_BAR): string {
  const safeBpm = Math.max(30, Math.min(240, Math.round(Number.isFinite(bpm) ? bpm : 70)));
  return `metronome-${safeBpm}bpm-${beatsPerBar}beat.wav`;
}
