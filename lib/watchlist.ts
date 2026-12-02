"use client";
import { useSyncExternalStore } from "react";

const KEY = "conviction.watchlist.v1";

export interface WatchItem {
  eventId: string;
  title: string;
  imageUrl?: string;
  category: string;
  addedAt: number;
}

let items: WatchItem[] = [];
let loaded = false;
const listeners = new Set<() => void>();

function load() {
  if (loaded || typeof window === "undefined") return;
  loaded = true;
  try {
    const raw = window.localStorage.getItem(KEY);
    if (raw) items = JSON.parse(raw);
  } catch {}
}

function commit(next: WatchItem[]) {
  items = next;
  try {
    window.localStorage.setItem(KEY, JSON.stringify(items));
  } catch {}
  listeners.forEach((l) => l());
}

const SERVER_STATE: WatchItem[] = [];
export function useWatchlist(): WatchItem[] {
  return useSyncExternalStore(
    (cb) => { load(); listeners.add(cb); return () => listeners.delete(cb); },
    () => { load(); return items; },
    () => SERVER_STATE,
  );
}

export function isWatched(eventId: string): boolean {
  load();
  return items.some((w) => w.eventId === eventId);
}

export function toggleWatch(ev: { eventId: string; title: string; imageUrl?: string; category: string }) {
  load();
  const idx = items.findIndex((w) => w.eventId === ev.eventId);
  if (idx >= 0) {
    commit(items.filter((_, i) => i !== idx));
  } else {
    commit([{ eventId: ev.eventId, title: ev.title, imageUrl: ev.imageUrl, category: ev.category, addedAt: Date.now() }, ...items]);
  }
}

export function removeWatch(eventId: string) {
  load();
  commit(items.filter((w) => w.eventId !== eventId));
}
