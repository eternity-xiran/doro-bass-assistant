/**
 * 生成 16 位身份码。
 *
 * 用法：
 *   node server/aliyun-fc/gen-codes.mjs 20
 *
 * 输出两样东西：
 *   1. 逗号分隔的一行 —— 直接粘进函数环境变量 ACTIVATION_CODES
 *   2. 逐行清单 —— 发给同学时一人一个，方便记录谁用了哪个
 *
 * 【为什么用 crypto.randomInt 而不是 Math.random】
 *   Math.random 是可预测的伪随机（知道种子就能推后续值），
 *   用来生成"准入凭证"不合适。crypto.randomInt 用的是系统熵源。
 */
import { randomInt } from 'node:crypto';

const count = Math.max(1, Math.min(500, Number(process.argv[2]) || 20));

/** 生成一个 16 位、且不以 0 开头的码（方便人工核对与抄写） */
function makeCode() {
  let out = String(randomInt(1, 10)); // 首位 1–9
  for (let i = 1; i < 16; i += 1) out += String(randomInt(0, 10));
  return out;
}

const seen = new Set();
while (seen.size < count) seen.add(makeCode());
const codes = [...seen];

console.error(`已生成 ${codes.length} 个不重复的 16 位身份码\n`);

// stdout 第一段：环境变量格式
console.log('# 粘进阿里云函数环境变量 ACTIVATION_CODES：');
console.log(codes.join(','));
console.log('');

// stdout 第二段：逐行清单
console.log('# 发给测试用户（一人一个，用过就作废）：');
codes.forEach((c, i) => console.log(`${String(i + 1).padStart(2, '0')}. ${c}`));
