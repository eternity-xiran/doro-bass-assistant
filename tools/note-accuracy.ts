/**
 * 真实录音的音高基线测试。
 *
 * ============================================================
 * 为什么必须先做这件事
 * ============================================================
 * 现在所有精度结论都来自合成信号（正弦 + 谐波），干净信号上 YIN 的中位误差
 * 已经是 0 音分——到顶了，再优化也没意义。真正的未知是**真实录音**：
 * 手机麦克风底噪、拨弦瞬态、房间反射、指板噪音。
 *
 * 在拿到这份基线之前，"要不要换更强的模型"无法回答；拿到之后，
 * 如果 p95 误差在 20 音分内，就不用换；超过 30 音分才值得讨论。
 *
 * ============================================================
 * 用法
 * ============================================================
 *   1. 手机录音，**每根弦/每个音单独一个文件**，文件名就是音名：
 *        E1.wav  A1.wav  D2.wav  G2.wav
 *        E1_2f.wav（E 弦 2 品）  A1_5f.wav（A 弦 5 品）  ……
 *      每个音弹 2 秒，起音后停住，不要揉弦。
 *   2. 文件放进一个目录，跑：
 *        node tools/build-note-acc/tools/note-accuracy.js <目录>
 *
 * 支持 16 位 PCM 或 32 位浮点 WAV、单声道或立体声。
 * 不支持 m4a/mp3——本机没有解码器，请用能录 WAV 的录音机。
 *
 * ============================================================
 * 输出什么
 * ============================================================
 * 每个文件：检出率、音分误差 p50/p90、八度错次数；
 * 最后汇总：整体 p50/p90、检出率，以及结论（够用 / 需要改进）。
 */
import { readFileSync, readdirSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { detectPitch, midiToName } from '../src/utils/pitch';

/** 名字 → 期望频率。写死比让用户填可靠。 */
const PITCH_TABLE: Record<string, number> = {
  E1: 41.2, F1: 43.65, 'F#1': 46.25, G1: 49.0, 'G#1': 51.91, A1: 55.0,
  'A#1': 58.27, B1: 61.74, C2: 65.41, 'C#2': 69.3, D2: 73.42, 'D#2': 77.78,
  E2: 82.41, F2: 87.31, 'F#2': 92.5, G2: 98.0, 'G#2': 103.83, A2: 110.0,
  'A#2': 116.54, B2: 123.47, C3: 130.81, 'C#3': 138.59, D3: 146.83,
  'D#3': 155.56, E3: 164.81, F3: 174.61, 'F#3': 185.0, G3: 196.0,
};

/** 把 E1_2f 这类名字解析成"基音名 + 品格"。品格用于换算实际音高。 */
function parseName(file: string): { note: string; fret: number } | null {
  const base = basename(file, extname(file)).trim();
  const m = base.match(/^([A-G]#?\d)(?:_(\d+)f)?$/i);
  if (!m) return null;
  return { note: m[1].toUpperCase() === m[1].toLowerCase() ? m[1] : m[1].toUpperCase(), fret: m[2] ? Number(m[2]) : 0 };
}

function freqFor(note: string, fret: number): number | null {
  const base = PITCH_TABLE[note.toUpperCase()];
  if (!base) return null;
  return base * Math.pow(2, fret / 12);
}

/** 极简 WAV 解析：只取 fmt 与 data，支持 PCM16 与 float32 */
function readWav(path: string): { samples: Float32Array; rate: number } | null {
  const buf = readFileSync(path);
  if (buf.length < 44) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;

  let offset = 12;
  let rate = 0;
  let channels = 1;
  let bits = 16;
  let format = 1;
  let dataStart = -1;
  let dataLen = 0;

  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ') {
      format = buf.readUInt16LE(body);
      channels = buf.readUInt16LE(body + 2);
      rate = buf.readUInt32LE(body + 4);
      bits = buf.readUInt16LE(body + 14);
    } else if (id === 'data') {
      dataStart = body;
      dataLen = Math.min(size, buf.length - body);
    }
    offset = body + size + (size % 2);
  }
  if (dataStart < 0 || rate <= 0) return null;

  const bytesPerSample = bits / 8;
  const frames = Math.floor(dataLen / (bytesPerSample * channels));
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i += 1) {
    let sum = 0;
    for (let c = 0; c < channels; c += 1) {
      const p = dataStart + (i * channels + c) * bytesPerSample;
      let v = 0;
      if (format === 3 && bits === 32) v = buf.readFloatLE(p);
      else if (bits === 16) v = buf.readInt16LE(p) / 32768;
      else if (bits === 8) v = (buf.readUInt8(p) - 128) / 128;
      else if (bits === 32) v = buf.readInt32LE(p) / 2147483648;
      sum += v;
    }
    out[i] = sum / channels;
  }
  return { samples: out, rate };
}

