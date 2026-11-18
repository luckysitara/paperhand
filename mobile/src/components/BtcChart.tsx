import { useMemo } from 'react';
import { View } from 'react-native';
import Svg, { Defs, Line, LinearGradient, Path, Stop, Text as SvgText } from 'react-native-svg';
import type { BtcPrice } from '@/lib/queries';
import { useSession } from '@/lib/session';

const W = 340;
const H = 140;
const PAD_L = 0;
const PAD_R = 0;
const PAD_T = 16;
const PAD_B = 20;

function fmt(n: number) {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : n.toFixed(0);
}

function timeLabel(ts: number) {
  const d = new Date(ts);
  return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`;
}

export function BtcChart({ prices }: { prices: BtcPrice[] }) {
  const { colors } = useSession();

  const { path, fillPath, min, max, last, change, gridLines, timeLabels } = useMemo(() => {
    if (prices.length < 2) return { path: '', fillPath: '', min: 0, max: 0, last: 0, change: 0, gridLines: [], timeLabels: [] };
    const ps = prices.map((p) => p.p);
    const mn = Math.min(...ps);
    const mx = Math.max(...ps);
    const range = mx - mn || 1;
    const cw = W - PAD_L - PAD_R;
    const ch = H - PAD_T - PAD_B;

    const x = (i: number) => PAD_L + (i / (prices.length - 1)) * cw;
    const y = (v: number) => PAD_T + ch - ((v - mn) / range) * ch;

    const pts = prices.map((p, i) => `${x(i).toFixed(1)},${y(p.p).toFixed(1)}`);
    const linePath = `M${pts.join('L')}`;
    const fill = `${linePath}L${x(prices.length - 1).toFixed(1)},${(H - PAD_B).toFixed(1)}L${PAD_L},${(H - PAD_B).toFixed(1)}Z`;

    const gridCount = 3;
    const grids = [];
    for (let i = 0; i <= gridCount; i++) {
      const v = mn + (range * i) / gridCount;
      grids.push({ y: y(v), label: fmt(v) });
    }

    const labelCount = 4;
    const tLabels = [];
    for (let i = 0; i < labelCount; i++) {
      const idx = Math.round((i / (labelCount - 1)) * (prices.length - 1));
      tLabels.push({ x: x(idx), label: timeLabel(prices[idx].t) });
    }

    const first = ps[0];
    const lst = ps[ps.length - 1];
    return { path: linePath, fillPath: fill, min: mn, max: mx, last: lst, change: ((lst - first) / first) * 100, gridLines: grids, timeLabels: tLabels };
  }, [prices]);

  if (prices.length < 2) return null;

  const up = change >= 0;
  const lineColor = up ? colors.up : colors.down;
  const fillId = 'chartGrad';

  return (
    <View style={{ alignItems: 'center' }}>
      <Svg width={W} height={H} viewBox={`0 0 ${W} ${H}`}>
        <Defs>
          <LinearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={lineColor} stopOpacity="0.25" />
            <Stop offset="1" stopColor={lineColor} stopOpacity="0" />
          </LinearGradient>
        </Defs>
        {gridLines.map((g, i) => (
          <Line key={i} x1={PAD_L} y1={g.y} x2={W - PAD_R} y2={g.y} stroke={colors.line} strokeWidth="0.5" strokeDasharray="4,4" />
        ))}
        <Path d={fillPath} fill={`url(#${fillId})`} />
        <Path d={path} fill="none" stroke={lineColor} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        {timeLabels.map((tl, i) => (
          <SvgText key={i} x={tl.x} y={H - 4} fontSize="10" fill={colors.muted} textAnchor="middle" fontFamily="SpaceGrotesk_400Regular">
            {tl.label}
          </SvgText>
        ))}
      </Svg>
    </View>
  );
}
