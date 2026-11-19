import { useQuery } from '@tanstack/react-query';
import { api, type AppConfig, type Leaderboard, type LiveHistory, type LivePosition, type Me, type PaperAccount, type Rounds } from './api';
import { useSession } from './session';

export type RoundTag = '5m' | '15m';
export const useRounds = (tag: RoundTag = '15m') =>
  useQuery({ queryKey: ['rounds', tag], queryFn: () => api<Rounds>(`/rounds/current?tag=${tag}`), refetchInterval: 4000 });
export const useConfig = () => useQuery({ queryKey: ['config'], queryFn: () => api<AppConfig>('/config'), staleTime: 60_000 });

export interface BtcPrice { t: number; p: number }
export const useBtcPrices = (hours: 1 | 4 = 1) =>
  useQuery({ queryKey: ['btc', hours], queryFn: () => api<{ prices: BtcPrice[] }>(`/btc/klines?hours=${hours}`), refetchInterval: 15_000, staleTime: 10_000 });

export const usePriceTicks = (from?: number) =>
  useQuery({
    queryKey: ['btc-ticks', from],
    queryFn: () => api<{ prices: BtcPrice[] }>(`/btc/ticks${from != null ? `?from=${from}` : ''}`),
    refetchInterval: 3_000,
    enabled: from != null,
    placeholderData: (prev) => prev,
  });

export function useMe() {
  const { token } = useSession();
  return useQuery({ queryKey: ['me', token], queryFn: () => api<Me>('/me'), enabled: !!token });
}
export function usePaperAccount() {
  const { token } = useSession();
  return useQuery({ queryKey: ['paper', token], queryFn: () => api<PaperAccount>('/paper/account'), enabled: !!token, refetchInterval: 8000 });
}
export function useLive(enabled: boolean) {
  const { token } = useSession();
  return useQuery({
    queryKey: ['live', token],
    queryFn: () => api<{ positions: LivePosition[]; history: LiveHistory[] }>('/live/positions'),
    enabled: !!token && enabled,
    refetchInterval: 10_000,
  });
}
export function useLeaderboard() {
  const { token } = useSession();
  return useQuery({ queryKey: ['leaderboard', token], queryFn: () => api<Leaderboard>('/leaderboard'), refetchInterval: 60_000 });
}
