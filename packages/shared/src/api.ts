import type { BridgeOp } from "./crosschain.ts";
import { z } from "zod";
import { CHAINS, ChainKey, ChainKind, DexId } from "./chains.ts";
import { FundInfo } from "./funds.ts";
import { HostedClientId } from "./hosted-clients.ts";
import { KeyBounds, KeyBoundsInput, NO_KEY_BOUNDS } from "./key-bounds.ts";
import { DestinationIcon } from "./destination-icon.ts";
import { LaneWait, TopUp, WaitRecord } from "./lanes.ts";
import { LimitHit, RetryState, SwapFailure } from "./limits.ts";
import { DEFAULT_PRICING_POLICY, PricingPolicy } from "./pricing-policy.ts";
import { Schedule, ScheduleInput } from "./schedule.ts";
import type { SendGroup } from "./send-group.ts";
import { Sources } from "./sources.ts";
import { TradabilitySummary, TradingStatus } from "./trading-status.ts";

/** Integer amount in base units, as a decimal string. */
export const BaseUnits = z.string().regex(/^\d+$/, "Expected an integer amount in base units");
const Id = z.string().min(1);
const Iso = z.string();
const Usd = z.number().nonnegative().nullable();
const Bps = z.number().int().min(0).max(10_000);

// ---------- Auth ----------

export const AuthChallengeRequest = z.object({
  kind: z.enum(["evm", "solana"]),
  address: z.string().min(20).max(64),
});
export const AuthChallenge = z.object({ message: z.string(), nonce: z.string(), expiresAt: Iso });
export const AuthVerifyRequest = z.object({
  kind: z.enum(["evm", "solana"]),
  address: z.string(),
  message: z.string(),
  /** EVM: 0x-hex signature. Solana: base58 ed25519 signature. */
  signature: z.string(),
  /** Required for the very first sign-in (no owner yet): the one-time code printed in the server log. */
  setupCode: z.string().optional(),
});
export const Session = z.object({
  authenticated: z.boolean(),
  address: z.string().nullable(),
  kind: z.enum(["evm", "solana", "local"]).nullable(),
  authMode: z.enum(["wallet", "none"]),
  /** True until an owner wallet is registered. The first sign-in must include the setup code from the server log. */
  setupRequired: z.boolean(),
});
export type Session = z.infer<typeof Session>;
/** Adding a sign-in wallet: same request as a sign-in, signed by the new wallet, sent from an owner session. */
export const AuthLinkRequest = AuthVerifyRequest.omit({ setupCode: true });
/** The master password, for changes that need it only in some cases: ending a session newer than the caller's, removing an owner wallet once a vault exists. */
export const AuthPasswordIfNeeded = z.object({ password: z.string().min(1).optional() }).nullish();
/** `password` (the master password) is required once a vault exists: an owner session alone cannot make another owner. */
export const AuthLinkChallengeRequest = AuthChallengeRequest.extend({ password: z.string().min(1).optional() });
/** A wallet that can sign in. `configured` ones come from DIVERSIFY_ADMIN_ADDRESSES and can't be unlinked here. */
export const AuthAdmin = z.object({
  kind: z.enum(["evm", "solana"]),
  address: z.string(),
  /** The wallet this session signed in with. */
  current: z.boolean(),
  configured: z.boolean(),
});
export type AuthAdmin = z.infer<typeof AuthAdmin>;
/** A browser that is signed in. The id only names it here: it is not the token and opens nothing. */
export const AuthSession = z.object({
  id: z.string(),
  kind: z.enum(["evm", "solana"]),
  address: z.string(),
  /** As the browser sent it, untrusted and shortened. */
  userAgent: z.string().nullable(),
  createdAt: Iso,
  /** Last request, to within a few minutes. */
  lastSeenAt: Iso,
  expiresAt: Iso,
  current: z.boolean(),
});
export type AuthSession = z.infer<typeof AuthSession>;

/**
 * What an API key (for the MCP server, the CLI and scripts) may do.
 * read:    everything readable, quotes and token analysis.
 * control: + enable/disable strategies, emergency stop / resume.
 * admin:   + configure baskets, strategies, tokens, settings, derive wallets, simulate deposits,
 *          run batches.
 * full:    + send a wallet's free balance (as it is, or converted into one asset) to the owner's own wallets or the address
 *          book, within the owner's daily cap (ADR 0009).
 * Never, whatever the scope: reveal keys or the phrase, vault password/backup, live mode, moving money between chains, the
 * address book, or any destination outside it.
 */
export const ApiKeyScope = z.enum(["read", "control", "admin", "full"]);
export type ApiKeyScope = z.infer<typeof ApiKeyScope>;

/**
 * Letting a terminal in: it shows a code, the owner confirms it in the panel, and it gets what it asked for. `session`: the owner's own
 * session (`diversify login`). `key`: an API key made for it (`diversify connect`), with the access and bounds the owner chose.
 */
export const DeviceGrant = z.enum(["session", "key"]);
export type DeviceGrant = z.infer<typeof DeviceGrant>;
/** `scope`: the access a key is asked for; the owner decides. Without `grant` it asks for a session, as before there were keys. */
export const DeviceLoginStart = z.strictObject({ name: z.string().max(100), grant: DeviceGrant.optional(), scope: ApiKeyScope.optional() });
export const DeviceLoginStarted = z.object({
  /** The terminal's secret: who holds it gets the session or the key. Never shown. */
  deviceCode: z.string(),
  /** What the terminal shows and the owner types in the panel. Opens nothing by itself. */
  userCode: z.string(),
  expiresAt: Iso,
  intervalSeconds: z.number(),
});
export type DeviceLoginStarted = z.infer<typeof DeviceLoginStarted>;
/** `client`: the hosted app the code is for, sent by the door alone. A code of another kind stays unspent. */
export const DeviceLoginPoll = z.strictObject({ deviceCode: z.string().min(20).max(100), client: HostedClientId.optional() });
export const DeviceLoginResult = z.discriminatedUnion("status", [
  z.object({ status: z.enum(["pending", "expired"]) }),
  z.object({ status: z.literal("approved"), token: z.string(), address: z.string(), expiresAt: Iso }),
  z.object({
    status: z.literal("approved_key"),
    key: z.string(),
    keyId: Id,
    name: z.string(),
    scope: ApiKeyScope,
    /** When the key ends; null: it doesn't. */
    expiresAt: Iso.nullable().optional(),
  }),
]);
export type DeviceLoginResult = z.infer<typeof DeviceLoginResult>;
const UserCode = z.string().min(8).max(20);
export const DeviceLoginCode = z.strictObject({ userCode: UserCode });
/** What asks to be let in. `name` is the terminal's own word for itself, untrusted. */
export const DeviceLoginRequest = z.object({
  name: z.string(),
  ip: z.string(),
  startedAt: Iso,
  /** A server older than keys by code only gives sessions. */
  grant: DeviceGrant.default("session"),
  scope: ApiKeyScope.optional(),
});
export type DeviceLoginRequest = z.infer<typeof DeviceLoginRequest>;
/** Who waits for the owner's yes now, without the codes: the owner reads the code on the machine that asks, or a stranger's request would pass for theirs. */
export const DeviceWaiting = z.object({ waiting: z.array(DeviceLoginRequest) });
export type DeviceWaiting = z.infer<typeof DeviceWaiting>;
/** What the setup guide writes its commands from (ADR 0030). */
export const ConnectInfo = z.object({
  /** What starts the `diversify` command on the engine's machine, from a shell there. */
  launch: z.object({ command: z.string(), args: z.array(z.string()) }),
  /** The names from DIVERSIFY_ALLOWED_HOSTS: what the engine answers to beside loopback. */
  hosts: z.array(z.string()),
  /** Those names are served over https (DIVERSIFY_COOKIE_SECURE). */
  https: z.boolean(),
  /** The path of the `diversify` command as a package for another computer; null when this build has none. */
  clientPackage: z.string().nullable(),
});
export type ConnectInfo = z.infer<typeof ConnectInfo>;
/**
 * `key`: what the owner gives a terminal that asked for a key, whatever it asked for. `password` (the master password) is required for a
 * session once a vault exists, and for a `full` key: a stolen session must not make itself another one, or a right that outlives it.
 */
export const DeviceLoginApprove = z.strictObject({
  userCode: UserCode,
  password: z.string().min(1).max(1024).optional(),
  key: z.strictObject({ name: z.string().min(1).max(64), scope: ApiKeyScope, bounds: KeyBoundsInput.optional() }).optional(),
});
export type DeviceLoginApprove = z.infer<typeof DeviceLoginApprove>;

/** Where hosted apps reach this engine's MCP server; null until the owner has set a public name (ADR 0023). */
export const PublicDoor = z.object({ mcpUrl: z.string().nullable() });
export type PublicDoor = z.infer<typeof PublicDoor>;
/**
 * Letting a hosted app in: the other way round than a terminal. The panel shows a code once and the owner pastes it on the page the app
 * opened, so a stranger's page has nothing to have confirmed. Always takes the master password.
 */
export const HostedInvite = z.strictObject({
  client: HostedClientId,
  key: z.strictObject({ name: z.string().min(1).max(64), scope: ApiKeyScope, bounds: KeyBoundsInput }),
  password: z.string().min(1).max(1024).optional(),
});
export type HostedInvite = z.infer<typeof HostedInvite>;
export const HostedInvited = z.object({ code: z.string(), mcpUrl: z.string(), expiresAt: Iso });
export type HostedInvited = z.infer<typeof HostedInvited>;

// ---------- Vault (encrypted key storage) ----------

/**
 * Key architecture: one master password → scrypt → AES-256-GCM key (memory only while unlocked).
 * It seals (a) one BIP-39 recovery phrase from which deposit wallets of every chain are derived
 * (EVM m/44'/60'/0'/0/i, Solana m/44'/501'/i'/0' — the MetaMask/Phantom standards), and (b) any
 * individually imported private keys. Backup = the phrase (plus imported keys) or an encrypted file.
 */
export const VaultStatus = z.object({
  initialized: z.boolean(),
  unlocked: z.boolean(),
  /** Unlocked automatically from DIVERSIFY_MASTER_PASSWORD_FILE at boot. */
  autoUnlock: z.boolean(),
  /** A recovery phrase exists; new wallets are derived from it. */
  hasSeed: z.boolean(),
  /** The owner confirmed writing the phrase down. */
  seedBackedUp: z.boolean(),
  derivedWallets: z.number(),
  importedWallets: z.number(),
});
export type VaultStatus = z.infer<typeof VaultStatus>;
export const VaultPassword = z.object({ password: z.string().min(12, "Use at least 12 characters") });
/**
 * Create a phrase (words: 12 or 24) or import an existing one. Returns the phrase once on create. No wallet is created:
 * each strategy derives its own address when it is made.
 */
export const SeedCreate = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("generate"), words: z.union([z.literal(12), z.literal(24)]).default(24) }),
  z.object({ mode: z.literal("import"), mnemonic: z.string().min(20) }),
]);
export const SeedPhrase = z.object({ mnemonic: z.string() });
/** Sensitive reads and changes re-ask the master password even inside a session. */
export const PasswordConfirm = z.object({ password: z.string().min(1) });
export const PasswordChange = z.object({ current: z.string().min(1), next: z.string().min(12, "Use at least 12 characters") });
export const RevealedKey = z.object({ privateKey: z.string(), format: z.enum(["hex", "base58"]) });
/** The `format` field of every vault backup file. Older versions restore only files that carry it. */
// Frozen identifier from the project's former name ("accrue"). It is part of stored data and key derivation:
// changing it makes existing vaults, passkeys or backups unreadable. Do not rename.
export const VAULT_BACKUP_FORMAT = "accrue-vault-backup";
/** Encrypted backup file: ciphertexts + KDF header only, useless without the master password. */
export const VaultBackup = z.object({
  format: z.literal(VAULT_BACKUP_FORMAT),
  version: z.literal(1),
  createdAt: Iso,
  header: z.record(z.string(), z.unknown()),
  seed: z.string().nullable(),
  wallets: z.array(
    z.object({
      id: z.string(),
      chain: ChainKey,
      address: z.string(),
      label: z.string(),
      role: z.enum(["deposit", "vault"]),
      secret: z.string().nullable(),
      derivationPath: z.string().nullable(),
    }),
  ),
});
export type VaultBackup = z.infer<typeof VaultBackup>;
export const VaultRestore = z.object({ backup: VaultBackup, password: z.string().min(1) });

// ---------- Chains ----------

export const ChainStatus = z.object({
  key: ChainKey,
  kind: ChainKind,
  name: z.string(),
  nativeSymbol: z.string(),
  nativeDecimals: z.number(),
  testnet: z.boolean(),
  enabled: z.boolean(),
  rpcHost: z.string().nullable(),
  healthy: z.boolean(),
  head: z.string().nullable(),
  lastError: z.string().nullable(),
  /** The public code of `lastError` (DVF-RPC-003, …; see ERROR_CODES); null when it is healthy or unread. */
  lastErrorCode: z.string().nullable().optional(),
  lastCheckedAt: Iso.nullable(),
  dexes: z.array(DexId),
  /** A vault factory is configured for this chain (DIVERSIFY_VAULT_FACTORY_*), so non-custodial vaults can be created here. */
  vaultAvailable: z.boolean(),
});
export type ChainStatus = z.infer<typeof ChainStatus>;

// ---------- Wallets ----------

export const WalletRole = z.enum(["deposit", "vault"]);
/**
 * What a deposit wallet is to the strategies (ADR 0014). leased: one has it; shared: several, by the owner's choice; free: the next
 * strategy may get it; settling: closed strategies left something unfinished on it; outside: never given to a strategy by itself (index
 * 0, an imported key, a vault, a disabled wallet, a primary wallet, one a strategy sends its purchases to).
 */
export const WalletUse = z.object({
  state: z.enum(["leased", "shared", "free", "settling", "outside"]),
  strategies: z.array(z.object({ id: Id, name: z.string() })),
  /** Whose address it was before, the latest first. */
  before: z.array(z.object({ id: Id, name: z.string(), until: Iso })),
});
export type WalletUse = z.infer<typeof WalletUse>;

