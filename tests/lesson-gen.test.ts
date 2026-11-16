/**
 * 指板换算 + 练习生成器的断言。
 *
 * 这里最重要的一组是「调弦表回归」：曾经把 E1 写成 MIDI 40（=82.41Hz），
 * 导致用户弹对低音 E 也被判成低了 12 个半音。
 * 现在用「41.2Hz 的正弦必须被认成空弦 E」把这个结论钉死。
 */
import assert from 'node:assert/strict';
import {
  BASS_TUNING,
  MIN_FRET,
  OPEN_MIDI,
  isPlayable,
  midiToName,
  noteAt,
  pitchClassOf,
  positionFor,
  toFretNotes,
} from '../src/services/fretboard';
import {
  ARPEGGIOS,
  SCALE_MODES,
  buildArpeggioLesson,
  buildRootFifthLesson,
  buildScaleLesson,
  generateBasicUnits,
  rootMidiAt,
  withDescending,
} from '../src/services/lesson-gen';
import { detectPitch, freqToMidi, midiToFreq } from '../src/utils/pitch';
import { COURSE_UNITS } from '../src/constants/course-data';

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

/* ---------------- 调弦表真值 ---------------- */

check('四根空弦是真实的 MIDI 28/33/38/43', () => {
  assert.deepEqual(
    BASS_TUNING.map((s) => s.midi),
    [28, 33, 38, 43],
  );
});

check('空弦频率 ≈ 41.20 / 55.00 / 73.42 / 98.00 Hz', () => {
  const expect = [41.2, 55.0, 73.42, 98.0];
  BASS_TUNING.forEach((s, i) => {
    const f = midiToFreq(s.midi);
    assert.ok(Math.abs(f - expect[i]) < 0.02, `${s.name} 实测 ${f.toFixed(2)}Hz`);
  });
});

check('音名与 MIDI 对应（28=E1, 43=G2）', () => {
  assert.equal(midiToName(28), 'E1');
  assert.equal(midiToName(33), 'A1');
  assert.equal(midiToName(38), 'D2');
  assert.equal(midiToName(43), 'G2');
});

/* ---------------- 检测器回归（曾经差一个八度） ---------------- */

function sine(freq: number, ms: number, sr = 44100): Float32Array {
  const n = Math.round((sr * ms) / 1000);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) out[i] = 0.5 * Math.sin((2 * Math.PI * freq * i) / sr);
  return out;
}

check('41.2Hz 正弦 → 检测结果必须落在 E1（midi 28）', () => {
  const r = detectPitch(sine(41.2, 140), 44100);
  assert.ok(r.freq != null, '应该检出频率');
  const midi = freqToMidi(r.freq as number);
  assert.ok(Math.abs(midi - 28) < 0.1, `实际 midi=${midi.toFixed(2)}，应是 28`);
});

check('空弦 E 的目标音高必须等于检测出的音高（否则永远判错）', () => {
  const detected = freqToMidi(detectPitch(sine(41.2, 140), 44100).freq as number);
  const target = OPEN_MIDI[4];
  assert.ok(Math.abs(detected - target) < 0.1, `目标 ${target} vs 检出 ${detected.toFixed(2)}`);
});

check('二次谐波很强时也不会跳到高八度', () => {
  const sr = 44100;
  const n = Math.round((sr * 140) / 1000);
  const buf = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    buf[i] = 0.4 * (Math.sin((2 * Math.PI * 41.2 * i) / sr) + 0.9 * Math.sin((2 * Math.PI * 82.4 * i) / sr));
  }
  const midi = freqToMidi(detectPitch(buf, sr).freq as number);
  assert.ok(Math.abs(midi - 28) < 0.2, `实际 midi=${midi.toFixed(2)}`);
});

/* ---------------- 指板换算 ---------------- */

check('noteAt 的弦品与 MIDI 自洽', () => {
  for (const s of [4, 3, 2, 1] as const) {
    for (let fret = MIN_FRET; fret <= 20; fret += 1) {
      const n = noteAt(s, fret);
      assert.equal(n.midi, OPEN_MIDI[s] + fret);
      assert.equal(n.name, midiToName(n.midi));
    }
  }
});

check('同一个音高优先落在更低品（手型更省）', () => {
  // A1 = 33：4 弦 5 品 或 3 弦 0 品 → 应选 3 弦 0 品
  const pos = positionFor(33);
  assert.deepEqual(pos, { string: 3, fret: 0 });
});

check('把位窗口能约束按法', () => {
  // 限定 4–8 品时，A1 只能落在 4 弦 5 品
  const pos = positionFor(33, 4, 8);
  assert.deepEqual(pos, { string: 4, fret: 5 });
});

check('超出音域的音高判为不可弹', () => {
  assert.equal(isPlayable(27), false, '低于空弦 E1');
  assert.equal(isPlayable(64), false, '高于 1 弦 20 品');
  assert.equal(isPlayable(28), true);
  assert.equal(isPlayable(63), true);
});

