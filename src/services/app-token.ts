/**
 * App 调用凭证（构建时注入）。
 *
 * ============================================================
 * 为什么 URL 不能当凭证
 * ============================================================
 * `EXPO_PUBLIC_*` 会被**内联进 JS bundle**。任何人拿到 APK（或抓一次包）
 * 就能读出 `https://xxx.fcapp.run`，然后绕过 App 直接调 —— 烧的是你的模型额度。
 *
 * 加一个 token 并不能让"提取"变不可能（它也在包里），但能把三件事做到：
 *   1. 不知道 token 的人调不动（大部分"顺手刷一下"的人止步于此）
 *   2. token 可以**轮换**：换掉后所有旧包立刻失效，不用等下架
 *   3. 泄露不再是"永久敞开"，而是"换一次就止血"
 *
 * 真要做到"不可提取"，只能把调用放到你自己的服务端（App 只调你的接口），
 * 那是另一个量级的工程，测试版不值得。
 */

const RAW = process.env.EXPO_PUBLIC_APP_TOKEN || '';

/** 是否配置了凭证（没配就不带这个头，兼容还没升级的服务端） */
export function hasAppToken(): boolean {
  return RAW.trim().length > 0;
}

/** 需要给请求带上的头；没配时返回空对象 */
export function appTokenHeaders(): Record<string, string> {
  const token = RAW.trim();
  return token ? { 'X-App-Token': token } : {};
}