export const Wallet = z.object({
  id: Id,
  chain: ChainKey,
  address: z.string(),
  label: z.string(),
  role: WalletRole,
  hasKey: z.boolean(),
  /** How the key exists: derived from the recovery phrase, imported/random standalone key, or none. */
  keySource: z.enum(["seed", "standalone", "watch", "contract"]),
  /** Non-custodial vault (keySource "contract"): the address above is the vault, owned by the user's wallet. */
  vault: z.object({ owner: z.string(), operator: z.string(), deployed: z.boolean() }).nullable(),
  /** e.g. m/44'/60'/0'/0/3 for seed wallets. */
  derivationPath: z.string().nullable(),
  enabled: z.boolean(),
  createdAt: Iso,
  /** In the list of wallets; absent from older servers. */
  use: WalletUse.optional(),
});
export type Wallet = z.infer<typeof Wallet>;

export const WalletCreate = z.discriminatedUnion("mode", [
  /** Next unused address from the recovery phrase (recommended: covered by the phrase backup). */
  z.object({ mode: z.literal("derive"), chain: ChainKey, label: z.string().min(1).max(64), role: WalletRole.default("deposit") }),
  /** Random standalone key: not covered by the phrase, back it up separately. */
  z.object({ mode: z.literal("generate"), chain: ChainKey, label: z.string().min(1).max(64), role: WalletRole.default("deposit") }),
  z.object({
    mode: z.literal("import"),
    chain: ChainKey,
    label: z.string().min(1).max(64),
    role: WalletRole.default("deposit"),
    /** EVM: 0x hex private key. Solana: base58 64-byte secret key or JSON byte array. */
    privateKey: z.string().min(32),
  }),
  z.object({ mode: z.literal("watch"), chain: ChainKey, label: z.string().min(1).max(64), role: WalletRole.default("deposit"), address: z.string() }),
]);
export type WalletCreate = z.infer<typeof WalletCreate>;
export const WalletUpdate = z.object({ label: z.string().min(1).max(64).optional(), enabled: z.boolean().optional() });
/** `transactionsChecked`: the owner looked at the transactions a `wallet_unproven` refusal listed, and none of them can still land (ADR 0029). */
export const WalletRemove = z.object({ transactionsChecked: z.boolean().optional() }).nullish();

export const Balance = z.object({
  asset: z.string(),
  symbol: z.string(),
  decimals: z.number(),
  amount: BaseUnits,
  usdValue: Usd,
});
export type Balance = z.infer<typeof Balance>;

// ---------- Tokens ----------

export const RiskFlag = z.object({
  code: z.string(),
  severity: z.enum(["info", "warn", "danger"]),
  message: z.string(),
});
export const TokenRisk = z.object({
  level: z.enum(["low", "medium", "high", "unknown"]),
  flags: z.array(RiskFlag),
  checkedAt: Iso,
});
export type TokenRisk = z.infer<typeof TokenRisk>;

/**
 * Whether a token's DEX price is believed (packages/shared/src/price-trust.ts). `confirmed`: an independent source agrees; `pool_only`: no other source
 * prices the token (or DefiLlama alone contradicts a busy market), its pools against known coins do. The other two are no price: `conflict`: its pools and the independent sources
 * contradict each other; `unproven`: only pools against unknown coins, or next to empty ones.
 */
export const PriceStatus = z.enum(["confirmed", "pool_only", "conflict", "unproven"]);
export type PriceStatus = z.infer<typeof PriceStatus>;
/** Who else says what a token is worth: its share's price, CoinGecko, DefiLlama, or quotes a buy and a sale could be sent with. */
export const PriceWitness = z.enum(["share", "coingecko", "defillama", "executable"]);
export type PriceWitness = z.infer<typeof PriceWitness>;
/**
 * What a holding's value rests on: its token's believed DEX price, what an independent source says one token is worth, or (`last`) the last
 * price that was believed.
 */
export const PriceBasis = z.enum(["market", ...PriceWitness.options, "last"]);
export type PriceBasis = z.infer<typeof PriceBasis>;
export const PriceCheck = z.object({
  status: PriceStatus,
  by: z.array(PriceWitness),
  /** What the pools said, when it is not believed. */
  seenUsd: z.number().nullable(),
  /** The last price that was believed, kept while there is none. */
  lastGood: z.object({ priceUsd: z.number(), at: Iso }).optional(),
});
export type PriceCheck = z.infer<typeof PriceCheck>;

export const TokenMarket = z.object({
  /** Only ever a believed price (see PriceCheck); null while there is none. */
  priceUsd: z.number().nullable(),
  liquidityUsd: z.number().nullable(),
  volume24hUsd: z.number().nullable(),
  fdvUsd: z.number().nullable(),
  marketCapUsd: z.number().nullable(),
  priceChange24hPct: z.number().nullable(),
  pairCreatedAt: Iso.nullable(),
  topPairUrl: z.string().nullable(),
  updatedAt: Iso,
  /**
   * All of the token's pools paired with a stablecoin or a major coin (the chain's wrapped native, BTC and ETH wrappers), USD.
   * Pools against meme coins are left out: they fill nothing (NVDAon on BNB, 2026-12-17: $161k of pools, 98% against one meme
   * coin). The placement rules' trust floor reads this; absent until the market data was refreshed with it.
   */
  poolsUsd: z.number().nullable().optional(),
  /** How many such pools. */
  poolCount: z.number().int().nullable().optional(),
  /** When poolsUsd was read: a refresh of prices alone keeps the pool sums and this time. */
  poolsAt: Iso.optional(),
  /** Absent: the price was not looked at yet. */
  priceCheck: PriceCheck.optional(),
});
export type TokenMarket = z.infer<typeof TokenMarket>;

/** Who measured a market figure. `simulator`: the built-in test chain's fixed numbers. */
export const MarketSource = z.enum(["coingecko", "dexscreener", "defillama", "jupiter", "xstocks", "pyth", "sec-edgar", "simulator"]);
export type MarketSource = z.infer<typeof MarketSource>;

/**
 * Price, market cap, 24h volume and change from a source other than the token's own DEX pair (`market`), with where it came from and
 * as of when. `asset`: the asset's own figures, the same for every chain and issuer of it (CoinGecko by id, a share's price by
 * ticker); `token`: this token on its chain. Display only: buys size from quotes and stricter checks, never from this.
 */
export const MarketQuote = z.object({
  priceUsd: z.number().nullable(),
  marketCapUsd: z.number().nullable(),
  /** CoinGecko: every venue's volume of the asset. */
  volume24hUsd: z.number().nullable(),
  change24hPct: z.number().nullable(),
  scope: z.enum(["asset", "token"]),
  source: MarketSource,
  /** When the source measured the figures (its own timestamp when it gives one). */
  asOf: Iso,
  /** Where the market cap came from when not from `source`: a company's is SEC EDGAR's shares outstanding × the share's price. */
  marketCapSource: MarketSource.optional(),
  /** The date the shares outstanding are as of (the filing's cover page). */
  sharesAsOf: Iso.optional(),
  /**
   * Why a stock has no company market cap: `off`: the operator set no contact for SEC EDGAR, so it is not asked; `pending`: not asked
   * yet; `unreported`: EDGAR has no current count for the company (a foreign filer, several share classes).
   */
  marketCapMissing: z.enum(["off", "pending", "unreported"]).optional(),
});
export type MarketQuote = z.infer<typeof MarketQuote>;

/** How many tokens the owner may add to the watchlist on Home. */
export const MAX_WATCHED = 12;
/** What the server keeps at most: lists brought over from several browsers may add up to more than MAX_WATCHED, and none is dropped. */
export const MAX_WATCHED_KEPT = 200;
export const WatchToken = z.object({ chain: ChainKey, address: z.string().min(20).max(120) });
export type WatchToken = z.infer<typeof WatchToken>;
/** The tokens the owner follows, in the owner's order. Their figures are refreshed before the rest of the catalog. */
export const Watchlist = z.object({ tokens: z.array(WatchToken).max(MAX_WATCHED_KEPT) });
export type Watchlist = z.infer<typeof Watchlist>;

/**
 * Issuers of tokenized stocks: xStocks (Backed), Ondo Global Markets, Binance's bStocks (BNB Chain only) and Backpack Securities
 * (Solana only, ADR 0027).
 */
export const StockProvider = z.enum(["xstocks", "ondo", "bstocks", "backpack"]);
export type StockProvider = z.infer<typeof StockProvider>;

/** Tokenized equity details (xStocks, Ondo Global Markets, bStocks, Backpack Securities). */
export const StockInfo = z.object({
  provider: StockProvider,
  /** Underlying ticker, e.g. TSLA. */
  ticker: z.string(),
  /** The token's own ISIN (xStocks: a Swiss one). It says nothing about the share. */
  isin: z.string().nullable(),
  /** The underlying share's ISIN, where the issuer gives it (xStocks). */
  underlyingIsin: z.string().nullable().optional(),
  /**
   * Where the underlying share is listed. Missing: not read (Ondo, bStocks and Backpack list US shares only, or a row older than this field);
   * a null country: the issuer doesn't say. Only US hours are known to the engine (listingHold).
   */
  listing: z.object({ country: z.string().nullable(), mic: z.string().nullable() }).nullable().optional(),
  /** The fund it is, null for a company's share, from the fund directory (funds.ts). Missing: not classified yet, see fundOf. */
  fund: FundInfo.nullable().optional(),
  /** Issuer halted trading/minting: never buy while true. */
  halted: z.boolean(),
  /**
   * Corporate-action multiplier (splits/dividends): UI amount = raw amount × multiplier. Accounting
   * stays in raw units; displays may apply it.
   */
  multiplier: z.number().nullable(),
  /** Missing from two whole reads of its issuer's list, since the first of them. A notice only: it is bought as before. */
  unlistedSince: Iso.optional(),
  /** With it: the address the issuer's list has for the same share now. Never taken by itself: a tampered list looks the same. */
  movedTo: z.string().optional(),
  /** Last reference price of the underlying share, USD (provider API). */
  referencePriceUsd: z.number().nullable(),
  referenceAt: Iso.nullable(),
});
export type StockInfo = z.infer<typeof StockInfo>;
export const AssetClass = z.enum(["crypto", "stock"]);

/**
 * What one token is worth and costs, apart from its market figures: `valueUsd` is what holdings are counted at (null: no price can be
 * trusted), the rest what a buy and a sale of `sizeUsd` were last quoted at. The share's own price is StockInfo's, the pools' TokenMarket's.
 */
export const TokenPricing = z.object({
  valueUsd: z.number().nullable(),
  basis: PriceBasis.nullable(),
  buyUsd: z.number().nullable(),
  sellUsd: z.number().nullable(),
  sizeUsd: z.number().nullable(),
  quotedAt: Iso.nullable(),
});
export type TokenPricing = z.infer<typeof TokenPricing>;

export const Token = z.object({
  chain: ChainKey,
  assetClass: AssetClass,
  stock: StockInfo.nullable(),
  address: z.string(),
  symbol: z.string(),
  name: z.string(),
  decimals: z.number().int(),
  logoUrl: z.string().nullable(),
  /** Where the token came from: token lists, Jupiter, manual import, on-chain read. */
  sources: z.array(z.string()),
  verified: z.boolean(),
  favorite: z.boolean(),
  tags: z.array(z.string()),
  market: TokenMarket.nullable(),
  risk: TokenRisk.nullable(),
  /** Market-cap rank (CoinGecko, canonical contract only); null when the token is not in the tracked top list. */
  rank: z.number().int().positive().nullable(),
  /** CoinGecko id of the asset (canonical contracts only): the same asset on other chains shares it. */
  coingeckoId: z.string().nullable().optional(),
  /** Figures from a source other than the DEX pair (see MarketQuote); absent until one answered. */
  quote: MarketQuote.nullable().optional(),
  /** When the market sources were last asked for this token, found or not: "no source" is told from "not asked yet" by it. */
  marketCheckedAt: Iso.nullable().optional(),
  /** Only when one token is asked for by its address. */
  pricing: TokenPricing.optional(),
  updatedAt: Iso,
});
export type Token = z.infer<typeof Token>;

/** The trusted universe: the top N crypto assets by market cap, plus stocks from trusted issuers. */
export const TRUSTED_RANK_MAX = 1000;
/**
 * Stock issuers whose tokens belong to the trusted universe. bStocks are listed but left out until it is known whether any
 * wallet can receive them: their transfers may carry holder or region rules. Backpack Securities is listed but left out too (ADR 0027).
 */
export const TRUSTED_STOCK_PROVIDERS: readonly StockProvider[] = ["xstocks", "ondo"];
/**
 * Issuers the owner picks by name and the engine never picks for them (ADR 0027): their tokens are listed, compared and checked like
 * any other, but are never a placement's recommendation and never in the trusted universe, whatever their rank. Backpack Securities:
 * its own terms were not read, and one key can freeze, pause, move or burn every token.
 */
export const OWNER_PICKED_STOCK_PROVIDERS: readonly StockProvider[] = ["backpack"];
/** CoinGecko's ids of those issuers' tokens ("spacex-backpack-securities", read 2026-12-25): CoinGecko ranks some of them as coins. */
export const OWNER_PICKED_COINGECKO_ID = /-backpack-securities$/;
/**
 * Whether a token is one of an issuer the owner picks: by the issuer the stock sync gave it, or, before a sync took it (or when it
 * refused the mint), by CoinGecko's id. Such a token is never ranked, trusted or recommended.
 */
export const isOwnerPicked = (t: { stock?: { provider: string } | null; coingeckoId?: string | null }): boolean =>
  (OWNER_PICKED_STOCK_PROVIDERS as readonly string[]).includes(t.stock?.provider ?? "") || OWNER_PICKED_COINGECKO_ID.test(t.coingeckoId ?? "");

/**
 * A yes/no query-string flag. z.coerce.boolean turns any non-empty string into true, "false" included; this reads "false" and "0"
 * as false (any case).
 */
const QueryFlag = z.preprocess((v) => (typeof v === "string" && ["false", "0"].includes(v.trim().toLowerCase()) ? false : v), z.coerce.boolean());

