import path from "node:path";
import { BRIDGE_STATES, ExecutionKind, ExecutionStatus, RunStatus } from "@diversify/shared";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { parseTemplate, type SlotKind } from "@/lib/i18n/server-text/read";
import { SERVER_TEXTS } from "@/lib/i18n/server-text/tables";
import { sameShape, sentencesOf, SLOT, sourceFiles, type Sentence } from "./support/server-source";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const known = new Set(SERVER_TEXTS.map(([server]) => sameShape(parseTemplate(server).parts.join(SLOT))));

/** Files whose texts never reach the panel as they are, each with its reason. */
const SILENT: Record<string, string> = {
  "apps/server/src/chains/": "what a chain or a venue answers is named by its error code; in a sentence it stays a quotation",
  "apps/server/src/db/": "SQL and the data file's own faults, which stop the server before the panel opens",
  "apps/server/src/notify/": "Telegram's messages",
  "apps/server/src/cli.ts": "the command line",
  "apps/server/src/main.ts": "the console at start",
  "apps/server/src/config.ts": "the console at start",
  "apps/server/src/vault/webauthn.ts": "faults of a passkey's bytes; the panel shows the refusal around them",
  "packages/shared/src/env.ts": "the console at start",
  "packages/shared/src/error-codes.ts": "worded by code in features/help/error-code-text.ts",
  "packages/shared/src/error-fixes.ts": "worded by key in the panel",
  "packages/shared/src/failure-facts.ts": "worded by key in the panel",
  "packages/shared/src/liquidity-status.ts": "worded by key in the panel",
  "packages/shared/src/placement.ts": "the panel words a token's checks by their code (features/tokens)",
  "packages/shared/src/basket-check.ts": "faults of an agent's request; the panel has no screen for the check",
  "apps/server/src/api/basket-check.ts": "a basket check's answer, which only an agent reads",
  "apps/server/src/api/venue-facts.ts": "what GET /api/capabilities says of a venue, which only an agent and the command line read",
  "apps/server/src/api/key-blockers.ts": "part of what a key may do (whoami), which only an agent and the command line read",
  "packages/shared/src/weights.ts": "part of a basket check's answer, which only an agent reads",
  "packages/shared/src/connect-guide.ts": "lines to paste; its faults are unreachable from the panel, which checks the sign-in first",
  "packages/shared/src/setup.ts": "setup files, which only the command line reads",
  "packages/shared/src/mcp-clients.ts": "names of AI clients, and faults only the command line can cause",
  "packages/shared/src/token-search.ts": "company names",
  "packages/shared/src/funds-snapshot.ts": "fund names",
  "packages/shared/src/asset-rows.ts": "keys",
  "packages/shared/src/token-rank.ts": "keys",
  "packages/shared/src/redact.ts": "masks",
  "apps/server/src/tokens/order.ts": "SQL",
  "apps/server/src/tokens/search.ts": "SQL",
  "apps/server/src/engine/key-providers.ts": "worded by id in features/settings/connections-text.ts",
};
/** What even a silent file shows in the panel: its events, the last error of a connection, its refusals. */
const SHOWN_WHERE = /(?:\.log|logThrottled|\.warn|HttpError)#\d|\.lastError$/;
/** Places whose words are for the code, an agent or the log, not for the panel. */
const QUIET_WHERE: RegExp[] = [
  /(?:^|\.)(?:prepare|exec|run|all|get)#\d/,
  /^console\./,
  /^(?:new RegExp|parseAbi|parseAbiParameters|header|defineChain)#/,
  // The second sentence of a refusal tells an agent which tool to call next; the panel never shows it.
  /^new \w*(?:Error|Refusal)#[3-9]/,
  /^(?:new (?:Bridge|Convert|Preview|Placement|WalletPool|Close)Error|block)#2/,
  /\.nextAction$/,
  // What the owner did, for the audit of settings that need the owner.
  /^requireOwner(?:For)?#/,
  // Which edit retired the old plans; the panel's sentence leaves it out.
  /^replanAfterChange#2/,
  /^(?:one|sum|once)#0/,
  /\.(?:name|purpose|freeTier|getItAt|authorization|cache-control|description|sql)$/,
  /^reply\./,
  /describe#0/,
  /^ownerTx#1/,
];
/** Single texts the panel leaves out or never gets. */
const LEFT_OUT = new Set(
  [
    // The message a wallet signs (EIP-4361) and the setup code: the standard's and the console's words.
    " First sign-in setup code: {}  (makes the signing wallet the owner)",
    " To have it filled in, open your panel's address with this at the end: /#setup={}",
    "{} wants you to sign in with your {} account:",
    "Link this wallet as another owner of diversify. This request does not trigger a transaction or cost any fees.",
    "Sign in to diversify. This request does not trigger a transaction or cost any fees.",
    "Chain ID: 1",
    "Chain ID: mainnet",
    "Nonce: {}",
    "Issued At: {}",
    "Expiration Time: {}",
    // Ends of a sentence whose wording does without them ({_} in its line).
    " beyond the gas reserve",
    " in the pot",
    " and the recipient's new token account",
    " (approval, then swap)",
    " (it would save {}% of the amount)",
    " (code {})",
    " — its encrypted key was deleted",
    "; {} unsigned buy{} returned to the pot",
    "; {} stock leg{} for the US market to open ({} UTC)",
    "; {} token{} for {} to open {}",
    "; {} set aside",
    ", and {} more",
    "s wait",
    "s are",
    "their accounts",
    "its account",
    // Next steps for an agent, kept in constants.
    "Pick a smaller amount, or another wallet (list_wallet_residuals shows what is free).",
    "Buy less, wait until earlier buys are more than 24 hours old, or ask the owner: only they can raise the limit, in Settings.",
    "Try again in a few minutes, or the owner does it in the panel.",
    "Ask the owner in this conversation instead.",
    "Wait for an answer, or until one expires.",
    // The check of a basket has no screen in the panel.
    "More than {} tokens of this basket are not in the catalog",
    // What is wrong with an agent's question to the owner.
    "One line of plain text, without control or blank characters",
    "No links",
    "The options must differ",
    "Send less, wait until earlier sends are more than 24 hours old, or ask the owner to raise the limit in Settings.",
    // Facts of GET /api/capabilities and /api/providers, which the panel words by id or doesn't show.
    "on-chain quoter, router pinned in code",
    "Pyth US equity feeds (needs DIVERSIFY_PYTH_API_KEY)",
    "issuer API (xStocks; Ondo tokens use the xStocks price of the same share); overnight only while its quote moves",
    "{} RPC endpoints",
    "Ondo tokens are bought with USDC through Jupiter's order venue (venues.jupiterOrder), mostly in US market hours",
    "bStocks count their multiplier as shares per token in the premium check",
    // The header and the last line of Nasdaq Trader's file.
    "Nasdaq Traded|Symbol|Security Name|Listing Exchange|Market Category|ETF|",
    "File Creation Time:",
    // Names, headers, the log's technical detail and a route's label.
    "invalid url",
    "public, max-age=604800",
    "public, max-age=3600",
    "default-src 'none'; sandbox",
    "the engine",
    "{}; then {}",
    "Close {} token account{}",
    "Rent back: close {} empty token account{}",
    "Solana RPC HTTP {}{}",
    "SolanaError {}: {}",
    "xStocks (issuer API)",
    "Nasdaq Trader",
    "Pyth (US equity feeds)",
    "Etherscan Sepolia",
    "BscScan Testnet",
    "Solscan Devnet",
    "I understand real funds will be spent",
    "{} does not start with {}",
    "by measured liquidity",
    " (the key is refused)",
    " (rate limited)",
    "below the minimum",
  ].map((s) => sameShape(s.replaceAll("{}", SLOT))),
);

