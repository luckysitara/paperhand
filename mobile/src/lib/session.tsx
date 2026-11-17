import * as SecureStore from 'expo-secure-store';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { setToken, setUnauthorizedHandler } from './api';
import { palettes, type Mode, type Palette } from './theme';
import { forgetWallet } from './wallet';

interface SessionState {
  ready: boolean;
  token: string | null;
  wallet: string | null;
  mode: Mode;
  colors: Palette;
  signIn: (token: string, wallet: string) => Promise<void>;
  signOut: () => Promise<void>;
  setMode: (m: Mode) => void;
}

const Ctx = createContext<SessionState | null>(null);
const K = { token: 'session_token', wallet: 'session_wallet', mode: 'play_mode' };

export function SessionProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [token, setTok] = useState<string | null>(null);
  const [wallet, setWallet] = useState<string | null>(null);
  const [mode, setModeState] = useState<Mode>('paper');

  const signOut = useCallback(async () => {
    setToken(null);
    setTok(null);
    setWallet(null);
    setModeState('paper');
    await Promise.all([SecureStore.deleteItemAsync(K.token), SecureStore.deleteItemAsync(K.wallet), SecureStore.deleteItemAsync(K.mode), forgetWallet()]);
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => void signOut());
    (async () => {
      const [t, w, m] = await Promise.all([SecureStore.getItemAsync(K.token), SecureStore.getItemAsync(K.wallet), SecureStore.getItemAsync(K.mode)]);
      if (t && w) {
        setToken(t);
        setTok(t);
        setWallet(w);
        // Always reopen in paper mode; live is a deliberate choice each session.
        void m;
      }
      setReady(true);
    })();
  }, [signOut]);

  const signIn = useCallback(async (t: string, w: string) => {
    setToken(t);
    setTok(t);
    setWallet(w);
    await Promise.all([SecureStore.setItemAsync(K.token, t), SecureStore.setItemAsync(K.wallet, w)]);
  }, []);

  const value = useMemo<SessionState>(
    () => ({ ready, token, wallet, mode, colors: palettes[mode], signIn, signOut, setMode: setModeState }),
    [ready, token, wallet, mode, signIn, signOut],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession() {
  const s = useContext(Ctx);
  if (!s) throw new Error('useSession outside SessionProvider');
  return s;
}