export const TokenQuery = z.object({
  chain: ChainKey.optional(),
  q: z.string().optional(),
  verified: QueryFlag.optional(),
  favorite: QueryFlag.optional(),
  minLiquidityUsd: z.coerce.number().optional(),
  minVolume24hUsd: z.coerce.number().optional(),
  maxRisk: z.enum(["low", "medium", "high"]).optional(),
  tag: z.string().optional(),
  assetClass: AssetClass.optional(),
  /** Only the trusted universe: rank <= TRUSTED_RANK_MAX, or a tokenized stock from a trusted issuer that is not halted. */
  trusted: QueryFlag.optional(),
  /** Only what `trusted` leaves out: the matches a picker lists apart, under "not in the top 1000". */
  untrusted: QueryFlag.optional(),
  /** Only dollar stablecoins: the ones the engine prices at $1, and tokens a list tags "stablecoin". */
  stablecoin: QueryFlag.optional(),
  /** Tokenized stocks of one issuer. */
  issuer: StockProvider.optional(),
  /**
   * The next four read each token's last tradability assessment (quotes both ways, see TradingStatus). A token never assessed
   * matches none of them (it is "not_checked", never "unavailable"), so an unknown never passes for a yes.
   */
  availableToBuy: QueryFlag.optional(),
  availableToSell: QueryFlag.optional(),
  /**
   * This many USD lies within the sizes that were assessed and work: at least the smallest that works, at most the largest. An amount
   * outside them was not checked, so it does not match.
   */
  availableForUsd: z.coerce.number().positive().optional(),
  tradingStatus: TradingStatus.optional(),
  /**
   * Keep each asset's tokens together (one CoinGecko id; one stock's ticker across issuers and chains), where its first token would
   * be. A search always does, and always ranks (docs/design/token-search.md): match tier, trust tier, `held`, then the sort.
   */
  relevance: QueryFlag.optional(),
  /** Only mainnets: testnets are left out on the server, so a page and its total count only what is shown. */
  mainnet: QueryFlag.optional(),
  /** A search also lists unverified tokens (nothing vouches for them); without it only their exact address finds them. */
  unverified: QueryFlag.optional(),
  /** `chain:address` of tokens already in the basket, comma-separated: they lead within their match and trust tier. */
  held: z.preprocess((v) => (typeof v === "string" ? v.split(",").filter(Boolean) : v), z.array(z.string().max(120)).max(200)).optional(),
  /** Left out: market-cap rank with a search, liquidity without one. */
  sort: z.enum(["liquidity", "volume", "marketCap", "change24h", "symbol", "updated", "rank", "price", "chain", "pairAge"]).optional(),
  /** Direction of the shown value. Left out, each sort runs its natural way (see TOKEN_SORT_DEFAULT_DIR). Rows with no value always come last. */
  dir: z.enum(["asc", "desc"]).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});
export type TokenQuery = z.infer<typeof TokenQuery>;
export type TokenSort = NonNullable<TokenQuery["sort"]>;
/** Direction a sort starts in when the query names none: symbols run A to Z and rank #1 first, the rest biggest or newest first. */
export const TOKEN_SORT_DEFAULT_DIR: Record<TokenSort, "asc" | "desc"> = {
  liquidity: "desc",
  volume: "desc",
  marketCap: "desc",
  change24h: "desc",
  updated: "desc",
  rank: "asc",
  symbol: "asc",
  price: "desc",
  chain: "asc",
  /** Youngest pair first. */
  pairAge: "asc",
};
export const TokenImport = z.object({ chain: ChainKey, address: z.string().min(20) });
export const TokenPatch = z.object({ favorite: z.boolean().optional(), tags: z.array(z.string()).optional() });
export const TokenPage = z.object({
  items: z.array(Token),
  total: z.number(),
  /** With `trusted` and q: how many more tokens match outside the trusted universe (ask again with `untrusted` to list them). */
  hidden: z.number().int().min(0).optional(),
  /** Of the tokens on this page that were assessed, by `chain:address`: what the last assessment says. A token not listed was never assessed. */
  availability: z.record(z.string(), TradabilitySummary).optional(),
});

// ---------- Strategies ----------

/**
 * What a strategy does when the output of a buy can be paid straight to its destination (the swap itself delivers: no
 * second transaction). forward: always buy to the strategy wallet and send on afterwards (the original behaviour, and the
 * default so stored strategies keep it). direct_or_defer: pay the destination in the swap; where a route can't be proven to
 * do that, keep the money in the pot and try again later. direct_or_forward: the same, but such a route buys to the wallet and
 * forwards afterwards (within the strategy's fee limit).
 */
export const DeliveryPolicy = z.enum(["forward", "direct_or_defer", "direct_or_forward"]);
export type DeliveryPolicy = z.infer<typeof DeliveryPolicy>;

/** How a finished buy's output actually reached its recipient. null on an execution = one from before this was recorded. */
export const DeliveryMode = z.enum(["direct", "forward", "none"]);
export type DeliveryMode = z.infer<typeof DeliveryMode>;

/** Addresses differ by chain family: Ethereum and BNB Smart Chain share one EVM address, Solana has its own. */
export const AddressFamily = z.enum(["evm", "solana"]);
export type AddressFamily = z.infer<typeof AddressFamily>;

export const Destination = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("hold") }),
  z.object({
    mode: z.literal("forward"),
    /** Where what the strategy buys on its own chain family goes. */
    address: z.string().min(20),
    delivery: DeliveryPolicy.default("forward"),
    /**
     * A basket across chains (docs/CHAIN_LANES.md) buys on several families, each lane delivering on its own chain to its family's
     * address: this names the other families' addresses, never the strategy's own (that is `address`). Left out: a basket on one family.
     */
    family: z.object({ evm: z.string().min(20).optional(), solana: z.string().min(20).optional() }).optional(),
  }),
]);
export type Destination = z.infer<typeof Destination>;

/** The address family of a chain's addresses; null for the simulator, which has no other family. */
export function addressFamily(chain: ChainKey): AddressFamily | null {
  const kind = CHAINS[chain].kind;
  return kind === "mock" ? null : kind;
}

/**
 * The address a forward destination names for what a strategy whose own chain is `home` buys on `chain`: `address` on its own family,
 * else that family's entry. Null when it names none (hold, or a family it has no address for).
 */
export function destinationOn(destination: Destination, home: ChainKey, chain: ChainKey): string | null {
  if (destination.mode !== "forward") return null;
  const family = addressFamily(chain);
  if (family === addressFamily(home)) return destination.address;
  return family ? (destination.family?.[family] ?? null) : null;
}

/** Every address a destination forwards to: the strategy's own and each other family's. */
export function destinationAddresses(destination: Destination): string[] {
  if (destination.mode !== "forward") return [];
  return [destination.address, ...Object.values(destination.family ?? {}).filter((a): a is string => a !== undefined)];
}

// ---------- Baskets (what to buy) ----------

/** Most alternative representations one basket item may list. */
export const MAX_ALTERNATIVES = 5;
/**
 * Most tokens of one basket, everywhere a basket's tokens are counted: saving and reading one, a batch's tokens, a basket check, a
 * liquidity or tradability request. 60 tokens over three chains were run in apps/server/test/scenarios (docs/research/2026-12-24-scenarios.md).
 */
export const MAX_BASKET_ITEMS = 60;

/** The longest a batch may wait for a cheaper network fee, hours, whatever a strategy asks for (ADR 0025; the wait itself: engine/gas-history.ts). */
export const MAX_GAS_WAIT_HOURS = 12;

export const BasketItem = z.object({
  token: z.union([z.literal("cash"), z.string().min(20, "must be the token's address, not its symbol")]),
  weightBps: z.number().int().min(1).max(10_000),
  /**
   * The chain this token is on when it is not the basket's own (chain lanes, docs/CHAIN_LANES.md). Left out: the basket's chain, so
   * every basket saved before lanes reads as it did. Never on the stablecoin share, which lives on the basket's chain.
   */
  chain: ChainKey.optional(),
  /**
   * A logical basket item: other tokens on the same chain that stand for the same underlying (for example an issuer's other
   * tokenized share), chosen by the owner. The planner buys the first one that isn't set aside, and only while `token` itself
   * is; it never buys a token that isn't listed. What the alternatives hold counts toward the item's weight.
   */
  alternatives: z.array(z.string().min(20)).max(MAX_ALTERNATIVES).optional(),
});
export type BasketItem = z.infer<typeof BasketItem>;
export const BasketInput = z.object({
  name: z.string().min(1).max(60),
  chain: ChainKey,
  description: z.string().max(300).default(""),
  /** Sector / theme label for grouping (e.g. "AI", "Memes", "Blue chips"). */
  sector: z.string().max(40).default(""),
  items: z
    .array(BasketItem)
    .min(1)
    .max(MAX_BASKET_ITEMS)
    .refine((items) => items.reduce((s, i) => s + i.weightBps, 0) === 10_000, "Weights must add up to 100%")
    // A token is a chain and an address: the same address on two chains is two tokens.
    .refine((items) => new Set(items.map((i) => `${i.chain ?? ""}:${i.token.toLowerCase()}`)).size === items.length, "Each token once")
    .refine((items) => items.every((i) => i.token !== "cash" || i.chain === undefined), "The stablecoin share has no chain of its own")
    .refine((items) => {
      // A token is the item or one of its alternatives, once in the whole basket; the stablecoin share has none. Alternatives are
      // on the item's chain.
      const all = items.flatMap((i) => [i.token, ...(i.alternatives ?? [])].map((t) => `${i.chain ?? ""}:${t.toLowerCase()}`));
      return new Set(all).size === all.length && items.every((i) => i.token !== "cash" || !i.alternatives?.length);
    }, "A token can be listed once, as an item or as one alternative"),
});
export type BasketInput = z.infer<typeof BasketInput>;
/**
 * In the answer to an edit only: the strategies it took from one chain to several, whose "Moves between chains" it turned off (ADR 0011).
 * Left out when there are none.
 */
export const MovesTurnedOff = z.array(z.object({ strategyId: Id, name: z.string() }));

/** In the answer to a save only: its tokens whose address no trusted source confirms (placement rule 1). Saved all the same; left out when none. */
export const UnverifiedTokens = z.array(z.object({ chain: ChainKey, token: z.string(), symbol: z.string() }));

export const Basket = BasketInput.extend({
  id: Id,
  createdAt: Iso,
  updatedAt: Iso,
  movesTurnedOff: MovesTurnedOff.optional(),
  unverified: UnverifiedTokens.optional(),
});
export type Basket = z.infer<typeof Basket>;

/** One saved edit of a basket's tokens or weights: what it held before and what it holds now. Tokens are addresses; names come from the catalog. */
export const BasketChange = z.object({
  id: z.number().int(),
  basketId: Id,
  basketName: z.string(),
  at: Iso,
  before: z.array(BasketItem),
  after: z.array(BasketItem),
});
export type BasketChange = z.infer<typeof BasketChange>;

// ---------- Strategies (when and how to buy) ----------

/** Which basket receives money: a fixed one, or a rotation that switches every period (sector of the week). */
export const Allocation = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("basket"), basketId: Id }),
  z.object({
    mode: z.literal("rotation"),
    period: z.enum(["day", "week", "month"]),
    basketIds: z.array(Id).min(2).max(12),
    /** Rotation slot 0 starts here (UTC); slot = floor(periods since anchor) mod length. */
    anchor: Iso,
  }),
]);
export type Allocation = z.infer<typeof Allocation>;

export const FeeLevel = z.enum(["economy", "standard", "fast"]);
export type FeeLevel = z.infer<typeof FeeLevel>;

/**
 * Catch-up speed: how much of each batch goes to the tokens furthest below their target, in bps (0…10000). A batch is
 * split in two: (10000 − catchUpBps) by the basket's target weights, and catchUpBps to the tokens under target, in
 * proportion to how far under they are. Buy-only: nothing is ever sold, a token over target just gets less.
 * - 0 ("off", the default for new strategies): every batch is split by the weights, whatever is held.
 * - 3000 ("gently"): every token keeps being bought; the holdings move to the weights over many batches.
 * - 10000 ("fast"): all of the batch goes to the tokens under target, until they reach it.
 * What is held is what this strategy bought, at today's prices. A token taken out of the basket still counts in the
 * total (target 0%, never bought again), so the remaining weights are measured against the whole portfolio. In a
 * rotation only the active basket's tokens count: each basket catches up on its own.
 */
export const CatchUpBps = z.number().int().min(0).max(10_000);
export const CATCH_UP_PRESETS = { off: 0, gently: 3_000, fast: 10_000 } as const;
export type CatchUpPreset = keyof typeof CATCH_UP_PRESETS;

/**
 * The older form of the catch-up speed, kept so clients written for it keep working: "weights" is catchUpBps 0, "drift"
 * is catchUpBps 10000. On input catchUpBps wins when both are given; without either a new strategy starts at 0 and an
 * edited one keeps its speed. On output it is "weights" at 0 and "drift" above 0.
 */
export const Rebalance = z.enum(["weights", "drift"]);
export type Rebalance = z.infer<typeof Rebalance>;

/** The catch-up speed a strategy input asks for (see CatchUpBps and Rebalance). */
export function catchUpOf(input: { catchUpBps?: number | undefined; rebalance?: Rebalance | undefined }): number {
  if (input.catchUpBps !== undefined) return input.catchUpBps;
  return input.rebalance === "drift" ? CATCH_UP_PRESETS.fast : CATCH_UP_PRESETS.off;
}

/** The legacy `rebalance` value returned next to a catch-up speed. */
export const rebalanceOf = (catchUpBps: number): Rebalance => (catchUpBps > 0 ? "drift" : "weights");

/**
 * Most tokens one batch buys: 1 to MAX_BASKET_ITEMS; "auto" for as many as are worth making: with the catch-up off, a buy whose network fee is at most a quarter
 * of the fee limit, or a cent at most, and one token from a pot that pays for none of those (ADR 0024, 0034; the share of a token left out goes to the others, and it
 * goes first next time); "all" for every token of the basket, each with its weight's
 * share of every batch: a leg below the smallest buy is not dropped, it is held, its money kept in the pot for that token until
 * what is kept for it is worth a buy.
 */
export const MaxAssetsPerBuy = z.union([z.number().int().min(1).max(MAX_BASKET_ITEMS), z.literal("auto"), z.literal("all")]);
export type MaxAssetsPerBuy = z.infer<typeof MaxAssetsPerBuy>;

