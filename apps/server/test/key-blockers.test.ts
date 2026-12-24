import { expect, it } from "vitest";
import { blockersFor } from "../src/api/key-blockers.ts";

const fine = {
  vault: { initialized: true, unlocked: true },
  killSwitch: false,
  tradingMode: "paper" as const,
  liveAllowed: false,
  buyLeftUsd: [500, null],
  sendLeftUsd: [undefined, 1],
};
const codes = (over: Partial<Parameters<typeof blockersFor>[0]>) => blockersFor({ ...fine, ...over }).map((b) => b.code);

it("names each thing in the way of a buy or a send, and nothing when there is none", () => {
  expect(codes({})).toEqual([]);
  expect(codes({ vault: { initialized: false, unlocked: false } })).toEqual(["vault_not_set_up"]);
  expect(codes({ vault: { initialized: true, unlocked: false }, killSwitch: true })).toEqual(["vault_locked", "kill_switch"]);
  expect(codes({ tradingMode: "live" })).toEqual(["live_off_on_server"]);
  expect(codes({ tradingMode: "live", liveAllowed: true })).toEqual([]);
  // The shared limit or the key's own: either stops it.
  expect(codes({ buyLeftUsd: [500, 0], sendLeftUsd: [0] })).toEqual(["buy_limit_used", "send_limit_used"]);
});
