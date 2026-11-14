/**
 * 埋点的纯逻辑（不含任何存储/网络，可在 Node 里断言）。
 *
 * 为什么要单独一个文件：telemetry.ts 要读本机存储（expo-sqlite），
 * 把它拉进 Node 测试会直接 module not found。过滤规则本身是纯函数，抽出来即可测。
 */

export type TelemetryProps = Record<string, number | string>;

/** 取值上限：埋点不该变成第二个数据库 */
export const MAX_STRING = 40;
export const MAX_PROPS = 8;
export const MAX_KEY = 30;

/**
 * 客户端先过滤一遍：只留数字和短字符串。
 *
 * 这条规则是隐私边界的一部分——布尔、对象、null 一律丢掉，
 * 避免哪天有人顺手把 `{ recording: {...} }` 塞进来。
 */
export function sanitizeProps(props: TelemetryProps | undefined): Record<string, number | string> {
  const out: Record<string, number | string> = {};
  if (!props) return out;
  let count = 0;
  for (const [key, value] of Object.entries(props)) {
    if (count >= MAX_PROPS) break;
    const name = String(key).slice(0, MAX_KEY);
    if (typeof value === 'number' && Number.isFinite(value)) {
      out[name] = Math.round(value * 100) / 100;
      count += 1;
    } else if (typeof value === 'string') {
      out[name] = value.slice(0, MAX_STRING);
      count += 1;
    }
  }
  return out;
}
