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

/** An asset of the owner's send: on a nonce of its own (`nonce`, once signed), or in a transaction it may share. */
const send = (asset: string, over: Parameters<typeof row>[0] & { nonce?: number; shares?: boolean } = {}) =>
  row({
    batch: "send",
    kind: "withdraw",
    assetIn: asset,
    ...over,
    params: { ownersSend: true, sent: over.sent ?? false, group: over.group ?? null, nonce: over.nonce ?? null, shares: over.shares ?? false },
  });
const sharedSend = (e: ExecutionRow): SharedWork =>
  e.params.shares
    ? { batchId: e.batchId!, kind: "forward", group: e.params.group as string | null, send: true }
    : { batchId: e.batchId!, kind: "transfer", nonce: e.params.nonce as number | null };

const sharedWork = (e: ExecutionRow): SharedWork | null =>
  !e.batchId
    ? null
    : e.kind === "withdraw"
      ? sharedSend(e)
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
    maxTransfers: 16,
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

describe("a send of several assets (ADR 0035)", () => {
  it("prepares four transfers at a time, before buys that were planned earlier", () => {
    const rows = [leg(), leg(), ...["A", "B", "C", "D", "E", "F"].map((a) => send(a))];
    expect(next(rows)).toEqual(rows.slice(2, 6).map((r) => r.id));
    // Two are being prepared, one was just sent: two more fit.
    const [a, b, c, ...more] = ["A", "B", "C", "D", "E", "F"].map((x) => send(x));
    const running = new Map([a!, b!].map((r) => [r.id, sharedWork(r)!]));
    expect(next([c!, ...more], { running })).toEqual([c!.id, more[0]!.id]);
  });

  it("no more than 16 wait on the chain, and all of them are followed in one step, the lowest nonce first", () => {
    const flying = Array.from({ length: 16 }, (_, i) => send(`T${i}`, { ...sent, nonce: 20 - i }));
    const more = [send("A"), send("B")];
    expect(next([...flying, ...more])).toEqual([
      [...flying]
        .reverse()
        .map((r) => r.id)
        .join("+"),
    ]);
    expect(next([...flying.slice(1), ...more], { inFlight: flying.slice(1) })[1]).toBe(more[0]!.id);
    // They are being followed already: not a second time beside it.
    const running = new Map(flying.map((r) => [r.id, sharedWork(r)!]));
    expect(next(flying, { running })).toEqual([]);
  });

  it("one that was signed and never sent goes by itself: a new signature would take its nonce", () => {
    const unsent = send("A", { status: "signed", nonce: 7 });
    const more = [send("B"), send("C")];
    expect(next([...more, unsent])).toEqual([unsent.id]);
    const flying = send("D", { ...sent, nonce: 7 });
    expect(next([flying, unsent, ...more])).toEqual([flying.id]);
  });

  it("nothing else of the wallet starts beside it, and it starts beside nothing else", () => {
    const flying = send("A", { ...sent, nonce: 1 });
    const buy = row();
    expect(next([flying, leg(), buy, send("B", { batch: "another" })])).toEqual([flying.id]);
    expect(next([send("A")], { inFlight: [row({ status: "submitted", sent: true })] })).toEqual([]);
    expect(next([send("A")], { inFlight: [leg(sent)] })).toEqual([]);
    expect(next([send("A")], { heldByOthers: true })).toEqual([]);
  });

  it("where assets share transactions, four of six each go out at once", () => {
    const rows = Array.from({ length: 26 }, (_, i) => send(`T${i}`, { shares: true }));
    const steps = next(rows).map((s) => s.split("+").length);
    expect(steps).toEqual([6, 6, 6, 6]);
  });
});
