/**
 * Dev-only in-memory API. Enabled with VITE_MOCK=1 (see main.tsx); never part of a production bundle.
 * Query flags on first load: ?mock=signin,setup,vault-new,vault-locked,live,kill,empty,error,bulk
 * (passkeys: three registered passkeys, two sharing a name, one never used, one made on another host;
 * proposal: a strategy's first lane transfer waiting for the owner's approval, ADR 0005; lanes-off: both cross-chain switches off;
 * manual-stuck: the owner's own transfer stopped for them after its burn;
 * measuring: every token looked at waits in the liquidity queue, its last profile shown meanwhile;
 * buying: a buy is due when a token's check starts; no-answer: no venue answers a check; budget: the day's checks are used up;
 * errors: the same failures on several buys and chains;
 * no-https: the setup guide knows no https address;
 * showcase: the account of the README's pictures, with the icons asked for over the network as in the real panel, see mock-showcase.ts)
 */
import {
  type Analytics,
  type AnalyticsDaily,
  catalogAssets,
  catalogRow,
  AvailabilityCheckRequest,
  AvailabilityDepth,
  basketChains,
  basketDiffIsEmpty,
  DestinationIcon,
  ErrorReportQuery,
  PortfolioQuery,
  destinationImageProblem,
  destinationOn,
  CASH,
  catchUpOf,
  CHAINS,
  destinationAddresses,
  cleanSources,
  diffBasket,
  formatUnits,
  LIVE_CONFIRM_PHRASE,
  marketPhaseAt,
  NATIVE,
  SendGroupEstimateRequest,
  SendGroupRequest,
  nextRunAfter,
  needsPremiumLimit,
  nextMarketPhaseChange,
  nextPolicyBuy,
  ON_TARGET_BPS,
  rebalanceOf,
  stockCompany,
  stockRulesWithPolicy,
  tradabilitySummary,
  upcomingRuns,
  type AssetRepresentationGroup,
  type AuthSession,
  type SplitPreview,
  type StrategyLane,
  CHAIN_STABLES,
  keepsRepresentation,
  trustTier,
  TrustTier,
  orderTokens,
  searchMatches,
  TokenQuery,
  toFloat,
  isOwnerPicked,
  TRUSTED_RANK_MAX,
  TRUSTED_STOCK_PROVIDERS,
  type AddressBookEntry,
  type Basket,
  type BasketChange,
  type BridgeOp,
  type ChainKey,
  type ConvertPreview,
  type ConvertResult,
  type Deposit,
  type DepositAllocation,
  type DepositPart,
  type DepositSplit,
  cashBps,
  laneShares,
  DEFAULT_LANE_TRANSFERS,
  splitDeposit,
  type Execution,
  type PricingPolicy,
  type QuoteView,
  type ReferenceCoverage,
  type StockWait,
  type StreamEvent,
  type Strategy,
  type Token,
  type Watchlist,
  type WatchToken,
  VAULT_BACKUP_FORMAT,
  type VaultBackup,
  type Wallet,
  type WalletResiduals,
  type TransferRequest,
  LANE_RUNNABLE,
  laneRoutes,
  LanePreviewRequest,
  LiquidityRequest,
  liquidityProfile,
  PlacementRequest,
  CATALOG_SOURCE_NAME,
  CatalogSource,
  type ProviderStatus,
  type MeasureWait,
  AssetCatalogQuery,
  COMMODITY_ALIASES,
  DEFAULT_PLACEMENT_RULES,
  assetKindOf,
  commodityToken,
  fundingPctOf,
  placementQuote,
  placementReason,
  rankPlacements,
  comparePlacements,
  isBridgedCopy,
  isUsMarketOpen,
  type PlacementContext,
  previewLanes,
  explorerUrl,
  type ErrorAbout,
  subBasket,
  type TokenPricing,
  NO_KEY_BOUNDS,
  widensBounds,
  withBounds,
  MCP_CLIENTS,
  profileFor,
} from "@diversify/shared";
import type { BatchPreview } from "@/lib/types";
import { setTokenIconResolver } from "@/components/common/token-icon";
import { fallbackIconLoader } from "@/components/common/token-icon-fallback";
import { iconInitials } from "@/components/common/token-icon-model";
import { catalogTokens, mockCatalog } from "./mock-catalog";
import { mockMark } from "./mock-marks";
import { MockChecks } from "./mock-checks";
import * as seed from "./mock-data";
import { mockErrorReport } from "./mock-errors";
import { applyMoveScene, moveScene } from "./mock-move";
import { fillSendWallets, sendGroups, sendPlanner, type SendPlan } from "./mock-send";
import { createActivityMock } from "./mock-activity";
import { applyBasketScenario } from "./mock-baskets";
import { buildMockAssetHistory, buildMockPortfolio } from "./mock-portfolio";
import { applyShowcase, SHOWCASE_PRIMARY, showcaseAnalytics, showcaseGas } from "./mock-showcase";

type Json = Record<string, any>;

class MockHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly about?: ErrorAbout,
  ) {
    super(message);
  }
}

const flags = new Set((new URLSearchParams(window.location.search).get("mock") ?? "").split(",").filter(Boolean));
const empty = flags.has("empty");
const showcase = flags.has("showcase");
if (showcase) for (const flag of ["nodes-ok", "tg-active"]) flags.add(flag);

const db = {
  session: {
    authenticated: !flags.has("signin") && !flags.has("setup"),
    address: seed.OWNER_ADDRESS as string | null,
    kind: "evm" as "evm" | "solana" | "local" | null,
    authMode: "wallet" as const,
    setupRequired: flags.has("setup"),
  },
  vault: {
    initialized: !flags.has("vault-new"),
    unlocked: !flags.has("vault-new") && !flags.has("vault-locked"),
    autoUnlock: false,
    hasSeed: !flags.has("noseed"),
    seedBackedUp: !flags.has("noseed") && !flags.has("unbacked"),
    derivedWallets: 2,
    importedWallets: 1,
  },
  settings: seed.buildSettings(),
  chains: seed.buildChains(flags.has("nodes-ok")),
  wallets: empty ? ([] as Wallet[]) : seed.buildWallets(),
  balances: empty ? {} : seed.buildBalances(),
  // ?mock=bulk adds a catalog the size of a real synced one (about 9,800 tokens), to try sorting and filtering at scale.
  tokens: empty ? ([] as Token[]) : [...seed.buildTokens(), ...(flags.has("bulk") ? seed.buildBulkTokens(9_430) : [])],
  /** The last tradability assessment of some tokens, by `chain:address`. The others were never assessed. */
  assessments: empty ? {} : seed.buildAssessments(seed.buildTokens()),
  baskets: empty ? ([] as Basket[]) : seed.buildBaskets(),
  basketChanges: empty ? ([] as BasketChange[]) : seed.buildBasketChanges(),
  // ?mock=strategies-2 keeps only the first two strategies (few strategies get the large cards).
  strategies: empty
    ? ([] as Strategy[])
    : seed.buildStrategies().slice(0, Number([...flags].find((f) => /^strategies-\d+$/.test(f))?.split("-")[1] ?? Infinity)),
  ...(empty ? { deposits: [] as Deposit[], executions: [] as Execution[] } : seed.buildDepositsAndExecutions()),
  events: empty ? [] : seed.buildEvents(),
  apiKeys: empty ? [] : seed.buildApiKeys(),
  addressBook: empty ? ([] as AddressBookEntry[]) : seed.buildAddressBook(),
  bridges: empty ? ([] as BridgeOp[]) : seed.buildBridgeOps({ proposal: flags.has("proposal") }),
  /** What became of each deposit, by deposit id (GET /deposits/:id/split): the seeded scenarios, then each test deposit. */
  splits: (empty ? {} : seed.buildDepositSplits()) as Record<string, DepositSplit>,
  telegram: seed.buildTelegram(flags.has("tg-active") ? "active" : flags.has("tg-error") ? "error" : flags.has("tg-waiting") ? "waiting_for_start" : "off"),
};
/** The public endpoint each chain starts with, to fall back to when the owner's own list is cleared. */
const DEFAULT_RPC_HOST: Record<string, string | null> = Object.fromEntries(db.chains.map((c) => [c.key, c.rpcHost]));
/** The host a chain reports as in use: the first of the owner's own endpoints, else its public default. */
function syncRpcHosts() {
  for (const c of db.chains) {
    const first = db.settings.sources.rpc[c.key]?.[0];
    c.rpcHost = first ? new URL(first).host : (DEFAULT_RPC_HOST[c.key] ?? null);
  }
}
applyBasketScenario(flags, db);
if (showcase) applyShowcase(db);
if (flags.has("live")) db.settings.tradingMode = "live";
if (flags.has("send-many")) fillSendWallets(db);
const planSend = sendPlanner(flags, () => `0x${seed.hex(64)}`);
const scene = moveScene(flags);
if (scene && !empty) applyMoveScene(db, scene);
if (flags.has("small")) {
  seed.applySmallLanes(db.strategies, db.baskets);
  // The two-chain strategy never had an Ethereum wallet.
  db.wallets = db.wallets.filter((w) => w.id !== "w_lane_eth");
}
for (const how of ["transit", "refunded", "stuck"] as const) {
  if (!flags.has(how) || !flags.has("small")) continue;
  // The scenario's own move, in place of the seeded ones between chains it no longer has.
  db.bridges = [seed.smallTransfer(db.bridges.find((b) => b.id === "br_flight")!, how), ...db.bridges.filter((b) => b.kind !== "lane")];
  const bsc = db.strategies.find((s) => s.id === "s_lanes")?.state.lanes.find((l) => l.chain === "bsc");
  if (bsc && how === "transit") Object.assign(bsc, { inTransitUsd: 5.8, owed: [] });
}
// ?mock=retry: the first strategy's buy failed and waits for its next try.
if (flags.has("retry") && db.strategies[0]) {
  Object.assign(db.strategies[0].state, { retryAt: new Date(Date.now() + 13 * 60_000).toISOString(), potUsd: db.strategies[0].state.potUsd || 25 });
}
// ?mock=small,nofee: the move waits on a fee that couldn't be read.
if (flags.has("nofee"))
  for (const w of db.strategies.flatMap((s) => s.state.lanes.flatMap((l) => l.owed)))
    w.wait = { code: "fee", haveUsd: w.usd, needUsd: null, costUsd: null, costPct: null, limitPct: 0.5, at: null };
for (const d of db.deposits) d.summary = seed.depositSummaryOf(db.splits[d.id]);
// ?mock=same: Tesla trades well on Ethereum and on Solana, so a basket offers its own chain's token before taking a second one.
if (flags.has("same")) {
  const nvda = db.tokens.find((t) => t.chain === "bsc" && t.symbol === "NVDAx")!;
  const good = db.assessments[`bsc:${nvda.address}`]!;
  for (const t of db.tokens) if (t.symbol === "TSLAx") db.assessments[`${t.chain}:${t.address}`] = good;
}
if (flags.has("small-off")) for (const s of db.strategies) s.laneTransfers = false;
// An install whose owner turned moves between chains off (they are on by default, ADR 0005).
if (flags.has("lanes-off")) Object.assign(db.settings.crossChain, { enabled: false, autoLanes: false });
if (flags.has("kill")) db.settings.killSwitch = true;
// The owner's own transfer, stopped for them: it can be continued from the panel.
if (flags.has("manual-stuck"))
  Object.assign(db.bridges.find((b) => b.id === "br_manual") ?? {}, {
    state: "RECOVERY_REQUIRED",
    resumeState: "BRIDGE_PENDING",
    receivedAmount: null,
    destTxs: [],
    destTxHash: null,
    error: "No attestation from Circle by the deadline; the burn is mined, so the money is in transit",
  });

// ---------- Live stream ----------

const streams = new Set<MockEventSource>();
function emit(event: StreamEvent) {
  for (const s of streams) s.dispatch(event);
}

class MockEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readyState = 0;
  onopen: ((e: Event) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  onmessage: ((e: MessageEvent<string>) => void) | null = null;
  constructor(readonly url: string) {
    streams.add(this);
    setTimeout(() => {
      this.readyState = 1;
      this.onopen?.(new Event("open"));
    }, 250);
  }
  dispatch(event: StreamEvent) {
    this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(event) }));
  }
  close() {
    this.readyState = 2;
    streams.delete(this);
  }
  addEventListener() {}
  removeEventListener() {}
}

// ---------- Helpers ----------

const find = <T extends { id: string }>(list: T[], id: string | undefined, what: string): T => {
  const item = list.find((x) => x.id === id);
  if (!item) throw new MockHttpError(404, "not_found", `${what} not found`);
  return item;
};

/** ?mock=false-price: Tesla's tokens have only a pool against an unknown coin, as TSLAB had on 2026-12-23. */
const FALSE_PRICE = flags.has("false-price");
if (FALSE_PRICE)
  for (const token of db.tokens)
    if (token.stock?.ticker === "TSLA" && token.market)
      token.market = {
        ...token.market,
        priceUsd: null,
        liquidityUsd: null,
        volume24hUsd: null,
        priceChange24hPct: null,
        topPairUrl: null,
        priceCheck: { status: "unproven", by: [], seenUsd: 2_725_687.54 },
      };
const tokenOf = (chain: string, address: string) => db.tokens.find((t) => t.chain === chain && t.address.toLowerCase() === address.toLowerCase());

function assetInfo(chain: ChainKey, asset: string) {
  if (asset === NATIVE)
    return { symbol: CHAINS[chain].nativeSymbol, decimals: CHAINS[chain].nativeDecimals, price: seed.NATIVE_PRICE[chain] ?? 1, liq: 100_000_000 };
  const t = tokenOf(chain, asset);
  if (!t) throw new MockHttpError(400, "unknown_token", "Unknown token for this chain. Import it first.");
  return { symbol: t.symbol, decimals: t.decimals, price: t.market?.priceUsd ?? 1, liq: t.market?.liquidityUsd ?? 0 };
}

// Coherent batches (deposit -> buys -> forwards) behind the grouped Activity timeline.
const activity = empty ? null : createActivityMock({ db, info: assetInfo, errors: flags.has("errors"), flags });

function quote(chain: ChainKey, assetIn: string, assetOut: string, amountIn: string, slippageBps: number): QuoteView {
  const a = assetInfo(chain, assetIn);
  const b = assetInfo(chain, assetOut);
  const usdIn = (Number(BigInt(amountIn) / 10n ** BigInt(Math.max(0, a.decimals - 6))) / 1e6) * a.price;
  const impactBps = Math.min(2500, Math.max(2, Math.round((usdIn / Math.max(b.liq, 1)) * 20_000)));
  const outHuman = (usdIn / b.price) * (1 - 0.003 - impactBps / 10_000);
  const expected = BigInt(Math.round(outHuman * 1e6)) * 10n ** BigInt(Math.max(0, b.decimals - 6));
  const warnings: string[] = [];
  if (impactBps >= 300) warnings.push(`Price impact is high (${(impactBps / 100).toFixed(2)}%).`);
  if (b.liq < 100_000) warnings.push("Pool liquidity is thin. Expect slippage and difficulty selling.");
  const dex = CHAINS[chain].dexes[0] ?? "mock";
  return {
    dex,
    route: `${a.symbol} > ${b.symbol}${assetIn !== NATIVE && assetOut !== NATIVE && chain !== "solana" ? " (via WETH)" : ""}`,
    amountIn,
    expectedOut: expected.toString(),
    minOut: ((expected * BigInt(10_000 - slippageBps)) / 10_000n).toString(),
    priceImpactBps: impactBps,
    liquidityUsd: b.liq,
    gasEstimate: chain === "solana" ? "5000" : "184000",
    usdValueIn: Math.round(usdIn * 100) / 100,
    warnings,
  };
}

/** What a confirmed close does to the wallet (its accounts go, its coin grows), by execution id. See POST /wallets/:id/close-token-accounts. */
const closing = new Map<string, () => void>();

function settle(ex: Execution, to: Execution["status"], delay = 1400, error?: string) {
  setTimeout(() => {
    ex.status = to;
    ex.updatedAt = new Date().toISOString();
    if (error) ex.error = error;
    if (to === "confirmed") {
      // A close returns the rent: that is its output, as measured on the receipt.
      ex.actualOut = ex.kind === "close_accounts" ? ex.amountIn : ex.expectedOut;
      ex.txHash ??= `0x${seed.hex(64)}`;
      ex.feeUsd = 1.42;
      closing.get(ex.id)?.();
    }
    emit({ type: "execution", execution: { ...ex } });
    const group = groupSends.of(ex);
    if (group) emit({ type: "send_group", group });
  }, delay);
}

