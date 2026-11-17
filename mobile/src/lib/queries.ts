import { useQuery } from '@tanstack/react-query';
import { api, type AppConfig, type Leaderboard, type LiveHistory, type LivePosition, type Me, type PaperAccount, type Rounds } from './api';
import { useSession } from './session';

export const useRounds = () => useQuery({ queryKey: ['rounds'], queryFn: () => api<Rounds>('/rounds/current'), refetchInterval: 4000 });
export const useConfig = () => useQuery({ queryKey: ['config'], queryFn: () => api<AppConfig>('/config'), staleTime: 60_000 });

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
