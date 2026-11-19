import { useQueryClient } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';
import { BtcChart } from '@/components/BtcChart';
import { Button, Card, ErrorNote, Line, Row, Screen, Segmented, Sheet, T } from '@/components/ui';
import { ApiError, type LiveBuild, type MarketView, type PaperPosition, type Round } from '@/lib/api';
import { mmss, useServerNow } from '@/lib/clock';
import { cents, contracts, estimateBuy, toMicro, usd } from '@/lib/money';
import { useConfig, useMe, usePaperAccount, usePriceTicks, useRounds, type RoundTag } from '@/lib/queries';
import { useSession } from '@/lib/session';
import { radius, space, type Mode } from '@/lib/theme';
import { buildLive, placeOrder } from '@/lib/trade';

const AMOUNTS = [5, 10, 25, 50, 100];

function upDown(round: Round | null) {
  const up = round?.markets.find((m) => m.side === 'UP') ?? null;
  const down = round?.markets.find((m) => m.side === 'DOWN') ?? null;
  return { up, down };
}

function winner(round: Round): 'UP' | 'DOWN' | null {
  const won = round.markets.find((m) => m.result === 'yes');
  return won?.side ?? null;
}

function RoundCard({ round, tag, now, isLive, lockout, onPick, positions }: {
  round: Round;
  tag: RoundTag;
  now: number;
  isLive: boolean;
  lockout: number;
  onPick: (m: MarketView) => void;
  positions: PaperPosition[];
}) {
  const { colors } = useSession();
  const { up, down } = upDown(round);
  const msLeft = round.closeTime ? Date.parse(round.closeTime) - now : 0;
  const msUntilOpen = round.openTime ? Date.parse(round.openTime) - now : 0;
  const isUpcoming = !isLive;
  const locked = isLive && msLeft <= lockout * 1000;

  const openTs = round.openTime ? Date.parse(round.openTime) : undefined;
  const stableNow = Math.floor(now / 30_000) * 30_000;
  const tagMinutes = tag === '5m' ? 5 : 15;
  const chartFrom = isLive && openTs != null ? openTs - 2 * 60 * 1000 : stableNow - tagMinutes * 60 * 1000;
  const ticks = usePriceTicks(chartFrom);
  const prices = ticks.data?.prices ?? [];

  const beatPrice = useMemo(() => {
    if (!isLive || !openTs || !prices.length) return null;
    const afterOpen = prices.filter((p) => p.t >= openTs);
    return afterOpen.length ? afterOpen[0].p : null;
  }, [prices, openTs, isLive]);

  const currentPrice = prices.length ? prices[prices.length - 1].p : null;
  const priceDelta = beatPrice && currentPrice ? currentPrice - beatPrice : null;
  const priceBps = beatPrice && priceDelta ? Math.round((priceDelta / beatPrice) * 10000) : null;

  const upPct = up?.buyYesMicro ? Math.round(Number(up.buyYesMicro) / 10_000) : 50;

  return (
    <Card style={{ gap: space(3), paddingVertical: space(4) }}>
      {/* Header */}
      <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <View style={{ flex: 1, gap: 2 }}>
          <T size="sm" weight="bold">BTC Up or Down {tag === '5m' ? '5m' : '15m'}</T>
          {round.openTime && round.closeTime ? (
            <T size="xs" tone="muted">
              {new Date(round.openTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} – {new Date(round.closeTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </T>
          ) : null}
          {isLive ? (
            <Row style={{ gap: space(1), alignItems: 'center' }}>
              <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.up }} />
              <T size="xs" tone="up" weight="medium">Live</T>
            </Row>
          ) : (
            <Row style={{ gap: space(1), alignItems: 'center' }}>
              <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.accent }} />
              <T size="xs" tone="accent" weight="medium">Upcoming</T>
            </Row>
          )}
        </View>
        <View style={{ alignItems: 'flex-end', backgroundColor: colors.surface, paddingHorizontal: space(3), paddingVertical: space(2), borderRadius: radius.md }}>
          <T size="lg" weight="bold" tone={locked ? 'down' : 'accent'}>
            {isLive ? mmss(msLeft) : mmss(msUntilOpen)}
          </T>
          <T size="xs" tone="muted">{isLive ? 'ends in' : 'opens in'}</T>
        </View>
      </Row>

      {/* Price info */}
      <View style={{ gap: space(1) }}>
        {beatPrice != null ? (
          <Row style={{ justifyContent: 'space-between', alignItems: 'flex-end' }}>
            <View>
              <T size="xs" tone="muted">Price to beat</T>
              <T size="md" weight="bold">${beatPrice.toLocaleString()}</T>
            </View>
            <View style={{ alignItems: 'flex-end' }}>
              <T size="xs" tone="muted">Current price</T>
              <T size="md" weight="bold">{currentPrice != null ? `$${currentPrice.toLocaleString()}` : '...'}</T>
            </View>
          </Row>
        ) : (
          <View>
            <T size="xs" tone="muted">Current price</T>
            <T size="md" weight="bold">{currentPrice != null ? `$${currentPrice.toLocaleString()}` : '...'}</T>
          </View>
        )}
        {priceDelta != null && priceBps != null ? (
          <T size="sm" weight="bold" tone={priceDelta >= 0 ? 'up' : 'down'}>
            {priceDelta >= 0 ? '+' : ''}${Math.abs(priceDelta).toFixed(2)}  {priceDelta >= 0 ? '+' : ''}{priceBps} bps
          </T>
        ) : null}
      </View>

      {/* Chart */}
      {prices.length >= 2 ? <BtcChart prices={prices} beatPrice={beatPrice ?? undefined} /> : null}

      {/* Odds bar */}
      <View style={{ gap: space(2) }}>
        <View style={{ flexDirection: 'row', height: 6, borderRadius: radius.pill, overflow: 'hidden' }}
          accessibilityLabel={`Market odds: Up ${upPct} percent, Down ${100 - upPct} percent`}>
          <View style={{ flex: upPct, backgroundColor: colors.up }} />
          <View style={{ flex: 100 - upPct, backgroundColor: colors.down }} />
        </View>
        <Row style={{ justifyContent: 'space-between' }}>
          <T size="xs" tone="up" weight="medium">{upPct}% Up</T>
          <T size="xs" tone="down" weight="medium">{100 - upPct}% Down</T>
        </Row>
      </View>

      {/* Up/Down buttons */}
      <Row style={{ gap: space(3) }}>
        <View style={{ flex: 1 }}>
          <Button label={`Up  ${cents(up?.buyYesMicro)}`} tone="up" onPress={() => up && onPick(up)} disabled={!up?.buyYesMicro} />
        </View>
        <View style={{ flex: 1 }}>
          <Button label={`Down  ${cents(down?.buyYesMicro)}`} tone="down" onPress={() => down && onPick(down)} disabled={!down?.buyYesMicro} />
        </View>
      </Row>

      {locked ? <T size="xs" tone="muted">Orders close one minute before the round ends.</T> : null}
      {isUpcoming ? <T size="xs" tone="muted">Place your call now. It will fill when the round opens.</T> : null}

      {/* Active positions on this round */}
      {positions.length > 0 ? (
        <View style={{ gap: space(2), borderTopWidth: 1, borderTopColor: colors.line, paddingTop: space(3) }}>
          <T size="xs" weight="bold" tone="muted">Your positions</T>
          {positions.map((p) => {
            const pnlMicro = p.status === 'open' ? p.unrealizedPnlMicro : p.realizedPnlMicro;
            const pnlNum = Number(pnlMicro);
            return (
              <Row key={p.id} style={{ justifyContent: 'space-between' }}>
                <Row style={{ gap: space(1) }}>
                  <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: p.sideLabel === 'UP' ? colors.up : colors.down }} />
                  <T size="sm" weight="medium" tone={p.sideLabel === 'UP' ? 'up' : 'down'}>{p.sideLabel === 'UP' ? 'Up' : 'Down'}</T>
                  <T size="sm" tone="muted">{usd(p.costBasisMicro)}</T>
                </Row>
                <Row style={{ gap: space(2) }}>
                  <T size="sm" weight="bold" tone={pnlNum > 0 ? 'up' : pnlNum < 0 ? 'down' : 'muted'}>
                    {usd(pnlMicro, { sign: true })}
                  </T>
                  <T size="xs" tone="muted">{p.status === 'open' ? 'open' : p.status}</T>
                </Row>
              </Row>
            );
          })}
        </View>
      ) : null}
    </Card>
  );
}