/**
 * How eagerly a strategy spends. instant: buys what is buyable now, within the strategy's limits (what strategies made before this
 * setting do). adaptive: buys the legs that are worth their network fee; with a number of tokens or "all" it accumulates the rest per
 * token, each token's share kept for it, and with "auto" it spends that money on the others and owes the rest (ADR 0016, 0024). economy: like adaptive, but a leg is bought only once its fee is within half of maxFeePct.
 * Absent on older strategies, which read back as "instant"; a new strategy starts on "adaptive".
 */
export const ExecutionMode = z.enum(["instant", "adaptive", "economy"]);
export type ExecutionMode = z.infer<typeof ExecutionMode>;
/** The mode a strategy created without one starts on. */
export const DEFAULT_EXECUTION_MODE: ExecutionMode = "adaptive";

/**
 * How maxFeePct limits a batch's network fees.
 * - individual: every buy on its own pays at most maxFeePct of it (what strategies always did).
 * - portfolio: the batch's buys together pay at most maxFeePct of the batch, shared out equally; a small buy may then pay a larger
 *   share of itself than a big one, up to maxLegFeePct (three times maxFeePct when not set), so one tiny buy can't take the budget.
 * - hybrid: portfolio with the per-buy cap the owner sets (maxLegFeePct required).
 * The engine never raises these on its own: waiting, accumulating (executionMode) and cheaper routes work within them.
 */
export const FeePolicy = z.enum(["individual", "portfolio", "hybrid"]);
export type FeePolicy = z.infer<typeof FeePolicy>;

export const StrategyInput = z.object({
  name: z.string().min(1).max(80),
  enabled: z.boolean().default(false),
  walletId: Id,
  /**
   * What pays for buys: token addresses (new strategies use the chain's stablecoins, see CHAIN_STABLES), "*" for any
   * token, and "native" for the chain's coin. The native coin on a wallet pays the network fees, so "*" never covers
   * it: it funds a strategy only when "native" is listed.
   */
  triggerAssets: z.array(z.string()).min(1).default(["*"]),
  /** Share of each deposit put into the pot, in basis points (2500 = 25%). */
  percentBps: Bps.refine((v) => v > 0, "Must be above 0"),
  allocation: Allocation,
  /** Older form of catchUpBps; ignored when catchUpBps is given. */
  rebalance: Rebalance.optional(),
  catchUpBps: CatchUpBps.optional(),
  /**
   * At most this many different tokens per batch (fee control), or "auto": as many as are worth making (ADR 0024). Either way no
   * buy is planned below the smallest one maxFeePct allows (its network fee over maxFeePct), so a batch makes at most
   * batch / that many legs.
   */
  maxAssetsPerBuy: MaxAssetsPerBuy.default(1),
  /** Left out: a new strategy starts on "adaptive", an edit keeps the strategy's mode. */
  executionMode: ExecutionMode.optional(),
  schedule: ScheduleInput.default({ mode: "per_deposit" }),
  /** Don't spend the pot until it holds at least this much. */
  minBatchUsd: Usd.default(null),
  /** Wait (keep accumulating) while the expected network fee exceeds this share of the batch, %. */
  maxFeePct: z.number().min(0.1).max(50).default(2),
  /**
   * How long a buy the market refused at its swap (the price moved past the slippage, a venue failed) is tried again, always within the
   * limits, before its money returns to the pot, minutes. Left out: 30 for a new strategy, an edit keeps the strategy's.
   */
  retryMinutes: z.number().int().min(5).max(360).optional(),
  /**
   * How long a batch that is due may wait for a cheaper network fee on a chain where gas is costly (Ethereum), hours: it is bought once
   * the base fee is at or under the median of the last 7 days, and when the hours are up whatever the fee (ADR 0025). 0: never waits.
   * Left out: 0 for a new strategy, an edit keeps the strategy's. Only a batch on its own schedule waits, and no limit changes.
   */
  gasWaitHours: z.number().int().min(0).max(MAX_GAS_WAIT_HOURS).optional(),
  /** Whether maxFeePct holds for each buy or for the batch as a whole (see FeePolicy). Strategies saved before it: individual. */
  feePolicy: FeePolicy.default("individual"),
  /** portfolio and hybrid: the most one buy's fee may be of it, %. Null: three times maxFeePct (portfolio); hybrid needs it. */
  maxLegFeePct: z.number().min(0.1).max(50).nullable().default(null),
  feeLevel: FeeLevel.default("economy"),
  /** Deposits below this are ignored (dust / spam). */
  minDepositUsd: Usd.default(null),
  minTradeUsd: Usd.default(null),
  maxTradeUsd: Usd.default(null),
  dailyCapUsd: Usd.default(null),
  slippageBps: z.number().int().min(1).max(5_000).default(100),
  maxPriceImpactBps: z.number().int().min(1).max(10_000).default(300),
  minLiquidityUsd: Usd.default(null),
  /**
   * The share of a basket token that can't be bought when a batch is planned (no route, no current reference price, no coin
   * for its account yet): "keep" leaves it in the pot, reserved for that token, until it can be bought; "redistribute" lets the
   * batch spend it on the other tokens (the token is then owed it, or caught up by holdings).
   */
  unavailableFunds: z.enum(["keep", "redistribute"]).default("keep"),
  /**
   * What the close dialog proposes for the strategy's remaining pot: ask (the default), return to the chain's primary wallet, or keep
   * it on the wallet. Only a suggestion: closing is always the owner's explicit action, and nothing is sent without it.
   */
  onClose: z.enum(["ask", "return_primary", "keep"]).default("ask"),
  /**
   * Extra rules for tokenized stocks in the basket. Outside US market hours DEX prices drift without
   * an anchor, so by default stock legs wait for the session (crypto legs still buy), and every
   * stock buy must be within maxPremiumPct of the underlying share price.
   */
  stockRules: z
    .object({
      tradingHours: z.enum(["market_hours", "any"]).default("market_hours"),
      maxPremiumPct: z.number().min(0.1).max(50).nullable().default(2),
      /**
       * With tradingHours "any", what a stock buy outside the US session is checked against: "wait" for a current share price
       * (none exists while the market is closed, so the buy waits for the open), or "last_close": the share's last price from
       * the latest session, within maxPremiumPct. The premium check itself is never skipped.
       */
      closedMarket: z.enum(["wait", "last_close"]).default("wait"),
      /**
       * ANY_TIME_DEX only: when no current share price exists (night, weekends), the most the DEX price may be above the share's last
       * close, %. Keeps a broken or drained pool from filling far off the last known price. Null: no such check (the buy is guarded
       * by slippage, price impact and the aggregator check alone). A buy with a current share price is checked by maxPremiumPct.
       */
      maxLastClosePremiumPct: z.number().min(0.1).max(50).nullable().default(null),
    })
    .default({ tradingHours: "market_hours", maxPremiumPct: 2, closedMarket: "wait", maxLastClosePremiumPct: null }),
  /**
   * When and against which price tokenized stocks are bought (see PricingPolicy). Left out on a new strategy, it is
   * DEFAULT_PRICING_POLICY (ANY_TIME_DEX); left out on an edit, it follows stockRules (tradingHours and closedMarket, the older
   * form); given, it wins over them and they are stored to match. Always present on a saved strategy.
   * Every policy but STRICT_MARKET_HOURS needs a premium limit (stockRules.maxPremiumPct): without one there is no price to check.
   */
  pricingPolicy: PricingPolicy.optional(),
  /** "auto" picks the best quote across the chain's DEXes. */
  dex: z.union([z.literal("auto"), DexId]).default("auto"),
  destination: Destination.default({ mode: "hold" }),
  /**
   * Chains the strategy also takes USDT and USDC on, besides those its baskets buy on (ADR 0031): it gets a wallet there, and what lands
   * on it moves to the chains it buys on while "Moves between chains" is on. The strategy's own chain is never listed.
   * Left out: none for a new strategy, an edit keeps the strategy's.
   */
  depositChains: z.array(ChainKey).max(8).optional(),
});
export type StrategyInput = z.infer<typeof StrategyInput>;

/** Why one stock token of a strategy waits (see StrategyState.stockWaits). */
export const StockWait = z.object({
  token: z.string(),
  symbol: z.string().nullable(),
  /** session: its policy waits for a session; premium: the DEX price is above the share by more than the limit; the rest as in asset health. */
  code: z.string(),
  reason: z.string().nullable(),
  /** ISO time it is looked at again (the session's open, the end of a wait). */
  nextCheckAt: z.string().nullable(),
  /** premium: the premium found and the strategy's limit, %. */
  premiumPct: z.number().optional(),
  limitPct: z.number().nullable().optional(),
  /** independent_price on a small buy: about the smallest buy that would pass, USD. */
  minUsd: z.number().optional(),
  /** The limit it ran into, with what was measured. Absent when no limit holds it, and from older servers. */
  limitHit: LimitHit.optional(),
});
export type StockWait = z.infer<typeof StockWait>;

export const PotEntry = z.object({
  asset: z.string(),
  symbol: z.string().nullable(),
  decimals: z.number().nullable(),
  amount: BaseUnits,
  usdValue: Usd,
  /** The chain the asset is on, for a strategy with lanes (the pot spans chains); absent on a single-chain strategy. */
  chain: ChainKey.optional(),
});
export const StrategyState = z.object({
  pot: z.array(PotEntry),
  potUsd: z.number().nullable(),
  activeBasketId: Id.nullable(),
  /** Next rotation switch (rotation only). */
  nextBasketAt: Iso.nullable(),
  /** Next scheduled spend (interval and calendar). In the past: the run is due and spends the pot as soon as there is money. */
  nextRunAt: Iso.nullable(),
  /** The next few times of the schedule from now on. Empty without a clock, and from older servers. */
  nextRuns: z.array(Iso).default([]),
  lastBatchAt: Iso.nullable(),
  /** Why the pot is waiting, if it is ("fee $0.84 > 2% of $12.10"). */
  waitingReason: z.string().nullable(),
  /** When a buy that failed is next tried by itself; the owner may run it now. Null or absent: nothing to try. */
  retryAt: Iso.nullable().optional(),
  /**
   * The strategy's stock tokens that its policy and limits keep from buying now, each with why: the session (with the time it
   * opens), a premium over the limit, no share price, a buy too small to pass the price check. Empty when none waits; absent from
   * older servers.
   */
  stockWaits: z.array(StockWait).default([]),
  /**
   * A strategy with lanes (a basket on several chains): per lane, what it holds to buy with and what is owed to it from deposits that
   * landed on another chain. Empty on a single-chain strategy.
   */
  lanes: z
    .array(
      z.object({
        chain: ChainKey,
        potUsd: z.number().nullable(),
        owed: z.array(LaneWait),
        /** The basket's stablecoin share of deposits that landed here, kept on this chain (no lane's pot). Absent from older servers. */
        cashUsd: z.number().nullable().default(0),
        /** Money moving to this lane from another chain (a lane transfer under way), priced where it left. Absent from older servers. */
        inTransitUsd: z.number().nullable().default(0),
        /** Why what the lane's pot holds isn't spent yet; null when it holds nothing or nothing holds it. Absent from older servers. */
        potWait: WaitRecord.nullable().optional(),
        /** The pot, with what is owed to it where that waits for it, is too small to buy: the deposit that fixes it. Null: none is known to. */
        topUp: TopUp.nullable().optional(),
      }),
    )
    .default([]),
  /** A single-chain strategy's own top-up (a lane has its own). Absent or null: its pot doesn't wait for size, or no deposit is known to fix it. */
  topUp: TopUp.nullable().optional(),
});
export type StrategyState = z.infer<typeof StrategyState>;

/**
 * Where "Moves between chains" starts for a new strategy (ADR 0011): off, so a deposit of a few dollars buys where it lands instead of
 * waiting for a transfer that costs more than it is worth. One default for the panel, the API and agent tools; strategies made before
 * keep what they have stored.
 */
export const DEFAULT_LANE_TRANSFERS = false;

/**
 * The wallet to use on a chain the strategy doesn't have one on yet: a free one of the pool (`use.state` "free"). A chain left out gets
 * one from the engine (ADR 0014). Only the request carries it: a wallet, once given, stays the strategy's.
 */
const LaneWallets = z.partialRecord(ChainKey, Id);

/** What editing a strategy takes: its settings, whole, and wallets for the chains the edit adds. */
export const StrategyUpdate = StrategyInput.extend({ laneWallets: LaneWallets.optional() });
export type StrategyUpdate = z.infer<typeof StrategyUpdate>;

/** What creating a strategy takes: its settings and the owner's switch "Moves between chains", which an edit never carries. */
export const StrategyCreate = StrategyInput.extend({
  laneTransfers: z.boolean().default(DEFAULT_LANE_TRANSFERS),
  /** Left out: the engine gives it a free wallet of the pool, or a new one (ADR 0014). Naming one is an explicit choice. */
  walletId: Id.optional(),
  /** false: refuse a named wallet that another strategy has. Left out (older clients): such a wallet becomes shared. */
  shareWallet: z.boolean().optional(),
  laneWallets: LaneWallets.optional(),
});
export type StrategyCreate = z.infer<typeof StrategyCreate>;

/**
 * Where a strategy is in its life. draft: never ran and nothing moved; active: on; paused: off, its pot and history kept;
 * closing: closed by the owner, its unsigned buys cancelled, its pot being moved as the owner chose; settlement_pending: closed,
 * waiting for buys already sent to settle; archived: closed for good, read-only, its history kept.
 */
export const StrategyLifecycle = z.enum(["draft", "active", "paused", "closing", "settlement_pending", "archived"]);
export type StrategyLifecycle = z.infer<typeof StrategyLifecycle>;

/** One chain of a strategy on several (its baskets' and its deposit chains): its own wallet there (the first is the strategy's primary one). */
export const StrategyLane = z.object({ chain: ChainKey, walletId: Id, address: z.string() });
export type StrategyLane = z.infer<typeof StrategyLane>;

