import { decodeFunctionData, encodeErrorResult, getAddress, parseTransaction, zeroAddress } from "viem";
import type { Abi, Hex } from "viem";
import { afterEach, describe, expect, it } from "vitest";
import type { ChainKey } from "@diversify/shared";
import type { PreparedTx, SwapQuote, VaultInit, VaultState as ReadState, VaultSupport } from "../../src/chains/types.ts";
import { v3FactoryAbi, v3QuoterAbi, erc20Abi } from "../../src/chains/evm/abis.ts";
import { EVM_CHAIN_CONFIG } from "../../src/chains/evm/dexes.ts";
import type { V3Dex } from "../../src/chains/evm/dexes.ts";
import { MarketOffTwapError, NoRouteError, VaultPoolsNotAllowedError } from "../../src/chains/evm/errors.ts";
import { EvmDriver } from "../../src/chains/evm/index.ts";
import { encodeV3Path } from "../../src/chains/evm/math.ts";
import { parseTxPayload } from "../../src/chains/evm/swap.ts";
import { buildInitParams, toSalt } from "../../src/chains/evm/vault.ts";
import { VAULT_ROUTER_KIND, diversifyVaultAbi, diversifyVaultFactoryAbi } from "../../src/chains/evm/vault-abi.ts";
import { fakeChain } from "./fake-chain.ts";
import type { FakeContract } from "./fake-chain.ts";
import { RpcError, rpcFeeHistory, startFakeRpc } from "./fake-rpc.ts";
import type { FakeRpc, RpcHandler } from "./fake-rpc.ts";

const lower = (s: string) => s.toLowerCase();
const cfgOf = (chain: "ethereum" | "bsc" | "sepolia" | "bsc-testnet") => EVM_CHAIN_CONFIG[chain];
const SEPOLIA = cfgOf("sepolia");
const UNI = SEPOLIA.dexes.find((d): d is V3Dex => d.kind === "v3") as V3Dex;
const WETH = lower(SEPOLIA.wrappedNative.address);
const USDC = lower(SEPOLIA.stables[0]?.address ?? "");

const FACTORY = "0xfac7fac7fac7fac7fac7fac7fac7fac7fac7fac7";
const VAULT = "0x9999999999999999999999999999999999999999";
const OWNER = "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf";
const OPERATOR = "0x00000000000000000000000000000000000000a1";
const TOKA = "0x1111111111111111111111111111111111111111";
const TOKB = "0x2222222222222222222222222222222222222222";
const SALT = `0x${"ab".repeat(32)}`;

