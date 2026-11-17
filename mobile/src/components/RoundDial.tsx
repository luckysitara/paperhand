import { View } from 'react-native';
import Svg, { Circle, Line as SvgLine } from 'react-native-svg';
import { clockTime, mmss } from '@/lib/clock';
import { useSession } from '@/lib/session';
import { T } from './ui';

const SIZE = 248;
const R = 104;
const C = 2 * Math.PI * R;

/**
 * The 15-minute round as a dial: the arc is time left, the 15 ticks are minutes, and the
 * last minute (when orders lock) is marked so players see the cut-off coming.
 */
export function RoundDial({ openTime, closeTime, now, lockoutSec }: { openTime: string | null; closeTime: string | null; now: number; lockoutSec: number }) {
  const { colors } = useSession();
  const open = openTime ? Date.parse(openTime) : now;
  const close = closeTime ? Date.parse(closeTime) : now;
  const total = Math.max(1, close - open);
  const left = Math.max(0, close - now);
  const frac = Math.min(1, left / total);
  const locked = left <= lockoutSec * 1000;
  const lockFrac = (lockoutSec * 1000) / total;
  const arcColor = locked ? colors.down : colors.accent;

  const ticks = Array.from({ length: 15 }, (_, i) => {
    const a = (i / 15) * 2 * Math.PI - Math.PI / 2;
    const r1 = R + 14;
    const r2 = R + (i % 5 === 0 ? 24 : 19);
    return { x1: SIZE / 2 + r1 * Math.cos(a), y1: SIZE / 2 + r1 * Math.sin(a), x2: SIZE / 2 + r2 * Math.cos(a), y2: SIZE / 2 + r2 * Math.sin(a), k: i };
  });

  return (
    <View
      accessible
      accessibilityRole="timer"
      accessibilityLabel={locked ? `Orders closed. Round settles in ${mmss(left)}` : `${mmss(left)} left in this round`}
      style={{ alignItems: 'center', justifyContent: 'center' }}
    >
      <Svg width={SIZE} height={SIZE}>
        {ticks.map((t) => (
          <SvgLine key={t.k} x1={t.x1} y1={t.y1} x2={t.x2} y2={t.y2} stroke={colors.muted} strokeWidth={t.k % 5 === 0 ? 2 : 1} strokeLinecap="round" />
        ))}
        <Circle cx={SIZE / 2} cy={SIZE / 2} r={R} stroke={colors.line} strokeWidth={10} fill="none" />
        {/* lockout zone: the final minute before close */}
        <Circle
          cx={SIZE / 2} cy={SIZE / 2} r={R} stroke={colors.downSoft} strokeWidth={10} fill="none"
          strokeDasharray={`${C * lockFrac} ${C}`} transform={`rotate(${-90 - 360 * lockFrac} ${SIZE / 2} ${SIZE / 2})`}
        />
        <Circle
          cx={SIZE / 2} cy={SIZE / 2} r={R} stroke={arcColor} strokeWidth={10} fill="none" strokeLinecap="round"
          strokeDasharray={`${C * frac} ${C}`} transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}
        />
      </Svg>
      <View style={{ position: 'absolute', alignItems: 'center' }}>
        <T size="dial" weight="bold" tone={locked ? 'down' : 'ink'}>{mmss(left)}</T>
        <T size="sm" tone="muted">{locked ? 'Orders closed' : `Closes at ${clockTime(closeTime)}`}</T>
      </View>
    </View>
  );
}