function newExecution(
  partial: Partial<Execution> & Pick<Execution, "chain" | "walletId" | "assetIn" | "amountIn" | "kind">,
  failWith?: string,
  plan?: SendPlan,
): Execution {
  const now = new Date().toISOString();
  const ex: Execution = {
    id: seed.newId("x"),
    mode: db.settings.tradingMode,
    status: db.settings.killSwitch ? "held" : "pending",
    depositId: null,
    strategyId: null,
    batchId: null,
    parentId: null,
    assetOut: null,
    expectedOut: null,
    minOut: null,
    actualOut: null,
    toAddress: null,
    dex: null,
    route: null,
    priceImpactBps: null,
    usdValue: null,
    txHash: null,
    feeNative: null,
    feeUsd: null,
    error: null,
    attempts: 1,
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
  db.executions.unshift(ex);
  emit({ type: "execution", execution: { ...ex } });
  if (ex.status === "pending") {
    if (failWith) settle(ex, "failed", 1400, failWith);
    else if (plan?.fails) {
      ex.fundsStatus = "NOT_SENT";
      settle(ex, "failed", plan.sentIn, "The recipient's token account is frozen; nothing was sent");
    } else if (plan) {
      settle(ex, "signed", plan.sentIn - 400);
      setTimeout(() => (ex.txHash = plan.hash), plan.sentIn - 1);
      settle(ex, "submitted", plan.sentIn);
      settle(ex, "confirmed", plan.endsIn);
    } else settle(ex, "confirmed");
  }
  return ex;
}

// ---------- Routes ----------

type Handler = (ctx: { params: Record<string, string>; query: URLSearchParams; body: Json }) => unknown;
const routes: { method: string; re: RegExp; keys: string[]; handler: Handler }[] = [];
function route(method: string, path: string, handler: Handler) {
  const keys: string[] = [];
  const re = new RegExp(`^${path.replace(/:(\w+)/g, (_m, k: string) => (keys.push(k), "([^/]+)"))}$`);
  routes.push({ method, re, keys, handler });
}

const page = <T>(items: T[], q: URLSearchParams, max = 100) => {
  const limit = Math.min(Number(q.get("limit") ?? max), 500);
  const offset = Number(q.get("offset") ?? 0);
  return items.slice(offset, offset + limit);
};

// Auth and vault
route("GET", "/auth/session", () => db.session);
const mockAdmins = [{ kind: "evm" as const, address: "0x71c7656ec7ab88b098defb751b7401b5f6d8976f", current: true, configured: false }];
route("GET", "/auth/admins", () => mockAdmins);
const hoursFromNow = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
let mockSessions: AuthSession[] = [
  ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36", -2, 0],
  ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1", -6, -3],
  ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:145.0) Gecko/20100101 Firefox/145.0", -1, 0],
].map(([userAgent, start, seen], i) => ({
  id: `mock-session-${i}`,
  kind: "evm" as const,
  address: seed.OWNER_ADDRESS,
  userAgent: userAgent as string,
  createdAt: hoursFromNow(start as number),
  lastSeenAt: hoursFromNow(seen as number),
  expiresAt: hoursFromNow(12 + (start as number)),
  current: i === 0,
}));
/** A terminal waits to sign in with the first code, an agent for a key with the second. */
const MOCK_TERMINAL = "BCDFGHJK";
const MOCK_AGENT = "KLMNPQRS";
/** Who waits for a key in the mock: the line the guide shows is "pasted" by itself once the panel has looked twice. */
let asking: { name: string; startedAt: string } | null = null;
let looks = 0;
/** The AI "calls" a little after its key is made. */
const CALLS_MS = 6000;
function callsLater(key: { agentSeenAt: string | null }) {
  setTimeout(() => (key.agentSeenAt = new Date().toISOString()), CALLS_MS);
}
function askedFor(): string {
  const q = new URLSearchParams(window.location.search);
  const client = MCP_CLIENTS.find((c) => c === q.get("client")) ?? "claude-code";
  const here = q.get("where") === "server";
  // As the CLI: `agent setup` (the https line) names the client, `connect` the profile.
  if (!here && !flags.has("no-https") && q.get("via") !== "ssh") return `${client}@laptop`;
  return `${profileFor(client, here ? "" : (q.get("machine") ?? "laptop"))}@laptop`;
}
route("GET", "/auth/device/waiting", () => {
  // ?mock=no-wallet: a panel without wallet sign-in (DIVERSIFY_AUTH=none), which may not see who asks.
  if (flags.has("no-wallet")) throw new MockHttpError(403, "forbidden", "Sign in with a wallet to manage sign-in wallets");
  if (!asking && ++looks >= 2) asking = { name: askedFor(), startedAt: new Date(Date.now() - 1000).toISOString() };
  return { waiting: asking ? [{ ...asking, ip: "192.168.1.20", grant: "key", scope: "full" }] : [] };
});
/** ?mock=no-https: a panel that knows no https address, so SSH is the only way. */
route("GET", "/auth/device/connect-info", () => ({
  launch: { command: "docker", args: ["exec", "-i", showcase ? "diversify" : "diversify-on-demand", "node", "apps/mcp/src/cli.ts"] },
  hosts: flags.has("no-https") ? ["127.0.0.1"] : ["diversify.example.ts.net"],
  https: !flags.has("no-https"),
  clientPackage: "/cli/diversify.tgz",
}));
const typedCode = (code: unknown) => String(code).replace(/[\s-]/g, "").toUpperCase();
route("POST", "/auth/device/lookup", ({ body }) => {
  const code = typedCode(body.userCode);
  const about = { ip: "192.168.1.20", startedAt: new Date(Date.now() - 60_000).toISOString() };
  if (code === MOCK_AGENT) return { name: "claude-code@laptop", ...about, ...asking, grant: "key", scope: "full" };
  if (code !== MOCK_TERMINAL) throw new MockHttpError(404, "unknown_code", "That code is wrong or has expired: run the command in the terminal again");
  return { name: "owner@laptop", ...about, grant: "session" };
});
route("POST", "/auth/device/approve", ({ body }) => {
  if (body.key?.scope === "full" && !body.password)
    throw new MockHttpError(400, "password_required", "Enter the master password to give a terminal a full API key");
  if (body.password === "wrong") throw new MockHttpError(401, "wrong_password", "Wrong password");
  if (body.key) {
    const { name, scope, bounds } = body.key;
    const made = {
      id: seed.newId("k"),
      name,
      scope,
      createdAt: hoursFromNow(0),
      lastUsedAt: null,
      agentSeenAt: null,
      bounds: withBounds(NO_KEY_BOUNDS, bounds ?? {}),
      remote: false,
    };
    asking = null;
    looks = 0;
    // ?mock=not-collected: the terminal stopped before it came for its key.
    if (flags.has("not-collected")) return { ok: true };
    db.apiKeys.unshift(made);
    callsLater(made);
    return { ok: true };
  }
  mockSessions = [
    ...mockSessions,
    {
      ...mockSessions[0]!,
      id: "mock-terminal",
      userAgent: "diversify-cli/0.3.0 (Linux)",
      createdAt: hoursFromNow(0),
      lastSeenAt: hoursFromNow(0),
      current: false,
    },
  ];
  return { ok: true };
});
/** A new installation has no public name yet. */
const MOCK_DOOR = empty ? null : "https://mcp.example.com/mcp";
route("GET", "/auth/device/door", () => ({ mcpUrl: MOCK_DOOR }));
route("POST", "/auth/device/invite", ({ body }) => {
  if (!MOCK_DOOR) throw new MockHttpError(409, "no_public_door", "Hosted apps can't reach this engine yet");
  requireMasterPassword(body.password);
  const { name, scope, bounds } = body.key;
  // Before the key, as on the server: the panel reads from the code's end when it was asked for.
  const expiresAt = hoursFromNow(1 / 6);
  // The app comes for its key at once: here nobody pastes the code.
  const made = {
    id: seed.newId("k"),
    name,
    scope,
    createdAt: hoursFromNow(0),
    lastUsedAt: null,
    agentSeenAt: null,
    bounds: withBounds(NO_KEY_BOUNDS, bounds),
    remote: true,
  };
  db.apiKeys.unshift(made);
  callsLater(made);
  return { code: "Zm9yLXRoZS1wYWdlLW9mLXRoZS1hcHAtb25seS0xMjM", mcpUrl: MOCK_DOOR, expiresAt };
});
route("GET", "/auth/sessions", () => mockSessions);
/** As the server: one that signed in after this browser takes the master password. */
function endMockSessions(ending: AuthSession[], password: unknown): AuthSession[] {
  const own = mockSessions.find((s) => s.current)!;
  if (ending.some((s) => !s.current && s.createdAt >= own.createdAt)) {
    if (!password) throw new MockHttpError(400, "password_required", "Enter the master password to end a newer session");
    if (password === "wrong") throw new MockHttpError(401, "wrong_password", "Wrong password");
  }
  return (mockSessions = mockSessions.filter((s) => !ending.includes(s)));
}
route("DELETE", "/auth/sessions", ({ body }) =>
  endMockSessions(
    mockSessions.filter((s) => !s.current),
    body?.password,
  ),
);
route("DELETE", "/auth/sessions/:id", ({ params, body }) => {
  if (!mockSessions.some((s) => s.id === params.id)) throw new MockHttpError(404, "not_found", "That session has already ended");
  return endMockSessions(
    mockSessions.filter((s) => s.id === params.id),
    body?.password,
  );
});
route("POST", "/auth/link/challenge", ({ body }) => {
  if (!body.password) throw new MockHttpError(400, "password_required", "Enter the master password to add a sign-in wallet");
  if (body.password === "wrong") throw new MockHttpError(401, "wrong_password", "Wrong password");
  return {
    message: `Link this wallet to diversify\nAddress: ${body.address}\nNonce: ${seed.hex(16)}`,
    nonce: seed.hex(16),
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
  };
});
route("POST", "/auth/link/verify", ({ body }) => {
  if (!mockAdmins.some((a) => a.address === body.address)) mockAdmins.push({ kind: body.kind, address: body.address, current: false, configured: false });
  return mockAdmins;
});
route("DELETE", "/auth/admins/:kind/:address", ({ params, body }) => {
  const i = mockAdmins.findIndex((a) => a.kind === params.kind && a.address === params.address && !a.current);
  if (i < 0) throw new MockHttpError(409, "cannot_unlink", "This wallet cannot be removed.");
  if (!body?.password) throw new MockHttpError(400, "password_required", "Enter the master password to remove a sign-in wallet");
  if (body.password === "wrong") throw new MockHttpError(401, "wrong_password", "Wrong password");
  mockAdmins.splice(i, 1);
  return mockAdmins;
});
route("POST", "/auth/challenge", ({ body }) => ({
  message: `Sign in to diversify\nAddress: ${body.address}\nNonce: ${seed.hex(16)}`,
  nonce: seed.hex(16),
  expiresAt: new Date(Date.now() + 300_000).toISOString(),
}));
route("POST", "/auth/verify", ({ body }) => {
  // As the server answers: a missing or wrong code. The mock refuses 0000-0000-0000 and takes anything else.
  if (db.session.setupRequired && (!body.setupCode || /^[0-]+$/.test(body.setupCode)))
    throw new MockHttpError(401, "auth_failed", "Setup code is missing or wrong (see the server log)");
  Object.assign(db.session, { authenticated: true, address: body.address, kind: body.kind, setupRequired: false });
  return db.session;
});
route("POST", "/auth/logout", () => {
  db.session.authenticated = false;
  return { ok: true };
});
route("GET", "/vault", () => db.vault);
route("POST", "/vault/init", ({ body }) => {
  if (String(body.password ?? "").length < 12) throw new MockHttpError(400, "invalid_password", "Use at least 12 characters");
  Object.assign(db.vault, { initialized: true, unlocked: true });
  return db.vault;
});
route("POST", "/vault/unlock", ({ body }) => {
  if (body.password === "wrong") throw new MockHttpError(401, "wrong_password", "That password is not correct.");
  db.vault.unlocked = true;
  return db.vault;
});
route("POST", "/vault/lock", () => {
  db.vault.unlocked = false;
  return db.vault;
});

// Overview and settings
route("GET", "/overview", () => {
  const day = Date.now() - 86_400_000;
  const recent = db.executions.filter((e) => new Date(e.createdAt).getTime() > day);
  return {
    tradingMode: db.settings.tradingMode,
    killSwitch: db.settings.killSwitch,
    vault: db.vault,
    chains: db.chains,
    counts: {
      wallets: db.wallets.length,
      strategies: db.strategies.length,
      activeStrategies: db.strategies.filter((s) => s.enabled).length,
      deposits24h: db.deposits.filter((d) => new Date(d.detectedAt).getTime() > day).length,
      executions24h: recent.length,
      failed24h: recent.filter((e) => e.status === "failed").length,
      held: db.executions.filter((e) => e.status === "held").length,
      inFlight: db.executions.filter((e) => ["pending", "quoted", "signed", "submitted"].includes(e.status)).length,
    },
    volume24hUsd: Math.round(recent.reduce((s, e) => s + (e.usdValue ?? 0), 0) * 100) / 100,
    fees24hUsd: Math.round(recent.reduce((s, e) => s + (e.feeUsd ?? 0), 0) * 100) / 100,
  };
});
// ?mock=books: a mismatch and operations that need the owner.
const books = seed.buildBooks(flags.has("books") ? db.strategies[0] : undefined);
route("GET", "/diagnostics/books", () => books);
route("POST", "/diagnostics/scan-gaps/:id/dismiss", ({ params }) => {
  books.stuck = books.stuck.filter((s) => s.id !== params.id);
  return { ok: true };
});
// ?mock=old-sources: xStocks' list stopped answering three days ago, and a token of Ondo's left its list.
/** ?mock=budget: today's quotes for measuring are used up. */
const mockWait: MeasureWait | null = flags.has("budget")
  ? { why: "budget", until: `${new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)}T00:00:00.000Z` }
  : null;
const oldSources = flags.has("old-sources");
if (oldSources) {
  const gone = db.tokens.find((x) => x.stock?.provider === "ondo");
  if (gone?.stock) Object.assign(gone.stock, { unlistedSince: new Date(Date.now() - 2 * 86_400_000).toISOString(), movedTo: `0x${"7a".repeat(20)}` });
}
route("GET", "/diagnostics/providers", (): ProviderStatus[] =>
  CatalogSource.options.map((id) => {
    const old = oldSources && id === "xstocks";
    return {
      id,
      kind: "catalog",
      label: CATALOG_SOURCE_NAME[id],
      configured: true,
      state: old ? "degraded" : "healthy",
      consecutiveFailures: old ? 9 : 0,
      lastError: old ? "the list has only 512 of 4694 known tokens" : null,
      lastSuccessAt: new Date(Date.now() - (old ? 76 : 5) * 3_600_000).toISOString(),
      openUntil: old ? new Date(Date.now() + 2 * 3_600_000).toISOString() : null,
    };
  }),
);
route("POST", "/diagnostics/reconciliation/repair", ({ body }) => {
  const ids = new Set(body.executionIds as string[]);
  books.stuck = books.stuck.filter((s) => !ids.has(s.id));
  books.mismatches = books.mismatches.filter((m) => !m.executionIds.some((id) => ids.has(id)));
  books.agree = books.mismatches.length === 0;
  return { dryRun: false, items: [], skipped: [], applied: ids.size };
});
route("GET", "/settings", () => db.settings);
route("PATCH", "/settings", ({ body }) => Object.assign(db.settings, body));
route("PATCH", "/settings/sources", ({ body }) => {
  Object.assign(db.settings.sources, cleanSources(body));
  syncRpcHosts();
  return db.settings;
});
// Pretends to ping a node: "down", "slow", "denied" or "wrong" in the URL fails, anything else answers.
route("POST", "/settings/sources/rpc-test", ({ body }) => {
  const url = String(body.url);
  if (/down/i.test(url)) return { ok: false, blockHeight: null, latencyMs: null, error: "Cannot connect (ECONNREFUSED)" };
  if (/slow/i.test(url)) return { ok: false, blockHeight: null, latencyMs: null, error: "No answer within 8 s" };
  if (/denied/i.test(url)) return { ok: false, blockHeight: null, latencyMs: null, error: "HTTP 401" };
  if (/wrong/i.test(url)) return { ok: false, blockHeight: null, latencyMs: null, error: "Wrong network: chain id 11155111, expected 1 (Ethereum)" };
  return { ok: true, blockHeight: String(21_402_118 + url.length), latencyMs: 24 + (url.length % 7) * 17, error: null };
});
route("PATCH", "/settings/reclaim-rent", ({ body }) => {
  db.settings.reclaimRent = { enabled: body.enabled === true };
  return db.settings;
});
route("PATCH", "/settings/history", ({ body }) => {
  db.settings.history = { onRemove: body.onRemove === "erase" ? "erase" : "keep" };
  return db.settings;
});
route("PATCH", "/settings/cross-chain", ({ body }) => {
  Object.assign(db.settings.crossChain, body);
  return db.settings;
});
// As on the server: raising the limit takes the master password, lowering it doesn't.
route("PATCH", "/settings/key-sends", ({ body }) => {
  if (body.dailyUsd > db.settings.keySends.dailyUsd) requireMasterPassword(body.password);
  db.settings.keySends = { dailyUsd: body.dailyUsd };
  return db.settings;
});
route("PATCH", "/settings/key-buys", ({ body }) => {
  if (body.dailyUsd > db.settings.keyBuys.dailyUsd) requireMasterPassword(body.password);
  db.settings.keyBuys = { dailyUsd: body.dailyUsd };
  return db.settings;
});
route("POST", "/crosschain/preview", ({ body }) => seed.buildCrossChainPreview(body as Parameters<typeof seed.buildCrossChainPreview>[0], db.settings));
route("POST", "/crosschain/lanes/preview", ({ body }) => {
  const req = LanePreviewRequest.safeParse(body);
  if (!req.success) throw new MockHttpError(400, "bad_request", req.error.message);
  return previewLanes(
    req.data,
    laneRoutes(() => true, LANE_RUNNABLE),
    db.settings.crossChain.maxBridgeFeePct,
  );
});
// Lane transfers and manual bridges. The server's own rules for settling one by hand (BridgeEngine.resolveLane) and its error codes.
route("GET", "/crosschain/capabilities", () => {
  // The server's sums (lane-waits.ts, laneCapUsage); the demo's coins are worth a dollar.
  const live = db.bridges.filter((op) => op.kind === "lane" && op.mode === "live" && op.state !== "PLANNED");
  const usd = (ops: typeof live) => ops.reduce((sum, op) => sum + Number(formatUnits(BigInt(op.amount), op.sourceChain === "bsc" ? 18 : 6)), 0);
  const today = `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`;
  return {
    enabled: db.settings.crossChain.enabled,
    laneUsage: {
      inTransitUsd: usd(live.filter((op) => !["DELIVERED", "FAILED", "SETTLED"].includes(op.state))),
      todayUsd: usd(live.filter((op) => op.createdAt >= today && !(op.state === "FAILED" && op.sourceTxHash === null))),
    },
    adapters: [],
  };
});
route("GET", "/crosschain/bridges", () => db.bridges);
route("GET", "/crosschain/bridges/:id", ({ params }) => find(db.bridges, params.id, "Bridge operation"));
// A strategy's proposed lane transfer (ADR 0005): approved once by the owner, or "Not now" (cancelled, the money owed again).
route("POST", "/crosschain/bridges/:id/approve", ({ params }) => {
  const op = find(db.bridges, params.id, "Bridge operation");
  if (op.state !== "PLANNED") throw new MockHttpError(409, "bad_state", `The transfer is ${op.state}; only a proposal waiting for you can be approved`);
  Object.assign(op, { state: "APPROVED", approvedBy: "owner", note: "Approved by the owner: waiting to start", updatedAt: new Date().toISOString() });
  return op;
});
route("POST", "/crosschain/bridges/:id/cancel", ({ params }) => {
  const op = find(db.bridges, params.id, "Bridge operation");
  if (op.state !== "PLANNED" && op.state !== "APPROVED") throw new MockHttpError(409, "bad_state", `The operation is ${op.state}: it can't be cancelled`);
  Object.assign(op, { state: "FAILED", error: "Cancelled by the owner; nothing was sent", note: null, updatedAt: new Date().toISOString() });
  return op;
});
// BridgeEngine.resume: only an operation that asked for recovery, back into the step it stopped at.
route("POST", "/crosschain/bridges/:id/resume", ({ params }) => {
  const op = find(db.bridges, params.id, "Bridge operation");
  if (op.state !== "RECOVERY_REQUIRED" || !op.resumeState)
    throw new MockHttpError(409, "bad_state", "Only an operation that asked for recovery can be resumed");
  Object.assign(op, { state: op.resumeState, resumeState: null, error: null, note: "Resumed by owner", updatedAt: new Date().toISOString() });
  return op;
});
route("POST", "/crosschain/bridges/:id/resolve", ({ params, body }) => {
  const op = find(db.bridges, params.id, "Bridge operation");
  if ((op.kind !== "lane" && body.outcome !== "not_sent") || op.mode !== "live")
    throw new MockHttpError(400, "not_lane", "Only a lane transfer can be settled this way");
  if (op.state !== "RECOVERY_REQUIRED") throw new MockHttpError(409, "bad_state", `The transfer is ${op.state}; only one waiting for the owner can be settled`);
  const settle = (note: string) => {
    op.state = "SETTLED";
    op.error = null;
    op.resumeState = null;
    op.note = note;
    op.updatedAt = new Date().toISOString();
    return op;
  };
  if (body.outcome === "not_sent") {
    if (op.resumeState !== "SOURCE_SUBMITTED") throw new MockHttpError(409, "already_sent", "It is on the chain: say what became of the money instead");
    Object.assign(op, { state: "FAILED", resumeState: null, note: null, error: "Settled by owner: it never landed.", updatedAt: new Date().toISOString() });
    return op;
  }
  if (body.outcome === "lost") return settle("Settled by owner: the money is lost; nothing was credited");
  if (!body.amount || !body.txHash) throw new MockHttpError(400, "bad_request", "Say which transaction paid it and how much (the deposit the wallet shows)");
  const arrived = body.outcome === "arrived";
  const walletId = arrived ? op.destWalletId : op.sourceWalletId;
  const asset = arrived ? op.destAsset : op.sourceAsset;
  const deposit = db.deposits.find(
    (d) =>
      d.walletId === walletId && d.asset === asset && d.status === "pending" && !d.simulated && d.txHash.toLowerCase() === String(body.txHash).toLowerCase(),
  );
  if (!deposit) throw new MockHttpError(400, "no_deposit", "No deposit held for this transfer has that transaction on that wallet");
  if (BigInt(deposit.amount) !== BigInt(body.amount))
    throw new MockHttpError(400, "amount_mismatch", `The wallet recorded ${deposit.amount} for that transaction, not ${body.amount}`);
  const ceiling = arrived ? (BigInt(op.plan.lane?.quote.outAmount ?? op.amount) * 101n) / 100n : BigInt(op.amount);
  if (BigInt(deposit.amount) > ceiling)
    throw new MockHttpError(400, "over_limit", `That deposit is ${deposit.amount}, more than this transfer could have paid (${ceiling})`);
  deposit.status = "ignored";
  if (arrived) op.receivedAmount = deposit.amount;
  return settle(`Settled by owner: ${arrived ? "arrived" : "refunded"}`);
});
route("POST", "/settings/trading-mode", ({ body }) => {
  if (body.mode === "live") {
    if (!db.settings.liveAllowedByEnv) throw new MockHttpError(403, "live_disabled", "Live trading is disabled by the server.");
    if (body.confirmPhrase !== LIVE_CONFIRM_PHRASE) throw new MockHttpError(400, "bad_phrase", "Confirmation phrase does not match.");
  }
  db.settings.tradingMode = body.mode;
  emit({ type: "state", tradingMode: db.settings.tradingMode, killSwitch: db.settings.killSwitch });
  return db.settings;
});
route("POST", "/settings/kill-switch", ({ body }) => {
  db.settings.killSwitch = Boolean(body.on);
  emit({ type: "state", tradingMode: db.settings.tradingMode, killSwitch: db.settings.killSwitch });
  return db.settings;
});

/** What was removed with its history kept: no list has it, the statistics and the names do. */
const removed: { wallets: Wallet[]; strategies: Strategy[]; baskets: Basket[] } = { wallets: [], strategies: [], baskets: [] };
const keepsHistory = () => db.settings.history.onRemove === "keep";
const strategyRecords = () => [...db.strategies, ...removed.strategies];
const basketRecords = () => [...db.baskets, ...removed.baskets];

