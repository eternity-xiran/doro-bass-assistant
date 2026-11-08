/**
 * 陪练页实时音准曲线：把最近若干秒的逐帧测频读数画成滚动折线。
 * 中心线 = 当前目标音的标准音高，纵轴为音分偏差（±100 音分即一个半音）。
 * 数据来自 tracker.getLivePoints()，由本组件内部定时器按帧拉取，
 * 不经过引擎快照，避免高频 setState 拖慢节拍循环。
 */
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Line, Path, Rect } from 'react-native-svg';
import { palette, radius, spacing, typography } from '../constants/theme';
import type { LivePoint } from '../services/pitch-tracker';

const WINDOW_SEC = 6;
/** 纵轴满量程音分：超出会被截断到边缘 */
const RANGE_CENTS = 100;
const HEIGHT = 74;

export default function PitchLiveCurve({
  points,
  listening,
}: {
  /** 采样点序列（t 为相对追踪器启动的秒数） */
  points: LivePoint[];
  /** 是否已建立真实采集通道 */
  listening: boolean;
}) {
  const [width, setWidth] = useState(0);

  if (!listening) {
    return (
      <View style={styles.wrap}>
        <View style={styles.headRow}>
          <Text style={styles.label}>实时音准</Text>
          <Text style={styles.warn}>未启用实时听音</Text>
        </View>
        <View style={styles.placeholder}>
          <Text style={styles.placeholderText}>采集不可用时此处不显示任何模拟曲线</Text>
        </View>
      </View>
    );
  }

  const lastT = points.length > 0 ? points[points.length - 1].t : 0;
  const rightEdge = Math.max(WINDOW_SEC, lastT);
  const leftEdge = rightEdge - WINDOW_SEC;
  const w = width || 320;
  const xOf = (t: number) => ((t - leftEdge) / WINDOW_SEC) * w;
  const yOf = (cents: number) => HEIGHT / 2 - (Math.max(-RANGE_CENTS, Math.min(RANGE_CENTS, cents)) / RANGE_CENTS) * (HEIGHT / 2 - 4);

  // 只在连续区间内连线，「没听到」处断开，避免画出假趋势
  let d = '';
  let penDown = false;
  for (const p of points) {
    if (p.t < leftEdge) continue;
    if (!p.voiced || p.cents == null) {
      penDown = false;
      continue;
    }
    const x = xOf(p.t).toFixed(1);
    const y = yOf(p.cents).toFixed(1);
    d += `${penDown ? 'L' : 'M'} ${x} ${y} `;
    penDown = true;
  }

  const latest = [...points].reverse().find((p) => p.voiced && p.cents != null);
  const deviation = latest?.cents ?? null;

  return (
    <View style={styles.wrap} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      <View style={styles.headRow}>
        <Text style={styles.label}>实时音准（最近 {WINDOW_SEC}s）</Text>
        <Text style={styles.reading}>
          {deviation == null
            ? '聆听中…'
            : `${deviation > 0 ? '偏高' : deviation < 0 ? '偏低' : '正中'} ${deviation > 0 ? '+' : ''}${deviation}`}
        </Text>
      </View>
      <View style={styles.chart}>
        {width > 0 ? (
          <Svg width={w} height={HEIGHT}>
            {/* 命中容差带在图外由父级控制，这里只画基准与网格 */}
            <Rect x={0} y={0} width={w} height={HEIGHT} fill="rgba(244,239,230,0.03)" rx={4} />
            <Line x1={0} y1={HEIGHT * 0.25} x2={w} y2={HEIGHT * 0.25} stroke="rgba(244,239,230,0.07)" strokeWidth={1} />
            <Line x1={0} y1={HEIGHT * 0.75} x2={w} y2={HEIGHT * 0.75} stroke="rgba(244,239,230,0.07)" strokeWidth={1} />
            <Line x1={0} y1={HEIGHT / 2} x2={w} y2={HEIGHT / 2} stroke={palette.lime} strokeWidth={1} strokeDasharray="4 4" opacity={0.55} />
            {d ? <Path d={d} stroke={palette.amber} strokeWidth={2} fill="none" strokeLinecap="round" strokeLinejoin="round" /> : null}
          </Svg>
        ) : (
          <View style={styles.sizer} onLayout={(e) => setWidth(e.nativeEvent.layout.width)} />
        )}
      </View>
      <View style={styles.axisRow}>
        <Text style={styles.axis}>+{RANGE_CENTS} 音分</Text>
        <Text style={styles.axis}>标准音</Text>
        <Text style={styles.axis}>−{RANGE_CENTS} 音分</Text>
      </View>
    </View>
  );
}

/** 供页面使用的采样拉取 hook：每 120ms 读一次环形序列 */
export function useLiveSamples(getPoints: () => LivePoint[], active: boolean): LivePoint[] {
  const [list, setList] = useState<LivePoint[]>([]);
  useEffect(() => {
    if (!active) {
      setList([]);
      return;
    }
    const timer = setInterval(() => setList(getPoints().slice()), 120);
    return () => clearInterval(timer);
  }, [getPoints, active]);
  return list;
}

const styles = StyleSheet.create({
  wrap: { gap: 4 },
  headRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' },
  label: { ...typography.caption, color: palette.textDim },
  reading: { fontSize: 12, fontWeight: '700', color: palette.amber },
  warn: { fontSize: 11, fontWeight: '600', color: palette.danger },
  chart: { borderRadius: radius.sm, overflow: 'hidden', backgroundColor: palette.bgCard, borderWidth: 1, borderColor: 'rgba(244,239,230,0.06)' },
  sizer: { width: '100%', height: HEIGHT },
  placeholder: {
    height: HEIGHT,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(244,239,230,0.03)',
    borderWidth: 1,
    borderColor: 'rgba(244,239,230,0.06)',
    borderStyle: 'dashed',
    paddingHorizontal: spacing.md,
  },
  placeholderText: { fontSize: 11, color: palette.textMuted, textAlign: 'center' },
  axisRow: { flexDirection: 'row', justifyContent: 'space-between' },
  axis: { fontSize: 10, color: 'rgba(244,239,230,0.35)' },
});