export const Strategy = StrategyInput.extend({
  id: Id,
  lifecycle: StrategyLifecycle,
  closedAt: Iso.nullable(),
  schedule: Schedule.default({ mode: "per_deposit" }),
  chain: ChainKey,
  /** Always both: the speed, and its older form for clients that only know that. */
  rebalance: Rebalance,
  catchUpBps: CatchUpBps,
  pricingPolicy: PricingPolicy,
  /** Always set: "instant" for a strategy saved before the setting existed (and for a server that doesn't send it). */
  executionMode: ExecutionMode.default("instant"),
  retryMinutes: z.number().int().min(5).max(360).default(30),
  /** Always set: 0 for a strategy saved before the setting existed. */
  gasWaitHours: z.number().int().min(0).max(MAX_GAS_WAIT_HOURS).default(0),
  /** Always set: empty for a strategy saved before the setting existed. */
  depositChains: z.array(ChainKey).default([]),
  /** The strategy's wallet on every chain its basket touches or it takes deposits on, primary first; empty when it runs on one chain. */
  lanes: z.array(StrategyLane).default([]),
  /** The owner's switch "Moves between chains" for this strategy (ADR 0005, 0011). Absent from older servers: on. */
  laneTransfers: z.boolean().default(true),
  movesTurnedOff: MovesTurnedOff.optional(),
  /** Wallets where this and the other enabled strategies take more than 100% of the same asset together (saved before that was refused). */
  overAllocated: z.array(z.object({ walletId: Id, percentBps: z.number() })).optional(),
  createdAt: Iso,
  updatedAt: Iso,
  state: StrategyState,
});
export type Strategy = z.infer<typeof Strategy>;

/** A token is on target while its share is within this many bps (2 percentage points) of its target weight. */
export const ON_TARGET_BPS = 200;

export const HoldingStatus = z.enum(["on_target", "under", "over", "removed"]);
export type HoldingStatus = z.infer<typeof HoldingStatus>;

/** Ask what a strategy's next buys would be; optionally with one of its baskets as it would be saved. */
export const SplitPreviewRequest = z.object({
  /** One of the strategy's baskets with the tokens and weights about to be saved. Left out: the active basket as it is. */
  basket: z.object({ id: Id, items: BasketInput.shape.items }).optional(),
});
export type SplitPreviewRequest = z.infer<typeof SplitPreviewRequest>;

/**
 * What a strategy's next buys would be with what it holds now, worked out by the engine's own split at today's prices
 * and network fee, without quotes. The rows are the basket's tokens, then what is held outside it (single basket only).
 */
export const SplitPreview = z.object({
  basketId: Id,
  catchUpBps: CatchUpBps,
  /**
   * The batch the split is worked out for, USD: the pot (at least the smallest batch the schedule and the fee limit let it spend), or with an
   * empty pot the average of the latest batches. Null when neither is known: the split then follows the weights.
   */
  batchUsd: z.number().nullable(),
  /** What counts as held, USD (see CatchUpBps). */
  heldUsd: z.number(),
  rows: z.array(
    z.object({
      token: z.string(),
      symbol: z.string().nullable(),
      targetWeightBps: z.number().int(),
      /** Share of what counts as held, bps; null while nothing is held. */
      currentWeightBps: z.number().int().nullable(),
      valueUsd: z.number(),
      /** Share of the next batch, bps; 0 = not bought in it. */
      nextShareBps: z.number().int(),
      /** False: taken out of the basket. Kept and counted in the total, never bought again. */
      inBasket: z.boolean(),
      /** Against the target, ±ON_TARGET_BPS; null while nothing is held. */
      status: HoldingStatus.nullable(),
    }),
  ),
  /**
   * Batches of batchUsd until every row is within ON_TARGET_BPS of its target, if prices stayed where they are.
   * 0 = on target now. Null = not within 1000 batches (catch-up off with fewer tokens per buy than the basket has never
   * gets there), or no batch size to go by.
   */
  batchesToTarget: z.number().int().nullable(),
});
export type SplitPreview = z.infer<typeof SplitPreview>;

/** What the next batch would buy right now, with live quotes. */
/** Money already sitting on a strategy's wallet that is not promised to any pot or pending trade. */
export const FundingSource = z.object({
  asset: z.string(),
  symbol: z.string(),
  decimals: z.number().int(),
  /** On-chain balance, base units. */
  balance: z.string(),
  /** Held for open pots, unfinished trades and the gas reserve. */
  reserved: z.string(),
  /** What can be added to this strategy now. */
  available: z.string(),
  availableUsd: z.number().nullable(),
  /** The latest deposits of it are still being read, so nothing of it can be used yet. */
  unread: z.boolean().optional(),
});
export type FundingSource = z.infer<typeof FundingSource>;
export const StrategyFund = z.object({
  asset: z.string(),
  /** Base units, or "max" for everything available. */
  amount: z.string().regex(/^(\d+|max)$/),
  /** Spend the pot right away instead of waiting for the schedule. */
  runNow: z.boolean().default(true),
});
export type StrategyFund = z.infer<typeof StrategyFund>;
export const StrategyFundResult = z.object({ added: z.string(), executions: z.number().int(), waitingReason: z.string().nullable() });
export type StrategyFundResult = z.infer<typeof StrategyFundResult>;

const BatchPreviewLeg = z.object({
  assetIn: z.string(),
  assetOut: z.string(),
  symbolOut: z.string().nullable(),
  amountIn: BaseUnits,
  usdValue: Usd,
  targetWeightBps: z.number(),
  currentWeightBps: z.number().nullable(),
  quote: z.lazy(() => QuoteView).nullable(),
  error: z.string().nullable(),
  /** Why this leg can't be paid to the recipient directly right now (the owner's policy then applies: wait, or buy and send on); null when it can. */
  directBlocked: z.string().nullable().optional(),
  /** The executor's own checks on this quote: what it would do with the buy now. */
  check: z.object({ ok: z.boolean(), code: z.string().nullable(), reason: z.string().nullable() }).nullable().optional(),
});

/** Where the bought tokens go and what getting them there costs, so the owner sees the whole operation before it runs. */
const BatchPreviewDelivery = z.object({
  chain: ChainKey,
  /** The strategy wallet: it spends the input and signs. */
  source: z.string(),
  /** Who receives the output: the destination, or null when the tokens stay on the wallet. */
  recipient: z.string().nullable(),
  recipientLabel: z.string().nullable(),
  policy: DeliveryPolicy.nullable(),
  /** What the engine tries first: direct (the swap pays the recipient), forward (buy to the wallet, send on), none (stay on the wallet). */
  plan: DeliveryMode,
  /** Estimated network fees of the buys themselves (swaps and token approvals), USD. */
  swapFeeUsd: z.number().nullable(),
  /** What one extra transfer per bought token would add: paid only on the forward path (never on a direct delivery), USD. */
  forwardFeeUsd: z.number().nullable(),
  /** Transactions the owner's wallet signs for this batch on the planned path (approvals included only when known). */
  transactions: z.number().int(),
  /**
   * The most transactions a direct delivery can add for opening the recipient's token account (Solana: one per bought token whose
   * account the recipient doesn't have yet; the plan can't tell which without reading the chain). 0 where no setup exists.
   */
  setupTransactions: z.number().int().optional(),
});

/** ready: the batch could run now. waiting: it can't yet. empty: nothing to plan. */
const BatchPreviewStatus = z.enum(["ready", "waiting", "empty"]);

/**
 * One lane of a strategy with a basket on several chains, planned as the scheduler plans it: on the lane's own wallet and chain,
 * with the money that wallet can spend (not what is owed to another lane), quoted and checked there, its costs in its chain's coin
 * and its tokens delivered to the address of its chain family. The strategy's own chain is the preview's top level, not a lane here.
 */
export const BatchLanePreview = z.object({
  chain: ChainKey,
  walletId: Id,
  totalUsd: z.number().nullable(),
  feeEstimateUsd: z.number().nullable(),
  legs: z.array(BatchPreviewLeg),
  costs: z
    .lazy(() => BatchCosts)
    .nullable()
    .optional(),
  delivery: BatchPreviewDelivery.optional(),
  status: BatchPreviewStatus,
  /** Why this lane can't buy yet, in the scheduler's words. */
  waitingReason: z.string().nullable(),
  /** The lane's own wait as a code and figures, as in StrategyState.lanes. Absent from older servers. */
  wait: WaitRecord.nullable().optional(),
  blockingReasons: z.array(z.string()),
  nextCheckAt: z.string().nullable(),
  /** Money that landed on another chain for this lane and has not moved here yet, with what it waits for. */
  owed: z.array(LaneWait),
});
export type BatchLanePreview = z.infer<typeof BatchLanePreview>;

export const BatchPreview = z.object({
  basketId: Id,
  totalUsd: z.number().nullable(),
  feeEstimateUsd: z.number().nullable(),
  legs: z.array(BatchPreviewLeg),
  /** What the batch costs in the chain's coin: fees spent, rent locked (refundable), and whether the wallet has enough of it. */
  costs: z
    .lazy(() => BatchCosts)
    .nullable()
    .optional(),
  delivery: BatchPreviewDelivery.optional(),
  /**
   * ready: the batch could run now. waiting: it can't yet (session, schedule, minimum, a token set aside, the strategy is off):
   * the legs, if any, show the plan on the current configuration for information, with each one's checks. empty: nothing to plan.
   */
  status: BatchPreviewStatus.optional(),
  waitingReason: z.string().nullable().optional(),
  blockingReasons: z.array(z.string()).optional(),
  nextCheckAt: z.string().nullable().optional(),
  /** The strategy configuration this preview was planned with (it changes when the basket or rules change). */
  configurationVersion: z.number().int().optional(),
  /**
   * Everything above is the strategy's own chain's lane. A strategy with a basket on several chains adds the other lanes here, each
   * planned on its own wallet and chain. Absent on a strategy on one chain.
   */
  lanes: z.array(BatchLanePreview).optional(),
});

/** Gas health of a wallet: how many swaps its native balance still pays for. */
export const GasStatus = z.object({
  native: BaseUnits,
  reserve: BaseUnits,
  swapFee: z.object({ economy: BaseUnits.nullable(), standard: BaseUnits.nullable(), fast: BaseUnits.nullable() }),
  swapFeeUsd: z.object({ economy: Usd, standard: Usd, fast: Usd }),
  /** Swaps the balance pays for at economy level. */
  runway: z.number().nullable(),
  low: z.boolean(),
});
export type GasStatus = z.infer<typeof GasStatus>;

const FeeByLevel = z.object({ economy: Usd, standard: Usd, fast: Usd });
/**
 * One buy's network fee in USD, as the fee limit counts it: paid with a token (the approval it sends first, on chains that
 * need one, included) or with the chain's coin, about 2.1 times as much from a vault wallet. A strategy's smallest buy is
 * this over maxFeePct. Null where the fee or the coin's price is unknown.
 */
export const BuyFee = z.object({ token: FeeByLevel, native: FeeByLevel });
export type BuyFee = z.infer<typeof BuyFee>;
/** Whose buys: a vault wallet pays more for the same swap. Without one, a buy from a wallet of its own. */
export const BuyFeeQuery = z.object({ walletId: Id.optional() });

// ---------- Deposits ----------

export const DepositStatus = z.enum(["pending", "confirmed", "ignored"]);
/**
 * A deposit over every strategy that took from it, USD. taken: what they took of it, less than the deposit when their shares are;
 * bought: confirmed buys only; buying: held by buys not confirmed yet; waiting: for the next buy or a move, moving included;
 * kept: the stablecoin share; needsYou: a stopped transfer, one waiting for approval, or a failed buy nobody can
 * tell the end of; untraced: the books don't say where it went. What was set aside, withdrawn or closed
 * out is in taken alone.
 */
export const DepositSummary = z.object({
  takenUsd: z.number(),
  boughtUsd: z.number(),
  buyingUsd: z.number(),
  waitingUsd: z.number(),
  keptUsd: z.number(),
  needsYouUsd: z.number(),
  untracedUsd: z.number(),
});
export type DepositSummary = z.infer<typeof DepositSummary>;

export const Deposit = z.object({
  id: Id,
  chain: ChainKey,
  walletId: Id,
  txHash: z.string(),
  logIndex: z.number().int(),
  asset: z.string(),
  symbol: z.string().nullable(),
  decimals: z.number().int().nullable(),
  amount: BaseUnits,
  fromAddress: z.string().nullable(),
  blockNumber: z.string(),
  status: DepositStatus,
  usdValue: Usd,
  /** No real money behind it: a test deposit, or any deposit on the simulator chain. */
  simulated: z.boolean(),
  detectedAt: Iso,
  /**
   * Money of the strategy's own arriving from its other chain, not a new deposit: it must never be announced or counted as one.
   * `moveId` is the transfer it belongs to; null while a transfer is under way and this can't be told apart from a deposit yet.
   */
  lane: z.object({ moveId: z.string().nullable() }).optional(),
  /** First seen later than the owner's limit (maxDepositAgeSec): on the wallet, free, and not invested by itself. */
  tooOld: z.boolean().optional(),
  /** In lists (the deposits page, the activity feed); left out when no strategy took from it or it has no price. */
  summary: DepositSummary.optional(),
});
export type Deposit = z.infer<typeof Deposit>;

/**
 * What became of one part of a deposit in a strategy's books (docs/CHAIN_LANES.md, "How a deposit flows"):
 * scheduled: on the lane it landed on, waiting for that lane's next buy; buying: held by a buy not confirmed yet; bought: spent by a confirmed buy; returned: a buy didn't go through
 * and gave it back to the pot; held: owed to another lane, kept on the chain it landed on until it moves (a transfer planned but not
 * sent included); in_transit: moving to its lane; stopped: its transfer waits for the owner; arrived: on its lane (credited there);
 * refunded: the move was refunded and the money is owed again; cash: the basket's stablecoin share, kept where it landed; ignored: set aside, the
 * deposit is below the strategy's minDepositUsd; closed: taken out when the strategy closed; withdrawn: sent off the wallet by a
 * withdrawal the owner confirmed with the master password (ADR 0006); unsettled: a buy ended and nobody can tell whether its swap landed,
 * so the owner checks it; untraced: the books don't say where it went on to. Money is followed to its end: what a buy gave back and a later
 * buy spent is bought, and returned, arrived and refunded are said only of money still where that left it.
 */
