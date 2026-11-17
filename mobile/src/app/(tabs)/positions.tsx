import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { View } from 'react-native';
import { Button, Card, Empty, ErrorNote, Line, Row, Screen, Stat, T } from '@/components/ui';
import type { LivePosition, PaperPosition } from '@/lib/api';
import { clockTime } from '@/lib/clock';
import { contracts, usd } from '@/lib/money';
import { useLive, usePaperAccount } from '@/lib/queries';
import { useSession } from '@/lib/session';
import { space } from '@/lib/theme';
import { sellLive, sellPaper } from '@/lib/trade';

const label = (s: 'UP' | 'DOWN' | null, fallback: string) => (s === 'UP' ? 'Up' : s === 'DOWN' ? 'Down' : fallback);
const outcome: Record<PaperPosition['status'], string> = { open: 'Open', won: 'Won', lost: 'Lost', sold: 'Sold early', refunded: 'Refunded' };

function PaperRow({ p, onSell, busy }: { p: PaperPosition; onSell: () => void; busy: boolean }) {
  const open = p.status === 'open';
  const pnl = open ? p.unrealizedPnlMicro : p.realizedPnlMicro;
  const sign = BigInt(pnl);
  return (
    <Card>
      <Row style={{ justifyContent: 'space-between' }}>
        <T weight="bold" tone={p.sideLabel === 'DOWN' ? 'down' : 'up'}>{label(p.sideLabel, p.title)}</T>
        <T size="sm" tone="muted">{open ? `Closes ${clockTime(p.closeTime)}` : outcome[p.status]}</T>
      </Row>
      <Line label="Contracts" value={contracts(p.contractsMicro)} />
      <Line label="Cost incl. fees" value={usd(p.costBasisMicro)} />
      {open ? <Line label="Value now" value={usd(p.valueMicro)} /> : null}
      <Line label={open ? 'P&L if sold now' : 'P&L'} value={usd(pnl, { sign: true })} tone={sign > 0n ? 'up' : sign < 0n ? 'down' : 'ink'} strong />
      {open && p.marketStatus === 'open' ? <Button label="Sell now" kind="quiet" onPress={onSell} busy={busy} /> : null}
    </Card>
  );
}

function LiveRow({ p, onSell, busy }: { p: LivePosition; onSell: () => void; busy: boolean }) {
  const pnl = p.pnlAfterFeesMicro ? BigInt(p.pnlAfterFeesMicro) : 0n;
  return (
    <Card>
      <Row style={{ justifyContent: 'space-between' }}>
        <T weight="bold" tone={p.marketId.endsWith('-DOWN') ? 'down' : 'up'}>{p.marketId.endsWith('-DOWN') ? 'Down' : 'Up'}</T>
        <T size="sm" tone="muted">{p.title}</T>
      </Row>
      <Line label="Contracts" value={contracts(p.contractsMicro)} />
      <Line label="Cost" value={usd(p.costMicro)} />
      <Line label="Value now" value={usd(p.valueMicro)} />
      <Line label="Paid if right" value={usd(p.payoutMicro)} />
      <Line label="P&L after fees" value={usd(p.pnlAfterFeesMicro, { sign: true })} tone={pnl > 0n ? 'up' : pnl < 0n ? 'down' : 'ink'} strong />
      <Button label="Sell now" kind="quiet" onPress={onSell} busy={busy} />
    </Card>
  );
}

export default function Positions() {
  const { mode, wallet } = useSession();
  const qc = useQueryClient();
  const paper = usePaperAccount();
  const live = useLive(mode === 'live');
  const [selling, setSelling] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const sell = async (id: string, fn: () => Promise<unknown>) => {
    setSelling(id);
    setError(null);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: [mode] });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Sell failed.');
    } finally {
      setSelling(null);
    }
  };

  if (mode === 'live') {
    const ps = live.data?.positions ?? [];
    return (
      <Screen>
        <T size="xl" weight="bold">Live positions</T>
        <ErrorNote message={error} />
        {ps.length === 0 ? <Empty title="No live positions" body="Real-money calls you place show up here. Winning rounds pay out to your wallet automatically." /> : null}
        {ps.map((p) => (
          <LiveRow key={p.pubkey} p={p} busy={selling === p.pubkey} onSell={() => wallet && sell(p.pubkey, () => sellLive(wallet, p.pubkey))} />
        ))}
        {live.data?.history.length ? (
          <View style={{ gap: space(2) }}>
            <T size="sm" tone="muted">Recent live orders</T>
            {live.data.history.slice(0, 10).map((h, i) => (
              <Line key={`${h.createdAt}-${i}`} label={`${h.kind === 'buy' ? 'Bought' : 'Sold'} ${h.marketId.endsWith('-DOWN') ? 'Down' : 'Up'}`} value={h.status === 'success' ? (h.depositMicro ? usd(h.depositMicro) : 'Done') : 'Failed'} tone={h.status === 'success' ? 'ink' : 'down'} />
            ))}
          </View>
        ) : null}
      </Screen>
    );
  }

  const a = paper.data;
  const open = a?.positions.filter((p) => p.status === 'open') ?? [];
  const closed = a?.positions.filter((p) => p.status !== 'open') ?? [];
  return (
    <Screen>
      <T size="xl" weight="bold">Paper positions</T>
      {a ? (
        <Card>
          <Row>
            <Stat label="Equity" value={usd(a.equityMicro, { cents: false })} />
            <Stat label="Season P&L" value={usd(a.pnlMicro, { sign: true })} tone={BigInt(a.pnlMicro) >= 0n ? 'up' : 'down'} />
            <Stat label="Rank" value={a.rank ? `#${a.rank}` : '–'} />
          </Row>
        </Card>
      ) : null}
      <ErrorNote message={error} />
      {open.length === 0 ? <Empty title="No open calls" body="Pick Up or Down on the Play tab. Open calls settle by themselves when the round ends." /> : null}
      {open.map((p) => (
        <PaperRow key={p.id} p={p} busy={selling === p.id} onSell={() => sell(p.id, () => sellPaper(p.id))} />
      ))}
      {closed.length ? <T size="sm" tone="muted">Settled</T> : null}
      {closed.map((p) => (
        <PaperRow key={p.id} p={p} busy={false} onSell={() => undefined} />
      ))}
    </Screen>
  );
}
