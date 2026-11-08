/** 录像历史展示规则的验收断言（纯逻辑）。 */
import assert from 'node:assert/strict';
import {
  canOpenReport,
  failureStageText,
  formatJobTime,
  jobStatusLabel,
  jobSummaryLine,
  mergeJobLists,
  sortJobsNewestFirst,
} from '../src/services/recording/job-view';
import type { RecordingJob } from '../src/types/session';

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

function job(overrides: Partial<RecordingJob> = {}): RecordingJob {
  return {
    id: 'job-1',
    status: 'done',
    source: 'real',
    createdAt: 1_700_000_000_000,
    ...overrides,
  };
}

check('状态文案与色调：done / processing / failed / queued', () => {
  assert.deepEqual(jobStatusLabel(job({ status: 'done' })), { label: '已完成', tone: 'lime' });
  assert.deepEqual(jobStatusLabel(job({ status: 'processing' })), { label: '分析中', tone: 'amber' });
  assert.deepEqual(jobStatusLabel(job({ status: 'failed' })), { label: '失败', tone: 'danger' });
  assert.deepEqual(jobStatusLabel(job({ status: 'queued' })), { label: '排队中', tone: 'neutral' });
});

check('排序：新的在前（不依赖后端顺序）', () => {
  const list = [
    job({ id: 'a', createdAt: 100 }),
    job({ id: 'c', createdAt: 300 }),
    job({ id: 'b', createdAt: 200 }),
  ];
  assert.deepEqual(
    sortJobsNewestFirst(list).map((j) => j.id),
    ['c', 'b', 'a'],
  );
});

check('排序不改原数组', () => {
  const list = [job({ id: 'a', createdAt: 100 }), job({ id: 'b', createdAt: 200 })];
  sortJobsNewestFirst(list);
  assert.deepEqual(
    list.map((j) => j.id),
    ['a', 'b'],
  );
});

check('只有 done 能打开报告', () => {
  assert.equal(canOpenReport(job({ status: 'done' })), true);
  assert.equal(canOpenReport(job({ status: 'processing' })), false);
  assert.equal(canOpenReport(job({ status: 'failed' })), false);
  assert.equal(canOpenReport(job({ status: 'queued' })), false);
});

check('失败卡点：按 stage 给出可行动的解释', () => {
  assert.match(failureStageText(job({ status: 'failed', failureStage: 'extract' })) ?? '', /抽帧/);
  assert.match(failureStageText(job({ status: 'failed', failureStage: 'upload' })) ?? '', /上传/);
  assert.match(failureStageText(job({ status: 'failed', failureStage: 'analyze' })) ?? '', /画面/);
});

check('失败但没有 stage 时退回原始错误文案', () => {
  assert.equal(
    failureStageText(job({ status: 'failed', errorMessage: '网络中断' })),
    '网络中断',
  );
  assert.equal(failureStageText(job({ status: 'failed' })), '失败了，原因不明');
});

check('没失败就没有卡点文案', () => {
  assert.equal(failureStageText(job({ status: 'done' })), null);
});

check('摘要：done 显示帧数', () => {
  assert.equal(
    jobSummaryLine(job({ status: 'done', analyzedFrames: 28, totalFrames: 30 })),
    '分析了 28/30 帧',
  );
});

check('摘要：done 但没帧数时说"分析完成"，不显示 0/0', () => {
  assert.equal(jobSummaryLine(job({ status: 'done' })), '分析完成');
});

check('摘要：processing 显示进度，没规划帧时不说 0/0', () => {
  assert.equal(
    jobSummaryLine(job({ status: 'processing', analyzedFrames: 6, totalFrames: 30 })),
    '正在分析 6/30 帧',
  );
  assert.equal(jobSummaryLine(job({ status: 'processing' })), '正在准备分析');
});

check('摘要：failed 用卡点解释，queued 说等待', () => {
  assert.match(jobSummaryLine(job({ status: 'failed', failureStage: 'extract' })) ?? '', /抽帧/);
  assert.equal(jobSummaryLine(job({ status: 'queued' })), '等待开始');
});

check('时间格式：非法值显示 --，正常值 MM/DD HH:mm', () => {
  assert.equal(formatJobTime(0), '--');
  assert.equal(formatJobTime(Number.NaN), '--');
  const text = formatJobTime(new Date(2026, 10, 8, 20, 35).getTime());
  assert.equal(text, '11/08 20:35');
});

/* ---------- 云端 + 本机合并 ---------- */

check('合并：同 id 以云端为准（状态更权威）', () => {
  const remote = [job({ id: 'a', status: 'done', createdAt: 200, totalFrames: 30 })];
  const local = [job({ id: 'a', status: 'processing', createdAt: 200 })];
  const merged = mergeJobLists(remote, local);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].status, 'done');
  assert.equal(merged[0].totalFrames, 30);
});

check('合并：本机独有的一条要保留（刚录完还没同步）', () => {
  const remote = [job({ id: 'a', createdAt: 200 })];
  const local = [job({ id: 'b', status: 'processing', createdAt: 300 })];
  const merged = mergeJobLists(remote, local);
  assert.deepEqual(merged.map((j) => j.id), ['b', 'a']);
});

check('合并：结果按时间倒序', () => {
  const remote = [job({ id: 'a', createdAt: 100 }), job({ id: 'c', createdAt: 300 })];
  const local = [job({ id: 'b', createdAt: 200 })];
  assert.deepEqual(mergeJobLists(remote, local).map((j) => j.id), ['c', 'b', 'a']);
});

check('合并：按 limit 截断，保留最新的', () => {
  const remote = [
    job({ id: 'a', createdAt: 100 }),
    job({ id: 'b', createdAt: 200 }),
    job({ id: 'c', createdAt: 300 }),
  ];
  assert.deepEqual(mergeJobLists(remote, [], 2).map((j) => j.id), ['c', 'b']);
});

check('合并：两边都空时返回空数组', () => {
  assert.deepEqual(mergeJobLists([], []), []);
});

check('合并：不因重复 id 产生多余条目', () => {
  const remote = [job({ id: 'a', createdAt: 100 })];
  const local = [job({ id: 'a', createdAt: 100 })];
  assert.equal(mergeJobLists(remote, local).length, 1);
});

console.log('');
if (fail === 0) {
  console.log(`全部通过：${pass} 项`);
} else {
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
