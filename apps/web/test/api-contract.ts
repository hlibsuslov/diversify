/**
 * Every route the dev mock answers, with the schema the server declares for its 200 response (`schema.response[200]`
 * in apps/server/src/api). This is the one place that maps a route to a schema: mock-contract.test.ts fails when the
 * mock answers a route that is missing here, when an entry here no longer matches the server's declaration, and when a
 * mock response does not encode with the schema.
 */
import {
  AvailabilityCheck,
  AvailabilityCheckRequest,
  ActivityFeedPage,
  HistoryNames,
  HistorySettings,
  ActivityTrace,
  AddressBookCreate,
  AddressBookEntry,
  AddressBookIconUpdate,
  Analytics,
  AnalyticsDaily,
  ApiKey,
  ApiKeyBoundsChange,
  AssetCatalog,
  AssetRepresentationGroup,
  ApiKeyCreate,
  ApiKeyCreated,
  AuthAdmin,
  AuthChallenge,
  AuthChallengeRequest,
  AuthLinkChallengeRequest,
  AuthLinkRequest,
  AuthSession,
  ConnectInfo,
  DeviceLoginRequest,
  DeviceWaiting,
  HostedInvite,
  HostedInvited,
  PublicDoor,
  AuthPasswordIfNeeded,
  AuthVerifyRequest,
  Balance,
  Basket,
  BasketChange,
  BasketInput,
  BatchPreview,
  BooksReport,
  REPAIR_CONFIRMATION,
  RepairRequest,
  RepairResult,
  BridgeCapabilities,
  BridgeOp,
  BridgeOpList,
  BridgeOpApprove,
  BridgeOpResolve,
  DepositSplit,
  BuyFee,
  ConvertExecuteRequest,
  ConvertPreview,
  ConvertRequest,
  ConvertResult,
  CloseTokenAccounts,
  CloseTokenAccountsResult,
  CrossChainPreview,
  CrossChainPreviewRequest,
  LanePreview,
  LanePreviewRequest,
  LiquidityAnswer,
  LiquidityRequest,
  Placement,
  PlacementRequest,
  CrossChainSettingsPatch,
  ReclaimRentSettings,
  KeySendChange,
  Deposit,
  EventEntry,
  Execution,
  FundingSource,
  GasStatus,
  KillSwitchChange,
  LIVE_CONFIRM_PHRASE,
  ManualTrade,
  MarketStatus,
  NATIVE,
  Overview,
  Portfolio,
  PortfolioAssetHistory,
  PasswordChange,
  PasswordConfirm,
  QuoteRequest,
  QuoteView,
  RevealedKey,
  RpcTestRequest,
  RpcTestResult,
  SeedCreate,
  SeedPhrase,
  Session,
  Settings,
  SettingsPatch,
  SimulateDeposit,
  SourcesPatch,
  SplitPreview,
  SplitPreviewRequest,
  Strategy,
  StrategyFund,
  StrategyFundResult,
  StrategyCreate,
  StrategyInput,
  PricingPolicyApply,
  PricingPolicyApplyResult,
  PrimaryWallet,
  PrimaryWallets,
  ProviderStatus,
  TransferRequest,
  ProviderSettingsUpdate,
  ProviderSettingsView,
  ProviderTestRequest,
  ProviderTestResult,
  StrategyClosePreview,
  StrategyCloseResult,
  StrategyReadiness,
  TelegramAvatarSet,
  TelegramPatch,
  TelegramProfile,
  TelegramSetup,
  TelegramSetupResult,
  TelegramStatus,
  Token,
  TokenAccounts,
  TokenImport,
  TokenPage,
  Watchlist,
  TokenPatch,
  TradingModeChange,
  VaultBackup,
  VaultPassword,
  VaultRestore,
  VaultStatus,
  Wallet,
  WalletCreate,
  WalletResiduals,
  WalletRemove,
  WalletUpdate,
  Withdraw,
  WithdrawEstimate,
  WithdrawEstimateQuery,
  ErrorReport,
  SendGroup,
  SendGroupEstimate,
  SendGroupEstimateRequest,
  SendGroupRequest,
} from "@diversify/shared";
import { z } from "zod";
import { LANE_STUCK_PAID_TX } from "../src/dev/mock-data.ts";
import type { MockCall } from "./mock-api.ts";

// The server defines these next to its routes rather than in @diversify/shared.
const Ok = z.object({ ok: z.literal(true) });
const Page = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), total: z.number() });
const Count = z.object({ count: z.number() });

/** The mock's seeded data, read through the mock itself, to build requests that point at things that exist. */
export interface Seed {
  wallets: Wallet[];
  strategies: Strategy[];
  baskets: Basket[];
  book: AddressBookEntry[];
  executions: Execution[];
  tokens: Token[];
  feed: ActivityFeedPage;
}

export interface Sample {
  path: string;
  body?: unknown;
}

export interface RouteContract {
  /** The server's `schema.response[200]` as written in its source; the test reads the source to check it. */
  declared: string;
  /** That schema, rebuilt from @diversify/shared. */
  schema: z.ZodType;
  /** The server routes this mock route stands for, when they are not "<method> /api<path>". */
  server?: readonly string[];
  /** The query a GET needs to answer at all. */
  read?: string;
  /** The schema the server validates the request body with; every sample body must pass it. */
  input?: z.ZodType;
  /** Requests to send to a fresh mock, in order. Several when the response shape depends on the request. */
  samples: (seed: Seed, call: MockCall) => Sample[] | Promise<Sample[]>;
  /** Set when the mock refuses the route on purpose: the reason. Its answer must then be an error body. */
  refuses?: string;
  /** First-load mock flags the samples need (for example a seeded list to delete from). */
  flags?: readonly string[];
}

/** The server's PasskeyView list (routes-passkeys.ts keeps it local, not in @diversify/shared). */
const PasskeyList = z.array(
  z.object({ id: z.string(), name: z.string(), rpId: z.string(), createdAt: z.string(), lastUsedAt: z.string().nullable(), usableHere: z.boolean() }),
);

const EVM_ADDRESS = "0x1111111111111111111111111111111111111111";
const PASSWORD = "correct horse battery staple";
const SIGNATURE = `0x${"ab".repeat(65)}`;

function pick<T>(items: readonly T[], what: string, test: (item: T) => boolean = () => true): T {
  const item = items.find(test);
  if (item === undefined) throw new Error(`The mock seed has no ${what}`);
  return item;
}

/** A funded Ethereum wallet's USDC, what it converts, and the token it converts it into (a token that isn't the input). */
async function convertSetup(s: Seed, call: MockCall) {
  const w = keyWallet(s);
  const residuals = (await call("GET", `/wallets/${w.id}/residuals`)).body as WalletResiduals;
  const input = pick(residuals.assets, "free token to convert", (a) => a.asset !== NATIVE && BigInt(a.free) > 0n);
  const target = pick(s.tokens, "token to convert into", (t) => t.chain === "ethereum" && t.address !== input.asset);
  return { w, input, target, book: pick(s.book, "Ethereum address book entry", (e) => e.chain === w.chain) };
}

const solanaWallet = (s: Seed) => pick(s.wallets, "Solana wallet with a key", (w) => w.chain === "solana" && w.hasKey);
const keyWallet = (s: Seed) => pick(s.wallets, "Ethereum wallet with a key", (w) => w.chain === "ethereum" && w.hasKey);
const fundedStrategy = (s: Seed) => pick(s.strategies, "strategy with money in its pot", (st) => (st.state.potUsd ?? 0) > 0);
/** A token and the coin of the sender, all that is free of each, to a saved address. */
const groupSend = (s: Seed) => {
  const w = keyWallet(s);
  const to = pick(s.book, "Ethereum address book entry", (e) => e.chain === w.chain).address;
  const items = [ethToken(s).address, NATIVE].map((asset) => ({ asset, amount: "max" }));
  return { walletId: w.id, to, items, groupId: "contract-group", confirm: true };
};

