import { useEffect, useMemo, useRef } from 'react';
import { Animated, View } from 'react-native';
import Svg, { Circle, Defs, Line, LinearGradient, Path, Stop, Text as SvgText } from 'react-native-svg';
import type { BtcPrice } from '@/lib/queries';
import { useSession } from '@/lib/session';

const AnimatedCircle = Animated.createAnimatedComponent(Circle);

const W = 340;
const H = 160;
const PAD_L = 0;
const PAD_R = 55;
const PAD_T = 10;
const PAD_B = 22;

function fmtPrice(n: number) {
  return '$' + n.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 });
}

function timeLabel(ts: number) {
  const d = new Date(ts);
  return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`;
}

export function BtcChart({ prices, beatPrice }: { prices: BtcPrice[]; beatPrice?: number }) {
  const { colors } = useSession();
  const pulse = useRef(new Animated.Value(0.4)).current;

  useEffect(() => {
    const anim = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 800, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0.3, duration: 800, useNativeDriver: true }),
      ]),
    );
    anim.start();
    return () => anim.stop();
  }, [pulse]);

  const { path, fillPath, lastX, lastY, change, priceLabels, timeLabels, beatY } = useMemo(() => {
    if (prices.length < 2) return { path: '', fillPath: '', lastX: 0, lastY: 0, change: 0, priceLabels: [], timeLabels: [], beatY: null };
    const ps = prices.map((p) => p.p);
    const mn = Math.min(...ps, beatPrice ?? Infinity);
    const mx = Math.max(...ps, beatPrice ?? -Infinity);
    const range = mx - mn || 1;
    const pad = range * 0.05;
    const adjMin = mn - pad;
    const adjMax = mx + pad;
    const adjRange = adjMax - adjMin;
    const cw = W - PAD_L - PAD_R;
    const ch = H - PAD_T - PAD_B;

    const x = (i: number) => PAD_L + (i / (prices.length - 1)) * cw;
    const y = (v: number) => PAD_T + ch - ((v - adjMin) / adjRange) * ch;

    const pts = prices.map((p, i) => `${x(i).toFixed(1)},${y(p.p).toFixed(1)}`);
    const linePath = `M${pts.join('L')}`;
    const lx = x(prices.length - 1);
    const ly = y(ps[ps.length - 1]);
    const fill = `${linePath}L${lx.toFixed(1)},${(H - PAD_B).toFixed(1)}L${PAD_L},${(H - PAD_B).toFixed(1)}Z`;

    const pLabels: { y: number; label: string }[] = [];
    const steps = 3;
    for (let i = 0; i <= steps; i++) {
      const v = adjMin + (adjRange * i) / steps;
      pLabels.push({ y: y(v), label: fmtPrice(v) });
    }

    const labelCount = 4;
    const tLabels: { x: number; label: string }[] = [];
    for (let i = 0; i < labelCount; i++) {
      const idx = Math.round((i / (labelCount - 1)) * (prices.length - 1));
      tLabels.push({ x: x(idx), label: timeLabel(prices[idx].t) });
    }

    const first = ps[0];
    const lst = ps[ps.length - 1];
    return {
      path: linePath,
      fillPath: fill,
      lastX: lx,
      lastY: ly,
      change: ((lst - first) / first) * 100,
      priceLabels: pLabels,
      timeLabels: tLabels,
      beatY: beatPrice != null ? y(beatPrice) : null,
    };
  }, [prices, beatPrice]);

  if (prices.length < 2) return null;

  const up = change >= 0;
  const lineColor = up ? colors.up : colors.down;
  const fillId = 'chartGrad';

  return (
    <View style={{ alignItems: 'center' }}>
      <Svg width={W} height={H} viewBox={`0 0 ${W} ${H}`}>
        <Defs>
          <LinearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={lineColor} stopOpacity="0.3" />
            <Stop offset="1" stopColor={lineColor} stopOpacity="0" />
          </LinearGradient>
        </Defs>
        {/* horizontal grid + right-side price labels */}
        {priceLabels.map((g, i) => (
          <Line key={`g${i}`} x1={PAD_L} y1={g.y} x2={W - PAD_R} y2={g.y} stroke={colors.line} strokeWidth="0.5" strokeDasharray="4,4" />
        ))}
        {priceLabels.map((g, i) => (
          <SvgText key={`p${i}`} x={W - PAD_R + 6} y={g.y + 4} fontSize="9" fill={colors.muted} fontFamily="SpaceGrotesk_400Regular">
            {g.label}
          </SvgText>
        ))}
        {/* price to beat dashed line */}
        {beatY != null ? (
          <>
            <Line x1={PAD_L} y1={beatY} x2={W - PAD_R} y2={beatY} stroke={colors.muted} strokeWidth="1" strokeDasharray="6,4" />
            <SvgText x={W - PAD_R + 6} y={beatY + 4} fontSize="9" fill={colors.muted} fontFamily="SpaceGrotesk_400Regular">
              beat
            </SvgText>
          </>
        ) : null}
        {/* fill + line */}
        <Path d={fillPath} fill={`url(#${fillId})`} />
        <Path d={path} fill="none" stroke={lineColor} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        {/* pulsing live dot */}
        <AnimatedCircle cx={lastX} cy={lastY} r={8} fill={lineColor} opacity={pulse} />
        <Circle cx={lastX} cy={lastY} r={4} fill={lineColor} />
        <Circle cx={lastX} cy={lastY} r={2} fill="#fff" />
        {/* time labels */}
        {timeLabels.map((tl, i) => (
          <SvgText key={`t${i}`} x={tl.x} y={H - 4} fontSize="10" fill={colors.muted} textAnchor="middle" fontFamily="SpaceGrotesk_400Regular">
            {tl.label}
          </SvgText>
        ))}
      </Svg>
    </View>
  );
}
