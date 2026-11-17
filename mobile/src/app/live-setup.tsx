import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, TextInput, View } from 'react-native';
import { Button, ErrorNote, Row, Screen, T } from '@/components/ui';
import { api } from '@/lib/api';
import { useConfig, useMe } from '@/lib/queries';
import { useSession } from '@/lib/session';
import { font, radius, size, space } from '@/lib/theme';

function Check({ on, onToggle, children }: { on: boolean; onToggle: () => void; children: string }) {
  const { colors } = useSession();
  return (
    <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: on }} onPress={onToggle} style={{ flexDirection: 'row', gap: space(3), alignItems: 'flex-start' }}>
      <View style={{ width: 22, height: 22, borderRadius: radius.sm, borderWidth: 1.5, borderColor: on ? colors.accent : colors.muted, backgroundColor: on ? colors.accent : 'transparent', marginTop: 1, alignItems: 'center', justifyContent: 'center' }}>
        {on ? <T size="xs" weight="bold" style={{ color: colors.onAccent }}>✓</T> : null}
      </View>
      <T style={{ flex: 1 }}>{children}</T>
    </Pressable>
  );
}

export default function LiveSetup() {
  const router = useRouter();
  const qc = useQueryClient();
  const { setMode, colors } = useSession();
  const config = useConfig();
  const me = useMe();
  const [adult, setAdult] = useState(false);
  const [risk, setRisk] = useState(false);
  const [country, setCountry] = useState(config.data?.region.country ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const regionOk = !!config.data?.region.liveAllowed;
  const off = config.data && !config.data.liveEnabled;

  const enable = async () => {
    setBusy(true);
    setError(null);
    try {
      if (!me.data?.ageConfirmed) await api('/me', { method: 'PATCH', body: { ageConfirmed: true } });
      await api('/me/live', { body: { enable: true, declaredCountry: country.trim().toUpperCase(), acceptRisk: true } });
      await qc.invalidateQueries({ queryKey: ['me'] });
      setMode('live');
      router.back();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not turn on live mode.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <T size="xl" weight="bold">Play with real USDC</T>
      {off ? (
        <T tone="muted">Live trading is switched off for everyone right now. Paper mode works as usual.</T>
      ) : !regionOk ? (
        <T tone="muted">Live mode isn’t available where you are. Jupiter blocks its prediction markets in the US and South Korea, and we couldn’t confirm your region.</T>
      ) : (
        <>
          <T tone="muted">
            Live calls use the same 15-minute Bitcoin rounds, with USDC from your own wallet. Orders are $5 to $250. Your wallet signs every trade, and Paperhands never holds your funds.
          </T>
          <View style={{ gap: space(4) }}>
            <Check on={adult} onToggle={() => setAdult(!adult)}>I am 18 or older.</Check>
            <Check on={risk} onToggle={() => setRisk(!risk)}>
              I understand I can lose all the USDC I put into a call, and that past paper results don’t predict real ones.
            </Check>
          </View>
          <View style={{ gap: space(2) }}>
            <T size="sm" tone="muted">Country you live in (2-letter code, like NG or GB)</T>
            <TextInput
              accessibilityLabel="Country code"
              value={country}
              onChangeText={(t) => setCountry(t.replace(/[^a-zA-Z]/g, '').slice(0, 2).toUpperCase())}
              autoCapitalize="characters"
              maxLength={2}
              style={{ borderWidth: 1, borderColor: colors.line, borderRadius: radius.sm, padding: space(3), color: colors.ink, fontFamily: font.bold, fontSize: size.lg, width: 88, backgroundColor: colors.surface }}
            />
          </View>
          <ErrorNote message={error} />
          <Button label="Turn on live mode" onPress={enable} busy={busy} disabled={!adult || !risk || country.length !== 2} />
        </>
      )}
      <Row>
        <View style={{ flex: 1 }}>
          <Button label="Stay in paper mode" kind="quiet" onPress={() => router.back()} />
        </View>
      </Row>
    </Screen>
  );
}