export default function Play() {
  const { mode, setMode, wallet, colors } = useSession();
  const router = useRouter();
  const qc = useQueryClient();
  const rounds5m = useRounds('5m');
  const rounds15m = useRounds('15m');
  const config = useConfig();
  const me = useMe();
  const account = usePaperAccount();
  const now = useServerNow(rounds5m.data?.serverTime ?? rounds15m.data?.serverTime);

  const [amount, setAmount] = useState(10);
  const [pick, setPick] = useState<MarketView | null>(null);
  const [liveQuote, setLiveQuote] = useState<LiveBuild | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const lockout = config.data?.closeLockoutSec ?? 60;
  const liveReady = !!config.data?.liveEnabled && !!me.data?.liveEnabled && !!config.data?.region.liveAllowed;

  const switchMode = (m: Mode) => {
    if (m === 'live' && !liveReady) {
      router.push('/live-setup');
      return;
    }
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setMode(m);
  };

  const roundCards = useMemo(() => {
    const cards: { round: Round; tag: RoundTag; isLive: boolean; recent: Round[] }[] = [];
    const r5 = rounds5m.data;
    const r15 = rounds15m.data;
    if (r5?.live) cards.push({ round: r5.live, tag: '5m', isLive: true, recent: r5.recent });
    else if (r5?.next) cards.push({ round: r5.next, tag: '5m', isLive: false, recent: r5.recent });
    if (r15?.live) cards.push({ round: r15.live, tag: '15m', isLive: true, recent: r15.recent });
    else if (r15?.next) cards.push({ round: r15.next, tag: '15m', isLive: false, recent: r15.recent });
    return cards;
  }, [rounds5m.data, rounds15m.data]);

  const openTicket = async (m: MarketView | null) => {
    if (!m) return;
    setError(null);
    setDone(null);
    setLiveQuote(null);
    setPick(m);
    if (mode === 'live') {
      setBusy(true);
      try {
        setLiveQuote(await buildLive(m.marketId, toMicro(amount)));
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not get a quote.');
      } finally {
        setBusy(false);
      }
    }
  };

  const confirm = async () => {
    if (!pick || !wallet) return;
    setBusy(true);
    setError(null);
    try {
      const r = await placeOrder({ mode, wallet, marketId: pick.marketId, depositMicro: toMicro(amount), liveBuild: liveQuote ?? undefined });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      const side = pick.side === 'UP' ? 'Up' : 'Down';
      setDone(r.mode === 'paper' ? `Called ${side}: ${contracts(r.order.contractsMicro)} contracts at ${cents(r.order.avgPriceMicro)}.` : `Called ${side} with ${usd(toMicro(amount))} USDC. Confirmed on-chain.`);
      setPick(null);
      void qc.invalidateQueries({ queryKey: [mode === 'paper' ? 'paper' : 'live'] });
    } catch (e) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      if (e instanceof ApiError && ['build_expired', 'build_used', 'tx_rejected'].includes(e.code)) setLiveQuote(null);
      setError(e instanceof Error ? e.message : 'Order failed.');
    } finally {
      setBusy(false);
    }
  };

  const est = useMemo(() => estimateBuy(amount, pick?.buyYesMicro ?? null), [amount, pick]);
  const isLoading = rounds5m.isLoading && rounds15m.isLoading;
  const hasRounds = roundCards.length > 0;

  return (
    <Screen>
      <Row style={{ justifyContent: 'space-between' }}>
        <View style={{ width: 168 }}>
          <Segmented value={mode} onChange={switchMode} options={[{ value: 'paper', label: 'Paper' }, { value: 'live', label: 'Live' }]} />
        </View>
        <View style={{ alignItems: 'flex-end' }}>
          <T size="xs" tone="muted">{mode === 'paper' ? 'Paper balance' : 'Real money'}</T>
          <T weight="bold">{mode === 'paper' ? usd(account.data?.cashMicro) : 'From your wallet'}</T>
        </View>
      </Row>

      {/* Amount selector */}
      <View style={{ gap: space(2) }}>
        <T size="sm" tone="muted">Amount</T>
        <Row style={{ flexWrap: 'wrap' }}>
          {AMOUNTS.map((a) => {
            const on = a === amount;
            return (
              <Pressable
                key={a}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                onPress={() => setAmount(a)}
                style={{ paddingVertical: space(2), paddingHorizontal: space(4), borderRadius: radius.pill, borderWidth: 1, borderColor: on ? colors.accent : colors.line, backgroundColor: on ? colors.accent : colors.surface }}
              >
                <T weight="bold" size="sm" style={{ color: on ? colors.onAccent : colors.ink }}>${a}</T>
              </Pressable>
            );
          })}
        </Row>
      </View>

      {/* Round cards */}
      {hasRounds ? (
        roundCards.map(({ round, tag, isLive, recent }) => {
          const marketIds = new Set(round.markets.map((m) => m.marketId));
          const roundPositions = (account.data?.positions ?? []).filter((p) => marketIds.has(p.marketId));
          return (
          <View key={round.eventId} style={{ gap: space(3) }}>
            <RoundCard
              round={round}
              tag={tag}
              now={now}
              isLive={isLive}
              lockout={lockout}
              onPick={openTicket}
              positions={roundPositions}
            />
            {/* Past outcomes */}
            {recent.length > 0 ? (
              <Row>
                <T size="xs" tone="muted" style={{ marginRight: space(2) }}>Past</T>
                {recent.map((r) => {
                  const w = winner(r);
                  return (
                    <View key={r.eventId} style={{ width: 0, height: 0, borderLeftWidth: 6, borderRightWidth: 6, borderLeftColor: 'transparent', borderRightColor: 'transparent', marginHorizontal: 2, ...(w === 'UP' ? { borderBottomWidth: 10, borderBottomColor: colors.up } : w === 'DOWN' ? { borderTopWidth: 10, borderTopColor: colors.down } : { borderBottomWidth: 10, borderBottomColor: colors.muted }) }} />
                  );
                })}
              </Row>
            ) : null}
          </View>
          );
        })
      ) : (
        <Card>
          <T weight="bold">{isLoading ? 'Loading rounds...' : 'No rounds open right now'}</T>
          <T tone="muted" size="sm">
            {rounds5m.isError || rounds15m.isError ? "Can't reach the server. Pull down or try again shortly." : 'Rounds are scheduled by Jupiter. Check back in a few minutes.'}
          </T>
        </Card>
      )}

      {done ? (
        <Card style={{ borderColor: colors.up, backgroundColor: colors.upSoft }}>
          <T weight="medium">{done}</T>
        </Card>
      ) : null}
      {!pick ? <ErrorNote message={error} /> : null}

      {/* Order confirmation sheet */}
      <Sheet visible={!!pick} onClose={() => !busy && setPick(null)}>
        <T size="xl" weight="bold" tone={pick?.side === 'UP' ? 'up' : 'down'}>
          {pick?.side === 'UP' ? 'BTC closes up' : 'BTC closes down'}
        </T>
        {mode === 'live' ? (
          liveQuote ? (
            <View style={{ gap: space(2) }}>
              <Line label="You pay" value={`${usd(toMicro(amount))} USDC`} strong />
              <Line label="Contracts" value={liveQuote.quote.contractsMicro ? contracts(liveQuote.quote.contractsMicro) : '–'} />
              <Line label="Fee (estimated)" value={usd(liveQuote.quote.feeMicro)} />
              <Line label="Paid if you're right" value={usd(liveQuote.quote.payoutMicro)} tone="up" />
              <Line label="If you're wrong" value={`You lose ${usd(toMicro(amount))}`} tone="down" />
            </View>
          ) : (
            <T tone="muted">{busy ? 'Getting a live quote from Jupiter...' : 'No quote yet.'}</T>
          )
        ) : est ? (
          <View style={{ gap: space(2) }}>
            <Line label="You stake" value={`${usd(toMicro(amount))} paper`} strong />
            <Line label="Contracts (about)" value={est.contracts.toFixed(2)} />
            <Line label="Fee (about)" value={`$${est.fee.toFixed(2)}`} />
            <Line label="Paid if you're right" value={`$${est.payout.toFixed(2)}`} tone="up" />
            <T size="xs" tone="muted">Paper fills use live prices with a short delay, like a real order. The final numbers can differ slightly.</T>
          </View>
        ) : null}
        <ErrorNote message={error} />
        {mode === 'live' && !liveQuote && !busy ? (
          <Button label="Get a new quote" onPress={() => openTicket(pick)} />
        ) : (
          <Button
            label={mode === 'live' ? 'Sign and place order' : 'Place paper order'}
            onPress={confirm}
            busy={busy}
            tone={pick?.side === 'UP' ? 'up' : 'down'}
          />
        )}
        <Button label="Cancel" kind="quiet" onPress={() => setPick(null)} disabled={busy} />
      </Sheet>
    </Screen>
  );
}