const read = (): Sentence[] =>
  ["apps/server/src", "packages/shared/src"]
    .flatMap((dir) => sourceFiles(path.join(ROOT, dir)))
    .flatMap((file) => {
      const name = path.relative(ROOT, file).replaceAll("\\", "/");
      const silent = Object.keys(SILENT).some((s) => name.startsWith(s));
      return sentencesOf(file, name).filter((s) => !silent || SHOWN_WHERE.test(s.where));
    })
    .filter(
      (s) =>
        !QUIET_WHERE.some((re) => re.test(s.where)) &&
        !LEFT_OUT.has(sameShape(s.shape)) &&
        !s.shape.startsWith("<svg ") &&
        !s.shape.startsWith("WITH RECURSIVE "),
    );

describe("the server's texts", () => {
  it("each has its wording in the panel's languages", async () => {
    const missing = read().filter((s) => !known.has(sameShape(s.shape)));
    const lines = missing.map((s) => `${s.file}:${s.line} [${s.where}] ${s.shape.replaceAll(SLOT, "{}")}`);
    if (process.env.MISSING_OUT) (await import("node:fs")).writeFileSync(process.env.MISSING_OUT, lines.join("\n"));
    expect(lines).toEqual([]);
  });

  it("every state and kind a sentence may name has its word", () => {
    const words = [...BRIDGE_STATES, ...ExecutionKind.options, ...ExecutionStatus.options, ...RunStatus.options];
    expect(words.filter((w) => !known.has(w))).toEqual([]);
  });

  it("a wording uses only the slots its text has, in both languages, and no text is listed twice", () => {
    const faults: string[] = [];
    const seen = new Set<string>();
    for (const [server, uk, en] of SERVER_TEXTS) {
      const { parts, slots } = parseTemplate(server);
      const shape = parts.join(SLOT);
      if (seen.has(shape)) faults.push(`twice: ${server}`);
      seen.add(shape);
      const names = new Set(slots.map((s) => s.name));
      for (const [lang, wording, forms] of [
        ["uk", uk, 3],
        ["en", en ?? "", 2],
      ] as const) {
        for (const m of wording.matchAll(/\{(\w+)(\|[^{}]*)?\}/g)) {
          if (!names.has(m[1] ?? "") || m[1] === "_") faults.push(`${lang} has no such slot {${m[1]}}: ${server}`);
          if (m[2] && m[2].split("|").length - 1 !== forms) faults.push(`${lang} needs ${forms} forms: ${wording}`);
        }
        if (/\{\w+:/.test(wording)) faults.push(`${lang} names a slot's kind: ${wording}`);
      }
      if (!/[А-Яа-яІіЇїЄєҐґ]/.test(uk) && !/^[^A-Za-z]*$/.test(uk.replace(/\{[^{}]*\}/g, ""))) faults.push(`not translated: ${server}`);
    }
    expect(faults).toEqual([]);
  });

  /** A value of each kind, as the server writes it. */
  const SAMPLE: Record<SlotKind, string> = {
    plain: "MOVERS",
    name: "MOVERS",
    num: "3",
    usd: "12.50",
    money: "$12.50",
    time: "2026-12-22 14:05",
    short: "0x1111111111111111111111111111111111111111",
    list: "AAA and BBB",
    say: "Nothing to buy",
    skip: "x",
  };

  it("each text the server can say comes out in Ukrainian", () => {
    setLocale("uk");
    const faults = SERVER_TEXTS.flatMap(([server]) => {
      const { parts, slots } = parseTemplate(server);
      const said = parts.map((p, i) => p + (slots[i] ? SAMPLE[slots[i].kind] : "")).join("");
      const text = serverText(said);
      return text.startsWith("Сервер не виконав запит") || /Nothing to buy|\{\w+/.test(text) || (text === said && /[a-z]{4}/.test(said))
        ? [`${said} -> ${text}`]
        : [];
    });
    expect(faults).toEqual([]);
  });

  afterEach(() => setLocale("en"));
});

describe("serverText", () => {
  afterEach(() => setLocale("en"));
  const uk = (text: string) => (setLocale("uk"), serverText(text).replaceAll("\u00a0", " "));
  const en = (text: string) => (setLocale("en"), serverText(text));

  it("writes numbers and dollars the way the language does", () => {
    expect(uk("Accumulating: $1.20 of $3.00")).toBe("Накопичуємо: 1,20 $ із 3,00 $");
    expect(en("Accumulating: $1.20 of $3.00")).toBe("Saving up: $1.20 of $3.00");
  });

  it("words a pot that a costlier route keeps waiting", () => {
    const reason = "Accumulating: $2.00 in the pot, the smallest buy within the 2% fee limit is $2.52 (the route costs more gas than a typical swap)";
    expect(en(reason)).toBe("Saving up: $2.00 so far. Within the 2% fee limit the smallest buy is $2.52: this swap costs more than a usual one.");
    expect(uk(reason)).toBe("Накопичуємо: є 2,00 $. З лімітом комісії 2% найменша купівля 2,52 $: цей обмін дорожчий за звичайний.");
  });

  it("words a reason inside a reason", () => {
    expect(uk("Deferred: Price impact 5.2% exceeds the 3% limit; returned to the pot")).toBe(
      "Відкладено: купівля зрушила б ціну на 5,2%, а ліміт 3%. Гроші повернулися до стратегії.",
    );
  });

  it("says what the fee reserve kept of a transfer", () => {
    const note = "Kept 0.0013 SOL on the wallet for network fees; it follows once the wallet has room";
    expect(uk(note)).toBe("0.0013 SOL поки на гаманці як запас на комісії, надішлемо згодом");
    expect(en(note)).toBe("0.0013 SOL stays on the wallet for network fees for now, sent later");
  });

  it("says what was netted between chains: who kept what, and which debt now goes where", () => {
    const pair = "Lanes: Solana and BNB Smart Chain owed each other $2.10 in USDT; each keeps its own";
    expect(en(pair)).toBe("Lanes: Solana and BNB Smart Chain owed each other $2.10 in USDT, so nothing has to move");
    const coins = "Lanes: BNB Smart Chain owed Solana $2.10 in USDT and was owed it in USDC; each keeps its own";
    expect(en(coins)).toBe("Lanes: BNB Smart Chain and Solana owed each other $2.10 (USDT and USDC), so nothing has to move");
    expect(uk(coins)).toBe("Lanes: BNB Smart Chain і Solana були винні одна одній 2,10 $ (USDT і USDC), тож переказ не потрібен");
    const chain = "Lanes: BNB Smart Chain keeps $4.00 in USDT it owed Ethereum; Solana now owes Ethereum its $4.00 in USDC";
    expect(en(chain)).toBe("Lanes: BNB Smart Chain keeps the $4.00 USDT it owed Ethereum; Solana sends its $4.00 USDC to Ethereum instead");
    expect(uk(chain)).toBe("Lanes: BNB Smart Chain залишає собі 4,00 $ USDT, які мала переказати в Ethereum; Solana переказує свої 4,00 $ USDC в Ethereum");
  });

  it("gives a coin amount as the server wrote it, and words one it can't tell", () => {
    expect(uk("Only 2.5 USDT are free in the pot; 4 USDT was asked")).toBe("Вільно лише 2.5 USDT, а ви вказали 4 USDT");
    expect(uk("The network fee needs an unknown amount of 0x1111111111111111111111111111111111111111 more than is free")).toMatch(
      /^На комісію мережі бракує 0x1111.*кількість невідома/,
    );
    expect(uk("Bridge planned: 2.5 USDT solana → bsc (fast)")).toBe("Заплановано переказ: 2.5 USDT solana → bsc");
    expect(uk("Bridge planned: 2500000 USDC base units solana → bsc (fast)")).toBe("Заплановано переказ USDC: solana → bsc");
    expect(uk("2.5 USDT arrived on My main wallet from your own move between chains; not counted as a deposit")).toBe(
      "2.5 USDT надійшло на My main wallet з вашого переказу між мережами, це не депозит",
    );
  });

  it("names a fault it doesn't know by its error code", () => {
    expect(uk("Attempt 2 failed: custom program error: 0x1771")).toMatch(/^Спроба 2 не вдалася: [а-яіїєґ]/);
  });

  it("never shows a secret, a keyed address, a file of the server or a stack trace, whatever the text", () => {
    const key = "Zk9_abcdef0123456789ABCDEF";
    for (const leak of [
      `Flux failed at https://rpc.example.com/v2/${key}?apikey=${key}`,
      `Flux failed at wss://user:${key}@rpc.example.com/ws`,
      `Flux failed at rpc.example.com/v2/${key}`,
      `Flux failed: Authorization: Bearer ${key}`,
      `Flux failed: {"apiKey":"${key}"}`,
      `Flux failed: 1234567890:${key}${key}`,
      `Polling failed: request to https://api.telegram.org/bot1234567890:${key}${key}/getUpdates failed`,
      "ENOENT: no such file or directory, open '/data/vault/zk9/seed.json'",
      "EPERM: C:\\srv\\zk9\\data.sqlite is locked",
      "Flux failed\n    at run (file:///app/src/zk9.ts:10:2)\n    at zk9",
    ])
      for (const said of [uk(leak), en(leak), uk(`Waiting: ${leak}`)]) expect(said, leak).not.toMatch(/zk9|user:/i);
  });

  it("introduces an unknown text instead of showing it bare, without its secrets", () => {
    const said = uk("Flux capacitor offline at https://rpc.example.com/v2/abcdef0123456789");
    expect(said).toBe("Повідомлення сервера: Flux capacitor offline at rpc.example.com");
  });

  it("tells one fault of a refused request", () => {
    expect(uk("body/items/0/weightBps Too small: expected number to be >0, body/name Invalid input")).toBe("Має бути більше ніж 0 (поле items/0/weightBps)");
  });
});
