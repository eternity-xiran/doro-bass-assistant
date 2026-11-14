/** 后端模式状态机的验收断言（纯逻辑，不碰网络）。 */
import assert from 'node:assert/strict';
import {
  OfflineBackendError,
  getBackendMode,
  isOffline,
  setBackendMode,
  subscribeBackendMode,
} from '../src/services/backend-mode';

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

/* 每个用例自己收尾，避免互相污染 */
function reset() {
  setBackendMode('unknown');
}

check('初始状态是 unknown（还没探过）', () => {
  reset();
  assert.equal(getBackendMode(), 'unknown');
  assert.equal(isOffline(), false);
});

check('置为 offline 后 isOffline 为真', () => {
  reset();
  setBackendMode('offline');
  assert.equal(getBackendMode(), 'offline');
  assert.equal(isOffline(), true);
});

check('置为 online 后 isOffline 为假（能连上就不该拦请求）', () => {
  reset();
  setBackendMode('online');
  assert.equal(isOffline(), false);
});

check('订阅者能收到状态变化', () => {
  reset();
  const seen: string[] = [];
  const unsub = subscribeBackendMode((m) => seen.push(m));
  setBackendMode('offline');
  setBackendMode('online');
  unsub();
  assert.deepEqual(seen, ['offline', 'online']);
});

check('设置成相同的值不重复通知（避免界面抖动）', () => {
  reset();
  const seen: string[] = [];
  const unsub = subscribeBackendMode((m) => seen.push(m));
  setBackendMode('offline');
  setBackendMode('offline');
  unsub();
  assert.deepEqual(seen, ['offline']);
});

check('取消订阅之后不再收到通知（组件卸载不泄漏）', () => {
  reset();
  let count = 0;
  const unsub = subscribeBackendMode(() => {
    count += 1;
  });
  setBackendMode('offline');
  unsub();
  setBackendMode('online');
  assert.equal(count, 1);
});

check('一个监听器抛错不影响其他监听器', () => {
  reset();
  let reached = false;
  const bad = subscribeBackendMode(() => {
    throw new Error('boom');
  });
  const good = subscribeBackendMode(() => {
    reached = true;
  });
  setBackendMode('offline');
  bad();
  good();
  assert.equal(reached, true);
});

check('本地模式的错误对象带得出去、消息可读', () => {
  const err = new OfflineBackendError();
  assert.equal(err.name, 'OfflineBackendError');
  assert.ok(err.message.includes('本地模式'), err.message);
  assert.ok(err instanceof Error);
});

reset();

console.log('');
if (fail === 0) {
  console.log(`全部通过：${pass} 项`);
} else {
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
