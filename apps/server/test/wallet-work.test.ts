import { describe, expect, it } from "vitest";
import type { ExecutionRow } from "../src/db/store.ts";
import { nextSteps, type SharedWork, type WalletView } from "../src/engine/wallet-work.ts";

const NOW = Date.parse("2026-12-22T10:00:00Z");
let seq = 0;
const row = (over: Partial<ExecutionRow> & { batch?: string; group?: string; sent?: boolean } = {}): ExecutionRow =>
  ({
    id: `e${++seq}`,
    kind: "auto_buy",
    status: "pending",
    assetIn: "USDC",
    toAddress: "cold",
    createdAt: new Date(NOW).toISOString(),
    batchId: over.batch ?? null,
    params: { group: over.group ?? null, sent: over.sent ?? false },
    ...over,
  }) as unknown as ExecutionRow;
const leg = (over: Parameters<typeof row>[0] = {}) => row({ batch: "b", ...over });
const forward = (asset: string, over: Parameters<typeof row>[0] = {}) => row({ batch: "b", kind: "forward", assetIn: asset, ...over });
const sent = { status: "submitted", sent: true } as const;

const sharedWork = (e: ExecutionRow): SharedWork | null =>
  !e.batchId
    ? null
    : e.kind === "forward"
      ? { batchId: e.batchId, kind: "forward", group: e.params.group as string | null }
      : { batchId: e.batchId, kind: "leg", spends: e.assetIn };

const next = (due: ExecutionRow[], over: Partial<WalletView> = {}) =>
  nextSteps({
    due,
    inFlight: due.filter((e) => e.status !== "pending"),
    running: new Map(),
    heldByOthers: false,
    sharedWork,
    mayBeSent: (e) => e.params.sent === true,
    maxLegs: 4,
    maxSweep: 6,
    now: NOW,
    ...over,
  }).map((s) => s.rows.map((r) => r.id).join("+") + (s.shared ? "" : "!"));

describe("what a wallet may do next", () => {
  it("runs up to four buys of the oldest batch, and nothing of another", () => {
    const rows = [...Array.from({ length: 6 }, () => leg()), leg({ batch: "other" })];
    expect(next(rows)).toEqual(rows.slice(0, 4).map((r) => r.id));
  });

  it("follows every buy that was sent and fills up to four", () => {
    const flying = [leg(sent), leg(sent), leg(sent)];
    const [a, b] = [leg(), leg()];
    expect(next([...flying, a, b])).toEqual([...flying.map((r) => r.id), a.id]);
    // One of them is between two looks: not due, and still in flight.
    expect(next([a, b], { inFlight: flying })).toEqual([a.id]);
  });

  it("work that runs alone starts only when nothing is in flight, and nothing starts beside it", () => {
    const withdrawal = row({ kind: "withdraw" });
    const flying = leg(sent);
    expect(next([withdrawal, leg()])).toEqual([`${withdrawal.id}!`]);
    expect(next([withdrawal, flying])).toEqual([flying.id]);
    const gone = row({ kind: "withdraw", ...sent });
    expect(next([leg(), forward("A"), gone])).toEqual([`${gone.id}!`]);
    expect(next([leg(), forward("A")], { inFlight: [gone] })).toEqual([]);
  });

  it("a transfer between chains in flight stops everything new, and what is only signed", () => {
    const flying = leg(sent);
    expect(next([flying, leg(), leg({ status: "signed" }), forward("A")], { heldByOthers: true })).toEqual([flying.id]);
  });

  it("a buy that is signed and was never sent takes one of the four places", () => {
    const parked = leg({ status: "signed" });
    const rows = [parked, ...Array.from({ length: 5 }, () => leg())];
    expect(next(rows)).toEqual(rows.slice(0, 4).map((r) => r.id));
  });

  it("what is signed and was never sent goes before older work, which may need what it claims", () => {
    const parked = leg({ status: "signed" });
    const withdrawal = row({ kind: "withdraw" });
    expect(next([withdrawal, parked])).toEqual([parked.id]);
    expect(next([leg({ batch: "older" }), parked])).toEqual([parked.id]);
    const older = Array.from({ length: 4 }, () => leg());
    expect(next([...older, parked])).toEqual([parked, ...older.slice(0, 3)].map((r) => r.id));
    const sweep = ["A", "B"].map((a) => forward(a, { status: "signed", group: "tx1" }));
    expect(next([withdrawal, ...sweep], { maxLegs: 1, maxSweep: 0 })).toEqual([sweep[0]!.id]);
    // Parked by a switch it is looked at again later, and is not due until then: the wallet is free meanwhile.
    expect(next([withdrawal], { inFlight: [parked] })).toEqual([`${withdrawal.id}!`]);
  });

  it("forwards wait for six, for the last buy, or five seconds", () => {
    const buying = leg(sent);
    const some = ["A", "B", "C"].map((a) => forward(a));
    expect(next([buying, ...some])).toEqual([buying.id]);
    expect(next(some)).toEqual([some.map((r) => r.id).join("+")]);
    expect(next([buying, ...some], { now: NOW + 5_000 })).toEqual([buying.id, some.map((r) => r.id).join("+")]);
    const seven = ["A", "B", "C", "D", "E", "F", "G"].map((a) => forward(a));
    expect(next([buying, ...seven])).toEqual([
      buying.id,
      seven
        .slice(0, 6)
        .map((r) => r.id)
        .join("+"),
    ]);
  });

  it("a shared transaction is followed once, whichever of its rows are due, and two are in flight at most", () => {
    const one = ["A", "B"].map((a) => forward(a, { ...sent, group: "tx1" }));
    const two = ["C", "D"].map((a) => forward(a, { ...sent, group: "tx2" }));
    const more = forward("E");
    expect(next([...one, more])).toEqual([one[0]!.id, more.id]);
    expect(next([...one, ...two, more])).toEqual([one[0]!.id, two[0]!.id]);
    const running = new Map(one.map((e) => [e.id, sharedWork(e)!]));
    expect(next(one, { running })).toEqual([]);
  });

  it("never sends on what the batch still pays with, nor to two recipients, nor one token twice", () => {
    const later = { now: NOW + 60_000 };
    const buying = leg(sent);
    expect(next([buying, forward("USDC")], later)).toEqual([buying.id]);
    const [a, b, c] = [forward("A"), forward("B", { toAddress: "elsewhere" }), forward("A")];
    expect(next([a, b, c], later)).toEqual([a.id, b.id]);
  });
});
