/** 节拍器音轨合成与 base64 编码的验收断言（纯逻辑）。 */
import assert from 'node:assert/strict';
import {
  CLICK_RATE,
  encodeBase64,
  metronomeBarMs,
  metronomeFileName,
  synthesizeMetronomeBar,
} from '../src/services/recording/metronome-track';

let pass = 0;
let fail = 0;
const failures: string[] = [];

function check(name: string, fn: () => void): void {
  try {
    fn();
    pass += 1;
    console.log(`✓ ${name}`);
  } catch (e) {
    fail += 1;
    const msg = e instanceof Error ? e.message : String(e);
    failures.push(`${name} -> ${msg}`);
    console.log(`✗ ${name}\n    ${msg}`);
  }
}

const ascii = (bytes: Uint8Array, from: number, len: number) =>
  String.fromCharCode(...Array.from(bytes.slice(from, from + len)));

check('WAV 头合法：RIFF / WAVE / fmt / data', () => {
  const bytes = synthesizeMetronomeBar(70);
  assert.equal(ascii(bytes, 0, 4), 'RIFF');
  assert.equal(ascii(bytes, 8, 4), 'WAVE');
  assert.equal(ascii(bytes, 12, 4), 'fmt ');
  assert.equal(ascii(bytes, 36, 4), 'data');
});

check('格式是 16-bit / 单声道 / 44.1kHz', () => {
  const bytes = synthesizeMetronomeBar(70);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(view.getUint16(20, true), 1, 'PCM');
  assert.equal(view.getUint16(22, true), 1, '单声道');
  assert.equal(view.getUint32(24, true), CLICK_RATE);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(view.getUint32(28, true), CLICK_RATE * 2, 'byteRate');
});

check('长度 = 小节拍数 × 每拍采样点 × 2 + 44', () => {
  const bpm = 90;
  const bytes = synthesizeMetronomeBar(bpm, 4);
  const beatSamples = Math.round((CLICK_RATE * 60) / bpm);
  const expected = 44 + beatSamples * 4 * 2;
  assert.equal(bytes.length, expected);
});

check('data 块长度与 RIFF 长度自洽', () => {
  const bytes = synthesizeMetronomeBar(120, 4);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(view.getUint32(40, true), bytes.length - 44);
  assert.equal(view.getUint32(4, true), bytes.length - 8);
});

check('小节时长与采样点数一致（BPM 决定长度，而不是定时器）', () => {
  for (const bpm of [40, 70, 90, 120, 180]) {
    const bytes = synthesizeMetronomeBar(bpm, 4);
    const samples = (bytes.length - 44) / 2;
    const derivedMs = (samples * 1000) / CLICK_RATE;
    const reported = metronomeBarMs(bpm, 4);
    assert.ok(Math.abs(derivedMs - reported) < 1, `${bpm}BPM: ${derivedMs} vs ${reported}`);
  }
});

check('重拍比弱拍响（第 1 拍有重音）', () => {
  const bpm = 120;
  const bytes = synthesizeMetronomeBar(bpm, 4);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const beatSamples = Math.round((CLICK_RATE * 60) / bpm);
  const peak = (offset: number) => {
    let max = 0;
    for (let i = 0; i < 400; i += 1) {
      const v = Math.abs(view.getInt16(44 + (offset + i) * 2, true));
      if (v > max) max = v;
    }
    return max;
  };
  const accent = peak(0);
  const weak = peak(beatSamples);
  assert.ok(accent > weak, `重拍 ${accent} 应大于弱拍 ${weak}`);
});

check('非法 BPM 会被夹到合法范围（不 produce 空音轨）', () => {
  const low = synthesizeMetronomeBar(-5);
  const high = synthesizeMetronomeBar(9999);
  assert.ok(low.length > 44);
  assert.ok(high.length > 44);
  // 夹到 30 / 240 后，长度应对应这两个边界
  assert.equal(low.length, synthesizeMetronomeBar(30).length);
  assert.equal(high.length, synthesizeMetronomeBar(240).length);
});

check('文件名带 BPM，同一 BPM 稳定', () => {
  assert.equal(metronomeFileName(96), metronomeFileName(96));
  assert.ok(metronomeFileName(96).includes('96'));
  assert.ok(metronomeFileName(96).endsWith('.wav'));
});

check('base64：已知向量与补位', () => {
  assert.equal(encodeBase64(new Uint8Array([0x66, 0x6f, 0x6f])), 'Zm9v');
  assert.equal(encodeBase64(new Uint8Array([0x66, 0x6f, 0x6f, 0x62])), 'Zm9vYg==');
  assert.equal(encodeBase64(new Uint8Array([0x66, 0x6f, 0x6f, 0x62, 0x61])), 'Zm9vYmE=');
  assert.equal(encodeBase64(new Uint8Array([0x00])), 'AA==');
  assert.equal(encodeBase64(new Uint8Array([])), '');
});

check('base64 输出长度符合公式 4*ceil(n/3)', () => {
  for (const n of [1, 2, 3, 4, 5, 100, 1001]) {
    const bytes = new Uint8Array(n);
    assert.equal(encodeBase64(bytes).length, 4 * Math.ceil(n / 3), `n=${n}`);
  }
});

check('整条音轨的 base64 非空且只含合法字符', () => {
  const b64 = encodeBase64(synthesizeMetronomeBar(100));
  assert.ok(b64.length > 1000);
  assert.ok(/^[A-Za-z0-9+/]+={0,2}$/.test(b64));
});

console.log('');
if (fail === 0) {
  console.log(`全部通过：${pass} 项`);
} else {
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
