/**
 * 打包内视频/音频资源声明。
 * Metro 的 assetExts 已包含 mp4 / m4a，这里只补 TypeScript 的类型声明，
 * 让 `import demo from '../../assets/demo-report.mp4'` 拿到资源 id（number）。
 */
declare module '*.mp4' {
  const assetId: number;
  export default assetId;
}

declare module '*.m4a' {
  const assetId: number;
  export default assetId;
}
/** 节拍器咔哒声（assets/metronome-click.wav） */
declare module '*.wav' {
  const assetId: number;
  export default assetId;
}
