import { AGENT_RULES, GUIDE } from "../guide.ts";

/**
 * What an AI agent with a shell has to know to run diversify well (docs/design/cli.md, "For AI agents"). Every line that starts with
 * "diversify " is parsed by a test against the real commands and their schemas, so the guide can't drift from the program.
 */
const HOW = `# diversify from a shell: guide for AI agents

A self-hosted engine buys tokens (crypto and tokenized stocks) with a share of every deposit in its wallets. The
\`diversify\` command is the same set of tools as its MCP server, one command each: the tool get_overview is \`diversify get-overview\`.

## Calling it

- Text is short and made to be read. \`--json\` prints the full result as one JSON object on stdout; errors, questions and progress go to stderr.
- Ask only for the fields you need: \`--pick strategies.id,strategies.name\`. A wrong field answers with the ones there are.
- A list as a table: \`--csv\`; only its ids, a line each: \`--ids\`.
- Find a command with \`diversify commands <words>\`, then its options with \`diversify help <command>\` (\`--json\`: its schemas). Do not guess names.
- Objects and lists are JSON: \`--items '[…]'\`, \`--items @file.json\`, or everything at once with \`--args '{…}'\`.
- Exit codes: 0 done, 1 refused or failed, 2 wrong call, 3 the owner has to agree, 4 not signed in or not allowed, 5 accepted and still going (never repeat it), 75 try later.
  With \`--json\` the error on stderr is \`{"error":{"code","retryable","nextAction",…}}\`: do what nextAction says, repeat only when retryable is true.
- Never pass \`--yes\` on your own. Exit code 3 means: run it with \`--dry-run\`, show the owner what would change, get their yes to exactly
  that, then repeat it with \`--yes\`. One yes covers one command. What asks nothing (a new basket, a strategy that is off, a favourite)
  still changes the owner's setup: do it when they asked for it.
- \`diversify status\` says who you are. Signed in as "the owner" you could do anything, which is not permission to: without an explicit
  request in this conversation leave live mode, sends, keys, the vault, the address book and moves between chains alone.
- Not signed in (exit code 4): ask for a key of your own. \`diversify connect --json\` prints a link and a code: give the owner both. Exit code 75
  means not approved yet: run it again, the code stays. Then add \`--profile agent\` to every command, or set DIVERSIFY_PROFILE. Never ask for a key or a password in the chat.

## First look

diversify status
diversify get-overview
diversify list-strategies --pick strategies.id,strategies.name,strategies.enabled,strategies.chain
diversify get-portfolio

Say whether trading is TEST or REAL before anything else.

diversify check --json

One look whether anything needs attention: exit code 0 all well, 1 something does (\`attention\`: code, what it is, what to do), 4 or 75 it could not
look. Good for cron; \`--ignore vault_locked\` leaves out a state that is meant to be.

## Find and follow a token

An address proves a token; its name and symbol do not. Copies with the same symbol exist.

diversify search-tokens --query nvidia --limit 5
diversify get-token --chain ethereum --address 0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599
diversify import-token --chain ethereum --address 0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599
diversify get-liquidity --tokens '[{"chain":"ethereum","address":"0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599"}]'
diversify get-tradability --chain ethereum --tokens 0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599 --sizes-usd 10,100,1000,10000
diversify set-token-favorite --chain ethereum --address 0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599 --favorite true

import-token adds a contract the catalog does not know. get-liquidity shows what was measured before and
queues a measurement; get-tradability quotes now, and those four sizes are what the grade and "comfortable up to" are made from.
A favourite stays in the owner's list. Unknown stays unknown: say "not measured", never a guess.

## Compose a basket

1. The owner chooses what (an asset), the engine where (issuer and chain). For each asset ask for its placement, and take only a token it recommends:

diversify recommend-asset-placement --query NVDA --buy-usd 25

   Nothing is recommended on the simulator's own chain (\`mock\`): its tokens are on no issuer's list. There, and only there, take them from search-tokens.

2. Weights are in hundredths of a percent and add up to exactly 10000. "cash" keeps a share in stablecoins. Small deposits: 3 to 8 tokens.
3. Show the owner the draft: each asset, its token address and chain, its weight, what is not known. Then create it, which buys nothing by itself:

diversify create-basket --name "Core" --chain ethereum --items '[{"token":"0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599","weightBps":6000},{"token":"0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2","weightBps":4000}]'
diversify analyze-basket --basket-id BASKET_ID --amount-usd 100

4. To change one, read it first and send all of its items, not only the changed ones:

diversify list-baskets --pick baskets.id,baskets.name,baskets.items
diversify update-basket --basket-id BASKET_ID --items @items.json --dry-run

## Set up a strategy

1. It is always created switched off. Leave the wallet out: the engine gives it one of its own. An error \`no_seed\` means there is no recovery
   phrase to make wallets from: only the owner can create it (\`diversify create-seed-phrase\`), so ask. Do not put the strategy on a wallet
   another one uses: both would spend every deposit there. \`--max-assets-per-buy\` is 1 by default; "all" buys the whole basket every time.
   The schedule can name weekdays, times and a time zone; the answer lists the next times (\`state.nextRuns\`): show them to the owner.

diversify create-strategy --name "Weekly core" --percent-bps 10000 --max-assets-per-buy all --allocation '{"mode":"basket","basketId":"BASKET_ID"}' --schedule '{"mode":"calendar","every":"week","weekdays":[1],"times":["09:00"],"timeZone":"Europe/Kyiv"}'

2. Check it before anybody switches it on: what blocks it, the smallest deposit that works, where to send money.

diversify get-strategy-readiness --strategy-id STRATEGY_ID
diversify preflight-strategy --strategy-id STRATEGY_ID
diversify get-deposit-addresses

Wallets of the simulator are not in the last one: list-wallets has them.

3. Tell the owner the plan: basket and weights, schedule, limits, expected fees, the mode, the risks you saw. Only after their yes to it:

diversify set-strategy-enabled --strategy-id STRATEGY_ID --enabled true --yes

Changing a running strategy: \`--dry-run\` first; it prints each field as it is and as it would be. Switching one off, and
\`diversify emergency-stop --reason "why"\`, need no consent: stopping is always allowed.

## Several changes at once: a file

The way to change a setup that can be repeated and reviewed. The file names baskets and strategies by name, has no ids, balances or secrets.

diversify export-setup --file setup.json
diversify plan setup.json --json
diversify apply setup.json --plan-hash PLAN_HASH --yes

1. Edit the exported file. Leave out what you do not change: what is not in the file is never deleted. A new strategy is made switched off;
   \`"enabled": true\` switches it on at the end.
2. plan changes nothing. Exit code 0: the engine is so already; 1: there are changes; 2: the file is wrong, the error says where.
3. Show the owner the plan and get their yes to it. apply with its \`planHash\` makes that plan or none.
4. It stops at the first failure and says what was done. Run plan again, then apply: it goes on from there.

## Buy, and see it through

In TEST trading a deposit can be made up, to try the whole way from money to tokens. A new wallet has no coins for network fees and buys
nothing without them, so they come first; PAYS_WITH_TOKEN is the address of a stablecoin the strategy takes, on the same chain:

diversify simulate-deposit --wallet-id WALLET_ID --asset native --amount 0.05 --yes
diversify get-wallet-gas --wallet-id WALLET_ID
diversify simulate-deposit --wallet-id WALLET_ID --asset PAYS_WITH_TOKEN --amount 100 --yes --wait --json

With real money the fees are the same story: ask the owner to send some of the chain's own coin to the wallet as well.

diversify preview-batch --strategy-id STRATEGY_ID
diversify run-strategy-now --strategy-id STRATEGY_ID --yes --wait --json

\`--wait\` follows what the command started to its end: progress on stderr, then the result with \`outcome\` (what was bought, for how much,
what failed and why). \`"ending":"nothing"\` means nothing was started, not that it was bought: preview-batch says what the strategy still holds.
Exit code 1: something was not bought. 5: accepted, still going when the time was up (\`--timeout 10m\`), so watch on:

diversify watch STRATEGY_ID --until-done --jsonl
diversify watch --jsonl --timeout 60s

Each line of \`--jsonl\` is one thing the engine does as it is now: \`type\`, \`id\`, \`state\` (going, waiting, done, partial, failed, stopped),
\`wait.reason\` and \`legs\` with the status of every transaction. The last line is \`{"type":"end"}\`. Never repeat a buy because an answer was lost: watch first.

## When something is wrong

diversify get-error-report
diversify lookup-error-code --code DVF-BUY-001
diversify get-activity-trace --id BATCH_OR_TRANSACTION_ID
diversify get-books-status
`;

const RULES = `
## Rules

${AGENT_RULES.map((r, i) => `${i + 1}. ${r}`).join("\n")}
`;

/** How a skill file is known to be this program's own, so that it may be replaced. */
export const SKILL_MARK = "<!-- Written by diversify guide --skill; diversify agent setup replaces it. -->";

const FRONT = `---
name: diversify
description: Run the owner's diversify engine from the shell with the \`diversify\` command. Use for its portfolio, baskets, strategies, tokens and contracts, buys and errors, to set up or change automatic buying, and to follow a buy while it happens.
---

${SKILL_MARK}

`;

/** Short by default; `full` adds the concepts of the MCP guide, `skill` the header Claude Code and others read a skill by. */
export const agentGuide = (o: { full: boolean; skill: boolean }): string =>
  `${o.skill ? FRONT : ""}${HOW}${RULES}${
    o.full
      ? `\n---\n\n${GUIDE.slice(GUIDE.indexOf("## Safety model"))}`
      : "\nConcepts (pots, lanes, fee limits, market hours, small deposits, one-time runs): `diversify guide --full`.\n"
  }`;
