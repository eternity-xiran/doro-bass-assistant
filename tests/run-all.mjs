/**
 * 跑全部纯逻辑断言。
 *
 * 每个 suite 一个独立 tsconfig：它们编译出来的产物互不干扰，
 * 也避免把 React Native 的类型拖进 Node 环境（tests/ 下的 tsconfig 只带 node types）。
 *
 * 用法：pnpm test
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const tscBin = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');

/** [suite 名, 编译后的入口文件] */
const suites = [
  ['acceptance', 'acceptance-check.js'],
  ['recording-analysis', 'recording-analysis.test.js'],
  ['live-run', 'live-run.test.js'],
  ['metronome', 'metronome.test.js'],
  ['rhythm', 'rhythm-score.test.js'],
  ['video-source', 'video-source.test.js'],
  ['job-view', 'job-view.test.js'],
  ['backend-mode', 'backend-mode.test.js'],
  ['ai', 'ai.test.js'],
  ['telemetry', 'telemetry.test.js'],
  ['framing', 'framing.test.js'],
  ['bassline', 'bassline.test.js'],
  ['remedy', 'remedy.test.js'],
  ['backing', 'backing.test.js'],
  ['bassline-gen', 'bassline-gen.test.js'],
  ['bassline-run', 'bassline-run.test.js'],
  ['adaptive-spec', 'adaptive-spec.test.js'],
  ['chord-detect', 'chord-detect.test.js'],
  ['chord-steps', 'chord-steps.test.js'],
  ['score-explain', 'score-explain.test.js'],
  ['pitch-octave', 'pitch-octave.test.js'],
  ['style-prefs', 'style-prefs.test.js'],
  ['lesson-octave', 'lesson-octave.test.js'],
  ['path-lessons', 'path-lessons.test.js'],
  ['rhythm-grid', 'rhythm-grid.test.js'],
  ['onset-detect', 'onset-detect.test.js'],
  ['rhythm-run', 'rhythm-run.test.js'],
  ['activation', 'activation.test.js'],
  ['lesson-gen', 'lesson-gen.test.js'],
  ['tab-layout', 'tab-layout.test.js'],
  ['report-marks', 'report-marks.test.js'],
  ['posture-evidence', 'posture-evidence.test.js'],
  ['tutorial-data', 'tutorial-data.test.js'],
];

let failed = 0;
const failedNames = [];

for (const [name, entry] of suites) {
  console.log(`\n=== ${name} ===`);
  const compile = spawnSync(process.execPath, [tscBin, '-p', path.join(here, `tsconfig.${name}.json`)], {
    stdio: 'inherit',
  });
  if (compile.status !== 0) {
    console.error(`✗ ${name}: 编译失败`);
    failed += 1;
    failedNames.push(name);
    continue;
  }
  const run = spawnSync(process.execPath, [path.join(here, `build-${name}`, 'tests', entry)], {
    stdio: 'inherit',
  });
  if (run.status !== 0) {
    console.error(`✗ ${name}: 断言失败`);
    failed += 1;
    failedNames.push(name);
  }
}

console.log('');
if (failed === 0) {
  console.log(`✓ 全部 ${suites.length} 组断言通过`);
  process.exit(0);
}
console.error(`✗ ${failed}/${suites.length} 组失败：${failedNames.join(', ')}`);
process.exit(1);
