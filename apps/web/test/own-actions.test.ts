import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { inWindow } from "../src/features/live/own-actions";
import { qk } from "../src/lib/query-keys";

describe("a transaction the open window follows", () => {
  const watch = (qc: QueryClient, queryKey: readonly unknown[]) =>
    new QueryObserver(qc, { queryKey, queryFn: () => null, staleTime: Infinity }).subscribe(() => {});

  it("is a sent one while its result is on the screen, and not after", () => {
    const qc = new QueryClient();
    watch(qc, qk.executions({ limit: 50 }));
    watch(qc, qk.activityTrace("b1"));
    const close = watch(qc, qk.executions({ walletId: "w1", kind: "withdraw", tracked: ["x1", "x2"] }));
    expect(inWindow(qc, { id: "x2" })).toBe(true);
    expect(inWindow(qc, { id: "x3" })).toBe(false);
    close();
    expect(inWindow(qc, { id: "x2" })).toBe(false);
  });

  it("is a converted one by the operation it belongs to", () => {
    const qc = new QueryClient();
    const close = watch(qc, qk.convertGroup("g1"));
    expect(inWindow(qc, { id: "x1", groupId: "g1" })).toBe(true);
    expect(inWindow(qc, { id: "x1", groupId: "g2" })).toBe(false);
    expect(inWindow(qc, { id: "x1", groupId: null })).toBe(false);
    close();
    expect(inWindow(qc, { id: "x1", groupId: "g1" })).toBe(false);
  });
});
