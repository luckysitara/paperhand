import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { TextInput, View } from 'react-native';
import { Button, Card, ErrorNote, Line, Row, Screen, Stat, T } from '@/components/ui';
import { api } from '@/lib/api';
import { toMicro, usd } from '@/lib/money';
import { useConfig, useMe, usePaperAccount } from '@/lib/queries';
import { useSession } from '@/lib/session';
import { font, radius, size, space } from '@/lib/theme';

export default function Profile() {
  const { wallet, signOut, colors, setMode } = useSession();
  const router = useRouter();
  const qc = useQueryClient();
  const me = useMe();
  const config = useConfig();
  const acct = usePaperAccount();
  const [name, setName] = useState<string | null>(null);
  const [limit, setLimit] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const save = async (body: Record<string, unknown>, what: string) => {
    setError(null);
    setSaved(null);
    try {
      await api('/me', { method: 'PATCH', body });
      await qc.invalidateQueries({ queryKey: ['me'] });
      setSaved(what);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save.');
    }
  };

  const turnOffLive = async () => {
    await api('/me/live', { body: { enable: false } }).catch(() => undefined);
    setMode('paper');
    await qc.invalidateQueries({ queryKey: ['me'] });
  };

  const a = acct.data;
  const need = config.data?.provenMinTrades ?? 20;
  const input = { borderWidth: 1, borderColor: colors.line, borderRadius: radius.sm, padding: space(3), color: colors.ink, fontFamily: font.regular, fontSize: size.md, backgroundColor: colors.bg };
  const proven = me.data?.badges.filter((b) => b.kind === 'proven').length ?? 0;
  const champion = me.data?.badges.filter((b) => b.kind === 'champion').length ?? 0;

  return (
    <Screen>
      <View style={{ gap: space(1) }}>
        <T size="xl" weight="bold">{me.data?.displayName ?? 'Your profile'}</T>
        <T size="sm" tone="muted" selectable>{wallet}</T>
      </View>

      {a ? (
        <Card>
          <T weight="bold">{a.season.name}</T>
          <Row>
            <Stat label="Settled calls" value={String(a.settledTrades)} />
            <Stat label="Won" value={a.settledTrades ? `${Math.round((a.wins / a.settledTrades) * 100)}%` : '–'} />
            <Stat label="Fees paid" value={usd(a.feesPaidMicro)} />
          </Row>
          <T size="sm" tone="muted">
            Finish the season above {usd(a.season.startingBalanceMicro, { cents: false })} with at least {need} settled calls to earn the proven badge.
            {a.settledTrades < need ? ` ${need - a.settledTrades} more to go.` : ' You have enough calls.'}
          </T>
          {proven || champion ? <T size="sm" weight="medium" tone="accent">{[proven ? `Proven ${proven}×` : '', champion ? `Season champion ${champion}×` : ''].filter(Boolean).join(', ')}</T> : null}
        </Card>
      ) : null}

      <Card>
        <T weight="bold">Leaderboard name</T>
        <TextInput
          accessibilityLabel="Leaderboard name"
          style={input}
          placeholder="2 to 20 letters or numbers"
          placeholderTextColor={colors.muted}
          defaultValue={me.data?.displayName ?? ''}
          onChangeText={setName}
          maxLength={20}
        />
        <Button label="Save name" kind="quiet" disabled={name === null} onPress={() => save({ displayName: name?.trim() || null }, 'Name saved.')} />
      </Card>

      <Card>
        <T weight="bold">Live mode</T>
        {!config.data?.liveEnabled ? (
          <T size="sm" tone="muted">Live trading is switched off for everyone right now. Paper mode works as usual.</T>
        ) : !config.data.region.liveAllowed ? (
          <T size="sm" tone="muted">Live mode isn’t available in your region. Jupiter’s prediction markets are blocked in the US and South Korea.</T>
        ) : me.data?.liveEnabled ? (
          <>
            <Line label="Status" value="On" tone="up" />
            <T size="sm" tone="muted">24-hour spend limit in USDC. Leave empty for no limit.</T>
            <TextInput
              accessibilityLabel="Daily spend limit in dollars"
              style={input}
              keyboardType="decimal-pad"
              placeholder="No limit"
              placeholderTextColor={colors.muted}
              defaultValue={me.data.dailySpendLimitMicro ? String(Number(me.data.dailySpendLimitMicro) / 1e6) : ''}
              onChangeText={setLimit}
            />
            <Button label="Save limit" kind="quiet" disabled={limit === null} onPress={() => save({ dailySpendLimitMicro: limit && Number(limit) > 0 ? toMicro(Number(limit)) : null }, 'Limit saved.')} />
            <Button label="Turn off live mode" kind="quiet" onPress={turnOffLive} />
          </>
        ) : (
          <>
            <T size="sm" tone="muted">Trade the same rounds with real USDC from your wallet. You can lose what you put in.</T>
            <Button label="Set up live mode" kind="quiet" onPress={() => router.push('/live-setup')} />
          </>
        )}
      </Card>

      {saved ? <T size="sm" tone="up">{saved}</T> : null}
      <ErrorNote message={error} />
      <Button label="Sign out" kind="quiet" onPress={() => void signOut().then(() => router.replace('/sign-in'))} />
      <T size="xs" tone="muted">
        Paperhands is a game built on Jupiter’s prediction markets. Paper USDC has no value and can’t be bought, sold or withdrawn. Nothing here is financial advice.
      </T>
    </Screen>
  );
}
