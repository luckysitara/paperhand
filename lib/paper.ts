"use client";
import { useSyncExternalStore } from "react";

/** Paper-trading ledger kept in localStorage. Real prices, fake money. */
export const STARTING_BALANCE = 10_000;
const KEY = "conviction.paper.v1";

export interface PaperPrediction {
  id: string;
  kind: "prediction";
  marketId: string;
  eventId: string;
  title: string;
  isYes: boolean;
  contracts: number;
  entryPrice: number; // USD per contract
  cost: number;
  openedAt: number;
}

export interface PaperPerp {
  id: string;
  kind: "perp";
  symbol: string;
  eventId?: string;
  side: "long" | "short";
  size: number; // base units
  entryPrice: number;
  margin: number;
  leverage: number;
  openedAt: number;
}

export interface ClosedTrade {
  id: string;
  label: string;
  pnl: number;
  closedAt: number;
}

export interface PaperState {
  balance: number;
  predictions: PaperPrediction[];
  perps: PaperPerp[];
  closed: ClosedTrade[];
  streak: number;
  bestStreak: number;
}

const fresh = (): PaperState => ({
  balance: STARTING_BALANCE,
  predictions: [],
  perps: [],
  closed: [],
  streak: 0,
  bestStreak: 0,
});

let state: PaperState = fresh();
let loaded = false;
const listeners = new Set<() => void>();

function load() {
  if (loaded || typeof window === "undefined") return;
  loaded = true;
  try {
    const raw = window.localStorage.getItem(KEY);
    if (raw) state = { ...fresh(), ...JSON.parse(raw) };
  } catch {
    /* storage unavailable: stay in memory */
  }
}

function commit(next: PaperState) {
  state = next;
  try {
    window.localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* ignore */
  }
  listeners.forEach((l) => l());
}

const SERVER_STATE = fresh();
export function usePaper(): PaperState {
  return useSyncExternalStore(
    (cb) => {
      load();
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => {
      load();
      return state;
    },
    () => SERVER_STATE
  );
}

const uid = () => Math.random().toString(36).slice(2, 10);

function recordClose(s: PaperState, label: string, pnl: number): PaperState {
  const streak = pnl > 0 ? s.streak + 1 : 0;
  return {
    ...s,
    closed: [{ id: uid(), label, pnl, closedAt: Date.now() }, ...s.closed].slice(0, 100),
    streak,
    bestStreak: Math.max(s.bestStreak, streak),
  };
}

export function paperBuyPrediction(p: Omit<PaperPrediction, "id" | "kind" | "contracts" | "cost" | "openedAt"> & { usd: number }) {
  load();
  if (p.usd > state.balance) throw new Error("Not enough paper balance");
  if (p.entryPrice <= 0 || p.entryPrice >= 1) throw new Error("Price out of range — odds too extreme");
  const pos: PaperPrediction = {
    id: uid(),
    kind: "prediction",
    marketId: p.marketId,
    eventId: p.eventId,
    title: p.title,
    isYes: p.isYes,
    entryPrice: p.entryPrice,
    contracts: p.usd / p.entryPrice,
    cost: p.usd,
    openedAt: Date.now(),
  };
  commit({ ...state, balance: state.balance - p.usd, predictions: [pos, ...state.predictions] });
}

/** exitPrice: current sell price, or 1/0 once the market has resolved. */
export function paperClosePrediction(id: string, exitPrice: number) {
  load();
  const pos = state.predictions.find((p) => p.id === id);
  if (!pos) return;
  const proceeds = pos.contracts * exitPrice;
  const next = { ...state, balance: state.balance + proceeds, predictions: state.predictions.filter((p) => p.id !== id) };
  commit(recordClose(next, `${pos.isYes ? "YES" : "NO"} · ${pos.title}`, proceeds - pos.cost));
}

export function paperOpenPerp(p: Omit<PaperPerp, "id" | "kind" | "size" | "openedAt">) {
  load();
  if (p.margin > state.balance) throw new Error("Not enough paper balance");
  if (!(p.entryPrice > 0)) throw new Error("No mark price for this market");
  const pos: PaperPerp = {
    ...p,
    id: uid(),
    kind: "perp",
    size: (p.margin * p.leverage) / p.entryPrice,
    openedAt: Date.now(),
  };
  commit({ ...state, balance: state.balance - p.margin, perps: [pos, ...state.perps] });
}

export function perpPnl(pos: PaperPerp, mark: number) {
  const dir = pos.side === "long" ? 1 : -1;
  return dir * (mark - pos.entryPrice) * pos.size;
}

/** Simplified isolated-margin liquidation price (ignores fees and maintenance margin). */
export function approxLiqPrice(side: "long" | "short", entry: number, leverage: number) {
  return side === "long" ? entry * (1 - 1 / leverage) : entry * (1 + 1 / leverage);
}

export function paperClosePerp(id: string, mark: number) {
  load();
  const pos = state.perps.find((p) => p.id === id);
  if (!pos) return;
  const pnl = Math.max(perpPnl(pos, mark), -pos.margin); // isolated: can't lose more than margin
  const next = { ...state, balance: state.balance + pos.margin + pnl, perps: state.perps.filter((p) => p.id !== id) };
  commit(recordClose(next, `${pos.side.toUpperCase()} ${pos.leverage}x ${pos.symbol}`, pnl));
}

export function paperAddFunds(amount: number) {
  load();
  if (amount <= 0) throw new Error("Amount must be positive");
  commit({ ...state, balance: state.balance + amount });
}

export function paperWithdraw(amount: number) {
  load();
  if (amount <= 0) throw new Error("Amount must be positive");
  if (amount > state.balance) throw new Error("Not enough paper balance");
  commit({ ...state, balance: state.balance - amount });
}

export function paperReset() {
  commit(fresh());
}
