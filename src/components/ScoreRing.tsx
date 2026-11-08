/**
 * 评分环：用 react-native-svg 画圆弧进度（禁用 @expo/vector-icons 类依赖）。
 */
import Svg, { Circle, G, Text as SvgText } from 'react-native-svg';
import { scoreColor } from '../constants/theme';

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

function arcPath(cx: number, cy: number, r: number, ratio: number): string {
  const clamped = Math.max(0, Math.min(0.9999, ratio));
  const start = polarToCartesian(cx, cy, r, 0);
  const end = polarToCartesian(cx, cy, r, clamped * 360);
  const largeArc = clamped > 0.5 ? 1 : 0;
  return `M ${start.x} ${start.y} A ${r} ${r} 0 ${largeArc} 1 ${end.x} ${end.y}`;
}

export function ScoreRing({
  score,
  size = 96,
  strokeWidth = 8,
  label,
}: {
  /** null = 本次没测量到（显示"—"，不画进度环） */
  score: number | null;
  size?: number;
  strokeWidth?: number;
  label?: string;
}) {
  const cx = size / 2;
  const r = (size - strokeWidth) / 2 - 2;
  const hasScore = score != null;
  const ratio = hasScore ? Math.max(0, Math.min(100, score)) / 100 : 0;
  const color = scoreColor(score);
  return (
    <Svg width={size} height={size}>
      <Circle cx={cx} cy={cx} r={r} stroke="rgba(244,239,230,0.08)" strokeWidth={strokeWidth} fill="none" />
      {hasScore ? (
        <G>
          <Circle
            cx={cx}
            cy={cx}
            r={r}
            stroke={color}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            fill="none"
            strokeDasharray={`${2 * Math.PI * r}`}
            strokeDashoffset={`${2 * Math.PI * r * (1 - ratio)}`}
            transform={`rotate(-90 ${cx} ${cx})`}
          />
        </G>
      ) : null}
      <SvgText x={cx} y={cx + 2} fill={color} fontSize={size * 0.28} fontWeight="700" textAnchor="middle">
        {hasScore ? Math.round(score) : '—'}
      </SvgText>
      {label ? (
        <SvgText x={cx} y={cx + size * 0.24} fill="rgba(244,239,230,0.55)" fontSize={size * 0.11} textAnchor="middle">
          {label}
        </SvgText>
      ) : null}
    </Svg>
  );
}

/** 迷你环形指标（复盘页三项评分用） */
export function MiniScore({ score, label }: { score: number | null; label: string }) {
  return <ScoreRing score={score} size={72} strokeWidth={6} label={label} />;
}

export { arcPath };
