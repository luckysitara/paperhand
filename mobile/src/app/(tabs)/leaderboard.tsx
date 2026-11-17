import { View } from 'react-native';
import { Card, Empty, Row, Screen, T } from '@/components/ui';
import type { LeaderRow } from '@/lib/api';
import { usd } from '@/lib/money';
import { useLeaderboard } from '@/lib/queries';
import { useSession } from '@/lib/session';
import { radius, space } from '@/lib/theme';

function daysLeft(iso: string) {
  const d = Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 86_400_000));
  return d === 1 ? '1 day left' : `${d} days left`;
}

function RankRow({ r }: { r: LeaderRow }) {
  const { colors } = useSession();
  const pnl = BigInt(r.pnlMicro);
  return (
    <Row style={{ paddingVertical: space(3), paddingHorizontal: space(3), borderRadius: radius.sm, backgroundColor: r.isMe ? colors.surface : 'transparent', borderWidth: r.isMe ? 1 : 0, borderColor: colors.accent }}>
      <T weight="bold" style={{ width: 40 }} tone={r.rank <= 3 ? 'accent' : 'muted'}>{r.rank}</T>
      <View style={{ flex: 1 }}>
        <T weight="medium">{r.isMe ? `${r.name} (you)` : r.name}</T>
        <T size="xs" tone="muted">{r.settledTrades} settled{r.proven ? ', proven trader' : ''}</T>
      </View>
      <View style={{ alignItems: 'flex-end' }}>
        <T weight="bold">{usd(r.equityMicro, { cents: false })}</T>
        <T size="xs" tone={pnl >= 0n ? 'up' : 'down'}>{usd(r.pnlMicro, { sign: true })}</T>
      </View>
    </Row>
  );
}

export default function Leaderboard() {
  const lb = useLeaderboard();
  const d = lb.data;
  const meInTop = d?.rows.some((r) => r.isMe);
  return (
    <Screen>
      <View style={{ gap: space(1) }}>
        <T size="xl" weight="bold">{d?.season.name ?? 'Season'}</T>
        <T tone="muted" size="sm">
          {d ? `${daysLeft(d.season.endsAt)}. Everyone starts with ${usd(d.season.startingBalanceMicro, { cents: false })} paper USDC. Open calls count at the price you could sell them for.` : 'Loading…'}
        </T>
      </View>
      {d && !d.rows.length ? <Empty title="No rankings yet" body="Rankings update every five minutes once players have placed calls." /> : null}
      {d?.me && !meInTop ? (
        <Card>
          <RankRow r={d.me} />
        </Card>
      ) : null}
      <View>
        {d?.rows.map((r) => <RankRow key={`${r.rank}-${r.name}`} r={r} />)}
      </View>
    </Screen>
  );
}
