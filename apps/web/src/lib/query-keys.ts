import type { TokenQuery } from "@diversify/shared";
import type { QueryClient } from "@tanstack/react-query";

/** Central query keys so mutations and the live stream can invalidate by prefix. */
export const qk = {
  session: ["session"] as const,
  vault: ["vault"] as const,
  overview: ["overview"] as const,
  books: ["books"] as const,
  settings: ["settings"] as const,
  market: ["market"] as const,
  providers: ["providers"] as const,
  wallets: ["wallets"] as const,
  /** Under "wallets": whatever adds, renames or removes a wallet or a strategy refreshes them. */
  historyNames: ["wallets", "history-names"] as const,
  balances: (walletId: string) => ["wallets", walletId, "balances"] as const,
  tokenAccounts: (walletId: string) => ["wallets", walletId, "token-accounts"] as const,
  tokens: (q: Partial<TokenQuery>) => ["tokens", "list", q] as const,
  tokensAll: ["tokens"] as const,
  watchlist: ["watchlist"] as const,
  representations: (query: string) => ["tokens", "representations", query] as const,
  token: (chain: string, address: string) => ["tokens", "one", chain, address] as const,
  liquidity: (tokens: readonly object[]) => ["liquidity", tokens] as const,
  strategies: ["strategies"] as const,
  baskets: ["baskets"] as const,
  gas: (walletId: string) => ["wallets", walletId, "gas"] as const,
  buyFee: (chain: string, walletId: string) => ["chains", chain, "buy-fee", walletId] as const,
  deposits: (q: object) => ["deposits", q] as const,
  depositsAll: ["deposits"] as const,
  executions: (q: object) => ["executions", q] as const,
  executionsAll: ["executions"] as const,
  convertGroupAll: ["convert", "group"] as const,
  convertGroup: (groupId: string | null) => ["convert", "group", groupId] as const,
  // Under "executions" so every place that refreshes executions refreshes the grouped timeline and its traces too.
  activityFeed: (q: object) => ["executions", "feed", q] as const,
  activityFeedAll: ["executions", "feed"] as const,
  activityTrace: (id: string) => ["executions", "trace", id] as const,
  // Under "executions" too: a buy or a transfer changes what became of a deposit.
  depositSplit: (id: string) => ["executions", "deposit-split", id] as const,
  errors: (strategyId: string | null) => ["executions", "errors", strategyId] as const,
  analytics: (q: object) => ["analytics", q] as const,
  analyticsAll: ["analytics"] as const,
  // Under "analytics": whatever changes what was bought refreshes all three.
  analyticsDaily: ["analytics", "daily"] as const,
  portfolio: (q: object) => ["analytics", "portfolio", q] as const,
  events: (q: object) => ["events", q] as const,
  eventsAll: ["events"] as const,
  apiKeys: ["api-keys"] as const,
  publicDoor: ["public-door"] as const,
  connectInfo: ["connect-info"] as const,
  deviceWaiting: ["device-waiting"] as const,
  addressBook: ["address-book"] as const,
  bridges: ["bridges"] as const,
  /** Under `bridges`: whatever changes a transfer changes what the caps have left. */
  laneCapUsage: ["bridges", "usage"] as const,
  telegram: ["telegram"] as const,
  // Own root: invalidating qk.telegram must not refetch (and wipe) the in-memory bind link.
  telegramBind: ["telegram-bind"] as const,
};

/** What was removed or erased is part of every list and total: what was bought, where it is and what is still to happen. */
export const refreshAfterRemoval = (qc: QueryClient) =>
  Promise.all(
    [qk.wallets, qk.strategies, qk.baskets, qk.overview, qk.books, qk.executionsAll, qk.depositsAll, qk.analyticsAll, qk.bridges].map((queryKey) =>
      qc.invalidateQueries({ queryKey }),
    ),
  );
