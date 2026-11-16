/**
 * 激活码的纯逻辑（不碰存储、不联网，可在 Node 里断言）。
 *
 * 为什么单独一个文件：activation.ts 要读本机存储（expo-sqlite），
 * 把它拉进 Node 测试会直接 module not found。
 * 而"码怎么规范化、怎么分组显示、错误怎么说人话"全是纯函数，抽出来就能测。
 */

/** 服务端返回的原因，用来决定界面提示哪句话 */
export type RedeemReason =
  | 'format' // 位数不对（本地就该拦住，正常不会出现）
  | 'invalid' // 不在白名单里
  | 'used' // 已经被别的设备用过
  | 'not_configured' // 服务端没配 OSS
  | 'upstream' // OSS 出错
  | 'network' // 请求没发出去 / 超时
  | 'not_enabled'; // 构建时没配地址

/**
 * 只留数字，最多 16 位。
 * 用户从微信复制过来的码可能带空格、横线、甚至零宽字符，
 * 一律清洗掉——否则"看起来一样"的码会验证失败，用户完全不知道为什么。
 */
export function normalizeCode(input: string): string {
  return (input || '').replace(/\D/g, '').slice(0, 16);
}

/** 是否已经凑够 16 位 */
export function isCompleteCode(code: string): boolean {
  return normalizeCode(code).length === 16;
}

/** 输入框里按 4 位一组显示：1234 5678 9012 3456 */
export function formatCode(code: string): string {
  const digits = normalizeCode(code);
  return digits.replace(/(\d{4})(?=\d)/g, '$1 ');
}

/** 把原因翻成一句人话（不写"错误码 409"这种没人看得懂的东西） */
export function reasonText(reason: RedeemReason): string {
  switch (reason) {
    case 'format':
      return '身份码是 16 位数字，检查一下是否输全了。';
    case 'invalid':
      return '这个身份码无效，请确认是否输错。';
    case 'used':
      return '这个身份码已经被使用过了。每个码只能激活一次。';
    case 'not_configured':
      return '服务端还没准备好（缺少存储配置），请联系开发者。';
    case 'upstream':
      return '服务器暂时忙不过来，稍等一会儿再试。';
    case 'network':
      return '连不上服务器。首次激活需要联网，请检查网络后重试。';
    case 'not_enabled':
      return '这个版本没有开启激活。';
    default:
      return '激活失败，请重试。';
  }
}