const cents = (a: number, b: number): number => 1200 * Math.log2(a / b);

function pct(v: number[], q: number): number {
  if (v.length === 0) return NaN;
  const s = [...v].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))];
}

type FileStat = {
  file: string;
  note: string;
  fret: number;
  want: number;
  windows: number;
  voiced: number;
  errs: number[];
  octaves: number;
};

function analyze(dir: string): void {
  const files = readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.wav'));
  if (files.length === 0) {
    console.log('目录里没有 wav 文件：' + dir);
    return;
  }

  const stats: FileStat[] = [];
  for (const f of files) {
    const parsed = parseName(f);
    if (!parsed) {
      console.log(`  [跳过] ${f}：文件名看不懂（应为 E1.wav / A1_5f.wav 这种）`);
      continue;
    }
    const want = freqFor(parsed.note, parsed.fret);
    if (want == null) {
      console.log(`  [跳过] ${f}：表里没有这个音名 ${parsed.note}`);
      continue;
    }
    const wav = readWav(join(dir, f));
    if (!wav) {
      console.log(`  [跳过] ${f}：不是可解析的 WAV`);
      continue;
    }

    // 与 App 一致：0.45 秒窗、0.1 秒步进
    const win = Math.floor(wav.rate * 0.45);
    const hop = Math.floor(wav.rate * 0.1);
    const st: FileStat = { file: f, note: parsed.note, fret: parsed.fret, want, windows: 0, voiced: 0, errs: [], octaves: 0 };
    for (let start = 0; start + win <= wav.samples.length; start += hop) {
      const frame = wav.samples.subarray(start, start + win);
      const r = detectPitch(frame, wav.rate, 28, 900);
      st.windows += 1;
      if (r.freq == null) continue;
      st.voiced += 1;
      const c = cents(r.freq, want);
      st.errs.push(Math.abs(c));
      if (Math.abs(c) > 600) st.octaves += 1;
    }
    stats.push(st);
  }

  if (stats.length === 0) return;

  console.log('');
  console.log('文件'.padEnd(16) + '目标'.padEnd(8) + '窗数'.padEnd(7) + '检出'.padEnd(8) + 'p50音分'.padEnd(10) + 'p90音分'.padEnd(10) + '八度错');
  console.log('-'.repeat(78));
  for (const s of stats) {
    const name = `${s.note}${s.fret ? '+' + s.fret + 'f' : ''}`;
    console.log(
      s.file.padEnd(16)
      + name.padEnd(8)
      + String(s.windows).padEnd(7)
      + `${s.voiced}/${s.windows}`.padEnd(8)
      + (Number.isFinite(pct(s.errs, 0.5)) ? pct(s.errs, 0.5).toFixed(1) : '—').padEnd(10)
      + (Number.isFinite(pct(s.errs, 0.9)) ? pct(s.errs, 0.9).toFixed(1) : '—').padEnd(10)
      + String(s.octaves),
    );
  }

  const all = stats.flatMap((s) => s.errs);
  const totalWin = stats.reduce((n, s) => n + s.windows, 0);
  const totalVoiced = stats.reduce((n, s) => n + s.voiced, 0);
  const oct = stats.reduce((n, s) => n + s.octaves, 0);

  console.log('-'.repeat(78));
  console.log(`汇总：检出 ${totalVoiced}/${totalWin}（${((totalVoiced / Math.max(1, totalWin)) * 100).toFixed(0)}%），`
    + `p50 ${pct(all, 0.5).toFixed(1)} 音分，p90 ${pct(all, 0.9).toFixed(1)} 音分，八度错 ${oct} 次`);

  console.log('');
  const p90 = pct(all, 0.9);
  if (!Number.isFinite(p90)) {
    console.log('结论：没有可用样本，先确认录音是否太轻或文件名不对。');
  } else if (p90 <= 20) {
    console.log('结论：p90 ≤ 20 音分，现有实现够用，**不需要引入更重的模型**。');
  } else if (p90 <= 30) {
    console.log('结论：p90 在 20–30 音分之间，属于可接受边缘；先查录音质量与拨弦瞬态，再谈换模型。');
  } else {
    console.log('结论：p90 > 30 音分，值得评估更强的音高估计（先确认不是录音/环境问题）。');
  }
  console.log('');
  console.log('提醒：单音样本量小，10 个文件只够看趋势，不足以下统计结论。');
}

const dir = process.argv[2];
if (!dir) {
  console.log('用法: node tools/build-note-acc/tools/note-accuracy.js <wav 目录>');
  process.exit(2);
}
analyze(dir);
void midiToName;
