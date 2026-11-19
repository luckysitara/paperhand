import { useEffect, useState } from 'react';

/** Ticks every second, corrected by the server's clock so countdowns agree across phones. */
export function useServerNow(serverTime: string | undefined) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    // Offset is measured when a new server time arrives, then applied on every tick.
    const offset = serverTime ? Date.parse(serverTime) - Date.now() : 0;
    const tick = () => setNow(Date.now() + offset);
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [serverTime]);
  return now;
}

export function mmss(ms: number) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const totalMin = Math.floor(s / 60);
  const sec = s % 60;
  return `${totalMin}:${String(sec).padStart(2, '0')}`;
}

export function clockTime(iso: string | null) {
  if (!iso) return '';
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