const servers: FakeRpc[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

describe("buildInitParams", () => {
  const init: VaultInit = {
    operator: OPERATOR,
    guardian: null,
    maxSlippageBps: 100,
    twapWindowSec: 1800,
    tokens: [{ token: TOKA, maxPerTrade: 10n, maxPerDay: 30n, allowIn: true, allowOut: false, allowHop: false }],
    destinations: [OWNER],
    pools: [lower("0x00000000000000000000000000000000000000b1")],
    gasRefundCapPerTx: 5n,
    gasRefundCapPerDay: 50n,
  };

  it("fixes wrapped native, no fee, no unchecked routes; guardian null = zero address", () => {
    const params = buildInitParams(SEPOLIA, init);
    expect(params).toMatchObject({
      operator: OPERATOR,
      guardian: zeroAddress,
      wrappedNative: WETH,
      feeRecipient: zeroAddress,
      feeBps: 0,
      maxSlippageBps: 100,
      twapWindow: 1800,
      allowUncheckedRoutes: false,
      gasRefundCapPerTx: 5n,
      gasRefundCapPerDay: 50n,
      destinations: [OWNER],
      pools: ["0x00000000000000000000000000000000000000b1"],
    });
    expect(params.tokens).toEqual([
      { token: TOKA, policy: { maxPerTrade: 10n, maxPerDay: 30n, allowIn: true, allowOut: false, allowHop: false } },
    ]);
  });

  it("routers are the chain's V3 routers with the right struct kind (Uniswap SwapRouter02, Pancake classic)", () => {
    expect(buildInitParams(cfgOf("ethereum"), init).routers).toEqual([
      { router: lower(cfgOf("ethereum").dexes.find((d) => d.id === "uniswap-v3")?.router ?? ""), kind: VAULT_ROUTER_KIND.v3Router02 },
    ]);
    expect(buildInitParams(SEPOLIA, init).routers.map((r) => r.kind)).toEqual([VAULT_ROUTER_KIND.v3Router02]);
    for (const chain of ["bsc", "bsc-testnet"] as const) {
      const routers = buildInitParams(cfgOf(chain), init).routers;
      expect(routers).toEqual([
        { router: "0x1b81d678ffb9c0263b24a97847620c99d213eb14", kind: VAULT_ROUTER_KIND.v3Classic },
      ]);
    }
  });

  it("never lists V2 routers (they need unchecked routes, which stay off)", () => {
    for (const chain of ["ethereum", "bsc", "sepolia", "bsc-testnet"] as const) {
      const v2 = cfgOf(chain).dexes.filter((d) => d.kind === "v2").map((d) => lower(d.router));
      for (const r of buildInitParams(cfgOf(chain), init).routers) expect(v2).not.toContain(r.router);
    }
  });

  it("rejects values the contract would revert on", () => {
    expect(() => buildInitParams(SEPOLIA, { ...init, maxSlippageBps: 10_001 })).toThrow(/maxSlippageBps/);
    expect(() => buildInitParams(SEPOLIA, { ...init, maxSlippageBps: 1.5 })).toThrow(/maxSlippageBps/);
    expect(() => buildInitParams(SEPOLIA, { ...init, twapWindowSec: 59 })).toThrow(/twapWindowSec/);
    expect(() => buildInitParams(SEPOLIA, { ...init, gasRefundCapPerTx: 1n << 128n })).toThrow(/uint128/);
    expect(() => buildInitParams(SEPOLIA, { ...init, operator: "0x12" })).toThrow(/Invalid EVM address/);
    expect(() => buildInitParams(SEPOLIA, { ...init, pools: ["nope"] })).toThrow(/Invalid EVM address/);
  });

  it("salt must be 32 bytes of hex", () => {
    expect(toSalt(SALT)).toBe(SALT);
    expect(() => toSalt("0x1234")).toThrow(/32-byte/);
    expect(() => toSalt("salt")).toThrow(/32-byte/);
  });
});

// --- chain fixtures -------------------------------------------------------------------------------------------

interface VaultState {
  operator: string;
  paused: boolean;
  feeBps: number;
  floor: bigint;
  allowed: Set<string>;
  policies: Map<string, [bigint, bigint, boolean, boolean, boolean]>;
}

const pairKey = (a: string, b: string, fee: number) => `${[lower(a), lower(b)].sort().join("/")}@${fee}`;
const POOL = (n: number) => `0x00000000000000000000000000000000000000${(0xb0 + n).toString(16)}`;

interface World {
  vault: VaultState;
  /** factory pool table: pairKey -> pool address */
  pools: Map<string, string>;
  /** balances held by pools of hub tokens: `${token}/${pool}` */
  balances: Map<string, bigint>;
  /** quoter answers by path hex */
  quotes: Map<string, bigint>;
  withFactory: boolean;
  vaultDeployed: boolean;
}

function newWorld(): World {
  return {
    vault: { operator: OPERATOR, paused: false, feeBps: 0, floor: 0n, allowed: new Set(), policies: new Map() },
    pools: new Map(),
    balances: new Map(),
    quotes: new Map(),
    withFactory: true,
    vaultDeployed: true,
  };
}

function contractsOf(world: World): { contracts: Record<string, FakeContract>; withCode: string[] } {
  const contracts: Record<string, FakeContract> = {
    [UNI.factory]: {
      abi: v3FactoryAbi as Abi,
      fns: { getPool: ([a, b, fee]) => world.pools.get(pairKey(String(a), String(b), Number(fee))) ?? zeroAddress },
    },
    [UNI.quoter]: {
      abi: v3QuoterAbi as Abi,
      fns: {
        quoteExactInput: ([path]) => {
          const out = world.quotes.get(lower(String(path)));
          if (out === undefined) throw new RpcError("execution reverted", 3);
          return [out, [], [], 0n];
        },
      },
    },
    [FACTORY]: {
      abi: diversifyVaultFactoryAbi as Abi,
      fns: { predict: () => VAULT, implementation: () => "0x1234567890123456789012345678901234567890" },
    },
    [WETH]: { abi: erc20Abi as Abi, fns: { balanceOf: ([pool]) => world.balances.get(`${WETH}/${lower(String(pool))}`) ?? 0n } },
    [USDC]: { abi: erc20Abi as Abi, fns: { balanceOf: ([pool]) => world.balances.get(`${USDC}/${lower(String(pool))}`) ?? 0n } },
  };
  if (world.vaultDeployed) {
    contracts[VAULT] = {
      abi: diversifyVaultAbi as Abi,
      fns: {
        owner: () => OWNER,
        operator: () => world.vault.operator,
        paused: () => world.vault.paused,
        feeBps: () => world.vault.feeBps,
        tokenPolicy: ([token]) => world.vault.policies.get(lower(String(token))) ?? [0n, 0n, false, false, false],
        allowedPool: ([pool]) => world.vault.allowed.has(lower(String(pool))),
        quoteV3: () => [0n, world.vault.floor],
        swapV3: () => 1n,
        wrapNative: () => undefined,
        forward: ([, , to]) => {
          throw new RpcError(
            "execution reverted",
            3,
            encodeErrorResult({ abi: diversifyVaultAbi, errorName: "DestinationNotAllowed", args: [to as `0x${string}`] }),
          );
        },
      },
    };
  }
  if (!world.withFactory) delete contracts[FACTORY];
  return { contracts, withCode: [] };
}

async function setup(chain: ChainKey, world: World, extra: Record<string, RpcHandler> = {}) {
  const { contracts, withCode } = contractsOf(world);
  const fake = fakeChain(contracts, withCode);
  const rpc = await startFakeRpc({
    ...fake.handlers,
    eth_feeHistory: () => rpcFeeHistory(1_000_000_000n, [0n, 50_000_000n, 1_000_000_000n]),
    eth_gasPrice: () => "0x42c1d80",
    eth_estimateGas: () => "0x5208",
    eth_getTransactionCount: () => "0x3",
    ...extra,
  });
  servers.push(rpc);
  const driver = new EvmDriver({ chain, rpcUrls: [rpc.url], confirmations: 2, vaultFactory: FACTORY });
  return { driver, rpc, fake, vault: driver.vault };
}

const vaultOf = (driver: EvmDriver) => {
  if (!driver.vault) throw new Error("no vault support");
  return driver.vault;
};

/** EvmVault.readVault takes an optional third argument (the pools to check) that the shared interface leaves out. */
const readWithPools = (vault: VaultSupport) =>
  vault.readVault.bind(vault) as (vault: string, tokens: string[], pools?: string[]) => Promise<ReadState>;

// --- configuration and owner transactions -----------------------------------------------------------------------

describe("vault support: configuration", () => {
  it("is present on every EVM chain; factory() is null until configured, lowercase when set", () => {
    const url = "http://127.0.0.1:1";
    expect(new EvmDriver({ chain: "bsc", rpcUrls: [url], confirmations: 1 }).vault?.factory()).toBeNull();
    expect(new EvmDriver({ chain: "bsc", rpcUrls: [url], confirmations: 1, vaultFactory: "" }).vault?.factory()).toBeNull();
    expect(
      new EvmDriver({ chain: "bsc", rpcUrls: [url], confirmations: 1, vaultFactory: ` ${getAddress(FACTORY)} ` }).vault?.factory(),
    ).toBe(FACTORY);
    expect(() => new EvmDriver({ chain: "bsc", rpcUrls: [url], confirmations: 1, vaultFactory: "0x12" })).toThrow(/vaultFactory/);
  });

  it("predict and create explain the missing configuration", async () => {
    const driver = new EvmDriver({ chain: "bsc-testnet", rpcUrls: ["http://127.0.0.1:1"], confirmations: 1 });
    await expect(vaultOf(driver).predict(OWNER, SALT)).rejects.toThrow(/DIVERSIFY_VAULT_FACTORY_BSC_TESTNET/);
  });
});

describe("vault support: owner transactions", () => {
  const init: VaultInit = {
    operator: OPERATOR,
    guardian: OWNER,
    maxSlippageBps: 150,
    twapWindowSec: 1800,
    tokens: [{ token: TOKB, maxPerTrade: 0n, maxPerDay: 0n, allowIn: false, allowOut: true, allowHop: false }],
    destinations: [],
    pools: [POOL(1)],
    gasRefundCapPerTx: 0n,
    gasRefundCapPerDay: 0n,
  };

  it("predict reads the factory", async () => {
    const { vault } = await setup("sepolia", newWorld());
    expect(await vault.predict(OWNER, SALT)).toBe(VAULT);
  });

  it("create encodes factory.create(owner, salt, InitParams) for the factory on this chain", async () => {
    const world = newWorld();
    world.vaultDeployed = false;
    const { vault } = await setup("sepolia", world);
    const tx = await vault.ownerTx.create(OWNER, SALT, init);
    expect(tx).toMatchObject({ chainId: 11155111, to: FACTORY, value: "0" });
    const decoded = decodeFunctionData({ abi: diversifyVaultFactoryAbi, data: tx.data as Hex });
    expect(decoded.functionName).toBe("create");
    const [owner, salt, params] = decoded.args as unknown as [string, string, Record<string, unknown>];
    expect(lower(owner)).toBe(OWNER);
    expect(salt).toBe(SALT);
    expect(params).toMatchObject({
      feeBps: 0,
      allowUncheckedRoutes: false,
      maxSlippageBps: 150,
      twapWindow: 1800,
      guardian: getAddress(OWNER),
    });
    expect((params.pools as string[]).map(lower)).toEqual([POOL(1)]);
    expect((params.routers as { router: string; kind: number }[]).map((r) => [lower(r.router), r.kind])).toEqual([
      [lower(UNI.router), VAULT_ROUTER_KIND.v3Router02],
    ]);
  });

  it("create refuses before the user pays: factory without code, vault already deployed", async () => {
    const noFactory = newWorld();
    noFactory.withFactory = false;
    noFactory.vaultDeployed = false;
    const a = await setup("sepolia", noFactory);
    await expect(a.vault.ownerTx.create(OWNER, SALT, init)).rejects.toThrow(/No contract at the configured vault factory/);

    const b = await setup("sepolia", newWorld()); // predicted vault already has code
    await expect(b.vault.ownerTx.create(OWNER, SALT, init)).rejects.toThrow(/already exists/);
  });

  it("encodes every owner action as plain calldata to the vault, value 0, chain id of the chain", async () => {
    const { vault } = await setup("sepolia", newWorld());
    const decode = (data: string) => decodeFunctionData({ abi: diversifyVaultAbi, data: data as Hex });
    const check = (tx: { chainId: number; to: string; data: string; value: string }) => {
      expect(tx).toMatchObject({ chainId: 11155111, to: VAULT, value: "0" });
      return decode(tx.data);
    };

    const policies = check(
      vault.ownerTx.setTokenPolicies(VAULT, [{ token: TOKB, maxPerTrade: 5n, maxPerDay: 9n, allowIn: true, allowOut: false, allowHop: true }]),
    );
    expect(policies.functionName).toBe("setTokenPolicies");
    expect(policies.args).toEqual([
      [{ token: getAddress(TOKB), policy: { maxPerTrade: 5n, maxPerDay: 9n, allowIn: true, allowOut: false, allowHop: true } }],
    ]);

    expect(check(vault.ownerTx.setDestination(VAULT, OWNER, true))).toMatchObject({
      functionName: "setDestination",
      args: [getAddress(OWNER), true],
    });
    expect(check(vault.ownerTx.setPools(VAULT, [POOL(1), POOL(2)], false))).toMatchObject({
      functionName: "setPools",
      args: [[getAddress(POOL(1)), getAddress(POOL(2))], false],
    });
    expect(check(vault.ownerTx.setOperator(VAULT, OPERATOR))).toMatchObject({ functionName: "setOperator", args: [getAddress(OPERATOR)] });
    expect(check(vault.ownerTx.pause(VAULT)).functionName).toBe("pause");
    expect(check(vault.ownerTx.unpause(VAULT)).functionName).toBe("unpause");
    expect(check(vault.ownerTx.withdrawAll(VAULT, [TOKA, "native", TOKB], OWNER))).toMatchObject({
      functionName: "withdrawAll",
      args: [[getAddress(TOKA), getAddress(TOKB)], getAddress(OWNER)],
    });
  });

  it("refuses malformed owner actions", async () => {
    const { vault } = await setup("sepolia", newWorld());
    expect(() => vault.ownerTx.withdrawAll(VAULT, [TOKA], zeroAddress)).toThrow(/recipient/);
    expect(() => vault.ownerTx.setOperator("0x12", OPERATOR)).toThrow(/Invalid EVM address/);
    expect(() => vault.ownerTx.setPools(VAULT, ["nope"], true)).toThrow(/Invalid EVM address/);
    expect(() =>
      vault.ownerTx.setTokenPolicies(VAULT, [{ token: TOKA, maxPerTrade: -1n, maxPerDay: 0n, allowIn: true, allowOut: false, allowHop: false }]),
    ).toThrow(/uint128/);
  });
});

// --- reading ------------------------------------------------------------------------------------------------------

describe("vault support: readVault", () => {
  it("a vault that is not deployed yet", async () => {
    const world = newWorld();
    world.vaultDeployed = false;
    const { vault } = await setup("sepolia", world);
    expect(await vault.readVault(VAULT, [TOKA])).toEqual({
      deployed: false,
      owner: null,
      operator: null,
      paused: false,
      policies: [],
      allowedPools: [],
    });
  });

  it("owner, operator, paused, per-token policy and which of the given pools are allowlisted", async () => {
    const world = newWorld();
    world.vault.paused = true;
    world.vault.policies.set(TOKA, [10n, 30n, true, false, true]);
    world.vault.allowed.add(POOL(1));
    const { vault } = await setup("sepolia", world);
    const state = await readWithPools(vault)(VAULT, [TOKA, "native"], [POOL(1), POOL(2)]);
    expect(state).toEqual({
      deployed: true,
      owner: OWNER,
      operator: OPERATOR,
      paused: true,
      policies: [{ token: TOKA, maxPerTrade: 10n, maxPerDay: 30n, allowIn: true, allowOut: false, allowHop: true }],
      allowedPools: [POOL(1)],
    });
  });

  it("a revoked operator (zero address) reads as null", async () => {
    const world = newWorld();
    world.vault.operator = zeroAddress;
    const { vault } = await setup("sepolia", world);
    const state = await readWithPools(vault)(VAULT, [], []);
    expect(state.operator).toBeNull();
  });

  it("a contract that is not a vault is reported as such", async () => {
    const world = newWorld();
    world.vaultDeployed = false;
    const { contracts, withCode } = contractsOf(world);
    const fake = fakeChain(contracts, [...withCode, VAULT]); // code at the address, no vault functions
    const rpc = await startFakeRpc(fake.handlers);
    servers.push(rpc);
    const driver = new EvmDriver({ chain: "sepolia", rpcUrls: [rpc.url], confirmations: 1, vaultFactory: FACTORY });
    await expect(readWithPools(vaultOf(driver))(VAULT, [], [])).rejects.toThrow(/not a diversify vault/);
  });
});

// --- suggestPools ---------------------------------------------------------------------------------------------------

describe("vault support: suggestPools", () => {
  it("picks the deepest pool per token/hub pair and per hub/hub pair, ignores empty pools and the tokens' own hubs", async () => {
    const world = newWorld();
    const [AW500, AW3000, AU3000, WU500, WU3000, AB500] = [POOL(1), POOL(2), POOL(3), POOL(4), POOL(5), POOL(6)];
    world.pools.set(pairKey(TOKA, WETH, 500), AW500);
    world.pools.set(pairKey(TOKA, WETH, 3000), AW3000);
    world.pools.set(pairKey(TOKA, USDC, 3000), AU3000);
    world.pools.set(pairKey(WETH, USDC, 500), WU500);
    world.pools.set(pairKey(WETH, USDC, 3000), WU3000);
    world.pools.set(pairKey(TOKA, TOKB, 500), AB500); // TOKB is not a hub: not suggested
    // Depth = hub token held by the pool.
    world.balances.set(`${WETH}/${AW500}`, 5n);
    world.balances.set(`${WETH}/${AW3000}`, 50n); // deepest TOKA/WETH
    world.balances.set(`${USDC}/${AU3000}`, 10n);
    world.balances.set(`${WETH}/${WU500}`, 700n); // deepest WETH/USDC (hub side measured on the first hub, WETH)
    world.balances.set(`${WETH}/${WU3000}`, 9n);
    const { vault } = await setup("sepolia", world);

    const pools = await vault.suggestPools([TOKA, "native", TOKA.toUpperCase().replace("0X", "0x").toLowerCase()]);
    expect([...pools].sort()).toEqual([AW3000, AU3000, WU500].sort());
  });

  it("returns nothing for pairs whose pools are empty", async () => {
    const world = newWorld();
    world.pools.set(pairKey(TOKA, WETH, 500), POOL(1)); // exists, but holds no WETH
    const { vault } = await setup("sepolia", world);
    expect(await vault.suggestPools([TOKA])).toEqual([]);
  });

  it("caches a suggestion for a few minutes", async () => {
    const world = newWorld();
    world.pools.set(pairKey(TOKA, WETH, 500), POOL(1));
    world.balances.set(`${WETH}/${POOL(1)}`, 1n);
    const { vault, fake } = await setup("sepolia", world);
    await vault.suggestPools([TOKA]);
    const first = fake.served.length;
    expect(await vault.suggestPools([TOKA])).toEqual([POOL(1)]);
    expect(fake.served.length).toBe(first);
  });
});

// --- operator transactions ---------------------------------------------------------------------------------------------

describe("vault support: buildSwap / buildForward", () => {
  const quote = (over: Partial<SwapQuote> = {}): SwapQuote => ({
    dex: "uniswap-v3",
    assetIn: TOKA,
    assetOut: TOKB,
    amountIn: 1_000_000n,
    expectedOut: 2_000_000n,
    minOut: 1_980_000n,
    priceImpactBps: 1,
    route: "A → B (uniswap-v3 0.3%)",
    liquidityUsd: null,
    gasEstimate: null,
    payload: { v: 1, kind: "v3", path: [TOKA, TOKB], fees: [3000], nativeIn: false, nativeOut: false },
    quotedAt: Date.now(),
    ...over,
  });
  const direct = (world: World, allowed = true) => {
    world.pools.set(pairKey(TOKA, TOKB, 3000), POOL(1));
    if (allowed) world.vault.allowed.add(POOL(1));
  };
  const decodeSwap = (tx: PreparedTx) =>
    decodeFunctionData({ abi: diversifyVaultAbi, data: parseTxPayload(tx.payload).data }) as unknown as { functionName: string; args: unknown[] };

  it("token input: one swapV3 sent by the operator to the vault, through the quote's allowlisted route", async () => {
    const world = newWorld();
    direct(world);
    const { vault } = await setup("sepolia", world);
    const txs = await vault.buildSwap(quote(), VAULT, OPERATOR);

    expect(txs).toHaveLength(1);
    const swap = txs[0] as PreparedTx;
    expect(swap).toMatchObject({ label: "swap", from: OPERATOR });
    expect(swap.dependsOnPrevious).toBeUndefined();
    expect(parseTxPayload(swap.payload)).toMatchObject({ to: VAULT, value: 0n });
    const decoded = decodeSwap(swap);
    expect(decoded.functionName).toBe("swapV3");
    expect(decoded.args).toEqual([getAddress(UNI.router), encodeV3Path([TOKA, TOKB], [3000]), 1_000_000n, 1_980_000n]);
  });

  it("native input: wrapNative(amountIn) first, then swapV3 depending on it; both from the operator", async () => {
    const world = newWorld();
    world.pools.set(pairKey(WETH, TOKB, 500), POOL(2));
    world.vault.allowed.add(POOL(2));
    const { vault } = await setup("sepolia", world);
    const txs = await vault.buildSwap(
      quote({
        assetIn: "native",
        payload: { v: 1, kind: "v3", path: [WETH, TOKB], fees: [500], nativeIn: true, nativeOut: false },
      }),
      VAULT,
      OPERATOR,
    );
    expect(txs.map((t) => [t.label, t.from, t.dependsOnPrevious ?? false])).toEqual([
      ["wrap", OPERATOR, false],
      ["swap", OPERATOR, true],
    ]);
    expect(decodeSwap(txs[0] as PreparedTx)).toEqual({ functionName: "wrapNative", args: [1_000_000n] });
    expect(parseTxPayload(txs[1]?.payload).to).toBe(VAULT);
  });

  it("raises minOut to the vault's TWAP floor, and refuses when the pool pays less than the floor", async () => {
    const world = newWorld();
    direct(world);
    world.vault.floor = 1_990_000n; // above the engine's 1_980_000 minOut, below the 2_000_000 expected
    const { vault } = await setup("sepolia", world);
    const [swap] = await vault.buildSwap(quote(), VAULT, OPERATOR);
    expect(decodeSwap(swap as PreparedTx).args[3]).toBe(1_990_000n);

    world.vault.floor = 2_000_001n;
    await expect(vault.buildSwap(quote(), VAULT, OPERATOR)).rejects.toBeInstanceOf(MarketOffTwapError);
  });

  it("scales the expected output by the vault's service fee", async () => {
    const world = newWorld();
    direct(world);
    world.vault.feeBps = 100; // 1% of the input is taken before swapping
    const { vault } = await setup("sepolia", world);
    const [swap] = await vault.buildSwap(quote(), VAULT, OPERATOR);
    expect(decodeSwap(swap as PreparedTx).args[3]).toBe(1_960_200n); // 1_980_000 * 99%
  });

  it("only V3: a V2 quote is refused with the V3 DEXes to ask for; native output is refused", async () => {
    const { vault } = await setup("sepolia", newWorld());
    await expect(
      vault.buildSwap(quote({ dex: "uniswap-v2", payload: { v: 1, kind: "v2", path: [TOKA, TOKB], fees: [], nativeIn: false, nativeOut: false } }), VAULT, OPERATOR),
    ).rejects.toThrow(/V3 routes only.*dexes: \[uniswap-v3\]/);
    await expect(
      vault.buildSwap(
        quote({ assetOut: "native", payload: { v: 1, kind: "v3", path: [TOKA, WETH], fees: [3000], nativeIn: false, nativeOut: true } }),
        VAULT,
        OPERATOR,
      ),
    ).rejects.toThrow(/native coin/);
  });

  it("refuses stale or inconsistent quotes", async () => {
    const world = newWorld();
    direct(world);
    const { vault } = await setup("sepolia", world);
    await expect(vault.buildSwap(quote({ quotedAt: Date.now() - 61_000 }), VAULT, OPERATOR)).rejects.toThrow(/old/);
    await expect(vault.buildSwap(quote({ assetOut: USDC }), VAULT, OPERATOR)).rejects.toThrow(/does not match/);
    await expect(vault.buildSwap(quote({ minOut: 0n }), VAULT, OPERATOR)).rejects.toThrow(/zero minimum/);
  });

  describe("pool allowlist", () => {
    it("re-routes over allowlisted pools when the quote's own pool is not allowed", async () => {
      const world = newWorld();
      direct(world, false); // A/B 3000 exists but is NOT allowed
      world.pools.set(pairKey(TOKA, WETH, 3000), POOL(2));
      world.pools.set(pairKey(WETH, TOKB, 500), POOL(3));
      world.vault.allowed.add(POOL(2));
      world.vault.allowed.add(POOL(3));
      world.quotes.set(encodeV3Path([TOKA, TOKB], [3000]), 2_000_000n); // not allowed: must not be used
      world.quotes.set(encodeV3Path([TOKA, WETH, TOKB], [3000, 500]), 1_900_000n);
      const { vault } = await setup("sepolia", world);

      const [swap] = await vault.buildSwap(quote(), VAULT, OPERATOR);
      const args = decodeSwap(swap as PreparedTx).args;
      expect(args[1]).toBe(encodeV3Path([TOKA, WETH, TOKB], [3000, 500]));
      // The engine's slippage ratio (minOut / expectedOut = 99%) is kept on the new route: 1_900_000 * 99%.
      expect(args[3]).toBe(1_881_000n);
    });

    it("picks the best among several allowlisted routes", async () => {
      const world = newWorld();
      world.pools.set(pairKey(TOKA, WETH, 500), POOL(2));
      world.pools.set(pairKey(WETH, TOKB, 500), POOL(3));
      world.pools.set(pairKey(TOKA, USDC, 500), POOL(4));
      world.pools.set(pairKey(USDC, TOKB, 500), POOL(5));
      for (const n of [2, 3, 4, 5]) world.vault.allowed.add(POOL(n));
      world.quotes.set(encodeV3Path([TOKA, WETH, TOKB], [500, 500]), 1_800_000n);
      world.quotes.set(encodeV3Path([TOKA, USDC, TOKB], [500, 500]), 1_950_000n);
      const { vault } = await setup("sepolia", world);
      const [swap] = await vault.buildSwap(quote(), VAULT, OPERATOR);
      expect(decodeSwap(swap as PreparedTx).args[1]).toBe(encodeV3Path([TOKA, USDC, TOKB], [500, 500]));
    });

    it("throws a clear 'sign the policy update' error when pools exist but none is allowlisted", async () => {
      const world = newWorld();
      direct(world, false);
      world.pools.set(pairKey(TOKA, WETH, 3000), POOL(2));
      world.pools.set(pairKey(WETH, TOKB, 500), POOL(3));
      const { vault } = await setup("sepolia", world);
      const err = await vault.buildSwap(quote(), VAULT, OPERATOR).then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(VaultPoolsNotAllowedError);
      expect((err as Error).message).toMatch(/sign the policy update \(setPools\)/);
      expect((err as VaultPoolsNotAllowedError).pools.sort()).toEqual([POOL(1), POOL(2), POOL(3)].sort());
    });

    it("is a plain no-route error when no pools exist at all", async () => {
      const { vault } = await setup("sepolia", newWorld());
      await expect(vault.buildSwap(quote(), VAULT, OPERATOR)).rejects.toBeInstanceOf(NoRouteError);
    });

    it("reads each pool's allowlist flag once per minute", async () => {
      const world = newWorld();
      direct(world);
      const { vault, fake } = await setup("sepolia", world);
      const reads = () => fake.served.filter((s) => s.fn === "allowedPool").length;
      await vault.buildSwap(quote(), VAULT, OPERATOR);
      expect(reads()).toBe(1);
      await vault.buildSwap(quote(), VAULT, OPERATOR);
      expect(reads()).toBe(1);
    });
  });

  it("buildForward: forward(token, amount, to) from the operator; the native coin is refused", async () => {
    const { vault } = await setup("sepolia", newWorld());
    const [tx, ...rest] = await vault.buildForward(VAULT, OPERATOR, TOKB, OWNER, 77n);
    expect(rest).toHaveLength(0);
    expect(tx).toMatchObject({ label: "forward", from: OPERATOR });
    expect(parseTxPayload(tx?.payload).to).toBe(VAULT);
    expect(decodeSwap(tx as PreparedTx)).toEqual({ functionName: "forward", args: [getAddress(TOKB), 77n, getAddress(OWNER)] });
    await expect(vault.buildForward(VAULT, OPERATOR, "native", OWNER, 1n)).rejects.toThrow(/native/);
    await expect(vault.buildForward(VAULT, OPERATOR, TOKB, OWNER, 0n)).rejects.toThrow(/positive/);
  });
});

// --- simulate / sign as the operator ---------------------------------------------------------------------------------------

describe("vault mode: simulate and sign use tx.from", () => {
  it("simulate runs the call as the operator, not as the wallet argument", async () => {
    const world = newWorld();
    const { contracts, withCode } = contractsOf(world);
    const fake = fakeChain(contracts, withCode);
    const seen: unknown[] = [];
    const rpc = await startFakeRpc({
      ...fake.handlers,
      eth_call: (params) => {
        seen.push((params[0] as { from?: string }).from);
        return fake.handlers.eth_call?.(params);
      },
      eth_estimateGas: () => "0x5208",
      eth_feeHistory: () => rpcFeeHistory(1_000_000_000n, [0n, 50_000_000n, 1_000_000_000n]),
    });
    servers.push(rpc);
    const driver = new EvmDriver({ chain: "sepolia", rpcUrls: [rpc.url], confirmations: 1, vaultFactory: FACTORY });
    const [tx] = await vaultOf(driver).buildForward(VAULT, OPERATOR, TOKB, OWNER, 1n);
    const result = await driver.simulate(tx as PreparedTx, VAULT);
    expect(seen.map((s) => String(s).toLowerCase())).toContain(OPERATOR);
    expect(seen.map((s) => String(s).toLowerCase())).not.toContain(VAULT);
    // The fake vault reverts forward() with a custom error; it is decoded by name.
    expect(result.ok).toBe(false);
    expect(result.error).toBe(`DestinationNotAllowed(${getAddress(OWNER)})`);
  });

  it("sign refuses a key that is not the transaction's sender, and signs for the operator's own key", async () => {
    const { driver } = await setup("sepolia", newWorld());
    const operatorKey = driver.generateKey();
    const [tx] = await vaultOf(driver).buildForward(VAULT, operatorKey.address, TOKB, OWNER, 1n);

    const other = driver.generateKey();
    await expect(driver.sign(tx as PreparedTx, other.secret)).rejects.toThrow(/must be signed by/);

    const signed = await driver.sign(tx as PreparedTx, operatorKey.secret);
    const parsed = parseTransaction(signed.raw as Hex);
    expect(parsed).toMatchObject({ chainId: 11155111, nonce: 3, to: VAULT });
    expect(signed.validity.nonce).toBe(3);
  });
});
