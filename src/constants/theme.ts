/**
 * 设计系统：深色舞台感 —— 近黑底 + 琥珀主色 + 青柠辅助色
 */
export const palette = {
  bg: '#0B0A08',
  bgElevated: '#15130F',
  bgCard: '#1C1916',
  bgInput: '#221E19',
  border: '#2E2823',
  borderStrong: '#443B31',

  amber: '#F0A831',
  amberSoft: '#FFD08A',
  amberDim: 'rgba(240,168,49,0.14)',
  lime: '#B7D94C',
  limeDim: 'rgba(183,217,76,0.14)',
  danger: '#E8654B',
  dangerDim: 'rgba(232,101,75,0.16)',
  info: '#6FB6C9',

  text: '#F4EFE6',
  textDim: '#A89C8B',
  textSecondary: '#A89C8B',
  textMuted: '#6E645A',
} as const;

export const radius = {
  sm: 8,
  md: 14,
  lg: 20,
  xl: 28,
  full: 999,
  pill: 999,
} as const;

export const spacing = {
  xs: 6,
  sm: 10,
  md: 16,
  lg: 22,
  xl: 30,
  xxl: 44,
} as const;

export const typography = {
  h1: { fontSize: 26, fontWeight: '700' as const, color: palette.text },
  h2: { fontSize: 18, fontWeight: '700' as const, color: palette.text },
  button: { fontSize: 15.5, fontWeight: '700' as const },
  display: { fontSize: 30, fontWeight: '700' as const, letterSpacing: 0.5, color: palette.text },
  title: { fontSize: 21, fontWeight: '700' as const, color: palette.text },
  subtitle: { fontSize: 16, fontWeight: '600' as const, color: palette.text },
  body: { fontSize: 14.5, fontWeight: '400' as const, color: palette.text, lineHeight: 22 },
  label: { fontSize: 12.5, fontWeight: '600' as const, color: palette.textSecondary, letterSpacing: 1.2 },
  caption: { fontSize: 12, fontWeight: '400' as const, color: palette.textMuted, lineHeight: 17 },
  mono: { fontSize: 13, fontFamily: 'monospace', color: palette.textSecondary },
  scoreBig: { fontSize: 52, fontWeight: '800' as const, color: palette.amber },
} as const;

export function scoreColor(score: number | null | undefined): string {
  if (score == null) return palette.textMuted;
  if (score >= 85) return palette.lime;
  if (score >= 70) return palette.amber;
  return palette.danger;
}
