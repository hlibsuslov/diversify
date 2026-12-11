## What changes for the user

## How I verified it
- [ ] `pnpm check` (Biome formatting and lint)
- [ ] `pnpm -r typecheck`
- [ ] `pnpm --filter @diversify/server test` (money paths have a test that fails without this change)
- [ ] `pnpm --filter @diversify/web build`
- [ ] UI strings added to every language

## Risk
Does this touch how funds move (planner, scheduler, executor, drivers, transfers, auth)? If yes, explain the failure modes you considered.