// Wallets
const hdIndexOf = (path: string | null): number =>
  Number((path && (/^m\/44'\/60'\/0'\/0\/(\d+)$/.exec(path) ?? /^m\/44'\/501'\/(\d+)'\/0'$/.exec(path))?.[1]) ?? -1);
/** As the server says it (engine/wallet-pool.ts): who has the wallet, whose it was, and whether a new strategy may get it. */
function walletUse(w: Wallet): NonNullable<Wallet["use"]> {
  const on = db.strategies.filter((s) => s.walletId === w.id || s.lanes.some((l) => l.walletId === w.id));
  const open = on.filter((s) => s.lifecycle !== "archived");
  const pool =
    w.enabled && w.role === "deposit" && w.keySource === "seed" && hdIndexOf(w.derivationPath) >= 1 && !primaryWallets.some((p) => p.walletId === w.id);
  return {
    state: open.length > 1 ? "shared" : open.length === 1 ? "leased" : pool ? "free" : "outside",
    strategies: open.map(({ id, name }) => ({ id, name })),
    before: on.flatMap(({ id, name, lifecycle, closedAt }) => (lifecycle === "archived" ? [{ id, name, until: closedAt ?? new Date().toISOString() }] : [])),
  };
}
/** The wallet of a new strategy: the lowest free one on the chain, else a new one. */
function takeWallet(chain: ChainKey): string {
  const free = db.wallets
    .filter((w) => w.chain === chain && walletUse(w).state === "free")
    .sort((a, b) => hdIndexOf(a.derivationPath) - hdIndexOf(b.derivationPath));
  if (free[0]) return free[0].id;
  const index = Math.max(0, ...db.wallets.filter((w) => w.chain === chain).map((w) => hdIndexOf(w.derivationPath))) + 1;
  return deriveMockWallet({ mode: "derive", chain, label: `${CHAINS[chain].name} ${index}` }).id;
}
route("GET", "/wallets", () => db.wallets.map((w) => ({ ...w, use: walletUse(w) })));
route("POST", "/wallets", ({ body }) => deriveMockWallet(body));
function deriveMockWallet(body: Json): Wallet {
  const chain = body.chain as ChainKey;
  const address =
    body.mode === "watch"
      ? body.address
      : CHAINS[chain].kind === "solana"
        ? Array.from({ length: 44 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz123456789"[Math.floor(Math.random() * 57)]).join("")
        : `0x${seed.hex(40)}`;
  const keySource = body.mode === "derive" ? "seed" : body.mode === "watch" ? "watch" : "standalone";
  if (body.mode === "derive" && !db.vault.hasSeed) throw new MockHttpError(400, "no_seed", "Create a recovery phrase first.");
  // As the server counts: one past the highest index on this chain, and never index 0.
  const index = Math.max(0, ...db.wallets.filter((w) => w.chain === chain).map((w) => hdIndexOf(w.derivationPath))) + 1;
  const path = CHAINS[chain].kind === "solana" ? `m/44'/501'/${index}'/0'` : `m/44'/60'/0'/0/${index}`;
  const w: Wallet = {
    id: seed.newId("w"),
    chain,
    address,
    label: body.label,
    role: body.role ?? "deposit",
    hasKey: body.mode !== "watch",
    keySource,
    derivationPath: keySource === "seed" ? path : null,
    vault: null,
    enabled: true,
    createdAt: new Date().toISOString(),
  };
  db.wallets.push(w);
  db.balances[w.id] = [];
  if (keySource === "seed") db.vault.derivedWallets += 1;
  if (keySource === "standalone") db.vault.importedWallets += 1;
  return w;
}
route("PATCH", "/wallets/:id", ({ params, body }) => Object.assign(find(db.wallets, params.id, "Wallet"), body));
// ?mock=unproven: a transfer from "Spare address" and one to it were given up on, and nothing proves that they never landed.
if (flags.has("unproven")) {
  const spare = db.wallets.find((w) => w.id === "w_eth_spare")!;
  const given = {
    chain: spare.chain,
    kind: "withdraw",
    status: "failed",
    mode: "live",
    fundsStatus: "UNVERIFIED",
    assetIn: NATIVE,
    amountIn: "1000000",
  } as const;
  const error = "Transaction looks expired, but no node can prove that it never landed";
  for (const over of [
    { walletId: spare.id, toAddress: `0x${seed.hex(40)}` },
    { walletId: "w_eth1", toAddress: spare.address },
  ])
    newExecution({ ...given, ...over, error, txHash: `0x${seed.hex(64)}` });
}
/** Its key would be gone when the money arrives (engine/removal.ts). */
function assertNothingSentTo(wallet: Wallet): void {
  const here = (address: string | null) => address?.toLowerCase() === wallet.address.toLowerCase();
  const senders = db.strategies.filter((s) => s.lifecycle !== "archived" && destinationAddresses(s.destination).some(here));
  if (senders.length > 0)
    throw new MockHttpError(409, "wallet_receives", `These strategies send what they buy to this wallet: ${senders.map((s) => s.name).join(", ")}`, {
      strategies: senders.map(({ id, name }) => ({ id, name })),
    });
  if (primaryWallets.some((p) => p.walletId === wallet.id))
    throw new MockHttpError(409, "wallet_is_primary", `This is your primary wallet on ${CHAINS[wallet.chain].name}: closed strategies' money goes back to it`);
  if (db.executions.some((e) => e.chain === wallet.chain && here(e.toAddress) && ["pending", "held", "submitted"].includes(e.status)))
    throw new MockHttpError(409, "wallet_expects_money", "A transfer to this wallet has not landed yet");
}
route("DELETE", "/wallets/:id", ({ params, body }) => {
  const wallet = find(db.wallets, params.id, "Wallet");
  const users = walletUse(wallet).strategies;
  if (users.length > 0) throw new MockHttpError(409, "wallet_used", `This wallet is used by: ${users.map((s) => s.name).join(", ")}`, { strategies: users });
  if (wallet.hasKey) assertNothingSentTo(wallet);
  // What the server can't settle itself: given up on, and nothing proves that it never landed.
  const unproven = db.executions.filter(
    (e) => e.fundsStatus === "UNVERIFIED" && e.status === "failed" && (e.walletId === wallet.id || e.toAddress?.toLowerCase() === wallet.address.toLowerCase()),
  );
  if (unproven.length > 0 && body?.transactionsChecked !== true)
    throw new MockHttpError(409, "wallet_unproven", "Transactions from or to this wallet were given up, and nothing proves that they never landed", {
      transactions: unproven.map((e) => ({ chain: e.chain, hash: e.txHash!, url: explorerUrl(e.chain, "tx", e.txHash!) })),
    });
  db.wallets = db.wallets.filter((w) => w.id !== wallet.id);
  if (keepsHistory()) removed.wallets.push(wallet);
  return { ok: true };
});
route("GET", "/wallets/:id/balances", ({ params }) => {
  const rows = db.balances[params.id as string] ?? [];
  const w = db.wallets.find((x) => x.id === params.id);
  // Like the server: the chain's coin is always listed, even at zero.
  if (!w || rows.some((b) => b.asset === NATIVE)) return rows;
  return [{ asset: NATIVE, symbol: CHAINS[w.chain].nativeSymbol, decimals: CHAINS[w.chain].nativeDecimals, amount: "0", usdValue: 0 }, ...rows];
});
// Contract wallets need a real browser wallet on a real chain, so the mock only explains itself.
route("POST", "/vaults/prepare", () => {
  throw new MockHttpError(400, "mock_mode", "Contract wallets cannot be created in mock mode.");
});
/** About what the networks charge for a transfer; on EVM the engine keeps the most the network can ask plus a margin. */
function mockTransferFee(chain: ChainKey, asset: string): { fee: bigint; reserve: bigint } {
  if (CHAINS[chain].kind === "solana") {
    const fee = asset === NATIVE ? 5_020n : 5_800n;
    return { fee, reserve: fee };
  }
  const fee = (asset === NATIVE ? 21_000n : 52_000n) * 2_000_000_000n; // at 2 gwei
  return { fee, reserve: fee * 3n };
}
/** The fee of a transfer from `w` and the most it can send: the balance, less the fee reserve for the chain's coin. */
function mockEstimate(w: Wallet, asset: string) {
  const held = (db.balances[w.id] ?? []).find((b) => b.asset.toLowerCase() === asset.toLowerCase());
  const balance = BigInt(held?.amount ?? "0");
  const { fee, reserve } = mockTransferFee(w.chain, asset);
  const keep = asset === NATIVE ? reserve : 0n;
  return { balance, fee, reserve, keep, max: balance > keep ? balance - keep : 0n };
}
route("GET", "/wallets/:id/withdraw-estimate", ({ params, query }) => {
  const w = find(db.wallets, params.id, "Wallet");
  const asset = query.get("asset") ?? NATIVE;
  if (asset !== NATIVE) assetInfo(w.chain, asset);
  const e = mockEstimate(w, asset);
  const usd = toFloat(e.fee, CHAINS[w.chain].nativeDecimals) * (seed.NATIVE_PRICE[w.chain] ?? 0);
  return {
    asset,
    balance: e.balance.toString(),
    fee: e.fee.toString(),
    feeUsd: Math.round(usd * 10_000) / 10_000,
    max: e.max.toString(),
    reserve: e.reserve.toString(),
  };
});
route("POST", "/withdraw", ({ body }) => {
  const w = find(db.wallets, body.walletId, "Wallet");
  const to = String(body.to).toLowerCase();
  // Same rule as the server: a saved address, or another enabled wallet on the same chain whose key is held here.
  if (to === w.address.toLowerCase()) throw new MockHttpError(400, "same_wallet", "That is the same wallet");
  const own = db.wallets.filter((o) => o.enabled && o.hasKey && o.keySource !== "watch");
  if (![...db.addressBook, ...own].some((e) => e.chain === w.chain && e.address.toLowerCase() === to)) {
    // Another address is allowed once the owner confirms it with the master password (and may be saved on the way).
    const confirm = body.confirmNewAddress as { password?: string; saveAs?: string } | undefined;
    if (!confirm)
      throw new MockHttpError(400, "not_in_address_book", `${body.to} is neither in the address book nor one of your wallets on ${CHAINS[w.chain].name}`);
    if (!confirm.password || confirm.password === "wrong") throw new MockHttpError(401, "bad_password", "That password is not correct.");
  }
  // Same as the server (ADR 0006): only the free balance, unless the owner takes strategies' money with the master password (live).
  // The chain's coin pays its own fee: what is kept for it is not free either.
  const freeRow = walletResiduals(w).assets.find((a) => a.asset === body.asset);
  const freeRaw = (freeRow ? BigInt(freeRow.free) : 0n) - (body.asset === NATIVE ? mockEstimate(w, NATIVE).keep : 0n);
  const free = freeRaw > 0n ? freeRaw : 0n;
  if (BigInt(body.amount) > free) {
    const spend = body.spendCommitted as { password?: string } | undefined;
    if (!spend) throw new MockHttpError(409, "committed_funds", "Less than that is free on this wallet; the rest is credited to strategies");
    if (!spend.password || spend.password === "wrong") throw new MockHttpError(403, "bad_password", "That password is not correct.");
    if (db.settings.tradingMode !== "live") throw new MockHttpError(409, "paper_mode", "A paper withdrawal can't take money credited to strategies");
  }
  // Same as the engine: the chain's coin pays its own fee, so an amount the fee doesn't fit beside sends the balance minus the fee.
  let amount = BigInt(body.amount);
  let note: string | null = null;
  let failWith: string | undefined;
  if (body.asset === NATIVE) {
    const e = mockEstimate(w, NATIVE);
    const coin = (v: bigint) => `${formatUnits(v, CHAINS[w.chain].nativeDecimals, CHAINS[w.chain].nativeDecimals)} ${CHAINS[w.chain].nativeSymbol}`;
    if (e.max === 0n) failWith = `The wallet holds ${coin(e.balance)}, not enough for this transfer's network fee (${coin(e.keep)}); nothing was sent`;
    else if (amount > e.max) {
      amount = e.max;
      note = "Sent balance minus the network fee";
    }
  }
  return newExecution(
    { kind: "withdraw", chain: w.chain, walletId: w.id, assetIn: body.asset, amountIn: amount.toString(), toAddress: body.to, ...(note ? { note } : {}) },
    failWith,
    flags.has("send-many") ? planSend(w.chain) : undefined,
  );
});

// ---------- One request for many assets (docs/design/send-many.md) ----------

const groupSends = sendGroups({
  mode: () => db.settings.tradingMode,
  balances: (w) => db.balances[w.id] ?? [],
  freeOf: (w, asset) => {
    const free = BigInt(walletResiduals(w).assets.find((a) => a.asset === asset)?.free ?? "0") - (asset === NATIVE ? mockEstimate(w, NATIVE).keep : 0n);
    return free > 0n ? free : 0n;
  },
  feeOf: (w, asset) => mockTransferFee(w.chain, asset),
  isKnown: (w, to) =>
    [...db.addressBook, ...db.wallets.filter((o) => o.enabled && o.hasKey && o.id !== w.id)].some(
      (e) => e.chain === w.chain && e.address.toLowerCase() === to.toLowerCase(),
    ),
  queue: (w, to, asset, amount) =>
    newExecution(
      { kind: "withdraw", chain: w.chain, walletId: w.id, assetIn: asset, amountIn: amount.toString(), toAddress: to },
      undefined,
      planSend(w.chain),
    ),
});
route("POST", "/withdraw/group/estimate", ({ body }) => {
  const request = SendGroupEstimateRequest.parse(body);
  return groupSends.estimate(find(db.wallets, request.walletId, "Wallet"), request);
});
route("POST", "/withdraw/group", ({ body }) => {
  const request = SendGroupRequest.parse(body);
  const w = find(db.wallets, request.walletId, "Wallet");
  if (groupSends.estimate(w, request).newAddress && !request.confirmNewAddress)
    throw new MockHttpError(400, "not_in_address_book", `${request.to} is neither in the address book nor one of your wallets on ${CHAINS[w.chain].name}`);
  if ([request.confirmNewAddress, request.spendCommitted].some((p) => p?.password === "wrong"))
    throw new MockHttpError(403, "bad_password", "That password is not correct.");
  const sent = groupSends.send(w, request);
  if ("refusal" in sent) throw new MockHttpError(409, sent.refusal.code, sent.refusal.message);
  return sent;
});
route("GET", "/withdraw/group/:groupId", ({ params }) => {
  const group = groupSends.status(params.groupId as string);
  if (!group) throw new MockHttpError(404, "not_found", "No such send");
  return group;
});

// ---------- Convert and send (see server routes-convert.ts) ----------

/** What a wallet holds that no strategy's pot owns, as the server reports it (nothing is in flight in the mock). */
function walletResiduals(w: Wallet): WalletResiduals {
  const strategies = db.strategies.filter((s) => s.walletId === w.id);
  return {
    walletId: w.id,
    checkedAt: new Date().toISOString(),
    assets: (db.balances[w.id] ?? [])
      .filter((b) => BigInt(b.amount) > 0n)
      .map((b) => {
        const claims = strategies.flatMap((s) => {
          const p = s.state.pot.find((x) => x.asset === b.asset);
          return p ? [{ strategyId: s.id, name: s.name, lifecycle: s.lifecycle, amount: p.amount }] : [];
        });
        const claimed = claims.reduce((sum, c) => sum + BigInt(c.amount), 0n);
        return {
          asset: b.asset,
          symbol: b.symbol,
          decimals: b.decimals,
          balance: b.amount,
          claimedByPots: claimed.toString(),
          inFlight: "0",
          free: (BigInt(b.amount) - claimed).toString(),
          usdValue: b.usdValue,
          strategies: claims,
        };
      }),
  };
}
route("GET", "/wallets/:id/residuals", ({ params }) => walletResiduals(find(db.wallets, params.id, "Wallet")));

/** Same rules as the server: this wallet, the primary wallet, another wallet with its key here, an address-book address, or a new one. */
function resolveRecipient(w: Wallet, to: Json) {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const own = db.wallets.filter((o) => o.chain === w.chain && o.enabled && o.hasKey && o.keySource !== "watch");
  const make = (kind: ConvertPreview["recipient"]["kind"], address: string, walletId: string | null, label: string | null) => ({
    kind,
    address,
    label,
    walletId,
  });
  if (to.kind === "self") return make("self", w.address, w.id, w.label);
  if (to.kind === "primary") {
    const p = primaryWallets.find((x) => x.chain === w.chain);
    if (!p) throw new MockHttpError(409, "no_primary_wallet", `No primary wallet on ${CHAINS[w.chain].name}`);
    return make("primary", p.address, p.walletId, p.label);
  }
  if (to.kind === "wallet") {
    const o = own.find((x) => x.id === to.walletId);
    if (!o) throw new MockHttpError(400, "bad_wallet", `No wallet with this id on ${CHAINS[w.chain].name}`);
    return make(o.id === w.id ? "self" : "own_wallet", o.address, o.id, o.label);
  }
  const address = String(to.address);
  if (same(address, w.address)) return make("self", w.address, w.id, w.label);
  const listed = db.addressBook.find((e) => e.chain === w.chain && same(e.address, address));
  if (listed) return make("address_book", listed.address, null, listed.label);
  const mine = own.find((x) => same(x.address, address));
  if (mine) return make("own_wallet", mine.address, mine.id, mine.label);
  return make("new_address", address, null, null);
}

const MOCK_PLAN_TTL_MS = 5 * 60_000;
const MOCK_FEE_USD = (chain: ChainKey) => (CHAINS[chain].kind === "solana" ? 0.02 : 1.8);

function convertPlan(body: Json): ConvertPreview {
  const w = find(db.wallets, body.walletId, "Wallet");
  const chain = w.chain;
  const target = body.asset === NATIVE ? NATIVE : String(body.asset).toLowerCase();
  const meta = assetInfo(chain, target);
  const recipient = resolveRecipient(w, body.to);
  const same = recipient.kind === "self";
  const slippageBps = Number(body.slippageBps ?? 100);
  const maxImpactBps = Number(body.maxImpactBps ?? 500);
  const maxFeePct = Number(body.maxFeePct ?? 2);
  // Free balances of the wallet, or the pot of the strategy a close would release.
  const strategy = body.strategyId ? find(db.strategies, body.strategyId, "Strategy") : null;
  const held = strategy
    ? strategy.state.pot.map((p) => ({ asset: p.asset, symbol: p.symbol, decimals: p.decimals ?? 0, free: p.amount }))
    : walletResiduals(w).assets.map((a) => ({ asset: a.asset, symbol: a.symbol, decimals: a.decimals, free: a.free }));
  const legs: ConvertPreview["legs"] = (body.inputs as Json[]).map((input) => {
    const asset = input.asset === NATIVE ? NATIVE : String(input.asset).toLowerCase();
    const row = held.find((h) => h.asset.toLowerCase() === asset && BigInt(h.free) > 0n);
    const info = assetInfo(chain, asset);
    const amount = row ? (input.amount === "max" ? BigInt(row.free) : BigInt(input.amount)) : 0n;
    const usd = Math.round(toFloat(amount, info.decimals) * info.price * 100) / 100;
    const leg: ConvertPreview["legs"][number] = {
      asset,
      symbol: info.symbol,
      decimals: info.decimals,
      amount: amount.toString(),
      free: row?.free ?? "0",
      usdValue: usd,
      action: asset === target.toLowerCase() ? "send" : "convert",
      quote: null,
      receives: null,
      receivesUsd: null,
      feeUsd: null,
      feePct: null,
      referenceDeviationPct: null,
      check: { ok: true, code: null, reason: null },
      warnings: [],
    };
    const refuse = (code: string, reason: string) => {
      leg.check = { ok: false, code, reason };
      return leg;
    };
    if (!row || amount <= 0n) return refuse("nothing_free", `The wallet holds no free ${info.symbol}`);
    if (amount > BigInt(row.free)) return refuse("exceeds_free", `Less ${info.symbol} is free than was asked`);
    const feeUsd = MOCK_FEE_USD(chain) * (same ? 1 : 2);
    leg.feeUsd = feeUsd;
    leg.feePct = Math.round((feeUsd / Math.max(usd, 0.01)) * 10_000) / 100;
    if (leg.action === "send") {
      if (same) return refuse("already_target", `Already ${meta.symbol}, and the recipient is this wallet: nothing to do. Leave it out`);
      leg.receives = amount.toString();
      leg.receivesUsd = usd;
    } else {
      const q = quote(chain, asset, target, amount.toString(), slippageBps);
      leg.quote = { dex: q.dex, route: q.route, expectedOut: q.expectedOut, minOut: q.minOut, priceImpactBps: q.priceImpactBps, liquidityUsd: q.liquidityUsd };
      leg.receives = q.expectedOut;
      leg.receivesUsd = usd;
      leg.warnings = q.warnings;
      if ((q.priceImpactBps ?? 0) > maxImpactBps)
        return refuse("price_impact", `Price impact ${((q.priceImpactBps ?? 0) / 100).toFixed(2)}% exceeds the ${(maxImpactBps / 100).toFixed(2)}% limit`);
    }
    if (leg.feePct > maxFeePct) return refuse("fee_limit", `fee ~${feeUsd.toFixed(2)} is too high for a ${usd.toFixed(2)} buy (over the ${maxFeePct}% limit)`);
    return leg;
  });
  const fees = legs.reduce((sum, l) => sum + (l.feeUsd ?? 0), 0);
  const rent = CHAINS[chain].kind === "solana" && target !== NATIVE && !same ? 754_475n : 0n; // a 165-byte account, mainnet 2026-12-24
  const rentUsd = Math.round(toFloat(rent, CHAINS[chain].nativeDecimals) * (seed.NATIVE_PRICE[chain] ?? 0) * 100) / 100;
  const mode = db.settings.tradingMode;
  const expiresAt = new Date(Date.now() + MOCK_PLAN_TTL_MS).toISOString();
  const ready = legs.every((l) => l.check.ok);
  const fixed = legs.map((l) => ({ asset: l.asset, amount: l.amount }));
  return {
    walletId: w.id,
    chain,
    mode,
    signs: mode === "live",
    target: { asset: target, symbol: meta.symbol, decimals: meta.decimals },
    recipient: {
      kind: recipient.kind,
      address: recipient.address,
      label: recipient.label,
      walletId: recipient.walletId,
      needsPassword: recipient.kind === "new_address",
      delivery: same ? "none" : "direct",
      canReceive: { ok: true, code: null, reason: null },
      accountRentNative: rent.toString(),
      accountRentUsd: rent > 0n ? rentUsd : 0,
      warnings:
        recipient.kind === "new_address" ? ["A new address: confirm it with the master password; it is saved to the address book under the name you give"] : [],
    },
    legs,
    totals: {
      inputUsd: legs.reduce((sum, l) => sum + (l.usdValue ?? 0), 0),
      receivesUsd: legs.reduce((sum, l) => sum + (l.receivesUsd ?? 0), 0),
      feesUsd: Math.round(fees * 100) / 100,
      rentUsd: rent > 0n ? rentUsd : 0,
    },
    ready,
    blockers: db.settings.killSwitch
      ? [{ code: "kill_switch", message: "The emergency stop is on: no buy starts", nextAction: "The owner turns the emergency stop off, then preview again." }]
      : [],
    confirmation:
      ready && !strategy && !db.settings.killSwitch
        ? {
            walletId: w.id,
            asset: target,
            to: body.to.kind === "address" ? { kind: "address", address: recipient.address } : body.to,
            inputs: fixed,
            slippageBps,
            maxImpactBps,
            maxFeePct,
            bounds: {
              minOut: legs.flatMap((l) => (l.quote ? [{ asset: l.asset, amount: l.quote.minOut }] : [])),
              maxFeesUsd: Math.ceil(fees * 1.25 * 10_000 + 1) / 10_000,
              recipient: recipient.address,
              mode,
              expiresAt,
            },
            planHash: seed.hex(64),
          }
        : null,
    expiresAt,
  };
}
route("POST", "/convert/preview", ({ body }) => convertPlan(body));

/** An operation as one answer, from the executions of its group (the same reading as the server's). */
function convertResultOf(groupId: string, repeated = false): ConvertResult {
  const rows = db.executions.filter((e) => e.groupId === groupId && (e.kind === "manual_buy" || e.kind === "withdraw")).reverse();
  if (rows.length === 0) throw new MockHttpError(404, "not_found", "No conversion with this operation id");
  const legs: ConvertResult["legs"] = rows.map((e) => {
    const status: ConvertResult["legs"][number]["status"] =
      e.status === "confirmed"
        ? "done"
        : e.status === "failed" || e.status === "cancelled" || e.status === "skipped"
          ? "failed"
          : e.status === "pending" || e.status === "held"
            ? "waiting"
            : "converting";
    return {
      asset: e.assetIn,
      symbol: e.assetIn === NATIVE ? CHAINS[e.chain].nativeSymbol : (tokenOf(e.chain, e.assetIn)?.symbol ?? null),
      action: e.kind === "withdraw" ? "send" : "convert",
      amountIn: e.amountIn,
      status,
      received: status === "done" ? (e.kind === "withdraw" ? e.amountIn : e.actualOut) : null,
      execution: e,
      forward: null,
      error: status === "failed" ? e.error : null,
    };
  });
  const count = (...s: string[]) => legs.filter((l) => s.includes(l.status)).length;
  const first = rows[0]!;
  return {
    groupId,
    walletId: first.walletId,
    asset: rows.find((e) => e.kind === "manual_buy")?.assetOut ?? first.assetIn,
    recipient: first.toAddress,
    repeated,
    total: legs.length,
    done: count("done"),
    inFlight: count("converting", "delivering"),
    failed: count("failed"),
    waiting: count("waiting"),
    legs,
  };
}
/** Queues one execution per input, as the server does: a buy of the target, or a plain transfer for an input that already is the target. */
function queueConversions(w: Wallet, groupId: string, target: string, to: string | null, inputs: { asset: string; amount: string }[]): Execution[] {
  return inputs.map((i) => {
    const asset = i.asset;
    if (asset.toLowerCase() === target.toLowerCase()) {
      return newExecution({ kind: "withdraw", chain: w.chain, walletId: w.id, assetIn: asset, amountIn: i.amount, toAddress: to, groupId });
    }
    const q = quote(w.chain, asset, target, i.amount, 100);
    return newExecution({
      kind: "manual_buy",
      chain: w.chain,
      walletId: w.id,
      assetIn: asset,
      assetOut: target,
      amountIn: i.amount,
      toAddress: to,
      expectedOut: q.expectedOut,
      minOut: q.minOut,
      dex: q.dex,
      route: q.route,
      priceImpactBps: q.priceImpactBps,
      usdValue: q.usdValueIn,
      delivery: to ? "direct" : "none",
      groupId,
    });
  });
}
route("POST", "/convert/execute", ({ body }) => {
  const w = find(db.wallets, body.walletId, "Wallet");
  if (db.executions.some((e) => e.groupId === body.groupId && (e.kind === "manual_buy" || e.kind === "withdraw")))
    return convertResultOf(String(body.groupId), true);
  if (db.settings.killSwitch) throw new MockHttpError(409, "kill_switch", "The emergency stop is on");
  const recipient = resolveRecipient(w, body.to);
  if (recipient.kind === "new_address") {
    if (!body.confirmNewAddress)
      throw new MockHttpError(
        400,
        "not_in_address_book",
        `${recipient.address} is neither in the address book nor one of your wallets on ${CHAINS[w.chain].name}`,
      );
    if (body.confirmNewAddress.password === "wrong") throw new MockHttpError(403, "bad_password", "That password is not correct.");
    db.addressBook.push({
      id: seed.newId("a"),
      chain: w.chain,
      address: recipient.address,
      label: body.confirmNewAddress.saveAs,
      createdAt: new Date().toISOString(),
    });
  }
  if (db.settings.tradingMode === "live" && body.acknowledgeLive !== true)
    throw new MockHttpError(409, "live_not_acknowledged", "This moves real funds (live mode)");
  queueConversions(w, String(body.groupId), String(body.asset), recipient.kind === "self" ? null : recipient.address, body.inputs);
  return convertResultOf(String(body.groupId));
});
route("GET", "/convert/:groupId", ({ params }) => convertResultOf(params.groupId as string));
// Token accounts of a Solana wallet, and reclaiming the rent of the empty ones.
interface MockTokenAccount {
  account: string;
  mint: string;
  program: "token" | "token-2022";
  amount: bigint;
  rent: bigint;
  /** Why the account itself can't be closed, whatever the strategies do. */
  block?: "withheld_fees";
}
// What accounts opened before 2026-09-03 hold; one opened since 2026-12-10 holds 754,475 (767,350 on Token-2022).
const TOKEN_ACCOUNT_RENT = 2_039_280n;
const TOKEN_ACCOUNT_RENT_2022 = 2_074_080n;
/** The accounts per close transaction and what one costs, like the Solana driver. */
const CLOSE_PER_TX = 20;
const CLOSE_FEE_LAMPORTS = 5_020n;
const mockTokenAccounts: Record<string, MockTokenAccount[]> = empty
  ? {}
  : {
      // JUP is held (in use), BONK is what the strategy buys, USDC, RAYD and an airdropped token are empty and free to close, and one
      // Token-2022 account holds transfer fees the issuer has not collected.
      w_sol1: [
        {
          account: "5vNd8Qm3XcTbRk2YhJ7sLpA4wEfG9uZoCiVx6MnKtP1H",
          mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
          program: "token",
          amount: 3_120_750_000n,
          rent: TOKEN_ACCOUNT_RENT,
        },
        {
          account: "8bYtF4kWq2ZnVc7RsMd9JhLx3PaEeUoGiTv5NrKyD6Cm",
          mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
          program: "token",
          amount: 0n,
          rent: TOKEN_ACCOUNT_RENT,
        },
        {
          account: "3mKpU7vXe9QtHb4ZnWc2RsLd8JfAyGoTiN5xVrCkE6Pq",
          mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
          program: "token",
          amount: 0n,
          rent: TOKEN_ACCOUNT_RENT,
        },
        {
          account: "Fd6RtYw2KnXq9PvBc4ZhMe7JsLa3UoGiTx5NrCkD8EmV",
          mint: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
          program: "token",
          amount: 0n,
          rent: TOKEN_ACCOUNT_RENT,
        },
        {
          account: "9hLqW3eXk7ZtRb2YnVc4PsMd8JfAuGoTiN5xCrKyE6Dm",
          mint: "Gh9ZwEmdLJ8DscKNTkTqPbNwLNNBjuSzaG9Vp2KGtKJr",
          program: "token-2022",
          amount: 0n,
          rent: TOKEN_ACCOUNT_RENT_2022,
        },
        {
          account: "Ke4PxZ7nWq3TbRc9YhVs2MdLa8JfUoGiTv5NrCkE6DmX",
          mint: "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo",
          program: "token-2022",
          amount: 0n,
          rent: TOKEN_ACCOUNT_RENT_2022,
          block: "withheld_fees",
        },
      ],
    };

/** The open strategy of this wallet that buys, pays with or keeps the token, as the server finds it (engine/token-accounts.ts). */
function strategyUsing(w: Wallet, mint: string): string | null {
  for (const st of db.strategies) {
    if (st.walletId !== w.id || st.lifecycle === "closing" || st.lifecycle === "archived") continue;
    const ids = st.allocation.mode === "basket" ? [st.allocation.basketId] : st.allocation.basketIds;
    const tokens = ids.flatMap((id) => db.baskets.find((b) => b.id === id)?.items.map((i) => i.token) ?? []);
    if (tokens.includes(mint) || st.triggerAssets.includes(mint)) return st.name;
  }
  return null;
}

function tokenAccountsView(w: Wallet) {
  if (CHAINS[w.chain].kind !== "solana") throw new MockHttpError(400, "unsupported_chain", `${CHAINS[w.chain].name} has no token accounts to close`);
  const { nativeDecimals: decimals } = CHAINS[w.chain];
  const coinUsd = seed.NATIVE_PRICE[w.chain] ?? 0;
  const usd = (lamports: bigint) => Math.round(toFloat(lamports, decimals) * coinUsd * 10_000) / 10_000;
  const open = db.executions.filter((e) => e.walletId === w.id && ["pending", "quoted", "simulated", "signed", "submitted", "held"].includes(e.status));
  const accounts = (mockTokenAccounts[w.id] ?? []).map((a) => {
    const strategy = a.amount > 0n ? null : strategyUsing(w, a.mint);
    const busy = open.some((e) => e.kind !== "close_accounts" && (e.assetIn === a.mint || e.assetOut === a.mint));
    const reason = a.amount > 0n ? "balance" : (a.block ?? (strategy ? "strategy" : busy ? "execution" : null));
    const token = tokenOf(w.chain, a.mint);
    return {
      account: a.account,
      mint: a.mint,
      symbol: token?.symbol ?? null,
      decimals: token?.decimals ?? null,
      program: a.program,
      amount: a.amount.toString(),
      isNative: false,
      rentLamports: a.rent.toString(),
      rentUsd: usd(a.rent),
      closable: reason === null,
      reason,
      note: reason === "strategy" ? strategy : null,
    };
  });
  // The ones that can be closed come first.
  accounts.sort((a, b) => Number(b.closable) - Number(a.closable));
  const closable = accounts.filter((a) => a.closable);
  return {
    walletId: w.id,
    chain: w.chain,
    accounts,
    perTransaction: CLOSE_PER_TX,
    feePerTransaction: CLOSE_FEE_LAMPORTS.toString(),
    feePerTransactionUsd: usd(CLOSE_FEE_LAMPORTS),
    summary: closeSummary(
      w,
      closable.length,
      closable.reduce((sum, a) => sum + BigInt(a.rentLamports), 0n),
    ),
  };
}

function closeSummary(w: Wallet, accounts: number, rent: bigint) {
  const { nativeDecimals: decimals } = CHAINS[w.chain];
  const transactions = Math.ceil(accounts / CLOSE_PER_TX);
  const fee = CLOSE_FEE_LAMPORTS * BigInt(transactions);
  const usd = (lamports: bigint) => Math.round(toFloat(lamports, decimals) * (seed.NATIVE_PRICE[w.chain] ?? 0) * 10_000) / 10_000;
  return {
    accounts,
    transactions,
    rentLamports: rent.toString(),
    rentSol: formatUnits(rent, decimals, decimals),
    rentUsd: usd(rent),
    feeLamports: fee.toString(),
    feeUsd: usd(fee),
  };
}

route("GET", "/wallets/:id/token-accounts", ({ params }) => tokenAccountsView(find(db.wallets, params.id, "Wallet")));
/** What each idempotency key queued, per wallet: asking again returns it instead of queueing a second close. */
const closeRequests = new Map<string, { accounts: string[]; result: unknown }>();
route("POST", "/wallets/:id/close-token-accounts", ({ params, body }) => {
  const w = find(db.wallets, params.id, "Wallet");
  const view = tokenAccountsView(w);
  const key = String(body.idempotencyKey ?? "");
  if (key.length < 8) throw new MockHttpError(400, "bad_request", "idempotencyKey: Too small: expected string to have >=8 characters");
  const earlier = closeRequests.get(`${w.id}:${key}`);
  if (earlier) {
    const asked = body.accounts as string[] | undefined;
    if (asked && (asked.length !== earlier.accounts.length || asked.some((a) => !earlier.accounts.includes(a))))
      throw new MockHttpError(409, "idempotency_conflict", "This idempotency key was used for a different set of accounts");
    return earlier.result;
  }
  if (!w.hasKey) throw new MockHttpError(400, "watch_only", "This is a watch-only wallet: it has no key to sign with");
  const byAccount = new Map(view.accounts.map((a) => [a.account, a]));
  const chosen: string[] = body.accounts ? [...new Set<string>(body.accounts)] : view.accounts.filter((a) => a.closable).map((a) => a.account);
  if (chosen.length === 0) throw new MockHttpError(409, "nothing_to_close", "No token account of this wallet can be closed right now");
  for (const account of chosen) {
    const a = byAccount.get(account);
    if (!a) throw new MockHttpError(400, "unknown_account", `${account} is not a token account of this wallet`);
    if (!a.closable) throw new MockHttpError(409, "not_closable", `${account} can't be closed`);
  }
  const executions: Execution[] = [];
  for (let i = 0; i < chosen.length; i += CLOSE_PER_TX) {
    const part = chosen.slice(i, i + CLOSE_PER_TX);
    const rent = part.reduce((sum, account) => sum + BigInt(byAccount.get(account)!.rentLamports), 0n);
    // The emergency stop doesn't hold it: it spends nothing but the fee.
    const ex = newExecution({
      kind: "close_accounts",
      chain: w.chain,
      walletId: w.id,
      assetIn: NATIVE,
      amountIn: rent.toString(),
      status: "pending",
      route: `Close ${part.length} token account${part.length === 1 ? "" : "s"}`,
    });
    // On paper nothing is closed; live, the accounts are gone and the coin is back once the transaction confirms.
    closing.set(ex.id, () => {
      if (ex.mode !== "live") return;
      mockTokenAccounts[w.id] = (mockTokenAccounts[w.id] ?? []).filter((a) => !part.includes(a.account));
      const coin = (db.balances[w.id] ?? []).find((b) => b.asset === NATIVE);
      if (coin) {
        coin.amount = (BigInt(coin.amount) + rent).toString();
        coin.usdValue = Math.round(toFloat(BigInt(coin.amount), CHAINS[w.chain].nativeDecimals) * (seed.NATIVE_PRICE[w.chain] ?? 0) * 100) / 100;
      }
    });
    executions.push(ex);
  }
  const rent = chosen.reduce((sum, account) => sum + BigInt(byAccount.get(account)!.rentLamports), 0n);
  const result = { executions, summary: closeSummary(w, chosen.length, rent) };
  closeRequests.set(`${w.id}:${key}`, { accounts: chosen, result });
  return result;
});

// Tokens
const RISK_RANK: Record<string, number> = { low: 1, medium: 2, high: 3 };
/** Mirrors the server: top-ranked crypto, or a stock from a trusted issuer that is not halted. */
const isTrusted = (t: Token) =>
  (t.rank !== null && t.rank <= TRUSTED_RANK_MAX && !isOwnerPicked(t)) ||
  (t.assetClass === "stock" && t.stock !== null && TRUSTED_STOCK_PROVIDERS.includes(t.stock.provider) && !t.stock.halted);
/** What the last assessment of a token says, or null: it was never assessed. */
const summaryOf = (t: Token) => tradabilitySummary(db.assessments[`${t.chain}:${t.address}`] ?? null);
const summaryRest = ({ status: _status, ...rest }: NonNullable<ReturnType<typeof tradabilitySummary>>) => rest;
const isStable = (t: Token) => CHAIN_STABLES[t.chain].some((s) => s.address === t.address.toLowerCase()) || t.tags.includes("stablecoin");
const MAINNET_CHAINS: ReadonlySet<string> = new Set(Object.values(CHAINS).flatMap((c) => (c.testnet ? [] : [c.key])));
const TokenSortKey = TokenQuery.shape.sort.unwrap();
route("GET", "/tokens", ({ query: q }) => {
  listsFail();
  const text = q.get("q")?.trim() ?? "";
  const chain = q.get("chain");
  // The server's search and order (packages/shared/src/token-rank.ts): what matches, unverified tokens only by their address.
  const found = searchMatches(
    db.tokens.filter((t) => (!chain || t.chain === chain) && (q.get("mainnet") !== "true" || MAINNET_CHAINS.has(t.chain))),
    text,
    { unverified: q.get("unverified") === "true" },
  );
  const matches = found.filter((t) => {
    if (q.get("assetClass") && t.assetClass !== q.get("assetClass")) return false;
    if (q.get("verified") === "true" && !t.verified) return false;
    if (q.get("favorite") === "true" && !t.favorite) return false;
    if (q.get("minLiquidityUsd") && (t.market?.liquidityUsd ?? 0) < Number(q.get("minLiquidityUsd"))) return false;
    if (q.get("minVolume24hUsd") && (t.market?.volume24hUsd ?? 0) < Number(q.get("minVolume24hUsd"))) return false;
    if (q.get("maxRisk") && (RISK_RANK[t.risk?.level ?? ""] ?? 99) > (RISK_RANK[q.get("maxRisk") as string] ?? 0)) return false;
    if (q.get("tag") && !t.tags.includes(q.get("tag") as string)) return false;
    if (q.get("stablecoin") === "true" && !isStable(t)) return false;
    if (q.get("issuer") && t.stock?.provider !== q.get("issuer")) return false;
    // The availability filters read the last assessment as the server does; a token never assessed matches none of them.
    const last = summaryOf(t);
    const status = q.get("tradingStatus");
    if (status === "not_checked") return last === null && !q.get("availableToBuy") && !q.get("availableToSell") && !q.get("availableForUsd");
    if (q.get("availableToBuy") === "true" && !last?.canBuy) return false;
    if (q.get("availableToSell") === "true" && !last?.canSell) return false;
    const amount = Number(q.get("availableForUsd") ?? "");
    if (q.get("availableForUsd") && !(last && last.fromUsd !== null && last.maxTradableUsd !== null && last.fromUsd <= amount && amount <= last.maxTradableUsd))
      return false;
    if (status && last?.status !== status) return false;
    return true;
  });
  const trusted = q.get("trusted") === "true";
  const untrusted = q.get("untrusted") === "true";
  const sort = TokenSortKey.safeParse(q.get("sort"));
  const dir = q.get("dir");
  const items = orderTokens(
    matches.filter((t) => (!trusted || isTrusted(t)) && (!untrusted || !isTrusted(t))),
    {
      q: text,
      ...(sort.success && { sort: sort.data }),
      ...((dir === "asc" || dir === "desc") && { dir }),
      held: q.get("held")?.split(",").filter(Boolean) ?? [],
      group: q.get("relevance") === "true",
    },
  );
  const hidden = trusted && !untrusted && text ? { hidden: matches.length - items.length } : {};
  const shown = page(items, q, 100);
  const availability = Object.fromEntries(shown.flatMap((t) => (summaryOf(t) ? [[`${t.chain}:${t.address}`, summaryOf(t)!]] : [])));
  return { items: shown, total: items.length, ...hidden, availability };
});
// Every token of one underlying share, by issuer and chain, each with its last assessment (as the server groups them).
route("GET", "/assets/representations", ({ query: q }) => {
  listsFail();
  const text = (q.get("query") ?? "").trim();
  const groups = new Map<string, AssetRepresentationGroup>();
  // The server's rule and order (representationsOf): shares the search names by more than a substring, ranked as a search.
  for (const t of orderTokens(searchMatches(db.tokens, text), { q: text })) {
    const stock = t.stock;
    if (!stock || !text || !keepsRepresentation(t, text)) continue;
    const ticker = stock.ticker.toUpperCase();
    const group = groups.get(ticker) ?? { underlying: ticker, name: stockCompany(ticker), isin: stock.isin, representations: [] };
    group.isin ??= stock.isin;
    const last = db.assessments[`${t.chain}:${t.address}`] ?? null;
    const summary = tradabilitySummary(last);
    group.representations.push({
      chain: t.chain,
      address: t.address,
      symbol: t.symbol,
      provider: stock.provider,
      multiplier: stock.multiplier,
      halted: stock.halted,
      liquidityUsd: t.market?.liquidityUsd ?? null,
      tradability: last && summary ? { ...summaryRest(summary), status: last.status, tradingStatus: summary.status } : null,
    });
    groups.set(ticker, group);
  }
  return [...groups.values()];
});
/** One asset's tokens ranked and explained as the server does it, from the last assessments the mock keeps. */
function placed(tokens: Token[], req: Pick<PlacementRequest, "buyUsd" | "deposit" | "maxFeePct" | "rules">) {
  const rules = { ...DEFAULT_PLACEMENT_RULES, ...req.rules };
  const maxFeePct = req.maxFeePct ?? 2;
  const fee: Partial<Record<ChainKey, number>> = { ethereum: 0.18, bsc: 0.01, solana: 0.001, mock: 0.001 };
  const routes = laneRoutes(() => true, LANE_RUNNABLE).filter((r) => r.executable);
  const chains = [...new Set(tokens.map((t) => t.chain))];
  const fundingPct = Object.fromEntries(
    chains.map((c) => [c, req.deposit ? fundingPctOf(routes, req.deposit, c, req.buyUsd, db.settings.crossChain.maxBridgeFeePct) : 0]),
  );
  const ctx: PlacementContext = { buyUsd: req.buyUsd, maxFeePct, now: new Date().toISOString(), rules, networkFeeUsd: fee, fundingPct };
  const nativeOf = (t: Token) => (t.stock ? true : (commodityToken(t.chain, t.address)?.native ?? (isBridgedCopy(t) ? false : null)));
  const ranked = rankPlacements(
    tokens.map((t) => ({
      chain: t.chain,
      address: t.address,
      symbol: t.symbol,
      issuer: commodityToken(t.chain, t.address)?.issuer ?? t.stock?.provider ?? null,
      kind: assetKindOf(t),
      // Placement rule 1 as the server reads it: issuer list, pinned or CoinGecko-matched; a curated list alone is not.
      verified: Boolean(t.stock) || trustTier(t) === TrustTier.vouched,
      native: nativeOf(t),
      halted: t.stock?.halted ?? false,
      chainEnabled: true,
      liquidityUsd: t.market?.liquidityUsd ?? null,
      quote: placementQuote(db.assessments[`${t.chain}:${t.address}`] ?? null, req.buyUsd, rules.maxOneWayCostPct),
    })),
    ctx,
  );
  let waiting = 0;
  const options = comparePlacements(ranked, ctx, ({ chain, address }) => {
    const t = tokens.find((x) => x.chain === chain && x.address === address);
    const last = db.assessments[`${chain}:${address}`] ?? null;
    const queued = (flags.has("measuring") || mockWait !== null) && last === null;
    return {
      tradability: last,
      native: t ? nativeOf(t) : null,
      stock: t?.stock ?? null,
      poolsUsd: t?.market?.poolsUsd ?? null,
      queued,
      position: queued ? ++waiting : null,
      wait: queued ? mockWait : null,
    };
  });
  return { rules, options };
}
route("POST", "/assets/placement", ({ body }) => {
  const parsed = PlacementRequest.safeParse(body);
  if (!parsed.success) throw new MockHttpError(400, "bad_request", parsed.error.message);
  const req = parsed.data;
  // One token, as a basket row asks: its asset over every issuer, as the server resolves it.
  const one = req.chain && req.token ? db.tokens.find((t) => t.chain === req.chain && t.address.toLowerCase() === req.token?.toLowerCase()) : undefined;
  if (req.chain && req.token && !one) throw new MockHttpError(404, "not_found", "That token isn't in the catalog");
  const oneGold = one ? commodityToken(one.chain, one.address) : null;
  const q = one ? (one.stock?.ticker ?? one.symbol).toUpperCase() : (req.query ?? "").trim().toUpperCase();
  const commodity = oneGold ? oneGold.underlying : one ? undefined : COMMODITY_ALIASES[q];
  const tokens = db.tokens.filter((t) =>
    commodity
      ? commodityToken(t.chain, t.address)?.underlying === commodity
      : t.stock
        ? t.stock.ticker.toUpperCase() === q && (!one || Boolean(one.stock))
        : t.symbol.toUpperCase() === q && t.verified && !one?.stock,
  );
  if (!tokens.length) tokens.push(...(catalogTokens(q) as unknown as Token[]));
  if (!tokens.length) throw new MockHttpError(404, "not_found", `Nothing in the catalog matches ${req.query ?? ""}`);
  const { rules, options } = placed(tokens, req);
  const first = tokens[0];
  return {
    kind: first ? assetKindOf(first) : "crypto",
    underlying: commodity ?? first?.stock?.ticker ?? first?.symbol ?? null,
    name: first ? (first.stock ? stockCompany(first.stock.ticker) : first.name) : null,
    buyUsd: req.buyUsd,
    rules,
    options,
    reason: placementReason(options),
    notes: req.deposit ? [] : ["Where the money lands wasn't given: moving it between chains is not counted."],
    session: first?.stock ? (isUsMarketOpen(new Date()) ? "open" : "closed") : null,
  };
});
/** ?mock=lists-error: the searches and the liquidity don't answer. */
const listsFail = () => {
  if (flags.has("lists-error")) throw new MockHttpError(503, "unavailable", "Couldn't read the list");
};
route("GET", "/assets/catalog", ({ query: q }) => {
  if (flags.has("catalog-error")) throw new MockHttpError(503, "unavailable", "Couldn't read the catalog");
  const parsed = AssetCatalogQuery.safeParse(Object.fromEntries(q));
  if (!parsed.success) throw new MockHttpError(400, "bad_request", parsed.error.message);
  const { buyUsd } = parsed.data;
  // The coins and shares of the mock's own tokens (a ranked one is a coin CoinGecko matched), ranked as a placement of the same buy ranks them.
  const matched = db.tokens.map((t) => (t.rank !== null && !t.stock ? { ...t, coingeckoId: t.symbol.toLowerCase() } : t));
  const listed = (["crypto", "stock"] as const).flatMap((kind) =>
    catalogAssets(kind, matched).map((a) => catalogRow(a, placed(a.tokens, { buyUsd }).options, buyUsd)),
  );
  const catalog = mockCatalog(parsed.data, listed);
  if (mockWait) for (const r of catalog.rows) if (r.queued) r.wait = mockWait;
  return empty ? { ...catalog, themes: [], rows: [], total: 0 } : catalog;
});
// What a buy of each token costs at $10 to $10k, from the last assessments the mock keeps, with the pool size and volume as context.
// Nothing waits in a queue here: a token never assessed is "not measured" for good. ?mock=measuring: every token waits in it.
route("POST", "/liquidity", ({ body }) => {
  listsFail();
  const parsed = LiquidityRequest.safeParse(body);
  if (!parsed.success) throw new MockHttpError(400, "bad_request", parsed.error.message);
  const now = new Date().toISOString();
  const profiles = parsed.data.tokens.map((req, i) => {
    const t = tokenOf(req.chain, req.address);
    const market = t?.market ? { poolsUsd: t.market.poolsUsd ?? t.market.liquidityUsd, volume24hUsd: t.market.volume24hUsd } : null;
    const profile = liquidityProfile(req.chain, t?.address ?? req.address, t ? (db.assessments[`${t.chain}:${t.address}`] ?? null) : null, {
      now,
      market,
      stock: Boolean(t?.stock),
      ...(req.buyUsd !== undefined && { buyUsd: req.buyUsd }),
    });
    const queued = flags.has("measuring") || mockWait !== null;
    return { ...profile, queued, position: queued ? i + 1 : null, wait: mockWait };
  });
  return { profiles, pending: flags.has("measuring") ? profiles.length : 0 };
});
/** The server's watchlist: kept in the browser, so it outlives a reload like the server's does. */
const WATCHLIST_KEY = "mock-server-watchlist";
const watched = (): WatchToken[] => JSON.parse(globalThis.localStorage?.getItem(WATCHLIST_KEY) ?? "[]") as WatchToken[];
const saveWatched = (tokens: WatchToken[]) => {
  const byKey = new Map(tokens.map((t) => [`${t.chain}:${t.address.toLowerCase()}`, t]));
  globalThis.localStorage?.setItem(WATCHLIST_KEY, JSON.stringify([...byKey.values()]));
  return { tokens: [...byKey.values()] };
};
route("GET", "/watchlist", () => ({ tokens: watched() }));
route("POST", "/watchlist", ({ body }) => saveWatched([...watched(), ...(body as Watchlist).tokens]));
route("DELETE", "/watchlist/:chain/:address", ({ params }) =>
  saveWatched(watched().filter((t) => t.chain !== params.chain || t.address.toLowerCase() !== params.address?.toLowerCase())),
);

route("POST", "/tokens/import", ({ body }) => {
  const existing = tokenOf(body.chain, body.address);
  if (existing) return existing;
  const t: Token = {
    chain: body.chain,
    address: body.address,
    symbol: `TKN${seed.hex(2).toUpperCase()}`,
    name: "Imported token",
    decimals: 18,
    logoUrl: null,
    assetClass: "crypto",
    stock: null,
    sources: ["on-chain"],
    verified: false,
    favorite: false,
    tags: ["imported"],
    market: null,
    risk: null,
    rank: null,
    updatedAt: new Date().toISOString(),
  };
  db.tokens.unshift(t);
  return t;
});
route("POST", "/tokens/sync", () => ({ added: 37 }));
function detailOf(t: Token): Token {
  const price = t.market?.priceUsd ?? null;
  const share = t.stock?.referencePriceUsd ?? null;
  const quoted = price ?? share;
  const pricing: TokenPricing = {
    valueUsd: quoted,
    basis: price !== null ? "market" : share !== null ? "share" : null,
    buyUsd: quoted && quoted * 1.003,
    sellUsd: quoted && quoted * 0.997,
    sizeUsd: quoted && 10,
    quotedAt: quoted ? new Date().toISOString() : null,
  };
  return { ...t, pricing };
}
// ?mock=buying: a buy is due for the first seconds of every check. ?mock=no-answer: no venue answers one.
const checks = new MockChecks(db.assessments, { budget: mockWait, noAnswer: flags.has("no-answer"), buyMs: flags.has("buying") ? 4_000 : 0 });
const checkedToken = (params: Record<string, string | undefined>) => {
  const t = tokenOf(params.chain as string, params.address as string);
  if (!t) throw new MockHttpError(404, "not_in_catalog", "This token is not in the catalog");
  return t;
};
route("POST", "/tokens/:chain/:address/check", ({ params, body }) => checks.start(checkedToken(params), AvailabilityCheckRequest.parse(body).depth));
route("GET", "/tokens/:chain/:address/check", ({ params, query: q }) =>
  checks.view(checkedToken(params), AvailabilityDepth.default("quick").parse(q.get("depth") ?? undefined)),
);
route("GET", "/tokens/:chain/:address", ({ params }) => {
  const t = tokenOf(params.chain as string, params.address as string);
  if (!t) throw new MockHttpError(404, "not_found", "Token not found");
  return detailOf(t);
});
route("PATCH", "/tokens/:chain/:address", ({ params, body }) => {
  const t = tokenOf(params.chain as string, params.address as string);
  if (!t) throw new MockHttpError(404, "not_found", "Token not found");
  return Object.assign(t, body);
});
route("POST", "/tokens/:chain/:address/refresh", ({ params }) => {
  const t = tokenOf(params.chain as string, params.address as string);
  if (!t) throw new MockHttpError(404, "not_found", "Token not found");
  const now = new Date().toISOString();
  t.market = t.market ?? {
    priceUsd: 0.0123,
    liquidityUsd: 84_000,
    volume24hUsd: 210_000,
    fdvUsd: 1_200_000,
    marketCapUsd: 900_000,
    priceChange24hPct: 4.2,
    pairCreatedAt: now,
    topPairUrl: null,
    updatedAt: now,
  };
  t.market.updatedAt = now;
  t.risk = t.risk
    ? { ...t.risk, checkedAt: now }
    : { level: "medium", flags: [{ code: "low_liquidity", severity: "warn", message: "Pool liquidity is below $150K." }], checkedAt: now };
  return detailOf(t);
});

// Baskets, strategies, pots
const DAYMS = 86_400_000;
const PERIOD_MS = { day: DAYMS, week: 7 * DAYMS, month: 30 * DAYMS } as const;

function placeState(s: Strategy): Strategy {
  if (s.allocation.mode === "basket") return { ...s, state: { ...s.state, activeBasketId: s.allocation.basketId } };
  const anchor = new Date(s.allocation.anchor).getTime();
  const ms = PERIOD_MS[s.allocation.period];
  const n = Math.floor((Date.now() - anchor) / ms);
  const len = s.allocation.basketIds.length;
  return {
    ...s,
    state: {
      ...s.state,
      activeBasketId: n < 0 ? null : (s.allocation.basketIds[n % len] ?? null),
      nextBasketAt: new Date(anchor + (Math.max(n, -1) + 1) * ms).toISOString(),
    },
  };
}

// ---------- Market and stock pricing policy ----------

/** The share price sources of the mock server: the issuer's API prices pre/after-hours and overnight; Pyth has no key set. */
const MARKET_SOURCES = [
  { id: "xstocks", label: "xStocks (issuer API)", configured: true, state: "ok", extendedHours: true, overnight: true },
  { id: "pyth", label: "Pyth (US equity feeds)", configured: false, state: "disabled", extendedHours: false, overnight: false },
];

const marketCoverage = (): ReferenceCoverage => {
  const on = MARKET_SOURCES.filter((src) => src.configured);
  return { regular: on.length, extended: on.filter((src) => src.extendedHours).length, overnight: on.filter((src) => src.overnight).length };
};

/** What the engine would find for a stock token against its share, %: the mock has one stock above the usual 2% limit. */
const MOCK_PREMIUMS: Record<string, number> = { TSLAx: 3.2 };
/** Tokens the aggregator can't route (Jupiter "No routes found"), set aside by asset health as on the server: the KYIVx case. */
const MOCK_NO_ROUTE = new Set(["KYIVx"]);

const strategyBasketIds = (s: Strategy): string[] => (s.allocation.mode === "basket" ? [s.allocation.basketId] : s.allocation.basketIds);

/** The stock tokens (weight above zero) of the given baskets of a strategy. */
function stockTokensOf(s: Strategy, basketIds: string[]): Token[] {
  const items = basketIds.flatMap((id) => db.baskets.find((b) => b.id === id)?.items ?? []).filter((i) => i.token !== CASH && i.weightBps > 0);
  return items.flatMap((i) => {
    const token = db.tokens.find((t) => t.chain === s.chain && t.address.toLowerCase() === i.token.toLowerCase());
    return token?.assetClass === "stock" ? [token] : [];
  });
}

/**
 * Why the strategy's stock tokens wait now, as the server reports it: its policy has no window open (the session, with the time it
 * starts), or a token trades above the share by more than its premium limit. Read from the clock, so a test that fixes the time
 * fixes this too.
 */
function stockWaitsOf(s: Strategy): StockWait[] {
  const stocks = stockTokensOf(s, s.state.activeBasketId ? [s.state.activeBasketId] : []);
  if (stocks.length === 0) return [];
  const now = new Date();
  const next = nextPolicyBuy(s.pricingPolicy, now, marketCoverage());
  if (!next.now)
    return stocks.map((t) => ({
      token: t.address,
      symbol: t.symbol,
      code: "session",
      reason: "Waiting for the US market to open (stock leg)",
      nextCheckAt: next.at.toISOString(),
    }));
  const limit = s.stockRules.maxPremiumPct;
  return stocks.flatMap((t) => {
    const premium = MOCK_PREMIUMS[t.symbol];
    if (limit === null || premium === undefined || premium <= limit) return [];
    return [
      {
        token: t.address,
        symbol: t.symbol,
        code: "premium",
        reason: `${t.symbol} trades ${premium}% above the share price (limit ${limit}%)`,
        nextCheckAt: new Date(now.getTime() + 10 * 60_000).toISOString(),
        premiumPct: premium,
        limitPct: limit,
      },
    ];
  });
}

/** As the server: the next run counts from the last buy, or from the strategy's creation, so an edit may be due at once. */
function runTimes(s: Strategy): Pick<Strategy["state"], "nextRunAt" | "nextRuns"> {
  const next = nextRunAfter(s.schedule, new Date(s.state.lastBatchAt ?? s.createdAt));
  return { nextRunAt: next?.toISOString() ?? null, nextRuns: upcomingRuns(s.schedule, new Date()).map((at) => at.toISOString()) };
}

function withState(s: Strategy): Strategy {
  const placed = placeState(s);
  return { ...placed, laneTransfers: placed.laneTransfers ?? true, state: { ...placed.state, ...runTimes(placed), stockWaits: stockWaitsOf(placed) } };
}

function usdToBase(chain: ChainKey, asset: string, usd: number): string {
  const a = assetInfo(chain, asset);
  return (BigInt(Math.round((usd / a.price) * 1e6)) * 10n ** BigInt(Math.max(0, a.decimals - 6))).toString();
}

/** One chain's batch in the mock: a deterministic stand-in for "what you hold now" so the weights look plausible. */
function planOn(s: Strategy, chain: ChainKey, items: Basket["items"], potAsset: string, total: number, walletId: string) {
  const scored = items.map((it, i) => ({ it, current: Math.max(100, it.weightBps + (((i * 7 + 3) % 9) - 4) * 100) }));
  const chosen = (
    s.catchUpBps > 0
      ? [...scored].sort((a, b) => a.current - a.it.weightBps - (b.current - b.it.weightBps))
      : [...scored].sort((a, b) => b.it.weightBps - a.it.weightBps)
  ).slice(0, typeof s.maxAssetsPerBuy === "number" ? s.maxAssetsPerBuy : undefined);
  const weightSum = chosen.reduce((n, c) => n + c.it.weightBps, 0);
  const legs = chosen.map((c) => {
    const usd = s.catchUpBps > 0 ? total / chosen.length : (total * c.it.weightBps) / weightSum;
    const amountIn = usdToBase(chain, potAsset, usd);
    let q: QuoteView | null = null;
    let error: string | null = null;
    try {
      q = quote(chain, potAsset, c.it.token, amountIn, s.slippageBps);
    } catch (err) {
      error = err instanceof Error ? err.message : "No route";
    }
    return {
      assetIn: potAsset,
      assetOut: c.it.token,
      symbolOut: tokenOf(chain, c.it.token)?.symbol ?? null,
      amountIn,
      usdValue: Math.round(usd * 100) / 100,
      targetWeightBps: c.it.weightBps,
      currentWeightBps: c.current,
      quote: q,
      error,
    };
  });
  const to = destinationOn(s.destination, s.chain, chain);
  const forward = s.destination.mode === "forward" && to !== null;
  const policy = forward && s.destination.mode === "forward" ? s.destination.delivery : null;
  const plan = !forward ? ("none" as const) : policy === "forward" ? ("forward" as const) : ("direct" as const);
  const swapFeeUsd = Math.round(legs.length * (chain === "solana" ? 0.02 : 0.31) * 100) / 100;
  return {
    totalUsd: total,
    feeEstimateUsd: swapFeeUsd,
    legs,
    delivery: {
      chain,
      source: db.wallets.find((w) => w.id === walletId)?.address ?? "",
      recipient: forward ? to : null,
      recipientLabel: forward ? (db.addressBook.find((e) => e.chain === chain && e.address.toLowerCase() === to.toLowerCase())?.label ?? null) : null,
      policy,
      plan,
      swapFeeUsd,
      forwardFeeUsd: forward ? Math.round(legs.length * 0.2 * 100) / 100 : null,
      transactions: legs.length * (plan === "forward" ? 2 : 1),
    },
  };
}

/** A strategy with lanes: its own chain's lane on top, the others under `lanes`, each from its own chain's tokens and pot. */
function laneBatches(s: Strategy, basket: Basket): BatchPreview {
  const minBatch = s.schedule.mode === "threshold" ? s.schedule.minBatchUsd : 0;
  const lane = (chain: ChainKey, walletId: string) => {
    const pot = s.state.pot.find((p) => p.chain === chain);
    const total = s.state.lanes.find((l) => l.chain === chain)?.potUsd ?? 0;
    const items = subBasket(basket, chain).items;
    const base = total > 0 && pot ? planOn(s, chain, items, pot.asset, total, walletId) : { totalUsd: 0, feeEstimateUsd: null, legs: [], delivery: undefined };
    const status = total > 0 ? ("waiting" as const) : ("empty" as const);
    return {
      ...base,
      status,
      waitingReason: total > 0 ? `Accumulating: $${total.toFixed(2)} of $${minBatch.toFixed(2)}` : "The pot is empty",
      blockingReasons: [total > 0 ? "BELOW_MINIMUM" : "POT_EMPTY"],
      nextCheckAt: null,
    };
  };
  const [home, ...others] = s.lanes;
  return {
    basketId: basket.id,
    ...lane(home?.chain ?? s.chain, home?.walletId ?? s.walletId),
    configurationVersion: 1,
    lanes: others.map((l) => ({
      chain: l.chain,
      walletId: l.walletId,
      ...lane(l.chain, l.walletId),
      owed: s.state.lanes.find((x) => x.chain === l.chain)?.owed ?? [],
    })),
  };
}

function previewOf(s: Strategy): BatchPreview {
  const basket = db.baskets.find((b) => b.id === (withState(s).state.activeBasketId ?? ""));
  const potAsset = s.state.pot[0]?.asset ?? NATIVE;
  const total = s.state.potUsd ?? 0;
  if (basket && s.lanes.length > 0) return laneBatches(s, basket);
  if (!basket || total === 0) return { basketId: basket?.id ?? "", totalUsd: total, feeEstimateUsd: 0, legs: [] };
  return { basketId: basket.id, ...planOn(s, s.chain, basket.items, potAsset, total, s.walletId) };
}

type Items = Basket["items"];

/** Plausible holdings of a strategy that has bought: about $400 spread around the stored weights; NVDA left the stocks basket. */
function mockHoldings(s: Strategy, bought: Items): Map<string, number> {
  const held = new Map<string, number>();
  if (s.state.lastBatchAt === null) return held;
  bought.forEach((it, i) => held.set(it.token, (400 * Math.max(100, it.weightBps + (((i * 7 + 3) % 9) - 4) * 150)) / 10_000));
  if (s.id === "s_mix") held.set(seed.T.nvda, 30);
  return held;
}

/** The allocator's split in short: (1 − k) by weight and k to the tokens under target, the largest legs kept. */
function mockSplit(items: Items, held: Map<string, number>, catchUpBps: number, batch: number, maxAssets: number | "auto" | "all"): Map<string, number> {
  const total = [...held.values()].reduce((a, v) => a + v, 0);
  const deficits = items.map((i) => Math.max(0, (i.weightBps / 10_000) * (total + batch) - (held.get(i.token) ?? 0)));
  const owed = deficits.reduce((a, d) => a + d, 0);
  const k = catchUpBps / 10_000;
  const legs = items
    .map((i, n) => ({ token: i.token, score: k > 0 && owed > 0 ? (1 - k) * (i.weightBps / 10_000) * owed + k * deficits[n]! : i.weightBps }))
    .filter((l) => l.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, typeof maxAssets === "number" ? Math.max(1, maxAssets) : undefined);
  const sum = legs.reduce((a, l) => a + l.score, 0);
  const shares = new Map(legs.map((l) => [l.token, Math.floor((l.score / sum) * 10_000)]));
  const first = legs[0];
  if (first) shares.set(first.token, shares.get(first.token)! + 10_000 - [...shares.values()].reduce((a, v) => a + v, 0));
  return shares;
}

function onTargetMock(items: Items, held: Map<string, number>): boolean {
  const total = [...held.values()].reduce((a, v) => a + v, 0);
  if (total <= 0) return false;
  const targets = new Map(items.map((i) => [i.token, i.weightBps]));
  return [...new Set([...targets.keys(), ...held.keys()])].every(
    (t) => Math.abs(((held.get(t) ?? 0) / total) * 10_000 - (targets.get(t) ?? 0)) <= ON_TARGET_BPS,
  );
}

/** Stand-in for the engine's next-split preview (apps/server/src/engine/allocator.ts nextSplit). */
function nextSplitOf(s: Strategy, proposed?: { id: string; items: Items }): SplitPreview {
  const basket = db.baskets.find((b) => b.id === (proposed?.id ?? withState(s).state.activeBasketId ?? ""));
  if (!basket) throw new MockHttpError(409, "no_basket", "The strategy has no active basket");
  if (proposed && !(s.allocation.mode === "basket" ? [s.allocation.basketId] : s.allocation.basketIds).includes(proposed.id))
    throw new MockHttpError(400, "bad_basket", "The strategy does not buy this basket");
  const items = proposed?.items ?? basket.items;
  const all = mockHoldings(s, basket.items);
  // A rotation counts only the active basket's tokens.
  const held = s.allocation.mode === "basket" ? all : new Map([...all].filter(([t]) => items.some((i) => i.token === t)));
  const heldUsd = [...held.values()].reduce((a, v) => a + v, 0);
  const pot = s.state.potUsd ?? 0;
  const batchUsd = pot > 0 ? Math.max(pot, s.minBatchUsd ?? 0) : 15;
  const shares = mockSplit(items, held, s.catchUpBps, batchUsd, s.maxAssetsPerBuy);
  let batchesToTarget: number | null = null;
  const sim = new Map(held);
  for (let n = 0; n <= 1_000; n++) {
    if (onTargetMock(items, sim)) {
      batchesToTarget = n;
      break;
    }
    for (const [t, bps] of mockSplit(items, sim, s.catchUpBps, batchUsd, s.maxAssetsPerBuy)) sim.set(t, (sim.get(t) ?? 0) + (bps / 10_000) * batchUsd);
  }
  const row = (token: string, target: number, inBasket: boolean): SplitPreview["rows"][number] => {
    const valueUsd = held.get(token) ?? 0;
    const now = heldUsd > 0 ? Math.round((valueUsd / heldUsd) * 10_000) : null;
    const status = !inBasket ? "removed" : now === null ? null : Math.abs(now - target) <= ON_TARGET_BPS ? "on_target" : now < target ? "under" : "over";
    return {
      token,
      symbol: token === CASH ? null : (tokenOf(s.chain, token)?.symbol ?? null),
      targetWeightBps: target,
      currentWeightBps: now,
      valueUsd: Math.round(valueUsd * 100) / 100,
      nextShareBps: shares.get(token) ?? 0,
      inBasket,
      status,
    };
  };
  return {
    basketId: basket.id,
    catchUpBps: s.catchUpBps,
    batchUsd,
    heldUsd: Math.round(heldUsd * 100) / 100,
    rows: [
      ...items.map((i) => row(i.token, i.weightBps, true)),
      ...[...held.keys()].filter((t) => !items.some((i) => i.token === t)).map((t) => row(t, 0, false)),
    ],
    batchesToTarget,
  };
}

function runBatch(s: Strategy): number {
  const preview = previewOf(s);
  const batchId = seed.newId("batch");
  for (const leg of preview.legs) {
    newExecution({
      kind: "auto_buy",
      chain: s.chain,
      walletId: s.walletId,
      strategyId: s.id,
      batchId,
      assetIn: leg.assetIn,
      assetOut: leg.assetOut,
      amountIn: leg.amountIn,
      expectedOut: leg.quote?.expectedOut ?? null,
      minOut: leg.quote?.minOut ?? null,
      dex: leg.quote?.dex ?? null,
      route: leg.quote?.route ?? null,
      priceImpactBps: leg.quote?.priceImpactBps ?? null,
      usdValue: leg.usdValue,
    });
  }
  s.state = { ...s.state, pot: [], potUsd: 0, lastBatchAt: new Date().toISOString(), waitingReason: null };
  return preview.legs.length;
}

route("GET", "/baskets", () => db.baskets);
route("POST", "/baskets", ({ body }) => {
  const now = new Date().toISOString();
  // The server fills in the optional fields the same way (BasketInput defaults).
  const b = { description: "", sector: "", ...body, id: seed.newId("b"), createdAt: now, updatedAt: now } as Basket;
  db.baskets.push(b);
  return b;
});
route("PUT", "/baskets/:id", ({ params, body }) => {
  const basket = find(db.baskets, params.id, "Basket");
  const before = structuredClone(basket);
  Object.assign(basket, body, { updatedAt: new Date().toISOString() });
  try {
    for (const s of db.strategies)
      if (
        !["closing", "settlement_pending", "archived"].includes(s.lifecycle) &&
        (s.allocation.mode === "basket" ? [s.allocation.basketId] : s.allocation.basketIds).includes(basket.id)
      )
        assertDeliveryFamilies(s.chain, s.allocation, s.destination, { strategies: [{ id: s.id, name: s.name }] });
  } catch (err) {
    Object.assign(basket, before);
    throw err;
  }
  const diff = diffBasket(basket.chain, before.items, basket.items);
  if (!basketDiffIsEmpty(diff))
    db.basketChanges.unshift({
      id: Math.max(0, ...db.basketChanges.map((c) => c.id)) + 1,
      basketId: basket.id,
      basketName: basket.name,
      at: basket.updatedAt,
      before: before.items,
      after: basket.items,
    });
  const gaining = db.strategies.filter(
    (s) =>
      (s.allocation.mode === "basket" ? [s.allocation.basketId] : s.allocation.basketIds).includes(basket.id) &&
      s.lanes.length === 0 &&
      basketChains(basket).length > 1,
  );
  return gaining.length > 0 ? movesOff(basket, ...gaining) : basket;
});
route("DELETE", "/baskets/:id", ({ params }) => {
  find(db.baskets, params.id, "Basket");
  const users = db.strategies.filter(
    (s) => s.lifecycle !== "archived" && (s.allocation.mode === "basket" ? [s.allocation.basketId] : s.allocation.basketIds).includes(params.id as string),
  );
  if (users.length)
    throw new MockHttpError(409, "in_use", `Used by: ${users.map((s) => s.name).join(", ")}`, {
      strategies: users.map(({ id, name }) => ({ id, name })),
    });
  if (keepsHistory()) removed.baskets.push(...db.baskets.filter((b) => b.id === params.id));
  db.baskets = db.baskets.filter((b) => b.id !== params.id);
  return { ok: true };
});

// The owner's primary wallet per chain: suggested, set by the owner (see server routes-primary.ts).
const primaryWallets: { chain: string; kind: "wallet"; walletId: string; address: string; label: string; setAt: string }[] = showcase
  ? [...SHOWCASE_PRIMARY]
  : [];

// Transfers an agent asked for between the owner's wallets (one waits, as an MCP agent would leave it).
const transferRequests: TransferRequest[] = (() => {
  if (showcase) return [];
  const keyed = db.wallets.filter((w) => w.hasKey);
  const from = keyed.find((w) => keyed.some((o) => o.id !== w.id && o.chain === w.chain));
  const to = from && keyed.find((o) => o.id !== from.id && o.chain === from.chain);
  if (!from || !to) return [];
  const now = Date.now();
  return [
    {
      id: "treq-demo-1",
      chain: from.chain,
      fromWalletId: from.id,
      toWalletId: to.id,
      toAddress: to.address,
      assets: [{ asset: "native", amount: "50000000000000000" }],
      note: "Move the free balance to the wallet the strategies use",
      requestedBy: "API key (admin)",
      createdAt: new Date(now - 5 * 60_000).toISOString(),
      expiresAt: new Date(now + 25 * 60_000).toISOString(),
      status: "pending",
      decidedAt: null,
      groupId: null,
    },
    {
      id: "treq-demo-2",
      chain: from.chain,
      fromWalletId: to.id,
      toWalletId: from.id,
      toAddress: from.address,
      assets: [{ asset: "native", amount: "10000000000000000" }],
      note: null,
      requestedBy: "API key (admin)",
      createdAt: new Date(now - 2 * 60_000).toISOString(),
      expiresAt: new Date(now + 28 * 60_000).toISOString(),
      status: "pending",
      decidedAt: null,
      groupId: null,
    },
  ];
})();
route("GET", "/transfer-requests", ({ query }) => transferRequests.filter((r) => !query.get("status") || r.status === query.get("status")));
route("POST", "/transfer-requests/:id/approve", ({ params }) => decideTransfer(params.id!, "approved"));
route("POST", "/transfer-requests/:id/reject", ({ params }) => decideTransfer(params.id!, "rejected"));
function decideTransfer(id: string, status: "approved" | "rejected"): TransferRequest {
  const r = transferRequests.find((x) => x.id === id);
  if (!r) throw new MockHttpError(404, "not_found", "No transfer request with this id");
  if (r.status !== "pending") throw new MockHttpError(409, `request_${r.status}`, `This request is ${r.status}`);
  Object.assign(r, { status, decidedAt: new Date().toISOString(), groupId: status === "approved" ? `transfer-${r.id}` : null });
  return r;
}
route("GET", "/primary-wallets", () => ({
  primary: primaryWallets,
  suggestions: db.wallets
    .filter((w) => w.hasKey && !primaryWallets.some((p) => p.chain === w.chain) && !db.strategies.some((st) => st.walletId === w.id))
    .filter((w, i, all) => all.findIndex((x) => x.chain === w.chain) === i)
    .map((w) => ({ chain: w.chain, walletId: w.id, address: w.address, label: w.label, reason: "a wallet with its key here that no strategy runs on" })),
}));
route("PUT", "/primary-wallets/:chain", ({ params, body }) => {
  const w = find(db.wallets, body.walletId, "Wallet");
  const entry = { chain: params.chain as string, kind: "wallet" as const, walletId: w.id, address: w.address, label: w.label, setAt: new Date().toISOString() };
  const i = primaryWallets.findIndex((p) => p.chain === params.chain);
  if (i >= 0) primaryWallets[i] = entry;
  else primaryWallets.push(entry);
  return entry;
});
route("GET", "/market", () => {
  const at = new Date();
  return {
    at: at.toISOString(),
    phase: marketPhaseAt(at),
    nextChangeAt: nextMarketPhaseChange(at).toISOString(),
    coverage: marketCoverage(),
    sources: MARKET_SOURCES,
  };
});
route("GET", "/strategies", () => db.strategies.map(withState));
// Which open strategies a pricing policy would change (dry run, the default) and, when applied, changing them. The mock keeps no
// unsigned buys, so the stock strategy of the demo data pretends to have two: the dialog then has a number to show.
route("POST", "/strategies/pricing-policy", ({ body }) => {
  const policy = body.policy as PricingPolicy;
  const dryRun = body.dryRun !== false;
  const wanted = Array.isArray(body.strategyIds) ? new Set<string>(body.strategyIds) : null;
  const open = db.strategies.filter((s) => s.lifecycle !== "closing" && s.lifecycle !== "settlement_pending" && s.lifecycle !== "archived");
  const targets = open.filter((s) => (wanted ? wanted.has(s.id) : stockTokensOf(s, strategyBasketIds(s)).length > 0));
  const rows = targets.map((s) => ({
    id: s.id,
    name: s.name,
    from: s.pricingPolicy,
    changes: s.pricingPolicy !== policy,
    hasStocks: stockTokensOf(s, strategyBasketIds(s)).length > 0,
    unsignedBuys: s.id === "s_mix" ? 2 : 0,
    needsPremiumLimit: needsPremiumLimit(policy) && s.stockRules.maxPremiumPct === null,
  }));
  if (!dryRun) {
    for (const row of rows) {
      if (!row.changes || row.needsPremiumLimit) continue;
      const s = find(db.strategies, row.id, "Strategy");
      const stock = stockRulesWithPolicy(s.stockRules, policy);
      Object.assign(s, {
        pricingPolicy: stock.policy,
        stockRules: { ...stock.rules, maxLastClosePremiumPct: policy === "ANY_TIME_DEX" ? (stock.rules.maxLastClosePremiumPct ?? null) : null },
        updatedAt: new Date().toISOString(),
      });
    }
  }
  return { policy, applied: !dryRun, strategies: rows };
});
// Readiness of each basket token: ready while the pot holds money, accumulating otherwise; a halted stock is set aside.
route("GET", "/strategies/:id/readiness", ({ params }) => {
  const s = withState(find(db.strategies, params.id, "Strategy"));
  const basketId = s.allocation.mode === "basket" ? s.allocation.basketId : s.allocation.basketIds[0];
  const items = db.baskets.find((b) => b.id === basketId)?.items ?? [];
  const potUsd = s.state.potUsd ?? 0;
  const assets = items.map((i) => {
    const token = i.token === CASH ? null : db.tokens.find((t) => t.chain === (i.chain ?? s.chain) && t.address === i.token);
    const halted = token?.stock?.halted === true;
    const noRoute = token !== null && token !== undefined && MOCK_NO_ROUTE.has(token.symbol);
    const wait = noRoute ? undefined : s.state.stockWaits.find((w) => w.token === i.token);
    const state = noRoute
      ? ("no_route" as const)
      : halted
        ? ("deferred" as const)
        : wait
          ? wait.code === "session"
            ? ("awaiting_session" as const)
            : ("deferred" as const)
          : potUsd > 0
            ? ("ready" as const)
            : ("accumulating" as const);
    return {
      token: i.token,
      symbol: i.token === CASH ? "cash" : (token?.symbol ?? null),
      weightBps: i.weightBps,
      state,
      reason: noRoute
        ? "Jupiter 400: No routes found"
        : halted
          ? "the issuer halted trading"
          : wait
            ? wait.reason
            : state === "accumulating"
              ? "The pot is empty"
              : null,
      plannedUsd: state === "ready" ? (potUsd * i.weightBps) / 10_000 : null,
      rentNative: null,
      nextCheckAt: noRoute
        ? new Date(Date.now() + 2 * 3_600_000).toISOString()
        : halted
          ? new Date(Date.now() + 30 * 60_000).toISOString()
          : (wait?.nextCheckAt ?? null),
      owedUsd: null,
      kept: [],
      reference: null,
      lastExecution: null,
      ...(noRoute ? { hold: { code: "no_route" } } : {}),
      ...(wait
        ? {
            hold: {
              code: wait.code,
              ...(wait.premiumPct !== undefined ? { premiumPct: wait.premiumPct } : {}),
              ...(wait.limitPct !== undefined ? { limitPct: wait.limitPct } : {}),
            },
          }
        : {}),
    };
  });
  // The window of the strategy's pricing policy, as the server reads it: whether a stock buy could run now and how it is priced.
  const policyNext = nextPolicyBuy(s.pricingPolicy, new Date(), marketCoverage());
  const hasStocks = stockTokensOf(s, s.state.activeBasketId ? [s.state.activeBasketId] : []).length > 0;
  return {
    strategyId: s.id,
    stockWindow: hasStocks
      ? {
          policy: s.pricingPolicy,
          phase: policyNext.phase,
          mode: policyNext.now ? policyNext.mode : ("waits" as const),
          nextAt: policyNext.now ? null : policyNext.at.toISOString(),
          note: null,
        }
      : null,
    potReason: potUsd > 0 ? null : "The pot is empty",
    funds: s.state.pot.map((p) => ({ asset: p.asset, available: p.amount, reserved: "0" })),
    assets,
    // As the server groups them: one line per reason, the earliest next check.
    groups: [...new Set(assets.filter((a) => a.state !== "ready").map((a) => a.state))].map((state) => {
      const same = assets.filter((a) => a.state === state);
      const checks = same
        .map((a) => a.nextCheckAt)
        .filter((x): x is string => x !== null)
        .sort();
      return {
        state,
        count: same.length,
        symbols: same.map((a) => a.symbol ?? a.token),
        kept: same.some((a) => a.kept.length > 0),
        nextCheckAt: checks[0] ?? null,
      };
    }),
  };
});
route("GET", "/strategies/:id/basket-changes", ({ params }) => {
  const s = find(db.strategies, params.id, "Strategy");
  const ids = s.allocation.mode === "basket" ? [s.allocation.basketId] : s.allocation.basketIds;
  return db.basketChanges.filter((c) => ids.includes(c.basketId));
});
/**
 * The lanes of a strategy as the server derives them: its own wallet on every chain its baskets touch or it takes deposits on, the primary one first; none
 * when it runs on one chain. A lane that exists is kept; a new EVM lane takes the primary's address, a Solana one its own.
 */
function lanesOf(s: Strategy, primary: Wallet, named: Partial<Record<ChainKey, string>> = {}): StrategyLane[] {
  const ids = s.allocation.mode === "basket" ? [s.allocation.basketId] : s.allocation.basketIds;
  const chains = new Set<ChainKey>([primary.chain]);
  for (const b of db.baskets.filter((x) => ids.includes(x.id))) for (const chain of basketChains(b)) chains.add(chain);
  for (const chain of s.depositChains) chains.add(chain);
  if (chains.size === 1) return [];
  return [...chains].map((chain) => {
    if (chain === primary.chain) return { chain, walletId: primary.id, address: primary.address };
    const kept = s.lanes?.find((l) => l.chain === chain);
    if (kept) return kept;
    const chosen = db.wallets.find((w) => w.id === named[chain]);
    if (chosen) return { chain, walletId: chosen.id, address: chosen.address };
    const index = Math.max(0, ...db.wallets.filter((w) => w.chain === chain).map((w) => hdIndexOf(w.derivationPath))) + 1;
    const solana = CHAINS[chain].kind === "solana";
    const wallet: Wallet = {
      id: seed.newId("w"),
      chain,
      address: solana ? `${seed.hex(8)}Lane${seed.hex(30)}`.slice(0, 44) : CHAINS[primary.chain].kind === "evm" ? primary.address : `0x${seed.hex(40)}`,
      label: s.name,
      role: "deposit",
      hasKey: true,
      keySource: "seed",
      derivationPath: solana ? `m/44'/501'/${index}'/0'` : `m/44'/60'/0'/0/${hdIndexOf(primary.derivationPath)}`,
      vault: null,
      enabled: true,
      createdAt: new Date().toISOString(),
    };
    db.wallets.push(wallet);
    db.balances[wallet.id] = [];
    return { chain, walletId: wallet.id, address: wallet.address };
  });
}

/** Same rule as the server: a strategy that forwards needs an address for every chain family its baskets buy on. */
function assertDeliveryFamilies(home: ChainKey, allocation: Strategy["allocation"], destination: Strategy["destination"], about: ErrorAbout = {}): void {
  const basketIds = allocation.mode === "rotation" ? allocation.basketIds : [allocation.basketId];
  const chains = [...new Set([home, ...basketIds.flatMap((id) => basketChains(find(db.baskets, id, "Basket")))])];
  for (const chain of destination.mode === "forward" ? chains : [])
    if (!destinationOn(destination, home, chain))
      throw new MockHttpError(
        400,
        "bad_destination",
        `A strategy that forwards what it buys needs an address for every chain family its basket buys on: add one for ${CHAINS[chain].name}`,
        { ...about, missingAddressOn: chain },
      );
}

const saveStrategy = (existing: Strategy | undefined, { laneWallets, ...body }: Json): Strategy => {
  const w = find(db.wallets, body.walletId, "Wallet");
  // Same rule as the server: a strategy's pot and trades belong to the address it runs on.
  if (existing && existing.walletId !== w.id && (existing.state.pot.length > 0 || db.executions.some((e) => e.strategyId === existing.id)))
    throw new MockHttpError(
      409,
      "wallet_locked",
      "This strategy already has deposits or trades on its address, so it can't move to another one. Create a new strategy for that address; this one keeps its history.",
    );
  assertDeliveryFamilies(w.chain, body.allocation, body.destination);
  const now = new Date().toISOString();
  const state = existing?.state ?? seed.emptyState();
  // As the server stores it: the speed decides (rebalance alone is mapped; neither is 0 when new, unchanged on an edit),
  // and both are returned.
  const catchUpBps = existing && body.catchUpBps === undefined && body.rebalance === undefined ? existing.catchUpBps : catchUpOf(body);
  // As the server stores it: a policy given wins over the older stock rules, which are kept to match.
  // A new strategy that names no policy starts on the owner's default from Settings.
  const stock = stockRulesWithPolicy(
    body.stockRules ?? { tradingHours: "market_hours", maxPremiumPct: 2, closedMarket: "wait", maxLastClosePremiumPct: null },
    body.pricingPolicy ?? (existing ? undefined : db.settings.defaultPricingPolicy),
  );
  const next = {
    ...(existing ?? { id: seed.newId("s"), createdAt: now, lifecycle: "draft", closedAt: null, lanes: [], laneTransfers: DEFAULT_LANE_TRANSFERS }),
    ...body,
    // The guard against the last close belongs to ANY_TIME_DEX only.
    stockRules: { ...stock.rules, maxLastClosePremiumPct: stock.policy === "ANY_TIME_DEX" ? (stock.rules.maxLastClosePremiumPct ?? null) : null },
    pricingPolicy: stock.policy,
    // As the server stores it: a new strategy starts adaptive, an edit that names no mode keeps the strategy's.
    executionMode: body.executionMode ?? existing?.executionMode ?? "adaptive",
    feePolicy: body.feePolicy ?? existing?.feePolicy ?? "individual",
    gasWaitHours: body.gasWaitHours ?? existing?.gasWaitHours ?? 0,
    depositChains: ((body.depositChains ?? existing?.depositChains ?? []) as ChainKey[]).filter((c) => c !== w.chain),
    maxLegFeePct: body.maxLegFeePct ?? existing?.maxLegFeePct ?? null,
    catchUpBps,
    rebalance: rebalanceOf(catchUpBps),
    chain: w.chain,
    updatedAt: now,
    state,
  } as Strategy;
  next.lanes = lanesOf(next, w, laneWallets);
  if (existing) db.strategies[db.strategies.indexOf(existing)] = next;
  else db.strategies.push(next);
  return withState(next);
};
route("POST", "/strategies", ({ body: { shareWallet, ...body } }) => {
  if (body.walletId === undefined) {
    const basketId = body.allocation.mode === "basket" ? body.allocation.basketId : body.allocation.basketIds[0];
    return saveStrategy(undefined, { ...body, walletId: takeWallet(find(db.baskets, basketId, "Basket").chain) });
  }
  if (shareWallet === false && walletUse(find(db.wallets, body.walletId, "Wallet")).strategies.length > 0)
    throw new MockHttpError(409, "wallet_in_use", "Another strategy has this wallet now");
  return saveStrategy(undefined, body);
});
route("PUT", "/strategies/:id", ({ params, body }) => {
  const s = find(db.strategies, params.id, "Strategy");
  const one = s.lanes.length === 0;
  const saved = saveStrategy(s, body);
  return one && saved.lanes.length > 0 ? movesOff(saved, saved) : saved;
});
/** As the server: an edit that takes a strategy from one chain to several turns its moves off, and says so in the answer. */
function movesOff<T extends object>(answer: T, ...strategies: Strategy[]) {
  for (const s of strategies) db.strategies.find((x) => x.id === s.id)!.laneTransfers = false;
  return { ...answer, laneTransfers: false, movesTurnedOff: strategies.map((s) => ({ strategyId: s.id, name: s.name })) };
}
route("PATCH", "/strategies/:id", ({ params, body }) => withState(Object.assign(find(db.strategies, params.id, "Strategy"), body)));
route("PATCH", "/strategies/:id/lane-transfers", ({ params, body }) => {
  const s = find(db.strategies, params.id, "Strategy");
  s.laneTransfers = Boolean(body.on);
  // As the server does: off, what was owed to other lanes is the money of the lane it sits on.
  if (!body.on)
    for (const { from, usd } of s.state.lanes.flatMap((l) => l.owed.splice(0))) {
      const lane = s.state.lanes.find((l) => l.chain === from.chain);
      if (lane) lane.potUsd = cents((lane.potUsd ?? 0) + usd);
    }
  return withState(s);
});
route("GET", "/strategies/:id/close-preview", ({ params }) => {
  const s = find(db.strategies, params.id, "Strategy");
  return {
    strategyId: s.id,
    name: s.name,
    lifecycle: s.lifecycle,
    closable: s.lifecycle !== "archived",
    blockers: [],
    pot: s.state.pot.map((p) => ({ asset: p.asset, symbol: p.symbol, amount: p.amount, simulated: false })),
    cancellable: [],
    unsettled: [],
    transferTargets: db.strategies
      .filter((o) => o.id !== s.id && o.walletId === s.walletId && (o.lifecycle === "active" || o.lifecycle === "paused" || o.lifecycle === "draft"))
      .map((o) => ({ strategyId: o.id, name: o.name })),
    openRuns: 0,
    note: "Tokens already bought stay in the wallet: closing sells nothing and sends nothing anywhere.",
  };
});
route("POST", "/strategies/:id/close", ({ params, body }) => {
  const s = find(db.strategies, params.id, "Strategy");
  const target = body.pot?.action === "transfer" ? find(db.strategies, body.pot.strategyId, "Strategy") : null;
  const moved = s.state.pot.length;
  // Converting the pot: validated before anything is closed, then exactly the pot becomes one buy per asset (see the server's routes-lifecycle.ts).
  let conversion: { groupId: string; executionIds: string[] } | null = null;
  if (body.pot?.action === "convert_send") {
    const w = find(db.wallets, s.walletId, "Wallet");
    assetInfo(w.chain, body.pot.asset);
    const recipient = resolveRecipient(w, body.pot.to);
    if (recipient.kind === "new_address") throw new MockHttpError(400, "not_in_address_book", "Send to an address-book address or one of your wallets");
    const groupId = `close:${s.id}`;
    const executions = queueConversions(
      w,
      groupId,
      body.pot.asset,
      recipient.kind === "self" ? null : recipient.address,
      s.state.pot
        .filter((p) => !(p.asset.toLowerCase() === String(body.pot.asset).toLowerCase() && recipient.kind === "self"))
        .map((p) => ({ asset: p.asset, amount: p.amount })),
    );
    conversion = { groupId, executionIds: executions.map((e) => e.id) };
  }
  if (target) target.state = { ...target.state, pot: [...target.state.pot, ...s.state.pot] };
  Object.assign(s, { enabled: false, lifecycle: "archived", closedAt: new Date().toISOString(), state: { ...s.state, pot: [], potUsd: 0 } });
  return { strategy: withState(s), cancelled: 0, moved, supersededRuns: 0, ...(conversion ? { conversion } : {}) };
});
route("DELETE", "/strategies/:id", ({ params }) => {
  const strategy = find(db.strategies, params.id, "Strategy");
  if (strategy.lifecycle !== "draft" && strategy.lifecycle !== "archived")
    throw new MockHttpError(409, "not_closed", "Money has moved through this strategy: close it before deleting it");
  db.strategies = db.strategies.filter((s) => s.id !== strategy.id);
  if (strategy.lifecycle === "archived" && keepsHistory()) removed.strategies.push(strategy);
  return { ok: true };
});
route("POST", "/strategies/:id/preview", ({ params }) => previewOf(find(db.strategies, params.id, "Strategy")));
route("POST", "/strategies/:id/next-split", ({ params, body }) => nextSplitOf(find(db.strategies, params.id, "Strategy"), body.basket));
route("POST", "/strategies/:id/run-now", ({ params }) => {
  const s = find(db.strategies, params.id, "Strategy");
  s.state.retryAt = null;
  if ((s.state.potUsd ?? 0) === 0) throw new MockHttpError(400, "empty_pot", "The pot is empty.");
  return { executions: runBatch(s) };
});

route("GET", "/strategies/:id/funding", ({ params }) => {
  const s = find(db.strategies, params.id, "Strategy");
  const usdc = s.chain === "solana" ? "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" : "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
  return [
    { asset: usdc, symbol: "USDC", decimals: 6, balance: "152400000", reserved: "7400000", available: "145000000", availableUsd: 145 },
    {
      asset: "native",
      symbol: s.chain === "solana" ? "SOL" : s.chain === "bsc" ? "BNB" : "ETH",
      decimals: s.chain === "solana" ? 9 : 18,
      balance: "90000000000000000",
      reserved: "30000000000000000",
      available: "60000000000000000",
      availableUsd: 37.2,
    },
  ];
});
route("POST", "/strategies/:id/fund", ({ params, body }) => {
  const s = find(db.strategies, params.id, "Strategy");
  return {
    added: body.amount === "max" ? "145000000" : body.amount,
    executions: body.runNow ? runBatch(s) : 0,
    waitingReason: body.runNow ? null : "Waits for the next daily buy",
  };
});

// Activity
route("GET", "/activity/feed", ({ query: q }) => activity?.feed(q) ?? { items: [], total: 0 });
route("GET", "/errors", ({ query: q }) => mockErrorReport(db, ErrorReportQuery.parse(Object.fromEntries(q)), flags.has("errors")));
route("GET", "/activity/names", () => ({
  wallets: [...db.wallets, ...removed.wallets].map(({ id, label, chain, address }) => ({ id, label, chain, address })),
  strategies: strategyRecords().map(({ id, name }) => ({ id, name })),
}));
route("GET", "/activity/trace/:id", ({ params }) => {
  const trace = activity?.trace(params.id as string);
  if (!trace) throw new MockHttpError(404, "not_found", "No batch or transaction with this id");
  return trace;
});
const paged = <T>(items: T[], q: URLSearchParams) => ({ items: page(items, q, 100), total: items.length });
route("GET", "/deposits", ({ query: q }) =>
  paged(
    db.deposits.filter((d) => (!q.get("chain") || d.chain === q.get("chain")) && (!q.get("walletId") || d.walletId === q.get("walletId"))),
    q,
  ),
);
route("POST", "/deposits/simulate", ({ body }) => {
  const w = find(db.wallets, body.walletId, "Wallet");
  const info = assetInfo(w.chain, body.asset);
  const usd = (Number(BigInt(body.amount) / 10n ** BigInt(Math.max(0, info.decimals - 6))) / 1e6) * info.price;
  const dep: Deposit = {
    id: seed.newId("d"),
    chain: w.chain,
    walletId: w.id,
    txHash: `0x${seed.hex(64)}`,
    logIndex: 0,
    asset: body.asset,
    symbol: info.symbol,
    decimals: info.decimals,
    amount: body.amount,
    fromAddress: null,
    blockNumber: "0",
    status: "confirmed",
    usdValue: Math.round(usd * 100) / 100,
    simulated: true,
    detectedAt: new Date().toISOString(),
  };
  db.deposits.unshift(dep);
  emit({ type: "deposit", deposit: dep });
  const allocations: DepositAllocation[] = [];
  // A strategy with lanes takes USDT and USDC on each lane's wallet: the coins its trigger list names on its own chain (planDeposit).
  const coinOf = (chain: ChainKey, asset: string) => CHAIN_STABLES[chain].find((c) => c.address.toLowerCase() === asset.toLowerCase())?.symbol ?? null;
  const takes = (x: Strategy) =>
    x.lanes.length > 0
      ? x.lanes.some((l) => l.walletId === w.id) &&
        coinOf(w.chain, body.asset) !== null &&
        (x.triggerAssets.includes("*") || x.triggerAssets.some((a) => coinOf(x.chain, a) === coinOf(w.chain, body.asset)))
      : x.walletId === w.id && (x.triggerAssets.includes(body.asset) || (x.triggerAssets.includes("*") && body.asset !== NATIVE));
  for (const s of db.strategies.filter(takes)) {
    const shareUsd = cents((usd * s.percentBps) / 10_000);
    if (!s.enabled) {
      // Off when it came: a test deposit is never picked up later (the server looks back only for real ones).
      if (!["closing", "settlement_pending", "archived"].includes(s.lifecycle))
        allocations.push({ strategyId: s.id, name: s.name, state: "paused", usd: shareUsd, parts: [], pickup: false, minDepositUsd: s.minDepositUsd });
      continue;
    }
    if (s.minDepositUsd !== null && usd < s.minDepositUsd) {
      allocations.push({
        strategyId: s.id,
        name: s.name,
        state: "credited",
        usd: shareUsd,
        // Set aside whole, but per chain as the server books it: each lane's part, the cash with the landing lane's.
        parts:
          s.lanes.length > 0
            ? creditLanes(s, w.chain, info.symbol === "USDT" ? "USDT" : "USDC", BigInt(body.amount), shareUsd, true)
            : [
                {
                  chain: w.chain,
                  amount: ((BigInt(body.amount) * BigInt(s.percentBps)) / 10_000n).toString(),
                  usd: shareUsd,
                  status: "ignored",
                  reason: null,
                  nextAt: null,
                },
              ],
        minDepositUsd: s.minDepositUsd,
        pickup: false,
      });
      continue;
    }
    if (s.lanes.length > 0) {
      const parts = creditLanes(s, w.chain, info.symbol === "USDT" ? "USDT" : "USDC", BigInt(body.amount), shareUsd);
      allocations.push({ strategyId: s.id, name: s.name, state: "credited", usd: shareUsd, parts, pickup: false, minDepositUsd: s.minDepositUsd });
      continue;
    }
    const share = (BigInt(body.amount) * BigInt(s.percentBps)) / 10_000n;
    const entry = s.state.pot.find((p) => p.asset === body.asset);
    const addUsd = Math.round(((usd * s.percentBps) / 10_000) * 100) / 100;
    if (entry) {
      entry.amount = (BigInt(entry.amount) + share).toString();
      entry.usdValue = Math.round(((entry.usdValue ?? 0) + addUsd) * 100) / 100;
    } else s.state.pot.push({ asset: body.asset, symbol: info.symbol, decimals: info.decimals, amount: share.toString(), usdValue: addUsd });
    s.state.potUsd = Math.round(s.state.pot.reduce((n, p) => n + (p.usdValue ?? 0), 0) * 100) / 100;
    const need = s.schedule.mode === "threshold" ? s.schedule.minBatchUsd : (s.minBatchUsd ?? 0);
    const buys = (s.schedule.mode === "per_deposit" || s.schedule.mode === "threshold") && (s.state.potUsd ?? 0) >= need;
    if (buys) runBatch(s);
    const part = {
      chain: w.chain,
      amount: share.toString(),
      usd: shareUsd,
      reason: buys ? null : s.state.waitingReason,
      nextAt: buys ? null : runTimes(s).nextRunAt,
    };
    allocations.push({
      strategyId: s.id,
      name: s.name,
      state: "credited",
      usd: shareUsd,
      parts: [{ ...part, status: buys ? "bought" : "scheduled" }],
      pickup: false,
      minDepositUsd: s.minDepositUsd,
    });
  }
  db.splits[dep.id] = { depositId: dep.id, strategies: allocations };
  dep.summary = seed.depositSummaryOf(db.splits[dep.id]);
  return dep;
});
route("GET", "/deposits/:id/split", ({ params }) => {
  const d = find(db.deposits, params.id as string, "Deposit");
  const moves = activity && db.bridges.filter((op) => activity.move(op).depositIds.includes(d.id));
  return {
    ...(db.splits[d.id] ?? { depositId: d.id, strategies: [] }),
    moves: (moves ?? []).map(({ id, sourceChain, destChain }) => ({ id, sourceChain, destChain })),
  };
});

const cents = (n: number) => Math.round(n * 100) / 100;

/**
 * A test deposit on a wallet of a strategy with lanes, split as the server splits it (planDeposit): the landing lane's share and the
 * basket's cash share stay where it landed (all of it cash when the basket has no token there), every other lane's share is owed to
 * that lane. The strategy's state follows. `dust`: the deposit is under minDepositUsd: the same parts, set aside, nothing credited.
 */
function creditLanes(s: Strategy, landed: ChainKey, coin: "USDT" | "USDC", amount: bigint, usd: number, dust = false): DepositPart[] {
  const basket = db.baskets.find((b) => b.id === (withState(s).state.activeBasketId ?? ""));
  if (!basket) return [];
  const cash = cashBps(basket);
  // Moves between chains off: the whole deposit belongs to the lane it lands on (ADR 0011).
  const shares =
    s.laneTransfers === false ? [{ chain: landed, bps: 10_000 }] : laneShares(basket).map((x) => (x.chain === landed ? { ...x, bps: x.bps + cash } : x));
  if (cash > 0 && !shares.some((x) => x.chain === landed)) shares.push({ chain: landed, bps: cash });
  const scaled = (amount * BigInt(s.percentBps)) / 10_000n;
  const priced = (part: bigint) => (scaled === 0n ? 0 : cents((usd * Number((part * 1_000_000n) / scaled)) / 1e6));
  const parts: DepositPart[] = [];
  const laneOf = (chain: ChainKey) => {
    let lane = s.state.lanes.find((l) => l.chain === chain);
    if (!lane) s.state.lanes.push((lane = { chain, potUsd: 0, cashUsd: 0, inTransitUsd: 0, owed: [] }));
    return lane;
  };
  const tokensHere = (shares.find((x) => x.chain === landed)?.bps ?? 0) > cash;
  if (dust)
    return splitDeposit(scaled, shares, landed).map((p) => ({
      chain: p.chain,
      amount: p.amount.toString(),
      usd: priced(p.amount),
      status: "ignored" as const,
      reason: null,
      nextAt: null,
    }));
  for (const part of splitDeposit(scaled, shares, landed)) {
    if (part.chain === landed) {
      const kept = cash > 0 ? (tokensHere ? (scaled * BigInt(cash)) / 10_000n : part.amount) : 0n;
      const lane = laneOf(landed);
      const buy = priced(part.amount - kept);
      if (buy > 0) {
        lane.potUsd = cents((lane.potUsd ?? 0) + buy);
        parts.unshift({
          chain: landed,
          amount: (part.amount - kept).toString(),
          usd: buy,
          status: "scheduled",
          reason: s.state.waitingReason,
          nextAt: runTimes(s).nextRunAt,
        });
      }
      if (kept > 0n) {
        lane.cashUsd = cents((lane.cashUsd ?? 0) + priced(kept));
        parts.push({ chain: landed, amount: kept.toString(), usd: priced(kept), status: "cash", reason: null, nextAt: null });
      }
      continue;
    }
    const lane = laneOf(part.chain);
    const owed = lane.owed.find((o) => o.from.chain === landed && o.from.coin === coin);
    const add = priced(part.amount);
    const reason = owed?.reason ?? "Waits until moving it fits the fee limit";
    if (owed) owed.usd = cents(owed.usd + add);
    else lane.owed.push({ from: { chain: landed, coin }, toChain: part.chain, usd: add, minTransferUsd: 13.06, reason });
    parts.push({ chain: part.chain, amount: part.amount.toString(), usd: add, status: "held", reason, nextAt: null });
  }
  return parts;
}
route("GET", "/executions", ({ query: q }) =>
  paged(
    db.executions.filter(
      (e) =>
        (["status", "kind", "chain"] as const).every((k) => !q.get(k) || e[k] === q.get(k)) &&
        (!q.get("strategyId") || e.strategyId === q.get("strategyId")) &&
        (!q.get("walletId") || e.walletId === q.get("walletId")),
    ),
    q,
  ),
);
route("POST", "/executions/release-all", () => {
  const held = db.executions.filter((e) => e.status === "held");
  held.forEach((e) => ((e.status = "pending"), settle(e, "confirmed")));
  return { count: held.length };
});
route("POST", "/executions/cancel-held", () => {
  const held = db.executions.filter((e) => e.status === "held");
  held.forEach((e) => ((e.status = "cancelled"), emit({ type: "execution", execution: { ...e } })));
  return { count: held.length };
});
route("POST", "/executions/:id/:action", ({ params }) => {
  const e = find(db.executions, params.id, "Execution");
  if (params.action === "cancel") e.status = "cancelled";
  else {
    e.status = "pending";
    e.error = null;
    e.attempts += params.action === "retry" ? 1 : 0;
    settle(e, "confirmed");
  }
  emit({ type: "execution", execution: { ...e } });
  return e;
});

// Trading
route("POST", "/trade/quote", ({ body }) => {
  const w = find(db.wallets, body.walletId, "Wallet");
  return quote(w.chain, body.assetIn, body.assetOut, body.amountIn, body.slippageBps ?? 100);
});
route("POST", "/trade/execute", ({ body }) => {
  const w = find(db.wallets, body.walletId, "Wallet");
  const q = quote(w.chain, body.assetIn, body.assetOut, body.amountIn, body.slippageBps ?? 100);
  return newExecution({
    kind: "manual_buy",
    chain: w.chain,
    walletId: w.id,
    assetIn: body.assetIn,
    assetOut: body.assetOut,
    amountIn: body.amountIn,
    expectedOut: q.expectedOut,
    minOut: q.minOut,
    dex: q.dex,
    route: q.route,
    priceImpactBps: q.priceImpactBps,
    usdValue: q.usdValueIn,
  });
});

// Analytics, events, keys
const analyticsOf = (range: Analytics["range"]) => {
  const seeded = seed.buildAnalytics(range, db.strategies, db.baskets, db.tokens);
  return showcase ? showcaseAnalytics(seeded) : seeded;
};
route("GET", "/analytics/daily", (): AnalyticsDaily => {
  const none = { deposits: 0, depositsUsd: 0 };
  const days = new Map(empty ? [] : analyticsOf("all").daily.map((d) => [d.day, { ...d, ...none }]));
  for (const d of db.deposits.filter((x) => x.status !== "ignored" && !x.lane && (showcase || !x.simulated))) {
    const day = d.detectedAt.slice(0, 10);
    const row = days.get(day) ?? { day, buys: 0, volumeUsd: 0, feesUsd: 0, failed: 0, ...none };
    days.set(day, { ...row, deposits: row.deposits + 1, depositsUsd: row.depositsUsd + (d.usdValue ?? 0) });
  }
  return { mode: showcase ? "paper" : "live", days: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)) };
});
route("GET", "/analytics", ({ query: q }) => {
  const analytics = analyticsOf((q.get("range") as "7d") ?? "30d");
  // Nothing was ever bought on an empty account: zero days, no rate, like the server.
  const data = empty
    ? {
        ...analytics,
        daily: analytics.daily.map((d) => ({ ...d, buys: 0, volumeUsd: 0, feesUsd: 0, failed: 0 })),
        strategies: [],
        totals: { investedUsd: 0, currentValueUsd: null, pnlUsd: null, feesUsd: 0, successRate: null },
      }
    : analytics;
  if (FALSE_PRICE)
    for (const s of data.strategies)
      for (const [i, h] of s.holdings.entries()) if (h.token !== "cash") h.priceBasis = i === 0 ? "share" : i === 1 ? "last" : "market";
  return { ...data, includePaper: q.get("includePaper") !== "false" };
});
const scopeOf = (q: URLSearchParams) => PortfolioQuery.parse(Object.fromEntries(q));
route("GET", "/portfolio", ({ query: q }) => {
  const portfolio = buildMockPortfolio(strategyRecords(), basketRecords(), db.tokens, scopeOf(q));
  const gone = new Set(removed.strategies.map((s) => s.id));
  return { ...portfolio, strategies: portfolio.strategies.map((s) => (gone.has(s.id) ? { ...s, removed: true } : s)) };
});
route("GET", "/portfolio/asset", ({ query: q }) => buildMockAssetHistory(strategyRecords(), basketRecords(), db.tokens, q.get("id") ?? "", scopeOf(q)));
route("GET", "/events", ({ query: q }) => {
  const before = q.get("beforeId") ? Number(q.get("beforeId")) : Infinity;
  return page(
    db.events.filter((e) => e.id < before && (!q.get("level") || e.level === q.get("level")) && (!q.get("category") || e.category === q.get("category"))),
    q,
    100,
  );
});
function requireMasterPassword(password: unknown): void {
  if (!password) throw new MockHttpError(400, "password_required", "Enter the master password.");
  if (password === "wrong") throw new MockHttpError(401, "wrong_password", "That password is not correct.");
}
route("GET", "/api-keys", () => db.apiKeys);
route("POST", "/api-keys", ({ body }) => {
  if (body.scope === "full" || body.remote) requireMasterPassword(body.password);
  const bounds = withBounds(NO_KEY_BOUNDS, body.bounds ?? {});
  const key = {
    id: seed.newId("k"),
    name: body.name,
    scope: body.scope,
    createdAt: new Date().toISOString(),
    lastUsedAt: null,
    agentSeenAt: null,
    bounds,
    remote: body.remote ?? false,
  };
  db.apiKeys.unshift(key);
  if (key.remote) callsLater(key);
  return { ...key, secret: `acr_${seed.hex(48)}` };
});
route("PATCH", "/api-keys/:id", ({ params, body }) => {
  const key = db.apiKeys.find((k) => k.id === params.id);
  if (!key) throw new MockHttpError(404, "not_found", "API key not found");
  const bounds = withBounds(key.bounds, body.bounds);
  if ((key.scope === "full" || key.remote) && widensBounds(key.bounds, bounds)) requireMasterPassword(body.password);
  key.bounds = bounds;
  return key;
});
route("DELETE", "/api-keys/:id", ({ params }) => {
  db.apiKeys = db.apiKeys.filter((k) => k.id !== params.id);
  return { ok: true };
});

// ---------- Provider settings (Settings › Networks & keys) ----------
// Masked the way the server masks them: the panel never gets a saved value back. The CoinGecko key sits in the environment, which
// wins over the panel; saved changes wait for a restart, as on the real server. A key with "bad" in it is refused by its provider,
// and an RPC URL with "down" in it does not answer.
const PROVIDER_KEYS = {
  jupiter: {
    label: "Jupiter API key",
    purpose: "Solana swap quotes and routes. Without a key: one request every 2 s; with the free key: one a second.",
    freeTier: "Free tier available",
    getItAt: "https://portal.jup.ag",
    host: "api.jup.ag",
    applies: "now",
    unlocks: { role: "swaps", chains: ["solana"] },
  },
  uniswap: {
    label: "Uniswap Trading API key",
    purpose: "Ethereum and BNB Chain swap quotes from Uniswap's router. Quotes are read-only until the Uniswap venue is turned on in Settings.",
    freeTier: "Free developer key",
    getItAt: "https://developers.uniswap.org/dashboard",
    host: "trade-api.gateway.uniswap.org",
    applies: "now",
    unlocks: { role: "swaps", chains: ["ethereum", "bsc"] },
    venue: "uniswapApi",
  },
  kyber: {
    label: "KyberSwap API key",
    purpose: "Ethereum and BNB Chain quotes from KyberSwap's aggregator. Without a key the public host answers about three requests a second.",
    freeTier: "Key on request",
    getItAt: "https://docs.kyberswap.com/developer-guide/start-here/rate-limits-and-client-id",
    host: "api.kyberswap.com",
    applies: "restart",
    unlocks: { role: "swaps", chains: ["ethereum", "bsc"] },
  },
  relay: {
    label: "Relay API key",
    purpose: "Moves USDT/USDC between a strategy's own chains. Without a key Relay slows them from 2027-01-09 and stops them on 2027-02-23.",
    freeTier: "Free key, self-serve",
    getItAt: "https://dashboard.relay.link",
    host: "api.relay.link",
    applies: "now",
    unlocks: { role: "transfers", chains: ["ethereum", "bsc", "solana"] },
  },
  pyth: {
    label: "Pyth (Hermes) API key",
    purpose: "A second reference price for tokenized stocks, besides the issuer's.",
    freeTier: "Key on request",
    getItAt: "https://docs.pyth.network/price-feeds",
    host: "hermes",
    applies: "restart",
    unlocks: { role: "prices", chains: [] },
  },
  coingecko: {
    label: "CoinGecko demo key",
    purpose: "Market-cap ranking and prices (market cap, 24h volume and change) of the top 1000 coins; works without a key, a key makes it steadier.",
    freeTier: "Free demo key",
    getItAt: "https://www.coingecko.com/en/api",
    host: "coingecko",
    applies: "restart",
    unlocks: { role: "ranking", chains: [] },
  },
};
type ProviderKeyId = keyof typeof PROVIDER_KEYS;
const providerKeyIds = Object.keys(PROVIDER_KEYS) as ProviderKeyId[];
const providerEnv: Partial<Record<ProviderKeyId, string>> = { coingecko: "cg-demo-env-7f3a" };
// RPC lists live in the data sources (settings.sources.rpc), as on the server: Connections and Data sources share them.
const providerSaved = { keys: (flags.has("nodes-ok") ? { relay: "relay-demo-key-4c1d" } : {}) as Partial<Record<ProviderKeyId, string>> };
// Jupiter, Uniswap and Relay keys apply at once (the drivers are rebuilt, the Relay client takes the key); Kyber, Pyth and CoinGecko wait for a restart, as on the server.
const restartKeys = () => JSON.stringify([providerSaved.keys.kyber, providerSaved.keys.pyth, providerSaved.keys.coingecko]);
const providerAtStart = restartKeys();

const maskKey = (key: string) => (key.length <= 8 ? "••••" : `••••${key.slice(-4)}`);
function maskUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}${u.pathname.length > 1 || u.search.length > 0 ? "/••••" : ""}`;
  } catch {
    return "••••";
  }
}
const validRpcUrl = (url: string) => /^(https?|wss):\/\/[^\s/]+/.test(url);
const rpcEnvName = (chain: string) => `DIVERSIFY_RPC_${chain.toUpperCase().replace("-", "_")}`;
const providerChains = () => db.chains.filter((c) => c.enabled && c.kind !== "mock");
const ownRpc = (chain: string): string[] => db.settings.sources.rpc[chain as ChainKey] ?? [];
const rpcUrlsOf = (chain: string) => {
  const own = ownRpc(chain);
  const host = DEFAULT_RPC_HOST[chain];
  return own.length ? own : host ? [`https://${host}`] : [];
};

function providerView() {
  const rpc = providerChains().map((c) => {
    const saved = ownRpc(c.key);
    const urls = rpcUrlsOf(c.key);
    return {
      id: `rpc:${c.key}`,
      kind: "rpc" as const,
      label: `${c.name} RPC endpoints`,
      purpose: "Balances, deposits, sending and confirming. Several endpoints: when one rate-limits or refuses, the next is used.",
      source: saved.length ? ("panel" as const) : urls.length ? ("default" as const) : ("none" as const),
      values: urls.map(maskUrl),
      required: true,
      freeTier: "Public endpoints work (rate-limited); free tiers of RPC providers are steadier",
      getItAt: "Any Solana/EVM RPC provider of your choice",
      effect: rpcEnvName(c.key),
      applies: "now" as const,
    };
  });
  const keys = providerKeyIds.map((id) => {
    const value = providerEnv[id] ?? providerSaved.keys[id];
    const { label, purpose, freeTier, getItAt, applies, unlocks, ...rest } = PROVIDER_KEYS[id];
    return {
      id,
      kind: "key" as const,
      label,
      purpose,
      source: providerEnv[id] ? ("env" as const) : value ? ("panel" as const) : ("none" as const),
      values: value ? [maskKey(value)] : [],
      required: false,
      freeTier,
      getItAt,
      effect: `DIVERSIFY_${id.toUpperCase()}_API_KEY`,
      applies,
      unlocks,
      ...("venue" in rest ? { venue: rest.venue } : {}),
    };
  });
  return { items: [...rpc, ...keys], restartRequired: restartKeys() !== providerAtStart };
}

route("GET", "/providers", () => providerView());
route("PUT", "/providers", ({ body }) => {
  for (const [chain, urls] of Object.entries<string[]>(body.rpc ?? {})) {
    if (!Object.hasOwn(CHAINS, chain) || chain === "mock") throw new MockHttpError(400, "bad_chain", `Unknown chain ${chain}`);
    if (urls.some((u) => !validRpcUrl(u))) throw new MockHttpError(400, "bad_url", "An RPC endpoint must be an http(s) or wss URL");
    if (urls.length) db.settings.sources.rpc[chain as ChainKey] = urls.map((u) => u.trim());
    else delete db.settings.sources.rpc[chain as ChainKey];
  }
  syncRpcHosts();
  for (const id of Object.keys(body.keys ?? {})) {
    if (!providerKeyIds.some((k) => k === id)) throw new MockHttpError(400, "bad_provider", `Unknown provider ${id}`);
  }
  for (const id of providerKeyIds) {
    const value = body.keys && id in body.keys ? body.keys[id] : body[`${id}ApiKey`];
    if (value === null) delete providerSaved.keys[id];
    else if (typeof value === "string" && value.trim()) providerSaved.keys[id] = value.trim();
  }
  return providerView();
});
route("POST", "/providers/test", ({ body }) => {
  const id = String(body.id);
  const value = typeof body.value === "string" ? body.value : undefined;
  const works = (target: string, seed: string) => ({ target, ok: true, latencyMs: 38 + (seed.length % 9) * 21, message: "OK" });
  if (id.startsWith("rpc:")) {
    const chain = id.slice("rpc:".length);
    if (!providerChains().some((c) => c.key === chain)) throw new MockHttpError(400, "bad_chain", `Unknown chain ${chain}`);
    if (value !== undefined && !validRpcUrl(value)) throw new MockHttpError(400, "bad_url", "An RPC endpoint must be an http(s) URL");
    const results = (value !== undefined ? [value] : rpcUrlsOf(chain)).map((url) =>
      /down/i.test(url) ? { target: maskUrl(url), ok: false, latencyMs: null, message: "fetch failed" } : works(maskUrl(url), url),
    );
    return { id, ok: results.length > 0 && results.every((r) => r.ok), results };
  }
  const known = providerKeyIds.find((k) => k === id);
  if (!known) throw new MockHttpError(400, "bad_provider", `Unknown provider ${id}`);
  const key = value ?? providerEnv[known] ?? providerSaved.keys[known];
  if (!key) throw new MockHttpError(400, "not_set", `${PROVIDER_KEYS[known].label} is not set`);
  const target = PROVIDER_KEYS[known].host;
  const result = /bad/i.test(key) ? { target, ok: false, latencyMs: 61, message: "HTTP 401 (the key is refused)" } : works(target, key);
  return { id, ok: result.ok, results: [result] };
});

// Gas, keys and recovery phrase
const WORDS =
  "abandon ability able about above absent absorb abstract absurd abuse access accident account accuse achieve acid acoustic acquire across act action actor actress actual adapt add addict address adjust admit adult advance advice aerobic affair afford afraid again age agent agree ahead aim air airport aisle alarm album alcohol alert alien all alley allow almost alone alpha already also alter always amateur amazing among amount amused analyst anchor ancient anger angle angry animal ankle announce annual another answer antenna antique anxiety any apart apology appear apple approve april arch arctic area arena argue arm armed armor army around arrange arrest arrive arrow art artefact artist artwork ask aspect assault asset assist assume asthma athlete atom attack attend attitude attract auction audit august aunt author auto autumn average avocado avoid awake aware away awesome awful awkward axis".split(
    " ",
  );
let phrase: string[] = [];
const makePhrase = (n: number) => Array.from({ length: n }, (_, i) => WORDS[(i * 7 + Math.floor(Math.random() * 40)) % WORDS.length] as string);
route("GET", "/wallets/:id/gas", ({ params }) => {
  const w = find(db.wallets, params.id, "Wallet");
  if (!w.hasKey) throw new MockHttpError(400, "watch_only", "Watch-only wallets have no gas status.");
  const gas = showcase ? showcaseGas(w) : seed.buildGas(w.id);
  // ?mock=lowgas: every wallet is short of its chain's coin, to see the fee warnings (0.004 SOL on Solana).
  // ?mock=small: the BNB Chain lane has no BNB at all; with `gas` it has enough.
  if (flags.has("small") && !flags.has("gas") && w.id === "w_lane_bsc") return { ...gas, native: "0", runway: 0, low: true };
  return flags.has("lowgas") ? { ...gas, native: w.chain === "solana" ? "4030000" : "1000000000000", runway: 1, low: true } : gas;
});
// Dev data: one swap's fee per chain at each level; an EVM token buy approves first (about a third of a swap); 2.1x from a vault.
const SWAP_FEE_USD: Partial<Record<ChainKey, [number, number, number]>> = {
  ethereum: [0.31, 0.52, 0.9],
  bsc: [0.03, 0.05, 0.08],
  solana: [0.002, 0.004, 0.01],
};
route("GET", "/chains/:chain/buy-fee", ({ params, query }) => {
  const chain = params.chain as ChainKey;
  if (!(chain in CHAINS)) throw new MockHttpError(400, "bad_request", "Unknown chain");
  const walletId = query.get("walletId");
  const w = walletId ? find(db.wallets, walletId, "Wallet") : null;
  const vault = w?.keySource === "contract" ? 2.1 : 1;
  const approval = CHAINS[chain].kind === "solana" ? 0 : 1 / 3;
  const [economy, standard, fast] = SWAP_FEE_USD[chain] ?? [0.02, 0.03, 0.05];
  const levels = (k: number) => ({
    economy: +(economy * k * vault).toFixed(6),
    standard: +(standard * k * vault).toFixed(6),
    fast: +(fast * k * vault).toFixed(6),
  });
  return { token: levels(1 + approval), native: levels(1) };
});
route("POST", "/wallets/:id/reveal", ({ params, body }) => {
  const w = find(db.wallets, params.id, "Wallet");
  if (body.password === "wrong") throw new MockHttpError(401, "wrong_password", "That password is not correct.");
  return CHAINS[w.chain].kind === "solana"
    ? { privateKey: `${seed.hex(10)}3xKq${seed.hex(20)}`.replace(/[0-9a-f]{4}/g, "Zq7K"), format: "base58" }
    : { privateKey: `0x${seed.hex(64)}`, format: "hex" };
});
/** Synthetic passkeys for ?mock=passkeys (ids are made-up base64url, not real credentials). */
let passkeys = flags.has("passkeys")
  ? [
      {
        id: "mK3vT9qXc1Yb7LpA2dZr",
        name: "YubiKey",
        rpId: "localhost",
        createdAt: "2026-11-12T09:30:00.000Z",
        lastUsedAt: "2026-12-12T18:05:00.000Z",
        usableHere: true,
      },
      { id: "Qw8nR2sJf5Hk0UeV4xTa", name: "YubiKey", rpId: "localhost", createdAt: "2026-11-20T14:10:00.000Z", lastUsedAt: null, usableHere: true },
      {
        id: "Zp6cL1mWy3Gd9NoB8vEs",
        name: "MacBook Pro Touch ID in the home office, second floor desk by the window",
        rpId: "panel.example.org",
        createdAt: "2026-10-02T08:00:00.000Z",
        lastUsedAt: "2026-10-30T21:45:00.000Z",
        usableHere: false,
      },
    ]
  : [];

route("POST", "/vault/seed", ({ body }) => {
  phrase = body.mode === "import" ? String(body.mnemonic).split(/\s+/) : makePhrase(body.words ?? 24);
  db.vault.hasSeed = true;
  db.vault.seedBackedUp = false;
  return { mnemonic: phrase.join(" ") };
});
route("POST", "/vault/seed/reveal", ({ body }) => {
  if (body.password === "wrong") throw new MockHttpError(401, "wrong_password", "That password is not correct.");
  if (phrase.length === 0) phrase = makePhrase(24);
  return { mnemonic: phrase.join(" ") };
});
route("POST", "/vault/seed/confirm-backup", () => {
  db.vault.seedBackedUp = true;
  return db.vault;
});
route("POST", "/vault/password", ({ body }) => {
  if (body.current === "wrong") throw new MockHttpError(401, "wrong_password", "The current password is not correct.");
  passkeys = []; // as on the server: a new password drops every passkey
  return { ok: true };
});
route("GET", "/vault/passkeys", () => passkeys);
route("DELETE", "/vault/passkeys/:id", ({ params }) => {
  if (!passkeys.some((p) => p.id === params.id)) throw new MockHttpError(404, "not_found", "No such passkey.");
  passkeys = passkeys.filter((p) => p.id !== params.id);
  return passkeys;
});
route("POST", "/vault/backup", ({ body }) => {
  if (body.password === "wrong") throw new MockHttpError(401, "wrong_password", "That password is not correct.");
  const backup: VaultBackup = {
    format: VAULT_BACKUP_FORMAT,
    version: 1,
    createdAt: new Date().toISOString(),
    header: { kdf: "scrypt" },
    seed: seed.hex(64),
    wallets: [],
  };
  return backup;
});
route("POST", "/vault/restore", ({ body }) => {
  if (body.password === "wrong") throw new MockHttpError(401, "wrong_password", "That password does not open this backup.");
  return db.vault;
});

// Address book and Telegram
route("GET", "/address-book", () => db.addressBook);
/** Same checks as the server: a preset glyph and tone, or a PNG/JPEG/WebP of at most 12 KB whose bytes match its type. */
function mockDestinationIcon(raw: unknown): DestinationIcon | null {
  if (raw === undefined || raw === null) return null;
  const parsed = DestinationIcon.safeParse(raw);
  if (!parsed.success) throw new MockHttpError(400, "bad_request", "Invalid icon");
  const problem = parsed.data.kind === "image" ? destinationImageProblem(parsed.data.data) : null;
  if (problem === "too_large") throw new MockHttpError(400, "icon_too_large", "The picture is too large: at most 12 KB");
  if (problem) throw new MockHttpError(400, "bad_icon", "The picture must be a PNG, JPEG or WebP image");
  return parsed.data;
}
route("POST", "/address-book", ({ body }) => {
  const chain = body.chain as ChainKey;
  const address = CHAINS[chain].kind === "evm" ? String(body.address).toLowerCase() : String(body.address);
  if (db.addressBook.some((e) => e.chain === chain && e.address === address)) throw new MockHttpError(409, "duplicate", "Already in the address book");
  const icon = mockDestinationIcon(body.icon);
  const entry: AddressBookEntry = { id: seed.newId("a"), chain, address, label: body.label, createdAt: new Date().toISOString(), ...(icon ? { icon } : {}) };
  db.addressBook.push(entry);
  return entry;
});
route("PATCH", "/address-book/:id", ({ params, body }) => {
  const entry = find(db.addressBook, params.id, "Address");
  const icon = mockDestinationIcon(body.icon);
  const { icon: _old, ...rest } = entry;
  const next: AddressBookEntry = icon ? { ...rest, icon } : rest;
  db.addressBook = db.addressBook.map((e) => (e.id === entry.id ? next : e));
  return next;
});
route("DELETE", "/address-book/:id", ({ params }) => {
  const entry = find(db.addressBook, params.id, "Address");
  const users = db.strategies.filter(
    (s) => s.lifecycle !== "archived" && s.destination.mode === "forward" && s.destination.address.toLowerCase() === entry.address.toLowerCase(),
  );
  if (users.length) throw new MockHttpError(409, "in_use", `Strategies forward to it: ${users.map((s) => s.name).join(", ")}`);
  db.addressBook = db.addressBook.filter((e) => e.id !== entry.id);
  return { ok: true, cancelled: 0 };
});

let telegramTimer: ReturnType<typeof setTimeout> | undefined;
route("GET", "/integrations/telegram", () => db.telegram);
/** Demo bind link: the "owner" opens it a few seconds later. */
function mockBind() {
  const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();
  const code = Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"[b % 64]).join(
    "",
  );
  db.telegram = { ...db.telegram, bindExpiresAt: expiresAt };
  clearTimeout(telegramTimer);
  telegramTimer = setTimeout(
    () => (db.telegram = { ...db.telegram, status: "active", boundUserId: "100200300", boundUsername: db.telegram.ownerUsername, bindExpiresAt: null }),
    7000,
  );
  return { ...db.telegram, bind: { code, url: `https://t.me/${db.telegram.botUsername}?start=${code}`, expiresAt } };
}
route("PUT", "/integrations/telegram", ({ body }) => {
  if (body.password === "wrong") throw new MockHttpError(401, "wrong_password", "Wrong password");
  db.telegram = {
    ...db.telegram,
    configured: true,
    botUsername: "diversify_demo_bot",
    ownerUsername: String(body.ownerUsername).replace(/^@/, ""),
    status: "waiting_for_start",
    boundUserId: null,
    boundUsername: null,
    lastError: null,
    notifications: { ...db.telegram.notifications, ...body.notifications },
    avatar: "calm",
    avatarBackground: "dark",
  };
  return mockBind();
});
route("POST", "/integrations/telegram/rebind", ({ body }) => {
  if (body.password === "wrong") throw new MockHttpError(401, "wrong_password", "Wrong password");
  return mockBind();
});
// ?mock=tg-save-fails: the first change of a report is refused, the next goes through (a switch says so in its own row).
let reportSaveFails = flags.has("tg-save-fails");
route("PATCH", "/integrations/telegram", ({ body }) => {
  if (reportSaveFails) {
    reportSaveFails = false;
    throw new MockHttpError(503, "unavailable", "Couldn't save the report setting");
  }
  db.telegram = {
    ...db.telegram,
    ...(body.ownerUsername && { ownerUsername: String(body.ownerUsername).replace(/^@/, "") }),
    notifications: { ...db.telegram.notifications, ...body.notifications },
  };
  return db.telegram;
});
route("PUT", "/integrations/telegram/avatar", ({ body }) => {
  db.telegram = { ...db.telegram, avatar: body.avatar, avatarBackground: body.background };
  return db.telegram;
});
let botProfile = { name: "Diversify", about: "Buys and reports of my basket", description: "" };
route("GET", "/integrations/telegram/profile", () => botProfile);
route("PUT", "/integrations/telegram/profile", ({ body }) => (botProfile = { name: body.name, about: body.about, description: body.description }));
route("DELETE", "/integrations/telegram/avatar", () => {
  db.telegram = { ...db.telegram, avatar: null };
  return db.telegram;
});
route("DELETE", "/integrations/telegram", () => {
  clearTimeout(telegramTimer);
  db.telegram = seed.buildTelegram("off");
  return db.telegram;
});
route("POST", "/integrations/telegram/test", () => {
  if (db.telegram.status === "error") throw new MockHttpError(502, "telegram_error", "Telegram answered: 401 Unauthorized (bot token revoked).");
  return { ok: true };
});