export const DepositPartStatus = z.enum([
  "scheduled",
  "buying",
  "bought",
  "returned",
  "held",
  "in_transit",
  "stopped",
  "unsettled",
  "arrived",
  "refunded",
  "cash",
  "ignored",
  "closed",
  "withdrawn",
  "untraced",
]);
export type DepositPartStatus = z.infer<typeof DepositPartStatus>;

export const DepositPart = z.object({
  /** The chain the part is for: its lane (held, in transit, arrived), else the chain it landed on. */
  chain: ChainKey,
  amount: BaseUnits,
  usd: Usd,
  status: DepositPartStatus,
  /** What it waits for, in the engine's words; null when nothing is left to wait for. */
  reason: z.string().nullable(),
  /** The same as a code and figures (held, scheduled); left out when nothing is left to wait for, and by older servers. */
  wait: WaitRecord.optional(),
  /** When its lane buys next (scheduled, on an interval). */
  nextAt: Iso.nullable(),
});
export type DepositPart = z.infer<typeof DepositPart>;

/**
 * One strategy's take of a deposit. credited: split into `parts`; paused: the strategy was off, nothing was credited; it is picked
 * up when the strategy is turned on, if `pickup` (a real deposit within the age limit).
 */
export const DepositAllocation = z.object({
  strategyId: Id,
  name: z.string(),
  state: z.enum(["credited", "paused"]),
  /** The strategy's share of the deposit (its percent of it). */
  usd: Usd,
  parts: z.array(DepositPart),
  pickup: z.boolean(),
  /** The strategy's minDepositUsd, when a part is ignored for it. */
  minDepositUsd: z.number().nullable(),
});
export type DepositAllocation = z.infer<typeof DepositAllocation>;

export const DepositSplit = z.object({
  depositId: Id,
  strategies: z.array(DepositAllocation),
  /** The moves between chains that carried part of it. */
  moves: z.array(z.object({ id: Id, sourceChain: ChainKey, destChain: ChainKey })).optional(),
});
export type DepositSplit = z.infer<typeof DepositSplit>;

export const SimulateDeposit = z.object({
  walletId: Id,
  asset: z.string(),
  /** Base units. */
  amount: BaseUnits,
});

// ---------- Executions ----------

/**
 * gas_topup: part of a token batch swapped to the native coin when the wallet runs low on gas.
 * close_accounts: closes empty Solana token accounts of the wallet; their rent deposit returns to the wallet itself.
 */
export const ExecutionKind = z.enum(["auto_buy", "manual_buy", "forward", "withdraw", "gas_topup", "close_accounts"]);
export const ExecutionStatus = z.enum([
  "held", // created while the kill switch was on; waits for release or cancel
  "pending",
  "quoted",
  "simulated",
  "signed", // raw transaction persisted, not yet confirmed as broadcast
  "submitted",
  "confirmed",
  "failed",
  "skipped",
  "cancelled",
]);
export type ExecutionStatus = z.infer<typeof ExecutionStatus>;
export const TERMINAL_STATUSES: ExecutionStatus[] = ["confirmed", "failed", "skipped", "cancelled"];

export const Execution = z.object({
  id: Id,
  kind: ExecutionKind,
  mode: z.enum(["paper", "live"]),
  status: ExecutionStatus,
  chain: ChainKey,
  walletId: Id,
  depositId: Id.nullable(),
  strategyId: Id.nullable(),
  batchId: Id.nullable(),
  parentId: Id.nullable(),
  assetIn: z.string(),
  assetOut: z.string().nullable(),
  amountIn: BaseUnits,
  expectedOut: BaseUnits.nullable(),
  minOut: BaseUnits.nullable(),
  actualOut: BaseUnits.nullable(),
  toAddress: z.string().nullable(),
  dex: z.string().nullable(),
  route: z.string().nullable(),
  priceImpactBps: z.number().nullable(),
  usdValue: Usd,
  txHash: z.string().nullable(),
  feeNative: BaseUnits.nullable(),
  feeUsd: Usd,
  error: z.string().nullable(),
  attempts: z.number().int(),
  createdAt: Iso,
  updatedAt: Iso,
  /**
   * How the output of a buy reached `toAddress`: direct (the swap paid it), forward (bought to the wallet, then sent on) or
   * none (stays on the wallet). Null: one from before this was recorded, read as forward when `toAddress` is set.
   */
  delivery: DeliveryMode.nullable().optional(),
  /** What the strategy (or the manual buy) asked for when this was planned; the engine tries direct first for the direct_* policies. */
  deliveryPolicy: DeliveryPolicy.nullable().optional(),
  /**
   * false: the receipt could not prove how much arrived, so `actualOut` holds the guaranteed minimum, not a measurement.
   * Null/absent: not a buy, not finished, or recorded before this existed.
   */
  outMeasured: z.boolean().nullable().optional(),
  /**
   * Where the operation stands, in the words of its lifecycle: CREATED, VALIDATING, WAITING_FOR_RPC, WAITING_FOR_GAS,
   * WAITING_FOR_VAULT, READY_TO_SIGN, SIGNED, CONFIRMING (sent, not final), CONFIRMED, FAILED, CANCELLED, SKIPPED, HELD.
   */
  phase: z
    .enum([
      "CREATED",
      "VALIDATING",
      "WAITING_FOR_RPC",
      "WAITING_FOR_GAS",
      "WAITING_FOR_VAULT",
      "READY_TO_SIGN",
      "SIGNED",
      "CONFIRMING",
      "CONFIRMED",
      "FAILED",
      "CANCELLED",
      "SKIPPED",
      "HELD",
    ])
    .optional(),
  /** Whether a transaction of it was ever signed (and so may be on chain): false means nothing could have left the wallet. */
  transactionSubmitted: z.boolean().optional(),
  /**
   * For transfers (withdrawals, forwards): NOT_SENT (no transaction was signed: the funds can't have moved), IN_FLIGHT (signed or
   * sent, being confirmed), TRANSFERRED (confirmed on chain), UNVERIFIED (a signed transaction's fate is not settled yet).
   */
  fundsStatus: z.enum(["NOT_SENT", "IN_FLIGHT", "TRANSFERRED", "UNVERIFIED"]).nullable().optional(),
  /** The last error as a code (RPC_RATE_LIMITED, RPC_FORBIDDEN, …) and its technical detail, for a Details section. */
  errorCode: z.string().nullable().optional(),
  errorDetail: z.string().nullable().optional(),
  /** The error's public code (DVF-BUY-001, …; see ERROR_CODES), derived from what was recorded; null when nothing failed. */
  dvfCode: z.string().nullable().optional(),
  /** Withdrawals sent together (one request of several assets) share this id; see GET /api/withdrawals/:groupId. */
  groupId: z.string().nullable().optional(),
  /** The strategy's limit a waiting, skipped or failed buy ran into, with what was measured; null when it was none of them. */
  limitHit: LimitHit.nullable().optional(),
  /** A buy the market refused at the swap (slippage, a venue of the route): its tries. Null when it is not in that state. */
  retry: RetryState.nullable().optional(),
  /** The last swap of this buy that was refused, kept after a later try went through. */
  swapFailure: SwapFailure.nullable().optional(),
  /** Rent deposited into accounts opened for the recipient (Solana token accounts), native base units. Not a fee: it stays on that account. */
  rentNative: BaseUnits.nullable().optional(),
  /** The part of `feeNative` that paid for token approvals (EVM). */
  approveFeeNative: BaseUnits.nullable().optional(),
  /** How the engine changed what was asked, e.g. "Sent balance minus the network fee" (then `amountIn` is what was sent). */
  note: z.string().nullable().optional(),
});
export type Execution = z.infer<typeof Execution>;

export const ExecutionQuery = z.object({
  status: ExecutionStatus.optional(),
  kind: ExecutionKind.optional(),
  chain: ChainKey.optional(),
  strategyId: z.string().optional(),
  walletId: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});
export const DepositQuery = z.object({
  chain: ChainKey.optional(),
  walletId: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});

// ---------- Trading ----------

export const QuoteRequest = z.object({
  walletId: Id,
  assetIn: z.string(),
  assetOut: z.string(),
  amountIn: BaseUnits,
  slippageBps: z.number().int().min(1).max(5_000).default(100),
  dex: z.union([z.literal("auto"), DexId]).default("auto"),
});
export type QuoteRequest = z.infer<typeof QuoteRequest>;

export const QuoteView = z.object({
  dex: DexId,
  route: z.string(),
  amountIn: BaseUnits,
  expectedOut: BaseUnits,
  minOut: BaseUnits,
  priceImpactBps: z.number().nullable(),
  liquidityUsd: z.number().nullable(),
  gasEstimate: BaseUnits.nullable(),
  usdValueIn: Usd,
  warnings: z.array(z.string()),
});
export type QuoteView = z.infer<typeof QuoteView>;

export const ManualTrade = QuoteRequest.extend({
  confirm: z.literal(true),
  /**
   * Pay the bought tokens straight to this address, which must be in the address book (owner session only). Without it
   * the tokens stay on the wallet, as before.
   */
  to: z.string().min(20).optional(),
  /** With `to`: what to do on a route that can't deliver directly. direct_or_defer (default) refuses the buy; direct_or_forward buys to the wallet and sends on. */
  delivery: z.enum(["direct_or_defer", "direct_or_forward"]).default("direct_or_defer"),
});
export const Withdraw = z.object({
  walletId: Id,
  asset: z.string(),
  amount: BaseUnits,
  to: z.string().min(20),
  confirm: z.literal(true),
  /**
   * The same key again (a second click, a retried request, a timeout) returns the withdrawal it first created instead of creating
   * another: one key, at most one transfer.
   */
  idempotencyKey: z.string().min(8).max(100).optional(),
  /** Withdrawals sent together share it: GET /api/withdrawals/:groupId reports them as one operation. */
  groupId: z.string().min(8).max(100).optional(),
  /**
   * A recipient that is neither in the address book nor one of this installation's wallets: the owner confirms it with the master
   * password (as adding it to the address book would), and may save it there under a name. Never accepted from an API key.
   */
  confirmNewAddress: z.object({ password: z.string().min(1), saveAs: z.string().min(1).max(64).optional() }).optional(),
  /**
   * A withdrawal takes only the wallet's free balance (ADR 0006). To take more, money credited to strategies or owed to lanes, the
   * owner confirms it with the master password: the extra amount is taken from those credits, and given back if nothing was sent.
   * Owner session only, live mode only.
   */
  spendCommitted: z.object({ password: z.string().min(1) }).optional(),
});

/** Several withdrawals sent together: each asset's transfer on its own, and how many went through. */
export const WithdrawalGroup = z.object({
  groupId: z.string(),
  total: z.number().int(),
  transferred: z.number().int(),
  inFlight: z.number().int(),
  failed: z.number().int(),
  waiting: z.number().int(),
  items: z.array(z.lazy(() => Execution)),
});
/** Without `to`, the fee of a transfer to the wallet itself: it differs only for a recipient that runs code (EVM contracts). */
export const WithdrawEstimateQuery = z.object({ asset: z.string(), to: z.string().min(20).optional() });
export const WithdrawEstimate = z.object({
  asset: z.string(),
  /** What the wallet holds of `asset`, base units. */
  balance: BaseUnits,
  /** This transfer's expected network fee, in the chain's coin (base units). */
  fee: BaseUnits,
  feeUsd: Usd,
  /**
   * The most a withdrawal of `asset` can send: the balance, less what the engine keeps for the fee when `asset` is the chain's
   * coin (on EVM chains more than `fee`, for gas price moves; the unspent part stays on the wallet). "0" when the fee takes it all.
   */
  max: BaseUnits,
  /** What a transfer keeps of the chain's coin for its fee: assets sent together each need theirs. */
  reserve: BaseUnits,
});
export type WithdrawEstimate = z.infer<typeof WithdrawEstimate>;

// ---------- Token accounts (Solana: reclaim the rent of empty ones) ----------

/**
 * Why a token account is not offered for closing. The first four are about the account itself: it holds tokens, the issuer's
 * withheld transfer fees, a close authority other than the wallet, or a Token-2022 extension that can block closing. The last
 * two keep an account the engine still needs: a strategy buys, pays with or delivers this token, or a buy or transfer of it is open.
 */
export const TokenAccountBlock = z.enum(["balance", "withheld_fees", "close_authority", "extension", "strategy", "execution"]);
export type TokenAccountBlock = z.infer<typeof TokenAccountBlock>;
/** The reasons in words, as the end of "can't be closed because ...". */
export const TOKEN_ACCOUNT_BLOCK_TEXT: Record<TokenAccountBlock, string> = {
  balance: "it still holds tokens",
  withheld_fees: "it holds transfer fees the issuer has yet to collect",
  close_authority: "its close authority is another address",
  extension: "it has a Token-2022 extension that can block closing it",
  strategy: "a strategy still buys, pays with or delivers this token",
  execution: "a buy or transfer of this token is still open",
};

export const TokenAccountView = z.object({
  account: z.string(),
  mint: z.string(),
  symbol: z.string().nullable(),
  decimals: z.number().int().nullable(),
  program: z.enum(["token", "token-2022"]),
  /** Tokens held, base units. */
  amount: BaseUnits,
  isNative: z.boolean(),
  /** The rent deposit: what closing the account returns to the wallet, lamports. */
  rentLamports: BaseUnits,
  rentUsd: Usd,
  closable: z.boolean(),
  /** Null when closable. */
  reason: TokenAccountBlock.nullable(),
  /** What the reason is about: the strategy's name for "strategy". */
  note: z.string().nullable(),
});
export type TokenAccountView = z.infer<typeof TokenAccountView>;

/** What closing a set of accounts returns and costs. The rent goes back to the wallet that holds the accounts, never elsewhere. */
export const CloseSummary = z.object({
  accounts: z.number().int(),
  /** Transactions needed: as many accounts as fit go in one. */
  transactions: z.number().int(),
  rentLamports: BaseUnits,
  /** `rentLamports` in SOL, as a decimal string. */
  rentSol: z.string(),
  rentUsd: Usd,
  /** Network fee of all the transactions together, lamports; null when it can't be estimated. */
  feeLamports: BaseUnits.nullable(),
  feeUsd: Usd,
});
export type CloseSummary = z.infer<typeof CloseSummary>;

