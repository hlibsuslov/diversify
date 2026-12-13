# One-time runs

Buy one batch of a strategy's basket now, with money already on its wallet, without switching the strategy on. Built for
agents (MCP) and usable from any API client with an `admin` key; the owner's session can do the same.

## The steps

| Step | API | MCP tool | Moves money |
|---|---|---|---|
| Check | `GET /api/strategies/:id/preflight` | `preflight_strategy` | no |
| Plan | `POST /api/runs` `{strategyId, asset, amount \| "max"}` | `prepare_run` | no |
| Confirm | `POST /api/runs/:id/confirm` `{planHash, acknowledgeLive?}` | `confirm_run` | no |
| Execute | `POST /api/runs/:id/execute` | `execute_run` | yes |
| Follow | `GET /api/runs/:id` | `get_run_status` | no |

- **Preflight** answers in one call what decides whether a run can go: trading mode and whether buys are signed, the
  emergency stop, the vault, the chain's health, what the wallet holds that no pot or open trade claims, each basket
  token's readiness, and every blocker as `{code, message, nextAction}`.
- **Plan** splits the amount by the strategy's own rules (weights or catch-up, fee limit, batch size, set-aside tokens, the
  US session for stocks unless the owner forced it) and quotes each buy. Tokens that can't be bought now are `kept`: with
  `unavailableFunds: "keep"` their share stays in the strategy's pot for them. The plan's bounds are the amount, the tokens
  it may buy, the most its network fees may cost (estimate × 1.25), the mode and a 10-minute expiry; `planHash` covers them.
- **Confirm** records the human's approval of exactly that hash, once. A live plan also needs `acknowledgeLive: true`.
  One approval covers the run's technical steps (approvals, token accounts, swaps): nothing inside the run asks again.
- **Execute** re-checks against the bounds: the amount still free on the wallet, no token outside the confirmed set, fees
  within the bound, the same mode. Anything else is `plan_changed` (the run becomes `superseded`): prepare and confirm again.
  A second execute starts nothing new. The emergency stop and a locked vault refuse it with their own codes; the
  confirmation stays valid until it expires.
- **Report**: each buy with its status, transaction hash, fee and the reason one was skipped; what was spent, what went
  back to the pot (kept for its token) and what is still in flight. `done` once every buy settled.

The engine's guards still apply to every buy of a run: fee limit, slippage, price impact, the premium against the share
price, liquidity and the address book. A run never loosens them.

## Errors

Every MCP tool error has `structuredContent.error`:

```json
{ "code": "plan_changed", "kind": "rejected", "status": 409, "retryable": false,
  "message": "Request rejected (409): The confirmed plan no longer holds: …",
  "nextAction": "Prepare a new run (prepare_run) and ask the owner to confirm it." }
```

Repeat a call unchanged only when `retryable` is true; otherwise follow `nextAction`.
