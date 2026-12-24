# First run, sign-in and unlock

Date: 2026-12-21. Scope: the panel before it opens (`apps/web/src/features/auth`), sessions and owner wallets
(`apps/server/src/api/auth.ts`). Security posture: `docs/THREAT_MODEL.md`. Screens at 1280 and 360 px, before and after:
`docs/media/auth-flow/`.

## What was wrong

Walked on the dev mock (`pnpm dev:mock`, `?mock=…`) and read in the code.

| Path | Problem | Evidence |
|---|---|---|
| First run | Three tasks on one screen, the wallet button disabled and below the fold | `before-360`, first shot |
| First run | A code typed without hyphens passed the panel's check and was refused by the server, after the wallet had signed | failing test, `sessions.test.ts` |
| First run | Five more steps after sign-in; two (destinations, connections) were optional and a third only summed up | `before-1280`, five segments |
| First run | Creating a phrase took a choice card, then a 12/24 question | `seed-flow.tsx` |
| Returning owner | A list with a nag to install the other chain's wallet, every time | `before-1280`, third shot |
| Phone | "Install one, then reload" and two extension links: a phone has no extensions | `before-360` |
| Session ends mid-work | Plain "Sign in" as if nothing happened, plus a toast; an idle page noticed nothing | `before`, code of `use-live-stream.ts` |
| Locked vault | Nothing said who was signed in, no way out of a wrong wallet | `before-1280` |
| Lost wallet | No help on the screen; the way back was only in a document | — |
| Passwords | No account name for password managers | code |
| Touch | Targets of 17 to 42 px: copy, show password, reload, links | measured at 360 px |
| Sessions | No list and no way to end one elsewhere | — |

## Target flow

One action per screen; the progress line covers the whole first run.

```
first run   code ─ owner wallet ─ password ─ bot wallets ─► Home (checklist: destination, backup)
              └ "#setup=<code>" after the panel's address fills the code in
returning   sign in with <last wallet> ─ unlock (only if locked) ─► the page that was asked for
ended       "Your session ended" ─ the same two steps ─► the same page
```

- **Code**: checked for shape before the wallet is asked to sign. A refused code returns to its field with the reason. The
  server log gives `/#setup=<code>` to put after the panel's address, which only the owner knows behind Docker or a proxy; the part
  after `#` is never sent, and the panel removes it from the address bar.
- **Wallet**: the last used one, or the only one installed, is the main button; the list is one press away. The browser keeps
  that wallet's kind and name, never its address.
- **Phone**: over HTTPS, links that open the panel in MetaMask's or Phantom's own browser (formats checked 2026-12-21 in
  their docs); over plain HTTP, the address to paste. The links leave out the hash. Without the app installed they open the
  wallet's website, which then sees the panel's address: it happens only on a press.
- **Unlock**: one sequence with sign-in. It shows who is signed in and a way out. The two stay two checks: whether the vault is
  locked is not told to anyone before sign-in, and a wallet signature never opens the vault (ADR 0001, option A).
- **Bot wallets**: one button makes 24 words and goes straight to writing them down. A 12-word phrase is still offered in
  Wallets › Security.
- **Destinations and connections** left the first run. Home's checklist and the strategy window ask for a destination; the
  checklist's step can be skipped for good. Connections are in Settings only: the defaults work without them.
- **Can't sign in?** says that any linked wallet works and gives the `reset-owner` command.
- **Settings › Account** lists the signed-in browsers and ends them, one or all others. One that signed in later than this one
  takes the master password.

## Security review

| Question | Finding |
|---|---|
| Challenge lifetime, single use | 5 minutes, deleted at the first attempt, bound to address, purpose and session. Sound |
| Message text | EIP-4361 fields in order; the same text for Solana with `Chain ID: mainnet`. Sound |
| Host binding | The named host was not compared with the one it was redeemed on. **Fixed** |
| First owner | Needs the 48-bit code from the server log, 20 tries a minute per address, gone after use. Reaching the port is not enough |
| Session lifetime | 12 h from sign-in, not extended by use; the token is stored as a hash. Sound |
| Rotation | Signing in again left the browser's former session alive, unseen. **Fixed** |
| Revocation | `/api/stream` was checked once and kept sending after sign-out, revocation or expiry. **Fixed**, for API keys too |
| Persistence | A stolen session could add its own owner wallet and outlive its expiry. **Fixed**: the master password, for removing the owner's other wallet too |
| Guessing the master password | Each route had its own limit or, for the address book, none. **Fixed**: 5 wrong ones a minute per session, counted across all routes (`api/password-gate.ts`) |
| Keeping the owner out | A stolen session could end each new sign-in of the owner. **Fixed**: ending a newer session takes the master password; 20 a minute |
| Challenge flood | 256 pending challenges, the oldest dropped first: a flood dropped the owner's. **Fixed**: the network holding the most loses its oldest |
| Traces | A refused sign-in left nothing in the log. **Fixed**: `auth.refused`, repeats grouped |
| Lockout | No counter locks the owner out. `reset-owner` on the host is the way back |

### Left as they are

- **Behind a tunnel** every visitor has the connector's address, so all share one limit: a stranger who can reach the
  panel can use up its 20 sign-in tries a minute. A signed-in browser has a count of its own. Put the tunnel's own access rule in front (`tunnels.md`).
- **API keys** below `full` are still created with the session alone, so a stolen session can leave an `admin` key behind: it cannot
  withdraw, go live or add owners, but it can trade and fund strategies. A `full` key, and a higher limit for its sends, need the
  master password ([ADR 0009](../adr/0009-full-api-key-scope.md)).
- **Smart-contract wallets** (ERC-1271, Safe) cannot sign in: checking them needs a chain call.

## Signing in from a terminal

`diversify login` gets a session of its own by a code confirmed in the panel (Settings > Account > Terminal) with the master password. Rules and
risks: [cli.md](cli.md), "Signing in", and [the threat model](../THREAT_MODEL.md).

## Signing in with a passkey: proposal, not built

ADR 0001 (option C) defers it: a passkey *instead of* the wallet is a second, independent way to get a session, "not
acceptable without a reason". That is an owner's decision, so nothing was built.

- **Reason for**: phones. Sign-in there needs a wallet app's browser; a passkey would work in the ordinary one.
- **Risk**: a stolen unlocked security key with its PIN gives a session, and the same key may already open the vault. Sign-in
  and unlock would then rest on one device, where today they are a wallet and a password.
- **If accepted**: registered by a signed-in owner with the master password; user verification required; device-bound only, as
  for unlock; **a separate credential that never opens the vault** (a session from a passkey still needs the password to
  unlock); belongs to one owner wallet and goes with it; removal ends its sessions; the wallet always still works; the options
  route answers the same whether or not a passkey exists. `vault/webauthn.ts` already verifies the assertions.
- **Recommendation**: accept in that form, as a new ADR, only if signing in from a phone turns out to be frequent.