export const TokenAccounts = z.object({
  walletId: Id,
  chain: ChainKey,
  accounts: z.array(TokenAccountView),
  /** Most accounts one transaction closes. */
  perTransaction: z.number().int(),
  /** Network fee of one full close transaction, lamports; null when it can't be estimated. */
  feePerTransaction: BaseUnits.nullable(),
  feePerTransactionUsd: Usd,
  /** Closing every closable account. */
  summary: CloseSummary,
});
export type TokenAccounts = z.infer<typeof TokenAccounts>;

/**
 * `accounts` default: every closable account of the wallet. The same `idempotencyKey` for the same wallet never queues the
 * work twice: a repeat returns what the first call queued.
 */
export const CloseTokenAccounts = z.object({
  accounts: z.array(z.string().min(32).max(64)).min(1).max(200).optional(),
  idempotencyKey: z.string().min(8).max(128),
});
export type CloseTokenAccounts = z.infer<typeof CloseTokenAccounts>;
export const CloseTokenAccountsResult = z.object({ executions: z.array(Execution), summary: CloseSummary });
export type CloseTokenAccountsResult = z.infer<typeof CloseTokenAccountsResult>;

// ---------- Settings ----------

export const CrossChainSettings = z.object({
  /** Execution of bridge operations. Off: the planner still previews, nothing is ever signed for a bridge. */
  enabled: z.boolean(),
  /** A route that costs more than this share of the amount (percent) is refused; a lane transfer's cost includes its network fee (ADR 0011). */
  maxBridgeFeePct: z.number().min(0).max(5),
  /** A cross-chain route is preferred over the best local one only when it saves at least this share of the amount (percent). */
  minGainPct: z.number().min(0).max(50),
  /** Lane transfers (money between a strategy's own chains) without the owner's approval of each, after one approval per strategy (ADR 0005). Owner-only. */
  autoLanes: z.boolean().default(true),
  /** Most money in transit between chains at once, USD, all strategies (docs/CHAIN_LANES.md, invariant 7). */
  maxInTransitUsd: z.number().min(0).default(500),
  /** Most lane transfers move in one day, USD, all strategies. */
  dailyTransferUsd: z.number().min(0).default(1_000),
});
export type CrossChainSettings = z.infer<typeof CrossChainSettings>;
// Without the defaults: zod keeps a default through partial(), so an omitted switch or cap would be reset to it.
export const CrossChainSettingsPatch = CrossChainSettings.extend({
  autoLanes: z.boolean(),
  maxInTransitUsd: z.number().min(0),
  dailyTransferUsd: z.number().min(0),
})
  .partial()
  .strict();
export type CrossChainSettingsPatch = z.infer<typeof CrossChainSettingsPatch>;
// On by default (ADR 0005): a strategy's first live lane transfer still waits for the owner's approval of its quote.
export const DEFAULT_CROSS_CHAIN: CrossChainSettings = {
  enabled: true,
  maxBridgeFeePct: 0.5,
  minGainPct: 1,
  autoLanes: true,
  maxInTransitUsd: 500,
  dailyTransferUsd: 1_000,
};

/** Sends made with a full API key (ADR 0009): the most they may move in any 24 hours, USD, all keys together. 0 stops them. Owner-only. */
export const KeySendSettings = z.strictObject({ dailyUsd: z.number().min(0).max(1_000_000) });
export type KeySendSettings = z.infer<typeof KeySendSettings>;
/** Raising the limit needs the master password (ADR 0009); lowering it doesn't. */
export const KeySendChange = KeySendSettings.extend({ password: z.string().min(1).max(1024).optional() });
export type KeySendChange = z.infer<typeof KeySendChange>;
export const DEFAULT_KEY_SENDS: KeySendSettings = { dailyUsd: 500 };
/** The most keys of any scope may spend on buying and funding strategies in any 24 hours, USD, all keys together (ADR 0009). Its own counter. */
export const DEFAULT_KEY_BUYS: KeySendSettings = { dailyUsd: 500 };

export const ReclaimRentSettings = z.object({ enabled: z.boolean() });
export type ReclaimRentSettings = z.infer<typeof ReclaimRentSettings>;
export const DEFAULT_RECLAIM_RENT: ReclaimRentSettings = { enabled: false };

/** What becomes of the purchases of a wallet, strategy or basket the owner removes: kept in the statistics, or erased for good (ADR 0029). */
export const HistorySettings = z.object({ onRemove: z.enum(["keep", "erase"]) });
export type HistorySettings = z.infer<typeof HistorySettings>;
export const DEFAULT_HISTORY: HistorySettings = { onRemove: "keep" };

export const Settings = z.object({
  tradingMode: z.enum(["paper", "live"]),
  /** Server env DIVERSIFY_ALLOW_LIVE=true. Without it live mode cannot be enabled. */
  liveAllowedByEnv: z.boolean(),
  killSwitch: z.boolean(),
  gasReserve: z.record(z.string(), BaseUnits),
  confirmations: z.record(z.string(), z.number().int().min(0).max(200)),
  /** Third-party public market data sources (token addresses only are sent, never keys). */
  marketData: z.object({ dexscreener: z.boolean(), tokenLists: z.boolean() }),
  /** Deposits older than this many seconds when first seen are recorded but not traded (catch-up guard). */
  maxDepositAgeSec: z.number().int().min(60),
  /** Upper bound for any single trade across all strategies, USD. Null = none. */
  globalMaxTradeUsd: Usd,
  /** The pricing policy a new strategy starts on when it names none (POST /api/strategies). Saved strategies keep theirs. */
  defaultPricingPolicy: PricingPolicy.default(DEFAULT_PRICING_POLICY),
  /** Upper bound for all trades per UTC day, USD. Null = none. */
  globalDailyCapUsd: Usd,
  /**
   * Keep wallets fuelled: when a token batch that buys something runs and the native balance is below the gas reserve,
   * swap enough of the batch to refill back to the reserve plus the fees of the swaps it plans (the refill's own
   * included); at or above the reserve, only what those swaps spend beyond what the wallet holds for them. Never past
   * reserve × refillMultiple nor 15% of the token, and never so much that a buy drops below the fee limit. A batch plans
   * no more buys than its coin (with the refill) pays for. Vault wallets get none: their operator pays the gas. Needs some
   * native coin to start — no transaction can pay its own first fee.
   */
  gasTopUp: z.object({ enabled: z.boolean(), refillMultiple: z.number().min(1).max(10) }),
  /**
   * Cross-chain bridging (USDC through Circle's CCTP). Off by default; only the owner turns it on (PATCH /api/settings/cross-chain).
   * The planner reads these bounds always (a preview moves nothing); execution needs `enabled`.
   */
  crossChain: CrossChainSettings,
  /**
   * Execution venues beyond the routes pinned in code, each off until the owner turns it on. A venue is only used when its quote
   * beats the pinned route by `minAdvantageBps` (what the wallet receives, after the venue's own fees), and only after the
   * transaction it returns passed the venue's own guard (chains/solana/order-guard.ts, chains/evm/uniswap-guard.ts, chains/evm/kyber-guard.ts).
   * - jupiterOrder: Solana, Jupiter Swap API V2 /order + /execute (RFQ market makers).
   * - uniswapApi: Ethereum and BNB Chain, Uniswap Trading API classic routes; also needs DIVERSIFY_UNISWAP_API_KEY (or the panel's key).
   * - kyberswap: Ethereum and BNB Chain, KyberSwap aggregator (pools and market makers); needs no key (DIVERSIFY_KYBER_API_KEY only raises its
   *   rate limit). Its prices are read whether or not this is on; only a buy needs it.
   */
  venues: z.object({
    jupiterOrder: z.object({ enabled: z.boolean(), minAdvantageBps: z.number().int().min(0).max(1000) }),
    uniswapApi: z.object({ enabled: z.boolean(), minAdvantageBps: z.number().int().min(0).max(1000) }),
    kyberswap: z.object({ enabled: z.boolean(), minAdvantageBps: z.number().int().min(0).max(1000) }),
  }),
  /** Changed only through PATCH /api/settings/key-sends (owner session). */
  keySends: KeySendSettings.default(DEFAULT_KEY_SENDS),
  /** Changed only through PATCH /api/settings/key-buys (owner session). */
  keyBuys: KeySendSettings.default(DEFAULT_KEY_BUYS),
  /**
   * The engine closes the wallets' own empty Solana token accounts by itself and their rent returns to the same wallet (ADR 0026).
   * Off by default. Changed only through PATCH /api/settings/reclaim-rent (owner session): it makes the engine sign live transactions.
   */
  reclaimRent: ReclaimRentSettings.default(DEFAULT_RECLAIM_RENT),
  /** Changed only through PATCH /api/settings/history (owner session). */
  history: HistorySettings.default(DEFAULT_HISTORY),
  /** The owner's own explorers, contract checkers, AI assistant and RPC nodes. Changed only through PATCH /api/settings/sources (owner session). */
  sources: Sources,
});
export type Settings = z.infer<typeof Settings>;
/** A gas reserve above zero: at 0 a buy could spend the wallet's last coin and leave it unable to pay any fee. */
const GasReserve = BaseUnits.refine((v) => BigInt(v) > 0n, "The gas reserve must be above 0");
export const SettingsPatch = Settings.omit({
  tradingMode: true,
  liveAllowedByEnv: true,
  killSwitch: true,
  sources: true,
  crossChain: true,
  keySends: true,
  keyBuys: true,
  reclaimRent: true,
  history: true,
})
  .extend({ gasReserve: z.record(z.string(), GasReserve), defaultPricingPolicy: PricingPolicy })
  .partial();
export const LIVE_CONFIRM_PHRASE = "I understand real funds will be spent";
export const TradingModeChange = z.object({ mode: z.enum(["paper", "live"]), confirmPhrase: z.string().optional() });
export const KillSwitchChange = z.object({ on: z.boolean(), reason: z.string().max(200).optional() });

// ---------- Overview / analytics / events ----------

export const Overview = z.object({
  tradingMode: z.enum(["paper", "live"]),
  killSwitch: z.boolean(),
  vault: VaultStatus,
  chains: z.array(ChainStatus),
  counts: z.object({
    wallets: z.number(),
    strategies: z.number(),
    activeStrategies: z.number(),
    deposits24h: z.number(),
    executions24h: z.number(),
    failed24h: z.number(),
    held: z.number(),
    inFlight: z.number(),
  }),
  /** Both of `tradingMode` alone: real and test trades are never added up. */
  volume24hUsd: z.number(),
  fees24hUsd: z.number(),
});
export type Overview = z.infer<typeof Overview>;

export const StrategyPerformance = z.object({
  strategyId: Id,
  name: z.string(),
  /** Deleted by the owner: only what it bought is left of it (ADR 0029). */
  removed: z.boolean().optional(),
  chain: ChainKey,
  /** Real or test trades: this strategy's results count one of them, never both. Absent on a server older than it. */
  mode: z.enum(["live", "paper"]).optional(),
  buys: z.number(),
  /** Cost of what was bought in the range, less what sales gained; value and profit by the portfolio's model (docs/PORTFOLIO.md). */
  investedUsd: z.number(),
  /** Null while a token it holds never had a price that can be trusted; one that lost its price counts at the last one known. */
  currentValueUsd: z.number().nullable(),
  pnlUsd: z.number().nullable(),
  pnlPct: z.number().nullable(),
  feesUsd: z.number(),
  /**
   * Per-token breakdown: actual vs target weight shows how far the basket is from balance. Read from the buys that
   * happened, not from the current basket: a token taken out of the basket stays here (inBasket false, target 0%) for as long as it
   * was bought, and adding it back continues the same row. targetWeightBps is null only when the strategy has no basket to compare with.
   */
  holdings: z.array(
    z.object({
      /** Absent for cash, and on a server older than it. */
      chain: ChainKey.optional(),
      token: z.string(),
      symbol: z.string().nullable(),
      decimals: z.number().nullable(),
      /** Everything bought in the range, converted parts included. */
      acquired: BaseUnits,
      /** What the part still held cost. */
      investedUsd: z.number(),
      valueUsd: z.number().nullable(),
      /** What the value rests on; null: no price can be trusted, so there is none. Absent for cash. */
      priceBasis: PriceBasis.nullable().optional(),
      weightBps: z.number().nullable(),
      targetWeightBps: z.number().nullable(),
      /** In one of the strategy's baskets now (any rotation slot). False = removed from the basket but still held. */
      inBasket: z.boolean(),
    }),
  ),
});
const AnalyticsDay = z.object({ day: z.string(), buys: z.number(), volumeUsd: z.number(), feesUsd: z.number(), failed: z.number() });
export const Analytics = z.object({
  range: z.enum(["7d", "30d", "90d", "all"]),
  includePaper: z.boolean(),
  daily: z.array(AnalyticsDay),
  strategies: z.array(StrategyPerformance),
  /** The portfolio page's own numbers for what was bought in the range, buys by hand included. */
  totals: z.object({
    /** What the three amounts below count. Absent on a server older than it. */
    mode: z.enum(["live", "paper"]).optional(),
    investedUsd: z.number(),
    currentValueUsd: z.number().nullable(),
    pnlUsd: z.number().nullable(),
    /** Assets with no price now, counted at the last one known. */
    stale: z.array(z.string()).optional(),
    /** Buys left out: neither what they cost nor a price of that day is known. */
    skippedBuys: z.number().optional(),
    /** Network fees of every buy in the range, failed ones and (with includePaper) test ones too. */
    feesUsd: z.number(),
    successRate: z.number().nullable(),
  }),
});
export type Analytics = z.infer<typeof Analytics>;
export const AnalyticsQuery = z.object({
  range: z.enum(["7d", "30d", "90d", "all"]).default("30d"),
  includePaper: QueryFlag.default(true),
});

/**
 * Home's figures, day by day (UTC) since the beginning, in one mode: real trades when there are any, else test ones. What was bought is what
 * the portfolio counts as bought, without the money a batch only kept: a sale by hand is no buy here, unlike in `Analytics.daily`.
 */
export const AnalyticsDaily = z.object({
  mode: z.enum(["live", "paper"]),
  days: z.array(AnalyticsDay.extend({ deposits: z.number(), depositsUsd: z.number() })),
});
export type AnalyticsDaily = z.infer<typeof AnalyticsDaily>;

