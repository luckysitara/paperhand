import { useQueryClient } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';
import { BtcChart } from '@/components/BtcChart';
import { Button, Card, ErrorNote, Line, Row, Screen, Segmented, Sheet, T } from '@/components/ui';
import { ApiError, type LiveBuild, type MarketView, type Round } from '@/lib/api';
import { mmss, useServerNow } from '@/lib/clock';
import { cents, contracts, estimateBuy, toMicro, usd } from '@/lib/money';
import { useBtcPrices, useConfig, useMe, usePaperAccount, useRounds, type RoundTag } from '@/lib/queries';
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

export default function Play() {
  const { mode, setMode, wallet, colors } = useSession();
  const router = useRouter();
  const qc = useQueryClient();
  const [tag, setTag] = useState<RoundTag>('5m');
  const rounds = useRounds(tag);
  const config = useConfig();
  const me = useMe();
  const account = usePaperAccount();
  const btc = useBtcPrices(1);
  const now = useServerNow(rounds.data?.serverTime);

  const [amount, setAmount] = useState(10);
  const [pick, setPick] = useState<MarketView | null>(null);
  const [liveQuote, setLiveQuote] = useState<LiveBuild | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const live = rounds.data?.live ?? null;
  const next = rounds.data?.next ?? null;
  const activeRound = live ?? next;
  const { up, down } = upDown(activeRound);
  const lockout = config.data?.closeLockoutSec ?? 60;
  const msLeft = live?.closeTime ? Date.parse(live.closeTime) - now : 0;
  const isLive = !!live && msLeft > lockout * 1000;
  const isUpcoming = !live && !!next;
  const msUntilOpen = next?.openTime ? Date.parse(next.openTime) - now : 0;
  const liveReady = !!config.data?.liveEnabled && !!me.data?.liveEnabled && !!config.data?.region.liveAllowed;

  const lastPrice = btc.data?.prices?.length ? btc.data.prices[btc.data.prices.length - 1] : null;
  const firstPrice = btc.data?.prices?.length ? btc.data.prices[0] : null;
  const priceChange = lastPrice && firstPrice ? ((lastPrice.p - firstPrice.p) / firstPrice.p) * 100 : 0;

  const switchMode = (m: Mode) => {
    if (m === 'live' && !liveReady) {
      router.push('/live-setup');
      return;
    }
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setMode(m);
  };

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
  const upPct = up?.buyYesMicro ? Math.round(Number(up.buyYesMicro) / 10_000) : 50;

  return (
    <Screen>
      <Row style={{ justifyContent: 'space-between' }}>
        <View style={{ width: 168 }}>
          <Segmented<Mode> value={mode} onChange={switchMode} options={[{ value: 'paper', label: 'Paper' }, { value: 'live', label: 'Live' }]} />
        </View>
        <View style={{ alignItems: 'flex-end' }}>
          <T size="xs" tone="muted">{mode === 'paper' ? 'Paper balance' : 'Real money'}</T>
          <T weight="bold">{mode === 'paper' ? usd(account.data?.cashMicro) : 'From your wallet'}</T>
        </View>
      </Row>

      <View style={{ width: 180 }}>
        <Segmented<RoundTag> value={tag} onChange={setTag} options={[{ value: '5m', label: '5 min' }, { value: '15m', label: '15 min' }]} />
      </View>

      {activeRound ? (
        <Card style={{ gap: space(3), paddingVertical: space(4) }}>
          {/* Header row: title + timer */}
          <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <View style={{ flex: 1, gap: 2 }}>
              <T size="sm" weight="bold">BTC Up or Down {tag === '5m' ? '5m' : '15m'}</T>
              {activeRound.openTime && activeRound.closeTime ? (
                <T size="xs" tone="muted">
                  {new Date(activeRound.openTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} - {new Date(activeRound.closeTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </T>
              ) : null}
              {live ? (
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
              <T size="lg" weight="bold" tone={live && msLeft <= lockout * 1000 ? 'down' : 'accent'}>
                {live ? mmss(msLeft) : mmss(msUntilOpen)}
              </T>
              <T size="xs" tone="muted">{live ? 'ends in' : 'opens in'}</T>
            </View>
          </Row>

          {/* Price info row */}
          <Row style={{ justifyContent: 'space-between', alignItems: 'flex-end' }}>
            <View>
              <T size="xs" tone="muted">Current price</T>
              <T size="lg" weight="bold">{lastPrice ? `$${lastPrice.p.toLocaleString()}` : '...'}</T>
            </View>
            {lastPrice ? (
              <View style={{ alignItems: 'flex-end' }}>
                <T size="sm" weight="bold" tone={priceChange >= 0 ? 'up' : 'down'}>
                  {priceChange >= 0 ? '+' : ''}{priceChange.toFixed(2)}%
                </T>
              </View>
            ) : null}
          </Row>

          {/* Live chart */}
          {btc.data?.prices ? <BtcChart prices={btc.data.prices} /> : null}

          {/* Up/Down bar */}
          <View style={{ gap: space(2) }}>
            <View style={{ flexDirection: 'row', height: 6, borderRadius: radius.pill, overflow: 'hidden' }} accessibilityLabel={`Market odds: Up ${upPct} percent, Down ${100 - upPct} percent`}>
              <View style={{ flex: upPct, backgroundColor: colors.up }} />
              <View style={{ flex: 100 - upPct, backgroundColor: colors.down }} />
            </View>
            <Row style={{ justifyContent: 'space-between' }}>
              <T size="xs" tone="up" weight="medium">{upPct}% Up</T>
              <T size="xs" tone="down" weight="medium">{100 - upPct}% Down</T>
            </Row>
          </View>
        </Card>
      ) : (
        <Card>
          <T weight="bold">{rounds.isLoading ? 'Loading the round...' : 'No round is open right now'}</T>
          <T tone="muted" size="sm">
            {rounds.isError ? "Can't reach the server. Pull down or try again shortly." : 'Rounds are scheduled by Jupiter. Check back in a few minutes.'}
          </T>
        </Card>
      )}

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

      <Row style={{ gap: space(3) }}>
        <View style={{ flex: 1 }}>
          <Button label={`Up  ${cents(up?.buyYesMicro)}`} tone="up" onPress={() => openTicket(up)} disabled={!up?.buyYesMicro} />
        </View>
        <View style={{ flex: 1 }}>
          <Button label={`Down  ${cents(down?.buyYesMicro)}`} tone="down" onPress={() => openTicket(down)} disabled={!down?.buyYesMicro} />
        </View>
      </Row>
      {live && !isLive ? <T size="sm" tone="muted">Orders close one minute before the round ends. The result settles automatically.</T> : null}
      {isUpcoming ? <T size="sm" tone="muted">Place your call now. It will fill when the round opens.</T> : null}

      {done ? (
        <Card style={{ borderColor: colors.up, backgroundColor: colors.upSoft }}>
          <T weight="medium">{done}</T>
        </Card>
      ) : null}
      {!pick ? <ErrorNote message={error} /> : null}

      {rounds.data?.recent.length ? (
        <View style={{ gap: space(2) }}>
          <T size="sm" tone="muted">Last rounds</T>
          <Row>
            {rounds.data.recent.map((r) => {
              const w = winner(r);
              return (
                <View key={r.eventId} style={{ paddingVertical: space(1), paddingHorizontal: space(3), borderRadius: radius.pill, backgroundColor: w === 'UP' ? colors.upSoft : w === 'DOWN' ? colors.downSoft : colors.surface, borderWidth: 1, borderColor: colors.line }}>
                  <T size="xs" weight="bold" tone={w === 'UP' ? 'up' : w === 'DOWN' ? 'down' : 'muted'}>{w === 'UP' ? 'Up' : w === 'DOWN' ? 'Down' : 'Settling'}</T>
                </View>
              );
            })}
          </Row>
        </View>
      ) : null}

      <Sheet visible={!!pick} onClose={() => !busy && setPick(null)}>
        <T size="xl" weight="bold" tone={pick?.side === 'UP' ? 'up' : 'down'}>
          {pick?.side === 'UP' ? 'BTC closes up' : 'BTC closes down'}
        </T>
        {isUpcoming && next?.openTime ? (
          <T size="sm" tone="accent" weight="medium">Round opens in {mmss(msUntilOpen)}</T>
        ) : null}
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