check('音名解析：升号与降号都要认（同音异名）', () => {
  assert.equal(pitchClassOf('C'), 0);
  assert.equal(pitchClassOf('E'), 4);
  assert.equal(pitchClassOf('C#'), 1);
  assert.equal(pitchClassOf('Db'), 1, '降号曾被静默当成 C');
  assert.equal(pitchClassOf('Bb'), 10);
  assert.equal(pitchClassOf('Eb'), 3);
  assert.equal(pitchClassOf('C#'), pitchClassOf('Db'), '同音异名必须一致');
});

check('音名解析：小写、带空格也能用', () => {
  assert.equal(pitchClassOf('e'), 4);
  assert.equal(pitchClassOf(' a '), 9);
});

/* ---------------- 生成器 ---------------- */

check('每个调都能在某个把位找到主音', () => {
  for (let pc = 0; pc < 12; pc += 1) {
    const midi = rootMidiAt(pc, 0);
    assert.ok(midi != null, `音级 ${pc} 找不到主音`);
    assert.equal(((midi as number) % 12 + 12) % 12, pc);
  }
});

check('下行回程是「上去再回到主音」（首尾都是主音）', () => {
  assert.deepEqual(withDescending([1, 2, 3]), [1, 2, 3, 2, 1]);
  assert.deepEqual(withDescending([5]), [5]);
});

check('音阶练习：生成的每个音都可弹，且弦品自洽', () => {
  const lesson = buildScaleLesson({
    id: 't1',
    unitId: 'u1',
    root: 'E',
    mode: 'minorPentatonic',
    startFret: 0,
    descending: true,
  });
  assert.ok(lesson, '应该生成成功');
  const l = lesson as NonNullable<typeof lesson>;
  assert.ok(l.pattern.length > 0, 'pattern 不能为空');
  for (const n of l.pattern) {
    assert.equal(OPEN_MIDI[n.string as 1 | 2 | 3 | 4] + (n.fret as number), n.midi);
    assert.equal(n.name, midiToName(n.midi));
  }
});

check('音阶练习：主音落在确实的音上（E 小调五声首音是 E1）', () => {
  const l = buildScaleLesson({
    id: 't2',
    unitId: 'u1',
    root: 'E',
    mode: 'minorPentatonic',
    startFret: 0,
  }) as NonNullable<ReturnType<typeof buildScaleLesson>>;
  assert.equal(l.pattern[0].midi, 28);
  assert.equal(l.pattern[0].name, 'E1');
});

check('音阶练习：把位窗口内不出现越界品位', () => {
  const start = 5;
  const span = 4;
  const l = buildScaleLesson({
    id: 't3',
    unitId: 'u1',
    root: 'C',
    mode: 'major',
    startFret: start,
    spanFret: span,
  }) as NonNullable<ReturnType<typeof buildScaleLesson>>;
  for (const n of l.pattern) {
    assert.ok((n.fret as number) >= start && (n.fret as number) <= start + span, `品位 ${n.fret} 越界`);
  }
});

check('琶音练习：音程符合和弦定义（大三 = 0/4/7/12）', () => {
  const l = buildArpeggioLesson({
    id: 'a1',
    unitId: 'u1',
    root: 'E',
    type: 'major',
    startFret: 0,
  }) as NonNullable<ReturnType<typeof buildArpeggioLesson>>;
  const root = l.pattern[0].midi;
  const uniq = [...new Set(l.pattern.map((n) => n.midi - root))].sort((a, b) => a - b);
  assert.deepEqual(uniq, ARPEGGIOS.major.intervals.filter((i) => i > 0).concat(0).sort((a, b) => a - b));
});

check('根音五度练习：包含根音、五度、八度三个音', () => {
  const l = buildRootFifthLesson({
    id: 'rf1',
    unitId: 'u1',
    root: 'E',
    startFret: 0,
  }) as NonNullable<ReturnType<typeof buildRootFifthLesson>>;
  const root = l.pattern[0].midi;
  const set = new Set(l.pattern.map((n) => n.midi - root));
  assert.ok(set.has(0), '缺少根音');
  assert.ok(set.has(7), '缺少五度');
  assert.ok(set.has(12), '缺少八度');
});

check('音阶不会被静默截断：每个音程都必须落在把位窗口内', () => {
  // 这条是给 G 大调那个 bug 兜底的：根音一旦选到最细的弦，
  // 高八度就出了窗口，音阶会悄悄变成 3 个音
  for (const root of ['E', 'A', 'D', 'G', 'C', 'F']) {
    for (const mode of ['major', 'minorPentatonic', 'blues'] as const) {
      const l = buildScaleLesson({ id: `x-${root}-${mode}`, unitId: 'u', root, mode, startFret: 0 });
      assert.ok(l, `${root} ${mode} 生成失败`);
      const expect = SCALE_MODES[mode].intervals.length;
      assert.equal((l as NonNullable<typeof l>).pattern.length, expect, `${root} ${mode} 只生成了 ${(l as NonNullable<typeof l>).pattern.length} 个音，应为 ${expect}`);
    }
  }
});