export const EventLevel = z.enum(["debug", "info", "warn", "error"]);
/**
 * What an event is about, for the log's filters: money moving (financial), the infrastructure (system), access and keys
 * (security), detail for developers (debug). Warnings and errors are its level.
 */
export const EventCategory = z.enum(["financial", "system", "security", "debug"]);
export type EventCategory = z.infer<typeof EventCategory>;

export function eventCategory(type: string, level: string): EventCategory {
  if (level === "debug") return "debug";
  if (/\.audit$|^auth|^api-?keys|^vault|^security|^session/.test(type)) return "security";
  if (
    /^(withdraw|fund|executor|deposit|books|operation|monitor\.(deposit|unexplained|unchecked|funding)|strategies|scheduler|runs|forward|basket|reconcile|lifecycle|trade|buy)/.test(
      type,
    )
  )
    return "financial";
  return "system";
}

export const EventEntry = z.object({
  id: z.number(),
  ts: Iso,
  level: EventLevel,
  type: z.string(),
  message: z.string(),
  data: z.record(z.string(), z.unknown()).nullable(),
  category: EventCategory.optional(),
  /** The same system event repeated within 15 minutes is one entry: how many times, and when last (ts is the first). */
  count: z.number().int().optional(),
  lastTs: Iso.nullable().optional(),
});
export type EventEntry = z.infer<typeof EventEntry>;
export const EventQuery = z.object({
  level: EventLevel.optional(),
  type: z.string().optional(),
  category: EventCategory.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
  beforeId: z.coerce.number().int().optional(),
});

/** Server-sent event names on GET /api/stream. Payload is always JSON. */
export type StreamEvent =
  | { type: "deposit"; deposit: Deposit }
  | { type: "execution"; execution: Execution }
  /** A move between chains changed (read-only, as GET /api/crosschain/bridges gives it). */
  | { type: "move"; move: BridgeOp }
  /** A send of several assets went on (as GET /api/withdraw/group/:groupId gives it), at most four times a second each. */
  | { type: "send_group"; group: SendGroup }
  | { type: "event"; event: EventEntry }
  | { type: "state"; tradingMode: "paper" | "live"; killSwitch: boolean };

// ---------- Address book (the only places funds may be sent) ----------

/** `icon` is optional: entries saved before it existed, and those the owner never gave one, show a monogram. */
export const AddressBookEntry = z.object({
  id: Id,
  chain: ChainKey,
  address: z.string(),
  label: z.string(),
  createdAt: Iso,
  icon: DestinationIcon.optional(),
});
export type AddressBookEntry = z.infer<typeof AddressBookEntry>;
/** Adding a destination needs the master password: a stolen session alone must not be able to route funds out. */
export const AddressBookCreate = z.object({
  chain: ChainKey,
  address: z.string().min(20),
  label: z.string().min(1).max(64),
  password: z.string().min(1),
  icon: DestinationIcon.optional(),
});
/** Only the icon of a saved destination can change (null removes it); its address, chain and name never do. */
export const AddressBookIconUpdate = z.object({ icon: DestinationIcon.nullable() });

// ---------- Telegram reports ----------

export const TelegramNotifications = z.object({
  deposits: z.boolean(),
  batches: z.boolean(),
  confirmations: z.boolean(),
  failures: z.boolean(),
  lowGas: z.boolean(),
  dailySummary: z.boolean(),
  /** "HH:MM" UTC. */
  dailySummaryAtUtc: z.string().regex(/^\d{2}:\d{2}$/),
});
export type TelegramNotifications = z.infer<typeof TelegramNotifications>;
/** The mascot pictures the bot can wear (apps/server/src/notify/avatars). */
export const TELEGRAM_AVATARS = ["calm", "hello", "happy", "send", "look", "sleep"] as const;
export const TelegramAvatar = z.enum(TELEGRAM_AVATARS);
export type TelegramAvatar = z.infer<typeof TelegramAvatar>;
/** The ground the mascot stands on, chosen with the picture: it has nothing to do with the panel's theme. */
export const TelegramAvatarBackground = z.enum(["dark", "light"]);
export type TelegramAvatarBackground = z.infer<typeof TelegramAvatarBackground>;
export const TelegramAvatarSet = z.object({ avatar: TelegramAvatar, background: TelegramAvatarBackground });
/** What anyone who opens the bot sees, as Telegram holds it; the limits are Telegram's. */
export const TelegramProfile = z.object({
  name: z.string().trim().min(1).max(64),
  /** Telegram's "About": on the bot's profile and in a forwarded link. */
  about: z.string().trim().max(120),
  /** Shown in an empty chat, before Start. */
  description: z.string().trim().max(512),
});
export type TelegramProfile = z.infer<typeof TelegramProfile>;
export const TelegramStatus = z.object({
  configured: z.boolean(),
  botUsername: z.string().nullable(),
  ownerUsername: z.string().nullable(),
  /**
   * waiting_for_start: nobody is bound yet. Binding needs the one-time code from the panel
   * (t.me/<bot>?start=<code> or "/start <code>" in a private chat, from @ownerUsername); the bot
   * ignores everyone else.
   */
  status: z.enum(["off", "waiting_for_start", "active", "error"]),
  boundUserId: z.string().nullable(),
  /** The bound account's username as Telegram last gave it: for showing only, the id is what is checked. null: none, or not seen yet. */
  boundUsername: z.string().nullable(),
  /** When the pending bind code expires; null when none is pending. The code itself is never in a GET. */
  bindExpiresAt: Iso.nullable(),
  lastError: z.string().nullable(),
  notifications: TelegramNotifications,
  /** The picture the panel last gave the bot; null: the bot's own, never set from here. */
  avatar: TelegramAvatar.nullable(),
  avatarBackground: TelegramAvatarBackground,
});
export type TelegramStatus = z.infer<typeof TelegramStatus>;
/** A one-time bind code: returned only by the owner-only setup and re-bind calls, stored server-side as a hash. */
export const TelegramBind = z.object({ code: z.string(), url: z.string().nullable(), expiresAt: Iso });
export type TelegramBind = z.infer<typeof TelegramBind>;
export const TelegramSetupResult = TelegramStatus.extend({ bind: TelegramBind.nullable() });
export type TelegramSetupResult = z.infer<typeof TelegramSetupResult>;
export const TelegramSetup = z.object({
  botToken: z.string().regex(/^\d{5,}:[A-Za-z0-9_-]{30,}$/, "Looks like not a bot token from @BotFather"),
  ownerUsername: z.string().regex(/^@?[A-Za-z0-9_]{5,32}$/, "Telegram username, 5–32 letters, digits or _"),
  notifications: TelegramNotifications.partial().optional(),
  /** The master password: whoever is bound turns the emergency stop off and outlives the session that bound them. */
  password: z.string().min(1).max(1024),
});
export type TelegramSetup = z.infer<typeof TelegramSetup>;
export const TelegramPatch = z.object({
  ownerUsername: TelegramSetup.shape.ownerUsername.optional(),
  notifications: TelegramNotifications.partial().optional(),
});

/** Words an agent puts before the owner in Telegram: one line of plain text, with nothing in it to follow. */
const AgentText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((t) => !/[\p{C}\u115f\u1160\u2800\u3164\uffa0]|\u034f|(?! )\p{Z}| {2}/u.test(t), "One line of plain text, without control or blank characters")
    .refine((t) => !/:\/\/|\bwww\.|\bt\.me\b/i.test(t), "No links");
export const OwnerQuestionCreate = z.object({
  question: AgentText(500),
  options: z
    .array(AgentText(40))
    .min(2) // a question with one answer is no question
    .max(4)
    .refine((o) => new Set(o).size === o.length, "The options must differ"),
  expiresInMin: z.number().int().min(5).max(1440).default(60),
});
export type OwnerQuestionCreate = z.infer<typeof OwnerQuestionCreate>;
/** A question an API key asked the owner through the Telegram bot. The answer is information for the agent: it allows nothing by itself. */
export const OwnerQuestion = z.object({
  id: z.string(),
  question: z.string(),
  options: z.array(z.string()),
  status: z.enum(["open", "answered", "expired"]),
  /** The option the owner pressed. */
  answer: z.string().nullable(),
  askedAt: Iso,
  expiresAt: Iso,
  answeredAt: Iso.nullable(),
});
export type OwnerQuestion = z.infer<typeof OwnerQuestion>;

export const ApiKey = z.object({
  id: Id,
  name: z.string(),
  scope: ApiKeyScope,
  createdAt: Iso,
  lastUsedAt: Iso.nullable(),
  /** When an AI client's MCP server last called with it, since the engine started. By its User-Agent: a sign of progress, not a proof. */
  agentSeenAt: Iso.nullable().default(null),
  /** What narrows this one key beside its scope (ADR 0020). A server older than them has none. */
  bounds: KeyBounds.default(NO_KEY_BOUNDS),
  /** Made for use from the internet: the public door takes only these (ADR 0023). Set when the key is made, for good. */
  remote: z.boolean().default(false),
});
/** A `full` key can send money and outlives the session that makes it, so it needs the master password too (ADR 0009). */
export const ApiKeyCreate = z.object({
  name: z.string().min(1).max(64),
  scope: ApiKeyScope,
  password: z.string().min(1).max(1024).optional(),
  bounds: KeyBoundsInput.optional(),
  /** For use from the internet: takes the master password whatever the scope, an end, and daily limits of its own. */
  remote: z.boolean().optional(),
});
/** Returned once at creation; only a hash is stored. */
export const ApiKeyCreated = ApiKey.extend({ secret: z.string() });

/** What a refusal is about when that is not what was being saved: a basket is refused because of a strategy that uses it. */
export const ErrorAbout = z.object({
  strategies: z.array(z.object({ id: Id, name: z.string() })).optional(),
  /** The strategy sends on what it buys and has no address for what it would buy on this chain. */
  missingAddressOn: ChainKey.optional(),
  /** Transactions the owner has to look at first: nothing proves whether they landed. */
  transactions: z.array(z.object({ chain: ChainKey, hash: z.string(), url: z.string() })).optional(),
});
export type ErrorAbout = z.infer<typeof ErrorAbout>;

/** Every error the API answers: a stable code, a message, and (when there is one) what the caller can do about it. */
export const ErrorBody = z.object({ error: z.string(), message: z.string(), nextAction: z.string().optional(), about: ErrorAbout.optional() });

// ---------- Non-custodial vaults (connect a wallet instead of handing over keys) ----------

/** A transaction for the user's own browser wallet to sign and send (eth_sendTransaction). */
export const OwnerTx = z.object({ chainId: z.number(), to: z.string(), data: z.string(), value: z.string(), description: z.string() });
export type OwnerTx = z.infer<typeof OwnerTx>;

export const VaultPrepare = z.object({
  chain: ChainKey,
  /** The user's wallet that will own the vault (connected in the browser). */
  owner: z.string(),
  label: z.string().min(1).max(64),
  /** Per-trade and per-day caps in USD for spending inputs (stablecoins / wrapped native). */
  maxTradeUsd: z.number().positive().default(100),
  maxDayUsd: z.number().positive().default(500),
  maxSlippageBps: z.number().int().min(10).max(2000).default(150),
});
export const VaultPrepared = z.object({ wallet: z.lazy(() => Wallet), createTx: OwnerTx });
/** What the panel asks the owner to sign: policy updates, pause, revoke, withdraw all. */
export const VaultOwnerAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("sync_policy") }),
  z.object({ action: z.literal("pause") }),
  z.object({ action: z.literal("unpause") }),
  z.object({ action: z.literal("revoke_operator") }),
  z.object({ action: z.literal("withdraw_all"), to: z.string() }),
  z.object({ action: z.literal("set_destination"), destination: z.string(), allowed: z.boolean() }),
]);
export const VaultView = z.object({
  walletId: z.string(),
  address: z.string(),
  owner: z.string(),
  operator: z.string(),
  deployed: z.boolean(),
  paused: z.boolean(),
  operatorActive: z.boolean(),
  /** Tokens strategies want to buy that the vault doesn't allow yet: the owner must sign sync_policy. */
  missingTokens: z.array(z.string()),
});

/** The verdict of the executor's own checks (buy-checks) on one planned buy, as a preview or a run plan shows it. */
export const BuyCheck = z.object({
  ok: z.boolean(),
  /** price_impact, independent_price, premium, halted, no_reference_price, session_closed, liquidity_unknown, low_liquidity, fee_limit, no_route, kept, session_wait, … */
  code: z.string().nullable(),
  reason: z.string().nullable(),
  /** Which check refused it, for a stock's pricing policy: market_session, reference_price, reference_agreement, corporate_action, premium, issuer_halt. */
  check: z.string().nullable().optional(),
  /** When the refusal is worth looking at again, when it is known (the next session, the end of a corporate action). */
  nextCheckAt: Iso.nullable().optional(),
});
export type BuyCheck = z.infer<typeof BuyCheck>;

/**
 * Everything a batch costs in the chain's coin, split into what is gone (network fees: the base fee and the priority fee) and what
 * comes back (rent locked in new token accounts, refundable when an account is closed), next to the reserve the wallet keeps.
 */
export const BatchCosts = z.object({
  swaps: z.number().int(),
  /** Network fees of all the batch's transactions (approvals included): spent for good. */
  networkFeeNative: BaseUnits,
  networkFeeUsd: z.number().nullable(),
  /** Of a typical swap: the base fee and the priority fee (null where the chain doesn't split them). */
  baseFeePerSwapNative: BaseUnits.nullable(),
  priorityFeePerSwapNative: BaseUnits.nullable(),
  /** The fee estimate is a recent one reused because a fresh one couldn't be had. */
  feeEstimateStale: z.boolean(),
  /** Rent of the token accounts the batch opens: a deposit, refundable when an account is closed. */
  rentNative: BaseUnits,
  rentUsd: z.number().nullable(),
  newAccounts: z.number().int(),
  /** The coin the wallet keeps for fees (gas reserve setting). */
  reserveNative: BaseUnits,
  /** The wallet's coin now; null when it couldn't be read. */
  nativeBalance: BaseUnits.nullable(),
  /** Coin missing for the batch's fees and rent above the floor the engine keeps (a quarter of the reserve); "0" when enough. */
  nativeShortfall: BaseUnits.nullable(),
});
export type BatchCosts = z.infer<typeof BatchCosts>;
