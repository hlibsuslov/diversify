import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createPublicClient, createWalletClient, http, pad, toHex, zeroAddress } from "viem";
import type { Abi, Hex } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PreparedTx, UnsignedTxRequest, VaultSupport } from "../../src/chains/types.ts";
import { EVM_CHAIN_CONFIG } from "../../src/chains/evm/dexes.ts";
import type { V3Dex } from "../../src/chains/evm/dexes.ts";
import { EvmDriver } from "../../src/chains/evm/index.ts";

/**
 * End-to-end against a local anvil with the real compiled DiversifyVaultFactory and the contracts' own mock router, pool
 * factory, pool and WETH installed at the Sepolia addresses the driver is configured with. The contracts live in
 * hlibsuslov/diversify-vaults: needs `$HOME/.foundry/bin/anvil` and DIVERSIFY_VAULTS_OUT pointing at the `out/` directory
 * of a `forge build` there (a relative path is taken from where pnpm was started); skipped otherwise.
 * Nothing here touches a real network.
 */

const ANVIL = join(homedir(), ".foundry", "bin", process.platform === "win32" ? "anvil.exe" : "anvil");
const OUT_ENV = process.env.DIVERSIFY_VAULTS_OUT;
const OUT = OUT_ENV ? resolve(process.env.INIT_CWD ?? process.cwd(), OUT_ENV) : "";
const artifactPath = (file: string, name: string) => join(OUT, file, `${name}.json`);
const needed = [
  artifactPath("DiversifyVaultFactory.sol", "DiversifyVaultFactory"),
  artifactPath("Mocks.sol", "MockERC20"),
  artifactPath("Mocks.sol", "MockWETH"),
  artifactPath("Mocks.sol", "MockV3Router"),
  artifactPath("Mocks.sol", "MockV3Factory"),
  artifactPath("Mocks.sol", "MockV3Pool"),
];
const missing = needed.find((file) => !existsSync(file));
const skipReason = !OUT_ENV
  ? "set DIVERSIFY_VAULTS_OUT to the out/ directory of a diversify-vaults build to run this test"
  : missing
    ? `${missing} not found: run \`forge build\` in diversify-vaults and point DIVERSIFY_VAULTS_OUT at its out/`
    : !existsSync(ANVIL)
      ? `anvil not found at ${ANVIL} (install Foundry)`
      : "";
const available = skipReason === "";

interface Artifact {
  abi: Abi;
  bytecode: Hex;
  deployedBytecode: Hex;
}
const load = (file: string, name: string): Artifact => {
  const json = JSON.parse(readFileSync(artifactPath(file, name), "utf8")) as {
    abi: Abi;
    bytecode: { object: Hex };
    deployedBytecode: { object: Hex };
  };
  return { abi: json.abi, bytecode: json.bytecode.object, deployedBytecode: json.deployedBytecode.object };
};

const CFG = EVM_CHAIN_CONFIG.sepolia;
const UNI = CFG.dexes.find((d): d is V3Dex => d.kind === "v3") as V3Dex;
const WETH = CFG.wrappedNative.address.toLowerCase() as Hex;
const ROUTER = UNI.router.toLowerCase() as Hex;
const V3_FACTORY = UNI.factory.toLowerCase() as Hex;
const SALT = `0x${"07".repeat(32)}`;
const E18 = 10n ** 18n;
/**
 * Pinned so the test does not change with anvil's "latest". Try `ANVIL_HARDFORK=amsterdam` to see the EIP-8037 state-gas
 * pricing that newer testnets use (the factory deployment alone then needs ~34M gas).
 */
const HARDFORK = process.env.ANVIL_HARDFORK ?? "osaka";
const REPORT_GAS = process.env.ANVIL_REPORT_GAS === "1";

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