check('全部音阶模式都能生成出非空 pattern', () => {
  for (const mode of Object.keys(SCALE_MODES) as Array<keyof typeof SCALE_MODES>) {
    const l = buildScaleLesson({
      id: `m-${mode}`,
      unitId: 'u1',
      root: 'E',
      mode,
      startFret: 0,
    });
    assert.ok(l && l.pattern.length > 0, `${mode} 生成为空`);
  }
});

check('生成的单元：id 唯一、必填字段齐全', () => {
  const units = generateBasicUnits();
  const ids = new Set<string>();
  for (const u of units) {
    assert.ok(u.title.length > 0);
    for (const l of u.lessons) {
      assert.ok(!ids.has(l.id), `id 重复：${l.id}`);
      ids.add(l.id);
      assert.ok(l.title.length > 0 && l.summary.length > 0);
      assert.ok(l.points.length > 0 && l.pitfalls.length > 0);
      assert.ok(l.pattern.length > 0);
      assert.ok(l.loops >= 1);
      assert.ok(l.bpmRange[0] > 0 && l.bpmRange[1] >= l.bpmRange[0]);
    }
  }
});

check('生成的单元里所有音都在贝斯音域内', () => {
  for (const u of generateBasicUnits()) {
    for (const l of u.lessons) {
      for (const n of l.pattern) {
        assert.ok(isPlayable(n.midi), `${l.title} 有不可弹的音 midi=${n.midi}`);
      }
    }
  }
});

check('toFretNotes 会跳过不可弹的音而不是报错', () => {
  const notes = toFretNotes([28, 27, 33], 0, 20);
  assert.equal(notes.length, 2);
  assert.deepEqual(
    notes.map((n) => n.midi),
    [28, 33],
  );
});

/* ---------------- 打印生成结果（便于人工看） ---------------- */


/* ---------------- 课程数据（转调后的回归） ---------------- */

check('所有课程的音型都在贝斯音域内且可弹', () => {
  for (const unit of COURSE_UNITS) {
    for (const lesson of unit.lessons) {
      assert.ok(lesson.pattern.length > 0, `${lesson.title} 没有音型`);
      for (const n of lesson.pattern) {
        assert.ok(isPlayable(n.midi), `${lesson.title} 有不可弹的音 midi=${n.midi} (${n.name})`);
      }
    }
  }
});

check('所有课程的音都带弦号/品位，且与 MIDI 自洽', () => {
  for (const unit of COURSE_UNITS) {
    for (const lesson of unit.lessons) {
      for (const n of lesson.pattern) {
        assert.ok(n.string != null && n.fret != null, `${lesson.title} 的音缺弦号/品位：${n.name}`);
        assert.equal(
          OPEN_MIDI[n.string as 1 | 2 | 3 | 4] + (n.fret as number),
          n.midi,
          `${lesson.title} 的 ${n.name} 弦品与 MIDI 不符`,
        );
      }
    }
  }
});

check('「空弦长音」这一课必须用真实空弦 28/33/38/43（曾经高一个八度）', () => {
  const lesson = COURSE_UNITS.flatMap((u) => u.lessons).find((l) => l.title.includes('空弦长音'));
  assert.ok(lesson, '找不到「空弦长音」这一课');
  const midis = [...new Set((lesson as NonNullable<typeof lesson>).pattern.map((n) => n.midi))].sort((a, b) => a - b);
  assert.deepEqual(midis, [28, 33, 38, 43]);
});

check('课程里没有任何音高于 1 弦 12 品（新手课不该跑到高把位）', () => {
  for (const unit of COURSE_UNITS) {
    for (const lesson of unit.lessons) {
      for (const n of lesson.pattern) {
        assert.ok(n.midi <= 55, `${lesson.title} 出现 midi=${n.midi}（超过 1 弦 12 品）`);
      }
    }
  }
});

console.log('\n生成结果预览：');
for (const u of generateBasicUnits()) {
  console.log(`  「${u.title}」${u.lessons.length} 节`);
  for (const l of u.lessons) {
    const notes = l.pattern.map((n) => `${n.string}弦${n.fret}品`).join(' ');
    console.log(`    ${l.title}  ${l.pattern.length}拍×${l.loops}遍  ${l.bpmRange[0]}-${l.bpmRange[1]}BPM`);
    console.log(`      ${notes}`);
  }
}

console.log('');
if (fail === 0) {
  console.log(`全部通过：${pass} 项`);
} else {
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
