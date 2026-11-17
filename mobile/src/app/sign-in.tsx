import { useRouter } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';
import { Button, ErrorNote, Screen, T } from '@/components/ui';
import { useSession } from '@/lib/session';
import { space } from '@/lib/theme';
import { signInWithWallet } from '@/lib/wallet';

export default function SignIn() {
  const { signIn } = useSession();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await signInWithWallet();
      await signIn(r.token, r.wallet);
      router.replace('/(tabs)');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Sign-in failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen scroll={false}>
      <View style={{ flex: 1, justifyContent: 'flex-end', gap: space(6), paddingBottom: space(8) }}>
        <View style={{ gap: space(3) }}>
          <T size="xxl" weight="bold" style={{ lineHeight: 46 }}>Call where Bitcoin lands in 15 minutes.</T>
          <T tone="muted" style={{ maxWidth: 320 }}>
            Every round, pick Up or Down on real Jupiter markets. Start with 10,000 paper USDC and climb the season leaderboard. Switch to real USDC only when you choose to.
          </T>
        </View>
        <View style={{ gap: space(3) }}>
          <ErrorNote message={error} />
          <Button label="Connect wallet" onPress={go} busy={busy} />
          <T size="xs" tone="muted">Signing in asks your wallet to sign a message. It is free and moves no funds.</T>
        </View>
      </View>
    </Screen>
  );
}