describe.skipIf(!available)(`vault mode end to end on local anvil${available ? "" : ` (skipped: ${skipReason})`}`, () => {
  let anvil: ChildProcess;
  let url = "";
  let rpcId = 0;

  // Filled in by beforeAll: the deployed fixture the tests share.
  let owner: Hex;
  let stranger: Hex;
  let vaultFactory: Hex;
  let tokb: Hex;
  let pool: Hex;
  let erc20: Artifact;
  const wallet = () => createWalletClient({ transport: http(url) });
  const client = () => createPublicClient({ transport: http(url) });

  const rpc = async <T = unknown>(method: string, params: unknown[] = []): Promise<T> => {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
    });
    const body = (await response.json()) as { result?: T; error?: { message: string } };
    if (body.error) throw new Error(`${method}: ${body.error.message}`);
    return body.result as T;
  };

  /** Sends from an unlocked anvil account and waits; the transaction must succeed. */
  const send = async (from: Hex, tx: { to?: string; data?: string; value?: string | bigint }): Promise<Hex> => {
    const hash = await wallet().sendTransaction({
      account: from,
      chain: null,
      to: tx.to as Hex | undefined,
      data: tx.data as Hex | undefined,
      value: BigInt(tx.value ?? 0),
    });
    const receipt = await client().waitForTransactionReceipt({ hash });
    expect(receipt.status, `tx to ${tx.to} reverted`).toBe("success");
    return hash;
  };
  const deploy = async (art: Artifact, args: unknown[] = []): Promise<Hex> => {
    const hash = await wallet().deployContract({ account: owner, chain: null, abi: art.abi, bytecode: art.bytecode, args });
    return (await client().waitForTransactionReceipt({ hash })).contractAddress as Hex;
  };
  const write = async (to: Hex, art: Artifact, functionName: string, args: unknown[]) => {
    const hash = await wallet().writeContract({ account: owner, chain: null, address: to, abi: art.abi, functionName, args } as never);
    await client().waitForTransactionReceipt({ hash });
  };
  const word = (n: bigint | number) => pad(toHex(n), { size: 32 });
  const readVault = (vault: VaultSupport) =>
    vault.readVault.bind(vault) as (v: string, t: string[], p?: string[]) => ReturnType<VaultSupport["readVault"]>;

  beforeAll(async () => {
    const port = await freePort();
    url = `http://127.0.0.1:${port}`;
    anvil = spawn(
      ANVIL,
      ["--chain-id", "11155111", "--port", String(port), "--silent", "--accounts", "4", "--hardfork", HARDFORK, "--gas-limit", "60000000"],
      { stdio: "ignore" },
    );
    let up = false;
    for (let i = 0; i < 100 && !up; i++) {
      try {
        await rpc("eth_chainId");
        up = true;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    if (!up) throw new Error("anvil did not start");

    const accounts = await rpc<Hex[]>("eth_accounts");
    owner = accounts[0] as Hex;
    stranger = accounts[1] as Hex;

    // The real factory, plus the contracts' mocks: a pool at price 1, a router that pays 99.7% from its own inventory,
    // a plain token, and WETH, installed at the Sepolia addresses the driver is configured with.
    erc20 = load("Mocks.sol", "MockERC20");
    const mockWeth = load("Mocks.sol", "MockWETH");
    const mockRouter = load("Mocks.sol", "MockV3Router");
    const mockPoolFactory = load("Mocks.sol", "MockV3Factory");
    const mockPool = load("Mocks.sol", "MockV3Pool");

    vaultFactory = await deploy(load("DiversifyVaultFactory.sol", "DiversifyVaultFactory"));
    tokb = await deploy(erc20, ["Cake", "CAKE", 18]);
    pool = await deploy(mockPool);
    await write(pool, mockPool, "setTick", [0, 1800]);

    await rpc("anvil_setCode", [WETH, mockWeth.deployedBytecode]);
    await rpc("anvil_setCode", [V3_FACTORY, mockPoolFactory.deployedBytecode]);
    await rpc("anvil_setCode", [ROUTER, mockRouter.deployedBytecode]);
    // MockV3Router storage: slot 0 factory, slot 1 rateBps (99.7%), slot 2 pullBps (100%).
    await rpc("anvil_setStorageAt", [ROUTER, word(0), word(BigInt(V3_FACTORY))]);
    await rpc("anvil_setStorageAt", [ROUTER, word(1), word(9970)]);
    await rpc("anvil_setStorageAt", [ROUTER, word(2), word(10_000)]);
    await write(V3_FACTORY, mockPoolFactory, "setPool", [WETH, tokb, 500, pool]);
    await write(tokb, erc20, "mint", [ROUTER, 1_000_000n * E18]);
  }, 60_000);

  afterAll(() => {
    anvil?.kill();
  });

  it(
    "create, read, wrap + swap as operator, forward, scan without a buy loop, revoke a pool, pause, revoke, withdraw",
    async () => {
      const driver = new EvmDriver({ chain: "sepolia", rpcUrls: [url], confirmations: 0, vaultFactory });
      const vault = driver.vault;
      if (!vault) throw new Error("no vault support");
      const operatorKey = driver.generateKey();
      const operator = operatorKey.address as Hex;
      await rpc("anvil_setBalance", [operator, toHex(10n * E18)]);
      const sendOwner = (tx: UnsignedTxRequest) => send(owner, tx);

      // --- predict + create, signed by the owner's wallet ---
      const predicted = (await vault.predict(owner, SALT)) as Hex;
      expect(await client().getCode({ address: predicted })).toBeUndefined();
      const createTx = await vault.ownerTx.create(owner, SALT, createTxInit(operator, tokb, pool));
      expect(createTx.chainId).toBe(11155111);
      const createHash = await sendOwner(createTx);
      if (REPORT_GAS) {
        const receipt = await client().getTransactionReceipt({ hash: createHash });
        console.info(`[${HARDFORK}] vault create gas used: ${receipt.gasUsed}`);
      }
      expect(await client().getCode({ address: predicted })).toBeDefined();
      await expect(vault.ownerTx.create(owner, SALT, createTxInit(operator, tokb, pool))).rejects.toThrow(/already exists/);

      expect(await readVault(vault)(predicted, [WETH, tokb], [pool])).toEqual({
        deployed: true,
        owner: owner.toLowerCase(),
        operator: operator.toLowerCase(),
        paused: false,
        policies: [
          { token: WETH, maxPerTrade: 10n * E18, maxPerDay: 30n * E18, allowIn: true, allowOut: false, allowHop: false },
          { token: tokb, maxPerTrade: 0n, maxPerDay: 0n, allowIn: false, allowOut: true, allowHop: false },
        ],
        allowedPools: [pool.toLowerCase()],
      });

      // --- a user deposits native coin: a real deposit, and the scanner sees it ---
      const cursor0 = String(await driver.getHead());
      await send(stranger, { to: predicted, value: 2n * E18 });
      const scan1 = await driver.scanDeposits(predicted, cursor0, await driver.getHead(), { ignoreSenders: [operator] });
      expect(scan1.deposits.map((d) => [d.asset, d.amount, d.from])).toEqual([["native", 2n * E18, stranger.toLowerCase()]]);

      // --- operator: wrapNative, then swapV3, simulated and signed locally with the operator key ---
      const quote = {
        dex: "uniswap-v3" as const,
        assetIn: "native",
        assetOut: tokb,
        amountIn: 1n * E18,
        expectedOut: 997_000_000_000_000_000n,
        minOut: 987_030_000_000_000_000n, // 99% of expected: below the vault's TWAP floor, which the driver raises
        priceImpactBps: 1,
        route: "WETH → CAKE",
        liquidityUsd: null,
        gasEstimate: null,
        payload: { v: 1, kind: "v3", path: [WETH, tokb], fees: [500], nativeIn: true, nativeOut: false },
        quotedAt: Date.now(),
      };
      const [wrap, swap] = (await vault.buildSwap(quote, predicted, operator)) as [PreparedTx, PreparedTx];
      expect([wrap.label, swap.label, swap.dependsOnPrevious]).toEqual(["wrap", "swap", true]);

      const cursor1 = String(await driver.getHead());
      const run = async (tx: PreparedTx) => {
        const sim = await driver.simulate(tx, predicted);
        const signed = await driver.sign(tx, operatorKey.secret, { feeLevel: "economy" });
        await driver.broadcast(signed);
        await client().waitForTransactionReceipt({ hash: signed.hash as Hex });
        return { sim, signed };
      };
      const wrapped = await run(wrap);
      expect(wrapped.sim.ok).toBe(true);
      expect(await driver.getTxStatus(wrapped.signed, { owner: predicted, asset: WETH })).toMatchObject({
        state: "confirmed",
        amountOut: 1n * E18,
      });
      const swapped = await run(swap);
      expect(swapped.sim.ok).toBe(true); // simulated as the operator, after the wrap landed
      expect(await driver.getTxStatus(swapped.signed, { owner: predicted, asset: tokb })).toMatchObject({
        state: "confirmed",
        amountOut: 997_000_000_000_000_000n,
      });
      expect(await driver.getBalance(predicted, tokb)).toBe(997_000_000_000_000_000n);
      expect(await driver.getBalance(predicted, WETH)).toBe(0n);

      // --- BUY-LOOP GUARD: the WETH minted by wrapNative and the CAKE from the swap are not deposits ---
      const head1 = await driver.getHead();
      expect((await driver.scanDeposits(predicted, cursor1, head1, { ignoreSenders: [operator] })).deposits).toEqual([]);
      // Not even when the engine forgets to pass the operator: those transactions are addressed to the vault itself.
      expect((await driver.scanDeposits(predicted, cursor1, head1)).deposits).toEqual([]);
      // A genuine token deposit afterwards is still found.
      await write(tokb, erc20, "mint", [predicted, 5n * E18]);
      const scan2 = await driver.scanDeposits(predicted, String(head1), await driver.getHead(), { ignoreSenders: [operator] });
      expect(scan2.deposits.map((d) => [d.asset, d.amount])).toEqual([[tokb.toLowerCase(), 5n * E18]]);

      // --- forward bought tokens to the owner; anywhere else is refused, with the reason decoded by name ---
      const [forward] = await vault.buildForward(predicted, operator, tokb, owner, 2n * E18);
      expect((await run(forward as PreparedTx)).sim.ok).toBe(true);
      expect(await driver.getBalance(owner, tokb)).toBe(2n * E18);
      const [elsewhere] = await vault.buildForward(predicted, operator, tokb, stranger, 1n);
      const refused = await driver.simulate(elsewhere as PreparedTx, predicted);
      expect(refused.ok).toBe(false);
      expect(refused.error).toMatch(/^DestinationNotAllowed\(0x/);

      // --- the pool allowlist: once the owner revokes the pool, the vault refuses the swap ---
      await run(wrap); // wrap again so the vault holds WETH for a second swap
      await sendOwner(vault.ownerTx.setPools(predicted, [pool], false));
      const afterRevoke = await driver.simulate(swap, predicted);
      expect(afterRevoke.ok).toBe(false);
      expect(afterRevoke.error).toMatch(/^PoolNotAllowed\(0x/);
      expect((await readVault(vault)(predicted, [], [pool])).allowedPools).toEqual([]);
      await sendOwner(vault.ownerTx.setPools(predicted, [pool], true));
      expect((await driver.simulate(swap, predicted)).ok).toBe(true);

      // --- pause stops the operator; unpause restores; revoking the operator reads as null ---
      await sendOwner(vault.ownerTx.pause(predicted));
      expect((await readVault(vault)(predicted, [], [])).paused).toBe(true);
      const paused = await driver.simulate(swap, predicted);
      expect(paused.ok).toBe(false);
      expect(paused.error).toMatch(/EnforcedPause/);
      await sendOwner(vault.ownerTx.unpause(predicted));
      expect((await readVault(vault)(predicted, [], [])).paused).toBe(false);

      await sendOwner(vault.ownerTx.setOperator(predicted, zeroAddress));
      expect((await readVault(vault)(predicted, [], [])).operator).toBeNull();
      const revoked = await driver.simulate(swap, predicted);
      expect(revoked.ok).toBe(false);
      expect(revoked.error).toMatch(/NotOperator/);

      // --- the owner can always take everything out ---
      const tokbBefore = await driver.getBalance(owner, tokb);
      await sendOwner(vault.ownerTx.withdrawAll(predicted, [WETH, tokb], owner));
      expect(await driver.getBalance(predicted, tokb)).toBe(0n);
      expect(await driver.getBalance(predicted, WETH)).toBe(0n);
      expect(await driver.getBalance(predicted, "native")).toBe(0n);
      expect(await driver.getBalance(owner, tokb)).toBeGreaterThan(tokbBefore);
    },
    120_000,
  );
});

function createTxInit(operator: string, token: string, pool: string | null) {
  return {
    operator,
    guardian: null,
    maxSlippageBps: 100,
    twapWindowSec: 1800,
    tokens: [
      { token: WETH, maxPerTrade: 10n * E18, maxPerDay: 30n * E18, allowIn: true, allowOut: false, allowHop: false },
      { token, maxPerTrade: 0n, maxPerDay: 0n, allowIn: false, allowOut: true, allowHop: false },
    ],
    destinations: [],
    pools: pool ? [pool] : [],
    gasRefundCapPerTx: 0n,
    gasRefundCapPerDay: 0n,
  };
}
