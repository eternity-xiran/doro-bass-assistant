/**
 * 标准 Expo Metro 配置（已脱离 Meoo 平台）。
 *
 * 原来的 metro.config.js 做了四件事，其中三件是平台运行时的一部分：
 *   1. web 端依赖闸门：import 的包不在 scripts/allowed-deps.json 白名单里就 throw；
 *   2. native-shims 重定向：web 平台把原生模块换成 stub，让预览不白屏；
 *   3. 把 src/jsErrorReporter.ts 注入成前置模块，上报给平台原生模块；
 *   4. 裁剪 node_modules 的 watcher（只影响 dev server 启动速度）。
 *
 * 自建构建里 1–3 都不需要：依赖不再受平台白名单约束，原生模块本来就存在，
 * 错误上报交给 CI/日志即可。第 4 条属于沙箱环境的性能补丁，本地开发不需要。
 *
 * 唯一保留的是 wasm 资产支持：expo-sqlite 的 web Worker 需要它，删了 web 打包会失败。
 * 原生构建不经过这里，不受影响。
 */
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

config.resolver.assetExts = Array.from(new Set([...(config.resolver.assetExts || []), 'wasm']));

module.exports = config;