// ---------- Install ----------

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const json = (data: unknown, status = 200) =>
  new Response(data === undefined ? null : JSON.stringify(data), {
    status: data === undefined && status === 200 ? 204 : status,
    headers: { "Content-Type": "application/json" },
  });

/** Colored discs with a letter, as data URLs, so icon rows look real in the mock. */
/**
 * The mock has no icon route. A chain's coin with a bundled mark gets a logo that fails to load, so the app falls back to
 * the mark as it does when the server cannot be reached; anything else gets a coloured initials badge.
 */
function mockIcon(chain: ChainKey, asset: string): string {
  // The small demo catalog omits some of the networks' built-in deposit tokens.
  const stable = CHAIN_STABLES[chain].find((s) => s.address === asset);
  const symbol = asset === NATIVE ? CHAINS[chain].nativeSymbol : (stable?.symbol ?? tokenOf(chain, asset)?.symbol ?? "?");
  // "no-logo": the server has no icon for it, so the initials show.
  if (tokenOf(chain, asset)?.tags.includes("no-logo") || (asset === NATIVE && fallbackIconLoader(symbol))) return "data:,";
  const mark = mockMark(asset, symbol);
  if (mark) return mark;
  let hash = 0;
  for (const c of asset) hash = (hash * 31 + c.charCodeAt(0)) | 0;
  const hue = 215 + (Math.abs(hash) % 50) - 20;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><circle cx="24" cy="24" r="24" fill="hsl(${hue} 55% 42%)"/><text x="24" y="30" text-anchor="middle" font-family="Inter,Arial,sans-serif" font-weight="600" font-size="17" fill="#fff">${iconInitials(symbol)}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export function installMock() {
  // The pictures show real marks: the icons are asked for as in the real panel, and scripts/capture-screens.mjs answers.
  if (!showcase) setTokenIconResolver(mockIcon);
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, window.location.origin);
    if (!url.pathname.startsWith("/api/")) return realFetch(input, init);
    const path = url.pathname.slice(4);
    const method = (init?.method ?? "GET").toUpperCase();
    await delay(140 + Math.random() * 220);
    try {
      if (flags.has("error") && !path.startsWith("/auth") && !path.startsWith("/vault"))
        throw new MockHttpError(500, "internal", "Mock server error: the database is unreachable.");
      for (const r of routes) {
        if (r.method !== method) continue;
        const m = r.re.exec(path);
        if (!m) continue;
        const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1] ?? "")]));
        const body = typeof init?.body === "string" && init.body ? (JSON.parse(init.body) as Json) : {};
        return json(structuredClone(r.handler({ params, query: url.searchParams, body })));
      }
      throw new MockHttpError(404, "not_found", `No mock for ${method} ${path}`);
    } catch (err) {
      if (err instanceof MockHttpError) return json({ error: err.code, message: err.message, ...(err.about && { about: err.about }) }, err.status);
      return json({ error: "mock_error", message: err instanceof Error ? err.message : "Mock failure" }, 500);
    }
  };
  window.EventSource = MockEventSource as unknown as typeof EventSource;
  // Lets a browser check or a test send what the server would push.
  (window as unknown as { __mockEmit: typeof emit }).__mockEmit = emit;
  console.info("[diversify] mock API enabled", [...flags]);
}