const ethToken = (s: Seed) => pick(s.tokens, "Ethereum token", (t) => t.chain === "ethereum");
const strategyInput = (s: Strategy) => StrategyInput.parse(s);
const basketInput = (b: Basket) => BasketInput.parse(b);

export const ROUTES: Record<string, RouteContract> = {
  // ---------- auth (routes-admin.ts) ----------
  "GET /auth/session": { declared: "Session", schema: Session, samples: () => [{ path: "/auth/session" }] },
  "GET /auth/admins": { declared: "z.array(AuthAdmin)", schema: z.array(AuthAdmin), samples: () => [{ path: "/auth/admins" }] },
  "POST /auth/link/challenge": {
    declared: "AuthChallenge",
    schema: AuthChallenge,
    input: AuthLinkChallengeRequest,
    samples: () => [{ path: "/auth/link/challenge", body: { kind: "evm", address: EVM_ADDRESS, password: PASSWORD } }],
  },
  "POST /auth/link/verify": {
    declared: "z.array(AuthAdmin)",
    schema: z.array(AuthAdmin),
    input: AuthLinkRequest,
    samples: () => [{ path: "/auth/link/verify", body: { kind: "evm", address: EVM_ADDRESS, message: "Link", signature: SIGNATURE } }],
  },
  "DELETE /auth/admins/:kind/:address": {
    declared: "z.array(AuthAdmin)",
    schema: z.array(AuthAdmin),
    input: AuthPasswordIfNeeded,
    samples: async (_s, call) => {
      await call("POST", "/auth/link/verify", { kind: "evm", address: EVM_ADDRESS, message: "Link", signature: SIGNATURE });
      return [{ path: `/auth/admins/evm/${EVM_ADDRESS}`, body: { password: PASSWORD } }];
    },
  },
  "POST /auth/device/lookup": {
    declared: "DeviceLoginRequest",
    schema: DeviceLoginRequest,
    samples: () => [
      { path: "/auth/device/lookup", body: { userCode: "BCDF-GHJK" } },
      { path: "/auth/device/lookup", body: { userCode: "KLMN-PQRS" } },
    ],
  },
  "POST /auth/device/approve": {
    declared: "Ok",
    schema: Ok,
    samples: () => [{ path: "/auth/device/approve", body: { userCode: "BCDF-GHJK", password: PASSWORD } }],
  },
  "GET /auth/device/waiting": { declared: "DeviceWaiting", schema: DeviceWaiting, samples: () => [{ path: "/auth/device/waiting" }] },
  "GET /auth/device/connect-info": { declared: "ConnectInfo", schema: ConnectInfo, samples: () => [{ path: "/auth/device/connect-info" }] },
  "GET /auth/device/door": { declared: "PublicDoor", schema: PublicDoor, samples: () => [{ path: "/auth/device/door" }] },
  "POST /auth/device/invite": {
    declared: "HostedInvited",
    schema: HostedInvited,
    input: HostedInvite,
    samples: () => [
      {
        path: "/auth/device/invite",
        body: { client: "chatgpt", key: { name: "ChatGPT", scope: "read", bounds: { expiresAt: "2099-01-01T00:00:00.000Z" } }, password: PASSWORD },
      },
    ],
  },
  "GET /auth/sessions": { declared: "z.array(AuthSession)", schema: z.array(AuthSession), samples: () => [{ path: "/auth/sessions" }] },
  "DELETE /auth/sessions/:id": {
    declared: "z.array(AuthSession)",
    schema: z.array(AuthSession),
    input: AuthPasswordIfNeeded,
    samples: () => [{ path: "/auth/sessions/mock-session-1" }],
  },
  "DELETE /auth/sessions": {
    declared: "z.array(AuthSession)",
    schema: z.array(AuthSession),
    input: AuthPasswordIfNeeded,
    samples: () => [{ path: "/auth/sessions", body: { password: PASSWORD } }],
  },
  "POST /auth/challenge": {
    declared: "AuthChallenge",
    schema: AuthChallenge,
    input: AuthChallengeRequest,
    samples: () => [{ path: "/auth/challenge", body: { kind: "evm", address: EVM_ADDRESS } }],
  },
  "POST /auth/verify": {
    declared: "Session",
    schema: Session,
    input: AuthVerifyRequest,
    samples: () => [{ path: "/auth/verify", body: { kind: "evm", address: EVM_ADDRESS, message: "Sign in", signature: SIGNATURE } }],
  },
  "POST /auth/logout": { declared: "Ok", schema: Ok, samples: () => [{ path: "/auth/logout", body: {} }] },

  // ---------- vault and recovery phrase (routes-keys.ts) ----------
  "GET /vault": { declared: "VaultStatus", schema: VaultStatus, samples: () => [{ path: "/vault" }] },
  "POST /vault/init": {
    declared: "VaultStatus",
    schema: VaultStatus,
    input: VaultPassword,
    samples: () => [{ path: "/vault/init", body: { password: PASSWORD } }],
  },
  "POST /vault/unlock": {
    declared: "VaultStatus",
    schema: VaultStatus,
    input: VaultPassword,
    samples: () => [{ path: "/vault/unlock", body: { password: PASSWORD } }],
  },
  "POST /vault/lock": { declared: "VaultStatus", schema: VaultStatus, samples: () => [{ path: "/vault/lock", body: {} }] },
  "POST /vault/seed": {
    declared: "SeedPhrase",
    schema: SeedPhrase,
    input: SeedCreate,
    samples: () => [
      { path: "/vault/seed", body: { mode: "generate", words: 12 } },
      { path: "/vault/seed", body: { mode: "import", mnemonic: "abandon ability able about above absent absorb abstract absurd abuse access accident" } },
    ],
  },
  "POST /vault/seed/reveal": {
    declared: "SeedPhrase",
    schema: SeedPhrase,
    input: PasswordConfirm,
    samples: () => [{ path: "/vault/seed/reveal", body: { password: PASSWORD } }],
  },
  "POST /vault/seed/confirm-backup": { declared: "VaultStatus", schema: VaultStatus, samples: () => [{ path: "/vault/seed/confirm-backup", body: {} }] },
  "POST /vault/password": {
    declared: "Ok",
    schema: Ok,
    input: PasswordChange,
    samples: () => [{ path: "/vault/password", body: { current: PASSWORD, next: `${PASSWORD} 2` } }],
  },
  "POST /vault/backup": {
    declared: "VaultBackup",
    schema: VaultBackup,
    input: PasswordConfirm,
    samples: () => [{ path: "/vault/backup", body: { password: PASSWORD } }],
  },
  "POST /vault/restore": {
    declared: "VaultStatus",
    schema: VaultStatus,
    input: VaultRestore,
    samples: async (_s, call) => {
      const backup = await call("POST", "/vault/backup", { password: PASSWORD });
      return [{ path: "/vault/restore", body: { backup: backup.body, password: PASSWORD } }];
    },
  },
  "GET /vault/passkeys": { declared: "PasskeyList", schema: PasskeyList, samples: () => [{ path: "/vault/passkeys" }] },
  "DELETE /vault/passkeys/:id": {
    declared: "PasskeyList",
    schema: PasskeyList,
    flags: ["passkeys"],
    samples: async (_s, call) => {
      const list = (await call("GET", "/vault/passkeys")).body as { id: string }[];
      return [{ path: `/vault/passkeys/${pick(list, "passkey").id}` }];
    },
  },

  // ---------- overview and settings (routes-admin.ts) ----------
  "GET /overview": { declared: "Overview", schema: Overview, samples: () => [{ path: "/overview" }] },
  "GET /diagnostics/books": { declared: "BooksReport", schema: BooksReport, flags: ["books"], samples: () => [{ path: "/diagnostics/books" }] },
  "POST /diagnostics/reconciliation/repair": {
    declared: "RepairResult",
    schema: RepairResult,
    input: RepairRequest,
    flags: ["books"],
    samples: () => [
      { path: "/diagnostics/reconciliation/repair", body: { executionIds: ["ex_unknown"], expiredVerified: ["ex_unknown"], confirm: REPAIR_CONFIRMATION } },
    ],
  },
  "POST /diagnostics/scan-gaps/:id/dismiss": {
    declared: "Ok",
    schema: Ok,
    flags: ["books"],
    samples: () => [{ path: "/diagnostics/scan-gaps/gap%3Aw_eth%3A140850000/dismiss", body: {} }],
  },
  "GET /diagnostics/providers": {
    declared: "z.array(ProviderStatus)",
    schema: z.array(ProviderStatus),
    flags: ["old-sources"],
    samples: () => [{ path: "/diagnostics/providers" }],
  },
  "GET /settings": { declared: "Settings", schema: Settings, samples: () => [{ path: "/settings" }] },
  "PATCH /settings": {
    declared: "Settings",
    schema: Settings,
    input: SettingsPatch,
    samples: () => [
      { path: "/settings", body: { maxDepositAgeSec: 3600, globalDailyCapUsd: 500, gasTopUp: { enabled: true, refillMultiple: 3 } } },
      // The default pricing policy of new strategies, changed on its own.
      { path: "/settings", body: { defaultPricingPolicy: "STRICT_MARKET_HOURS" } },
    ],
  },
  "PATCH /settings/sources": {
    declared: "Settings",
    schema: Settings,
    input: SourcesPatch,
    samples: () => [{ path: "/settings/sources", body: { rpc: { ethereum: ["https://rpc.example.org"] } } }],
  },
  "POST /settings/sources/rpc-test": {
    declared: "RpcTestResult",
    schema: RpcTestResult,
    input: RpcTestRequest,
    samples: () => [
      { path: "/settings/sources/rpc-test", body: { chain: "ethereum", url: "https://rpc.example.org" } },
      { path: "/settings/sources/rpc-test", body: { chain: "ethereum", url: "https://down.example.org" } },
    ],
  },
  "PATCH /settings/cross-chain": {
    declared: "Settings",
    schema: Settings,
    input: CrossChainSettingsPatch,
    samples: () => [
      { path: "/settings/cross-chain", body: { enabled: true, minGainPct: 2 } },
      { path: "/settings/cross-chain", body: { enabled: false } },
    ],
  },
  "PATCH /settings/history": {
    declared: "Settings",
    schema: Settings,
    input: HistorySettings,
    samples: () => [
      { path: "/settings/history", body: { onRemove: "erase" } },
      { path: "/settings/history", body: { onRemove: "keep" } },
    ],
  },
  "PATCH /settings/reclaim-rent": {
    declared: "Settings",
    schema: Settings,
    input: ReclaimRentSettings,
    samples: () => [
      { path: "/settings/reclaim-rent", body: { enabled: true } },
      { path: "/settings/reclaim-rent", body: { enabled: false } },
    ],
  },
  "PATCH /settings/key-sends": {
    declared: "Settings",
    schema: Settings,
    input: KeySendChange,
    samples: () => [
      { path: "/settings/key-sends", body: { dailyUsd: 100 } },
      { path: "/settings/key-sends", body: { dailyUsd: 900, password: "contract test password" } },
    ],
  },
  "PATCH /settings/key-buys": {
    declared: "Settings",
    schema: Settings,
    input: KeySendChange,
    samples: () => [
      { path: "/settings/key-buys", body: { dailyUsd: 100 } },
      { path: "/settings/key-buys", body: { dailyUsd: 900, password: "contract test password" } },
    ],
  },
  "POST /crosschain/preview": {
    declared: "CrossChainPreview",
    schema: CrossChainPreview,
    input: CrossChainPreviewRequest,
    samples: () => [
      { path: "/crosschain/preview", body: { sourceChain: "ethereum", amountUsd: 100, target: { underlying: "NVDA" } } },
      { path: "/crosschain/preview", body: { sourceChain: "solana", amountUsd: 25, target: { underlying: "TSLA" }, speed: "fast" } },
    ],
  },
  "POST /crosschain/lanes/preview": {
    declared: "LanePreview",
    schema: LanePreview,
    input: LanePreviewRequest,
    samples: () => [
      {
        path: "/crosschain/lanes/preview",
        body: {
          shares: [
            { chain: "solana", bps: 6_000 },
            { chain: "bsc", bps: 2_000 },
            { chain: "ethereum", bps: 2_000 },
          ],
          deposit: { chain: "solana", coin: "USDT", usd: 100 },
        },
      },
      {
        path: "/crosschain/lanes/preview",
        body: { shares: [{ chain: "ethereum", bps: 10_000 }], deposit: { chain: "bsc", coin: "USDC", usd: 2 }, maxFeePct: 0.3 },
      },
    ],
  },
  "GET /crosschain/capabilities": {
    declared: "BridgeCapabilities",
    schema: BridgeCapabilities,
    samples: () => [{ path: "/crosschain/capabilities" }],
  },
  "GET /crosschain/bridges": {
    declared: "BridgeOpList",
    schema: BridgeOpList,
    samples: () => [{ path: "/crosschain/bridges" }],
  },
  "GET /crosschain/bridges/:id": {
    declared: "BridgeOp",
    schema: BridgeOp,
    samples: () => [{ path: "/crosschain/bridges/br_stuck" }, { path: "/crosschain/bridges/br_flight" }],
  },
  // The stopped transfer of the seed is settled by the pending deposit the mock holds for it (mock-data.ts).
  "POST /crosschain/bridges/:id/resolve": {
    declared: "BridgeOp",
    schema: BridgeOp,
    input: BridgeOpResolve,
    samples: () => [
      { path: "/crosschain/bridges/br_stuck/resolve", body: { confirm: true, outcome: "arrived", amount: "59840000", txHash: LANE_STUCK_PAID_TX } },
    ],
  },
  "POST /crosschain/bridges/:id/resume": {
    declared: "BridgeOp",
    schema: BridgeOp,
    samples: () => [{ path: "/crosschain/bridges/br_stuck/resume" }],
  },
  // ADR 0005: the strategy's proposed lane transfer, approved once or declined ("Not now").
  "POST /crosschain/bridges/:id/approve": {
    declared: "BridgeOp",
    schema: BridgeOp,
    input: BridgeOpApprove,
    flags: ["proposal"],
    samples: () => [{ path: "/crosschain/bridges/br_proposal/approve", body: { planHash: "plan_br_proposal_0f3a9c71d2e84b65", confirm: true } }],
  },
  "POST /crosschain/bridges/:id/cancel": {
    declared: "BridgeOp",
    schema: BridgeOp,
    flags: ["proposal"],
    samples: () => [{ path: "/crosschain/bridges/br_proposal/cancel" }],
  },
  "POST /assets/placement": {
    declared: "Placement",
    schema: Placement,
    input: PlacementRequest,
    samples: () => [
      { path: "/assets/placement", body: { query: "NVDA", buyUsd: 10 } },
      { path: "/assets/placement", body: { query: "gold", buyUsd: 50, deposit: { chain: "solana", coin: "USDT" } } },
    ],
  },
  "POST /liquidity": {
    declared: "LiquidityAnswer",
    schema: LiquidityAnswer,
    input: LiquidityRequest,
    samples: (seed) => {
      const tokens = seed.tokens.slice(0, 6).map((t) => ({ chain: t.chain, address: t.address }));
      return [
        { path: "/liquidity", body: { tokens } },
        { path: "/liquidity", body: { tokens: tokens.map((t, i) => ({ ...t, buyUsd: 25 * (i + 1) })), check: false } },
        // Known to the mock with every grade: gold and a few ladders.
        { path: "/liquidity", body: { tokens: [{ chain: "ethereum", address: "0x68749665ff8d2d112fa859aa293f07a622782f38", buyUsd: 10 }] } },
      ];
    },
  },
  "POST /settings/trading-mode": {
    declared: "Settings",
    schema: Settings,
    input: TradingModeChange,
    samples: () => [
      { path: "/settings/trading-mode", body: { mode: "live", confirmPhrase: LIVE_CONFIRM_PHRASE } },
      { path: "/settings/trading-mode", body: { mode: "paper" } },
    ],
  },
  "POST /settings/kill-switch": {
    declared: "Settings",
    schema: Settings,
    input: KillSwitchChange,
    samples: () => [{ path: "/settings/kill-switch", body: { on: true, reason: "Contract test" } }],
  },

  // ---------- wallets (routes-trading.ts, routes-keys.ts, routes-gas.ts) ----------
  "GET /wallets": { declared: "z.array(Wallet)", schema: z.array(Wallet), samples: () => [{ path: "/wallets" }] },
  "POST /wallets": {
    declared: "Wallet",
    schema: Wallet,
    input: WalletCreate,
    samples: () => [
      { path: "/wallets", body: { mode: "derive", chain: "ethereum", label: "Derived" } },
      { path: "/wallets", body: { mode: "derive", chain: "solana", label: "Derived Solana" } },
      { path: "/wallets", body: { mode: "generate", chain: "bsc", label: "Standalone" } },
      { path: "/wallets", body: { mode: "watch", chain: "ethereum", label: "Watched", address: EVM_ADDRESS } },
    ],
  },
  "PATCH /wallets/:id": {
    declared: "Wallet",
    schema: Wallet,
    input: WalletUpdate,
    samples: (s) => [{ path: `/wallets/${keyWallet(s).id}`, body: { label: "Renamed", enabled: false } }],
  },
  "DELETE /wallets/:id": {
    declared: "Ok",
    schema: Ok,
    input: WalletRemove,
    samples: (s) => [{ path: `/wallets/${pick(s.wallets, "wallet no strategy uses", (w) => w.use?.strategies.length === 0).id}` }],
  },
  "GET /wallets/:id/balances": {
    declared: "z.array(Balance)",
    schema: z.array(Balance),
    samples: (s) => s.wallets.map((w) => ({ path: `/wallets/${w.id}/balances` })),
  },
  "GET /chains/:chain/buy-fee": {
    declared: "BuyFee",
    schema: BuyFee,
    samples: (s) => [
      { path: "/chains/ethereum/buy-fee" },
      { path: "/chains/solana/buy-fee" },
      ...s.wallets.map((w) => ({ path: `/chains/${w.chain}/buy-fee?walletId=${w.id}` })),
    ],
  },
  "GET /wallets/:id/gas": {
    declared: "GasStatus",
    schema: GasStatus,
    samples: (s) => s.wallets.filter((w) => w.hasKey).map((w) => ({ path: `/wallets/${w.id}/gas` })),
  },
  "POST /wallets/:id/reveal": {
    declared: "RevealedKey",
    schema: RevealedKey,
    input: PasswordConfirm,
    samples: (s) => s.wallets.filter((w) => w.hasKey).map((w) => ({ path: `/wallets/${w.id}/reveal`, body: { password: PASSWORD } })),
  },
  "POST /vaults/prepare": {
    declared: "VaultPrepared",
    schema: z.unknown(),
    refuses: "contract wallets need a browser wallet on a real chain",
    samples: () => [{ path: "/vaults/prepare", body: { chain: "ethereum", label: "Vault", owner: EVM_ADDRESS } }],
  },
  "POST /withdraw": {
    declared: "Execution",
    schema: Execution,
    input: Withdraw,
    samples: async (s, call) => {
      const w = keyWallet(s);
      const to = pick(s.book, "Ethereum address book entry", (e) => e.chain === w.chain).address;
      // All of the free coin: the balance minus what the strategies claim and what the fee needs (ADR 0006). More than that is
      // refused with 409 committed_funds, an error answer rather than a sample.
      const estimate = (await call("GET", `/wallets/${w.id}/withdraw-estimate?${new URLSearchParams({ asset: NATIVE, to })}`)).body as WithdrawEstimate;
      const coin = pick(((await call("GET", `/wallets/${w.id}/residuals`)).body as WalletResiduals).assets, "the coin's residual", (a) => a.asset === NATIVE);
      const freeCoin = BigInt(coin.free) - (BigInt(estimate.balance) - BigInt(estimate.max));
      if (freeCoin <= 0n) throw new Error("The mock seed's Ethereum wallet has no free coin beside the fee");
      return [
        { path: "/withdraw", body: { walletId: w.id, asset: NATIVE, amount: "10000000000000000", to, confirm: true } },
        { path: "/withdraw", body: { walletId: w.id, asset: NATIVE, amount: freeCoin.toString(), to, confirm: true } },
      ];
    },
  },
  "POST /withdraw/group/estimate": {
    declared: "SendGroupEstimate",
    schema: SendGroupEstimate,
    input: SendGroupEstimateRequest,
    samples: (s) => {
      const { walletId, to, items } = groupSend(s);
      return [
        { path: "/withdraw/group/estimate", body: { walletId, to, items } },
        // More of the coin than is free, and of a token than the wallet holds: refused by name in the answer.
        { path: "/withdraw/group/estimate", body: { walletId, to, items: items.map(({ asset }) => ({ asset, amount: `1${"0".repeat(30)}` })) } },
      ];
    },
  },
  "POST /withdraw/group": {
    declared: "SendGroup",
    schema: SendGroup,
    input: SendGroupRequest,
    samples: (s) => {
      const body = groupSend(s);
      // The same request again returns the same group.
      return [
        { path: "/withdraw/group", body },
        { path: "/withdraw/group", body },
      ];
    },
  },
  "GET /withdraw/group/:groupId": {
    declared: "SendGroup",
    schema: SendGroup,
    samples: async (s, call) => {
      const body = groupSend(s);
      await call("POST", "/withdraw/group", body);
      return [{ path: `/withdraw/group/${body.groupId}` }];
    },
  },
  "GET /wallets/:id/withdraw-estimate": {
    declared: "WithdrawEstimate",
    schema: WithdrawEstimate,
    samples: (s) => {
      const w = keyWallet(s);
      const to = pick(s.book, "Ethereum address book entry", (e) => e.chain === w.chain).address;
      const queries: Record<string, string>[] = [{ asset: NATIVE }, { asset: NATIVE, to }, { asset: ethToken(s).address, to }];
      for (const q of queries) WithdrawEstimateQuery.parse(q);
      return [
        ...queries.map((q) => ({ path: `/wallets/${w.id}/withdraw-estimate?${new URLSearchParams(q)}` })),
        ...s.wallets.filter((x) => x.hasKey && x.id !== w.id).map((x) => ({ path: `/wallets/${x.id}/withdraw-estimate?asset=${NATIVE}` })),
      ];
    },
  },
  "GET /wallets/:id/token-accounts": {
    declared: "TokenAccounts",
    schema: TokenAccounts,
    samples: (s) => [{ path: `/wallets/${solanaWallet(s).id}/token-accounts` }],
  },
  "POST /wallets/:id/close-token-accounts": {
    declared: "CloseTokenAccountsResult",
    schema: CloseTokenAccountsResult,
    input: CloseTokenAccounts,
    samples: async (s, call) => {
      const w = solanaWallet(s);
      const listed = await call("GET", `/wallets/${w.id}/token-accounts`);
      const closable = (listed.body as z.infer<typeof TokenAccounts>).accounts.filter((a) => a.closable);
      return [
        // One account, then everything that can still be closed; the same key again answers with the first call's result.
        { path: `/wallets/${w.id}/close-token-accounts`, body: { accounts: [closable[0]!.account], idempotencyKey: "contract-test-0001" } },
        { path: `/wallets/${w.id}/close-token-accounts`, body: { idempotencyKey: "contract-test-0002" } },
        { path: `/wallets/${w.id}/close-token-accounts`, body: { accounts: [closable[0]!.account], idempotencyKey: "contract-test-0001" } },
      ];
    },
  },

  // ---------- tokens (routes-trading.ts) ----------
  "GET /tokens": {
    declared: "TokenPage",
    schema: TokenPage,
    samples: () => [
      { path: "/tokens" },
      { path: "/tokens?chain=ethereum&sort=volume&dir=asc&limit=5" },
      { path: "/tokens?assetClass=stock&trusted=true" },
      { path: "/tokens?q=usd&verified=true&maxRisk=medium&offset=2" },
      // The basket's token picker: the closest matches first, what "Top 1000 only" hides, and its quick sections.
      { path: "/tokens?chain=bsc&q=nvidia&trusted=true&relevance=true&sort=liquidity&limit=50" },
      { path: "/tokens?chain=bsc&q=nvidia&untrusted=true&relevance=true&sort=liquidity&limit=50" },
      { path: "/tokens?chain=bsc&q=bnb&trusted=true&relevance=true&sort=rank&limit=50" },
      { path: "/tokens?chain=bsc&assetClass=stock&relevance=true&sort=liquidity&limit=50" },
      { path: "/tokens?chain=ethereum&stablecoin=true&sort=rank" },
      // The catalog's availability filters, which read each token's last tradability assessment.
      { path: "/tokens?assetClass=stock&issuer=ondo" },
      { path: "/tokens?availableToBuy=true&availableToSell=true" },
      { path: "/tokens?availableForUsd=50&tradingStatus=available_now" },
      { path: "/tokens?tradingStatus=not_checked&assetClass=stock&limit=5" },
    ],
  },
  "GET /assets/catalog": {
    declared: "AssetCatalog",
    schema: AssetCatalog,
    read: "?kind=etf",
    samples: () => [
      { path: "/assets/catalog?kind=stock" },
      { path: "/assets/catalog?kind=commodity&theme=gold&buyUsd=10" },
      { path: "/assets/catalog?kind=etf&theme=leveraged&buyUsd=10" },
      { path: "/assets/catalog?kind=etf" },
      { path: "/assets/catalog?kind=crypto&limit=5&offset=5" },
    ],
  },
  "GET /assets/representations": {
    declared: "z.array(AssetRepresentationGroup)",
    schema: z.array(AssetRepresentationGroup),
    samples: () => [
      { path: "/assets/representations?query=NVIDIA" },
      { path: "/assets/representations?query=TSLA" },
      { path: "/assets/representations?query=zzzz" },
    ],
  },
  "POST /tokens/import": {
    declared: "Token",
    schema: Token,
    input: TokenImport,
    samples: (s) => [
      { path: "/tokens/import", body: { chain: "ethereum", address: EVM_ADDRESS } },
      { path: "/tokens/import", body: { chain: "ethereum", address: ethToken(s).address } },
    ],
  },
  "GET /watchlist": { declared: "Watchlist", schema: Watchlist, samples: () => [{ path: "/watchlist" }] },
  "POST /watchlist": {
    declared: "Watchlist",
    schema: Watchlist,
    input: Watchlist,
    samples: (s) => [{ path: "/watchlist", body: { tokens: [{ chain: "ethereum", address: ethToken(s).address }] } }],
  },
  "DELETE /watchlist/:chain/:address": {
    declared: "Watchlist",
    schema: Watchlist,
    samples: (s) => [{ path: `/watchlist/ethereum/${ethToken(s).address}` }],
  },
  "POST /tokens/sync": {
    declared: "z.object({ added: z.number() })",
    schema: z.object({ added: z.number() }),
    samples: () => [{ path: "/tokens/sync", body: {} }],
  },
  "GET /tokens/:chain/:address": {
    declared: "Token",
    schema: Token,
    samples: (s) => s.tokens.map((t) => ({ path: `/tokens/${t.chain}/${encodeURIComponent(t.address)}` })),
  },
  "GET /tokens/:chain/:address/check": {
    declared: "AvailabilityCheck",
    schema: AvailabilityCheck,
    samples: (s) => s.tokens.slice(0, 5).map((t) => ({ path: `/tokens/${t.chain}/${encodeURIComponent(t.address)}/check?depth=full` })),
  },
  "POST /tokens/:chain/:address/check": {
    declared: "AvailabilityCheck",
    schema: AvailabilityCheck,
    input: AvailabilityCheckRequest,
    samples: (s) => (["quick", "full"] as const).map((depth) => ({ path: `/tokens/ethereum/${ethToken(s).address}/check`, body: { depth } })),
  },
  "PATCH /tokens/:chain/:address": {
    declared: "Token",
    schema: Token,
    input: TokenPatch,
    samples: (s) => [{ path: `/tokens/ethereum/${ethToken(s).address}`, body: { favorite: true, tags: ["watch"] } }],
  },
  "POST /tokens/:chain/:address/refresh": {
    declared: "Token",
    schema: Token,
    samples: async (s, call) => {
      // A token without market data yet: the refresh fills it in.
      const imported = await call("POST", "/tokens/import", { chain: "ethereum", address: EVM_ADDRESS });
      expectOk(imported.status);
      return [
        { path: `/tokens/ethereum/${ethToken(s).address}/refresh`, body: {} },
        { path: `/tokens/ethereum/${EVM_ADDRESS}/refresh`, body: {} },
      ];
    },
  },

  // ---------- baskets and strategies (routes-baskets.ts, routes-strategies.ts and what it registers) ----------
  "GET /baskets": { declared: "z.array(Basket)", schema: z.array(Basket), samples: () => [{ path: "/baskets" }] },
  "POST /baskets": {
    declared: "Basket",
    schema: Basket,
    input: BasketInput,
    samples: (s) => [{ path: "/baskets", body: { name: "Contract test", chain: "ethereum", items: [{ token: ethToken(s).address, weightBps: 10_000 }] } }],
  },
  "PUT /baskets/:id": {
    declared: "Basket",
    schema: Basket,
    input: BasketInput,
    samples: (s) => {
      const b = pick(s.baskets, "basket with two tokens", (x) => x.items.length >= 2);
      const [first, ...rest] = b.items;
      return [{ path: `/baskets/${b.id}`, body: { ...basketInput(b), items: [...rest, first] } }];
    },
  },
  "DELETE /baskets/:id": {
    declared: "Ok",
    schema: Ok,
    samples: async (s, call) => {
      const created = await call("POST", "/baskets", { name: "Unused", chain: "ethereum", items: [{ token: ethToken(s).address, weightBps: 10_000 }] });
      expectOk(created.status);
      return [{ path: `/baskets/${(created.body as Basket).id}` }];
    },
  },
  "GET /strategies": { declared: "z.array(Strategy)", schema: z.array(Strategy), samples: () => [{ path: "/strategies" }] },
  "POST /strategies": {
    declared: "Strategy",
    schema: Strategy,
    input: StrategyCreate,
    samples: (s) => s.strategies.map((st) => ({ path: "/strategies", body: { ...strategyInput(st), name: `${st.name} (copy)`, enabled: false } })),
  },
  "PUT /strategies/:id": {
    declared: "Strategy",
    schema: Strategy,
    input: StrategyInput,
    samples: async (s, call) => {
      // Attaching a wallet no strategy uses: a strategy with no deposits or trades yet moves to it.
      const spare = pick(s.wallets, "wallet no strategy uses", (w) => w.hasKey && w.keySource === "seed" && !s.strategies.some((st) => st.walletId === w.id));
      const fresh = pick(s.strategies, "strategy on the spare wallet's chain", (st) => st.chain === spare.chain);
      const made = await call("POST", "/strategies", { ...strategyInput(fresh), name: "No history yet", enabled: false });
      const moved = made.body as Strategy;
      return [
        ...s.strategies.map((st) => ({ path: `/strategies/${st.id}`, body: { ...strategyInput(st), name: `${st.name} (edited)` } })),
        { path: `/strategies/${moved.id}`, body: { ...strategyInput(moved), walletId: spare.id } },
      ];
    },
  },
  "PATCH /strategies/:id/lane-transfers": {
    declared: "Strategy",
    schema: Strategy,
    samples: () => [{ path: "/strategies/s_lanes/lane-transfers", body: { on: false } }],
  },
  "PATCH /strategies/:id": {
    declared: "Strategy",
    schema: Strategy,
    samples: (s) => s.strategies.map((st) => ({ path: `/strategies/${st.id}`, body: { enabled: !st.enabled } })),
  },
  "DELETE /strategies/:id": {
    declared: "Ok",
    schema: Ok,
    samples: (s) => [{ path: `/strategies/${pick(s.strategies, "archived strategy", (x) => x.lifecycle === "archived").id}` }],
  },
  "GET /primary-wallets": { declared: "PrimaryWallets", schema: PrimaryWallets, samples: () => [{ path: "/primary-wallets" }] },
  "GET /market": { declared: "MarketStatus", schema: MarketStatus, samples: () => [{ path: "/market" }] },
  "POST /strategies/pricing-policy": {
    declared: "PricingPolicyApplyResult",
    schema: PricingPolicyApplyResult,
    input: PricingPolicyApply,
    samples: () => [
      // The preview (the default), the same for named strategies, then the change itself.
      { path: "/strategies/pricing-policy", body: { policy: "STRICT_MARKET_HOURS" } },
      { path: "/strategies/pricing-policy", body: { policy: "EXTENDED_HOURS", strategyIds: ["s_mix"], dryRun: true } },
      { path: "/strategies/pricing-policy", body: { policy: "TWENTY_FOUR_SEVEN_VERIFIED", dryRun: false } },
    ],
  },
  "GET /transfer-requests": {
    declared: "z.array(TransferRequest)",
    schema: z.array(TransferRequest),
    samples: () => [{ path: "/transfer-requests?status=pending" }, { path: "/transfer-requests" }],
  },
  "POST /transfer-requests/:id/approve": {
    declared: "TransferRequest",
    schema: TransferRequest,
    samples: () => [{ path: "/transfer-requests/treq-demo-1/approve", body: {} }],
  },
  "POST /transfer-requests/:id/reject": {
    declared: "TransferRequest",
    schema: TransferRequest,
    samples: () => [{ path: "/transfer-requests/treq-demo-2/reject", body: {} }],
  },
  "PUT /primary-wallets/:chain": {
    declared: "PrimaryWallet",
    schema: PrimaryWallet,
    samples: (s) => [{ path: `/primary-wallets/${pick(s.wallets, "wallet").chain}`, body: { walletId: pick(s.wallets, "wallet").id } }],
  },
  "GET /strategies/:id/close-preview": {
    declared: "StrategyClosePreview",
    schema: StrategyClosePreview,
    samples: (s) => s.strategies.map((st) => ({ path: `/strategies/${st.id}/close-preview` })),
  },
  "GET /wallets/:id/residuals": {
    declared: "WalletResiduals",
    schema: WalletResiduals,
    samples: (s) => s.wallets.filter((w) => w.hasKey).map((w) => ({ path: `/wallets/${w.id}/residuals` })),
  },
  "POST /convert/preview": {
    declared: "ConvertPreview",
    schema: ConvertPreview,
    input: ConvertRequest,
    samples: async (s, call) => {
      const { w, input, target, book } = await convertSetup(s, call);
      const base = { walletId: w.id, asset: target.address };
      return [
        // Ready: everything free of one token, kept on the wallet.
        { path: "/convert/preview", body: { ...base, to: { kind: "self" }, inputs: [{ asset: input.asset, amount: "max" }] } },
        // To an address-book address, and to a typed new one (it will need the master password).
        { path: "/convert/preview", body: { ...base, to: { kind: "address", address: book.address }, inputs: [{ asset: input.asset, amount: "max" }] } },
        { path: "/convert/preview", body: { ...base, to: { kind: "address", address: EVM_ADDRESS }, inputs: [{ asset: input.asset, amount: "max" }] } },
        // An input that already is the target is sent as it is; to the wallet itself there is nothing to do (refused).
        {
          path: "/convert/preview",
          body: { walletId: w.id, asset: input.asset, to: { kind: "address", address: book.address }, inputs: [{ asset: input.asset, amount: "max" }] },
        },
        { path: "/convert/preview", body: { walletId: w.id, asset: input.asset, to: { kind: "self" }, inputs: [{ asset: input.asset, amount: "max" }] } },
        // More than is free, and a balance the wallet doesn't hold: refused with a reason.
        { path: "/convert/preview", body: { ...base, to: { kind: "self" }, inputs: [{ asset: input.asset, amount: (BigInt(input.free) * 2n).toString() }] } },
        // The pot of a strategy, as closing it would release it.
        { path: "/convert/preview", body: { ...base, strategyId: fundedStrategy(s).id, to: { kind: "self" }, inputs: [{ asset: NATIVE, amount: "max" }] } },
      ];
    },
  },
  "POST /convert/execute": {
    declared: "ConvertResult",
    schema: ConvertResult,
    input: ConvertExecuteRequest,
    samples: async (s, call) => {
      const { w, input, target, book } = await convertSetup(s, call);
      const plan = async (to: unknown) =>
        (await call("POST", "/convert/preview", { walletId: w.id, asset: target.address, to, inputs: [{ asset: input.asset, amount: "max" }] }))
          .body as ConvertPreview;
      const ready = await plan({ kind: "address", address: book.address });
      const fresh = await plan({ kind: "address", address: EVM_ADDRESS });
      return [
        { path: "/convert/execute", body: { ...ready.confirmation, groupId: "mock-convert-0001", confirm: true } },
        // The same operation again: what it first created.
        { path: "/convert/execute", body: { ...ready.confirmation, groupId: "mock-convert-0001", confirm: true } },
        // A new address, confirmed with the master password and a name.
        {
          path: "/convert/execute",
          body: { ...fresh.confirmation, groupId: "mock-convert-0002", confirm: true, confirmNewAddress: { password: PASSWORD, saveAs: "Cold" } },
        },
      ];
    },
  },
  "GET /convert/:groupId": {
    declared: "ConvertResult",
    schema: ConvertResult,
    samples: async (s, call) => {
      const { w, input, target, book } = await convertSetup(s, call);
      const plan = (
        await call("POST", "/convert/preview", {
          walletId: w.id,
          asset: target.address,
          to: { kind: "address", address: book.address },
          inputs: [{ asset: input.asset, amount: "max" }],
        })
      ).body as ConvertPreview;
      await call("POST", "/convert/execute", { ...plan.confirmation, groupId: "mock-convert-0003", confirm: true });
      return [{ path: "/convert/mock-convert-0003" }];
    },
  },
  "POST /strategies/:id/close": {
    declared: "StrategyCloseResult",
    schema: StrategyCloseResult,
    samples: (s) => {
      const funded = fundedStrategy(s);
      const into = pick(s.tokens, "token to convert the pot into", (t) => t.chain === funded.chain && funded.state.pot.every((p) => p.asset !== t.address));
      const other = pick(s.strategies, "second strategy", (st) => st.id !== funded.id);
      return [
        // The pot converted into one asset and kept on the wallet: the answer names the operation to follow.
        {
          path: `/strategies/${funded.id}/close`,
          body: { pot: { action: "convert_send", asset: into.address, to: { kind: "self" } }, confirm: "CLOSE STRATEGY" },
        },
        { path: `/strategies/${other.id}/close`, body: { pot: { action: "release" }, confirm: "CLOSE STRATEGY" } },
      ];
    },
  },
  "GET /strategies/:id/readiness": {
    declared: "StrategyReadiness",
    schema: StrategyReadiness,
    samples: (s) => s.strategies.map((st) => ({ path: `/strategies/${st.id}/readiness` })),
  },
  "GET /strategies/:id/basket-changes": {
    declared: "z.array(BasketChange)",
    schema: z.array(BasketChange),
    samples: (s) => s.strategies.map((st) => ({ path: `/strategies/${st.id}/basket-changes` })),
  },
  "POST /strategies/:id/preview": {
    declared: "BatchPreview",
    schema: BatchPreview,
    samples: (s) => s.strategies.map((st) => ({ path: `/strategies/${st.id}/preview`, body: {} })),
  },
  "POST /strategies/:id/next-split": {
    declared: "SplitPreview",
    schema: SplitPreview,
    input: SplitPreviewRequest,
    samples: (s) => {
      // Every strategy as it is, and one with its basket as an edit would save it: the weights of the first two tokens swapped.
      const st = pick(s.strategies, "strategy on one basket of two or more tokens", (x) => {
        const a = x.allocation;
        return a.mode === "basket" && (s.baskets.find((b) => b.id === a.basketId)?.items.length ?? 0) >= 2;
      });
      const basketId = st.allocation.mode === "basket" ? st.allocation.basketId : "";
      const [first, second, ...rest] = pick(s.baskets, "the strategy's basket", (b) => b.id === basketId).items;
      const items = [{ ...first!, weightBps: second!.weightBps }, { ...second!, weightBps: first!.weightBps }, ...rest];
      return [
        ...s.strategies.map((x) => ({ path: `/strategies/${x.id}/next-split`, body: {} })),
        { path: `/strategies/${st.id}/next-split`, body: { basket: { id: basketId, items } } },
      ];
    },
  },
  "POST /strategies/:id/run-now": {
    declared: "z.object({ executions: z.number() })",
    schema: z.object({ executions: z.number() }),
    samples: (s) => [{ path: `/strategies/${fundedStrategy(s).id}/run-now`, body: {} }],
  },
  "GET /strategies/:id/funding": {
    declared: "z.array(FundingSource)",
    schema: z.array(FundingSource),
    samples: (s) => s.strategies.map((st) => ({ path: `/strategies/${st.id}/funding` })),
  },
  "POST /strategies/:id/fund": {
    declared: "StrategyFundResult",
    schema: StrategyFundResult,
    input: StrategyFund,
    samples: (s) => {
      const id = fundedStrategy(s).id;
      return [
        { path: `/strategies/${id}/fund`, body: { asset: NATIVE, amount: "max", runNow: false } },
        { path: `/strategies/${id}/fund`, body: { asset: NATIVE, amount: "1000000", runNow: true } },
      ];
    },
  },

  // ---------- activity, deposits, executions (routes-activity.ts, routes-trading.ts) ----------
  "GET /activity/names": { declared: "HistoryNames", schema: HistoryNames, samples: () => [{ path: "/activity/names" }] },
  "GET /activity/feed": {
    declared: "ActivityFeedPage",
    schema: ActivityFeedPage,
    samples: () => [{ path: "/activity/feed" }, { path: "/activity/feed?type=batches&limit=5" }, { path: "/activity/feed?type=deposits&chain=ethereum" }],
  },
  "GET /errors": {
    declared: "ErrorReport",
    schema: ErrorReport,
    samples: () => [{ path: "/errors" }, { path: "/errors?days=7&strategyId=s_sol" }],
  },
  "GET /activity/trace/:id": {
    declared: "ActivityTrace",
    schema: ActivityTrace,
    samples: (s) => s.feed.items.flatMap((item) => (item.kind === "batch" ? [{ path: `/activity/trace/${item.batch.id}` }] : [])),
  },
  "GET /deposits": {
    declared: "Page(Deposit)",
    schema: Page(Deposit),
    samples: (s) => [{ path: "/deposits" }, { path: `/deposits?walletId=${keyWallet(s).id}&limit=3` }],
  },
  "GET /deposits/:id/split": {
    declared: "DepositSplit",
    schema: DepositSplit,
    samples: () => ["d_new_plain", "d_new_lanes", "d_new_lane_sol", "d_new_dust", "d_lane_transit"].map((id) => ({ path: `/deposits/${id}/split` })),
  },
  "POST /deposits/simulate": {
    declared: "Deposit",
    schema: Deposit,
    input: SimulateDeposit,
    samples: (s) => {
      const w = fundedStrategy(s);
      return [
        { path: "/deposits/simulate", body: { walletId: w.walletId, asset: NATIVE, amount: "1000000000000000000" } },
        ...w.triggerAssets
          .filter((a) => a !== "*" && a !== NATIVE)
          .map((asset) => ({ path: "/deposits/simulate", body: { walletId: w.walletId, asset, amount: "250000000" } })),
      ];
    },
  },
  "GET /executions": {
    declared: "Page(Execution)",
    schema: Page(Execution),
    samples: () => [{ path: "/executions" }, { path: "/executions?status=held" }, { path: "/executions?kind=auto_buy&limit=2&offset=1" }],
  },
  "POST /executions/release-all": {
    declared: "z.object({ count: z.number() })",
    schema: Count,
    samples: () => [{ path: "/executions/release-all", body: {} }],
  },
  "POST /executions/cancel-held": {
    declared: "z.object({ count: z.number() })",
    schema: Count,
    samples: () => [{ path: "/executions/cancel-held", body: {} }],
  },
  "POST /executions/:id/:action": {
    declared: "Execution",
    schema: Execution,
    server: ["POST /api/executions/:id/retry", "POST /api/executions/:id/cancel", "POST /api/executions/:id/release"],
    samples: (s) => {
      const id = pick(s.executions, "execution").id;
      return ["retry", "release", "cancel"].map((action) => ({ path: `/executions/${id}/${action}`, body: {} }));
    },
  },

  // ---------- manual trades (routes-trading.ts) ----------
  "POST /trade/quote": {
    declared: "QuoteView",
    schema: QuoteView,
    input: QuoteRequest,
    samples: (s) => [
      {
        path: "/trade/quote",
        body: { walletId: keyWallet(s).id, assetIn: NATIVE, assetOut: ethToken(s).address, amountIn: "10000000000000000", slippageBps: 100 },
      },
    ],
  },
  "POST /trade/execute": {
    declared: "Execution",
    schema: Execution,
    input: ManualTrade,
    samples: (s) => [
      {
        path: "/trade/execute",
        body: { walletId: keyWallet(s).id, assetIn: NATIVE, assetOut: ethToken(s).address, amountIn: "10000000000000000", slippageBps: 100, confirm: true },
      },
    ],
  },

  // ---------- analytics, events, API keys (routes-analytics.ts, routes-admin.ts) ----------
  "GET /analytics": {
    declared: "Analytics",
    schema: Analytics,
    samples: () => [{ path: "/analytics" }, { path: "/analytics?range=7d&includePaper=false" }, { path: "/analytics?range=all" }],
  },
  "GET /analytics/daily": { declared: "AnalyticsDaily", schema: AnalyticsDaily, samples: () => [{ path: "/analytics/daily" }] },
  "GET /portfolio": {
    declared: "Portfolio",
    schema: Portfolio,
    samples: () => [
      { path: "/portfolio" },
      { path: "/portfolio?mode=paper" },
      { path: "/portfolio?strategyId=s_mix" },
      { path: "/portfolio?groupBy=kind&days=30" },
    ],
  },
  "GET /portfolio/asset": {
    declared: "PortfolioAssetHistory",
    schema: PortfolioAssetHistory,
    samples: () => [{ path: "/portfolio/asset?id=cash" }],
  },
  "GET /events": { declared: "z.array(EventEntry)", schema: z.array(EventEntry), samples: () => [{ path: "/events" }, { path: "/events?level=warn&limit=5" }] },
  "GET /api-keys": { declared: "z.array(ApiKey)", schema: z.array(ApiKey), samples: () => [{ path: "/api-keys" }] },
  "POST /api-keys": {
    declared: "ApiKeyCreated",
    schema: ApiKeyCreated,
    input: ApiKeyCreate,
    samples: () => [
      { path: "/api-keys", body: { name: "Agent", scope: "read" } },
      { path: "/api-keys", body: { name: "Sender", scope: "full", password: "contract test password" } },
      { path: "/api-keys", body: { name: "Bounded", scope: "admin", bounds: { strategies: [], dailyBuyUsd: 50 } } },
    ],
  },
  "PATCH /api-keys/:id": {
    declared: "ApiKey",
    schema: ApiKey,
    input: ApiKeyBoundsChange,
    samples: async (_s, call) => {
      const keys = await call("GET", "/api-keys");
      return [{ path: `/api-keys/${pick(keys.body as ApiKeyRow[], "API key").id}`, body: { bounds: { dailyBuyUsd: 25, expiresAt: null } } }];
    },
  },
  "DELETE /api-keys/:id": {
    declared: "Ok",
    schema: Ok,
    samples: async (_s, call) => {
      const keys = await call("GET", "/api-keys");
      return [{ path: `/api-keys/${pick(keys.body as ApiKeyRow[], "API key").id}` }];
    },
  },

  // ---------- provider settings (routes-providers.ts) ----------
  "GET /providers": { declared: "ProviderSettingsView", schema: ProviderSettingsView, samples: () => [{ path: "/providers" }] },
  "PUT /providers": {
    declared: "ProviderSettingsView",
    schema: ProviderSettingsView,
    input: ProviderSettingsUpdate,
    samples: () => [
      { path: "/providers", body: { rpc: { ethereum: ["https://rpc.example.org/key-1234"] }, jupiterApiKey: "jup-key-1234" } },
      { path: "/providers", body: { rpc: { ethereum: [] }, jupiterApiKey: null } },
      { path: "/providers", body: { keys: { relay: "relay-key-1234" } } },
      { path: "/providers", body: { keys: { relay: null } } },
    ],
  },
  "POST /providers/test": {
    declared: "ProviderTestResult",
    schema: ProviderTestResult,
    input: ProviderTestRequest,
    samples: () => [
      { path: "/providers/test", body: { id: "rpc:ethereum" } },
      { path: "/providers/test", body: { id: "rpc:ethereum", value: "https://rpc.example.org/key-1234" } },
      { path: "/providers/test", body: { id: "rpc:ethereum", value: "https://down.example.org" } },
      { path: "/providers/test", body: { id: "jupiter", value: "jup-key-1234" } },
      { path: "/providers/test", body: { id: "jupiter", value: "bad-key" } },
      { path: "/providers/test", body: { id: "relay", value: "relay-key-1234" } },
    ],
  },

  // ---------- address book and Telegram (routes-book.ts, routes-integrations.ts) ----------
  "GET /address-book": { declared: "z.array(AddressBookEntry)", schema: z.array(AddressBookEntry), samples: () => [{ path: "/address-book" }] },
  "POST /address-book": {
    declared: "AddressBookEntry",
    schema: AddressBookEntry,
    input: AddressBookCreate,
    samples: () => [{ path: "/address-book", body: { chain: "ethereum", address: EVM_ADDRESS, label: "Friend", password: PASSWORD } }],
  },
  "PATCH /address-book/:id": {
    declared: "AddressBookEntry",
    schema: AddressBookEntry,
    input: AddressBookIconUpdate,
    samples: () => [
      { path: "/address-book/a_cex", body: { icon: { kind: "glyph", glyph: "landmark", tone: "amber" } } },
      { path: "/address-book/a_cold", body: { icon: null } },
    ],
  },
  "DELETE /address-book/:id": {
    declared: "z.object({ ok: z.literal(true), cancelled: z.number() })",
    schema: z.object({ ok: z.literal(true), cancelled: z.number() }),
    samples: async (_s, call) => {
      const created = await call("POST", "/address-book", { chain: "ethereum", address: EVM_ADDRESS, label: "Unused", password: PASSWORD });
      expectOk(created.status);
      return [{ path: `/address-book/${(created.body as AddressBookEntry).id}` }];
    },
  },
  "GET /integrations/telegram": { declared: "TelegramStatus", schema: TelegramStatus, samples: () => [{ path: "/integrations/telegram" }] },
  "PUT /integrations/telegram": {
    declared: "TelegramSetupResult",
    schema: TelegramSetupResult,
    input: TelegramSetup,
    samples: () => [
      {
        path: "/integrations/telegram",
        body: { botToken: `123456789:${"A".repeat(35)}`, ownerUsername: "@satoshi_owner", notifications: { deposits: false }, password: PASSWORD },
      },
    ],
  },
  "POST /integrations/telegram/rebind": {
    declared: "TelegramSetupResult",
    schema: TelegramSetupResult,
    input: PasswordConfirm,
    samples: () => [{ path: "/integrations/telegram/rebind", body: { password: PASSWORD } }],
  },
  "PATCH /integrations/telegram": {
    declared: "TelegramStatus",
    schema: TelegramStatus,
    input: TelegramPatch,
    samples: () => [{ path: "/integrations/telegram", body: { ownerUsername: "new_owner", notifications: { lowGas: false } } }],
  },
  "PUT /integrations/telegram/avatar": {
    declared: "TelegramStatus",
    schema: TelegramStatus,
    input: TelegramAvatarSet,
    samples: () => [{ path: "/integrations/telegram/avatar", body: { avatar: "hello", background: "light" } }],
  },
  "DELETE /integrations/telegram/avatar": { declared: "TelegramStatus", schema: TelegramStatus, samples: () => [{ path: "/integrations/telegram/avatar" }] },
  "GET /integrations/telegram/profile": { declared: "TelegramProfile", schema: TelegramProfile, samples: () => [{ path: "/integrations/telegram/profile" }] },
  "PUT /integrations/telegram/profile": {
    declared: "TelegramProfile",
    schema: TelegramProfile,
    input: TelegramProfile,
    samples: () => [{ path: "/integrations/telegram/profile", body: { name: "Basket", about: "", description: "" } }],
  },
  "DELETE /integrations/telegram": { declared: "TelegramStatus", schema: TelegramStatus, samples: () => [{ path: "/integrations/telegram" }] },
  "POST /integrations/telegram/test": { declared: "Ok", schema: Ok, samples: () => [{ path: "/integrations/telegram/test", body: {} }] },
};

type ApiKeyRow = z.infer<typeof ApiKey>;

function expectOk(status: number) {
  if (status !== 200) throw new Error(`Preparing the request failed with HTTP ${status}`);
}
