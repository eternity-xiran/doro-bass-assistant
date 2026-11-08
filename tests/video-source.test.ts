/** 报告播放地址选择的验收断言（签名 URL 1 小时过期这件事的核心规则）。 */
import assert from 'node:assert/strict';
import {
  canRefreshVideoUrl,
  chooseVideoSource,
  deriveVideoPath,
  DEMO_VIDEO_SENTINEL,
} from '../src/services/recording/video-source';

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

check('示例报告固定用打包内视频', () => {
  assert.equal(chooseVideoSource({ source: 'mock' }), DEMO_VIDEO_SENTINEL);
});

check('现场重签的地址优先级最高（压过已过期的旧地址）', () => {
  const url = chooseVideoSource({
    source: 'real',
    videoUrl: 'https://old.expired/video.mp4',
    videoPath: 'u1/s1/video.mp4',
    localUri: 'file:///cache/v.mp4',
    freshSignedUrl: 'https://fresh/video.mp4',
  });
  assert.equal(url, 'https://fresh/video.mp4');
});

check('重签失败时退回报告里的旧地址（也许还没过期）', () => {
  const url = chooseVideoSource({
    source: 'real',
    videoUrl: 'https://old/video.mp4',
    videoPath: 'u1/s1/video.mp4',
    freshSignedUrl: null,
  });
  assert.equal(url, 'https://old/video.mp4');
});

check('没有 videoUrl 时退回本机文件', () => {
  const url = chooseVideoSource({
    source: 'real',
    videoPath: 'u1/s1/video.mp4',
    localUri: 'file:///cache/v.mp4',
    freshSignedUrl: null,
  });
  assert.equal(url, 'file:///cache/v.mp4');
});

check('什么都没有 → null（页面会提示重新上传，而不是黑屏）', () => {
  assert.equal(chooseVideoSource({ source: 'real' }), null);
});

check('videoPath 存在即可重签；空串/null 视为不可重签', () => {
  assert.equal(canRefreshVideoUrl('u1/s1/video.mp4'), true);
  assert.equal(canRefreshVideoUrl(''), false);
  assert.equal(canRefreshVideoUrl(undefined), false);
  assert.equal(canRefreshVideoUrl(null), false);
});

check('有 videoPath 的报告一定可以被"刷新链接重试"救回来', () => {
  // 这是修复的核心：旧实现只存了 1 小时签名 URL，过期后没有任何补救手段
  const path = 'u1/s1/video.mp4';
  assert.equal(canRefreshVideoUrl(path), true);
  const recovered = chooseVideoSource({
    source: 'real',
    videoUrl: 'https://expired/video.mp4',
    videoPath: path,
    freshSignedUrl: 'https://new-sign/video.mp4',
  });
  assert.equal(recovered, 'https://new-sign/video.mp4');
});


/* ---------- 老报告：按固定布局反推路径 ---------- */

check('反推路径：能拼出 {userId}/{sessionId}/video.mp4', () => {
  assert.equal(deriveVideoPath('u-1', 's-9'), 'u-1/s-9/video.mp4');
});

check('反推路径：缺 userId 或 sessionId 时返回 null（不编路径）', () => {
  assert.equal(deriveVideoPath(null, 's-9'), null);
  assert.equal(deriveVideoPath('u-1', null), null);
  assert.equal(deriveVideoPath('', 's-9'), null);
  assert.equal(deriveVideoPath('u-1', ''), null);
});

check('反推出来的路径可以直接拿去重签（修复老报告的关键）', () => {
  const path = deriveVideoPath('u-1', 's-9');
  assert.notEqual(path, null);
  assert.equal(canRefreshVideoUrl(path), true);
});

console.log('');
if (fail === 0) {
  console.log(`全部通过：${pass} 项`);
} else {
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
