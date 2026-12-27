import type { Execution } from "@diversify/shared";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { markOwn, runToast } from "../src/features/live/own-actions";
import { endStarted, follow, saysStarted } from "../src/features/live/toast-mood";

const shown = () => toast.getToasts().map((t) => t.id);

describe("the pop-up of buys the owner has started", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
  });
  afterEach(() => {
    toast.dismiss();
    vi.runAllTimers();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("goes when a batch is told, which has a pop-up of its own: the run's other batch can't overwrite it", () => {
    markOwn(runToast("s1"));
    saysStarted("s1", "Batch started");
    expect(shown()).toEqual([runToast("s1")]);
    toast.error("Price moved", { id: "batch:a" });
    endStarted("s1");
    follow({ strategyId: "s1", batchId: "b", status: "quoted" } as Execution);
    vi.runAllTimers();
    expect(shown()).toEqual(["batch:a"]);
    expect(toast.getToasts()[0]).toMatchObject({ title: "Price moved", type: "error" });
  });

  it("does not come after what it announces, and comes again for the next run", () => {
    markOwn(runToast("s2"));
    vi.advanceTimersByTime(3_000);
    endStarted("s2");
    vi.advanceTimersByTime(500);
    saysStarted("s2", "Batch started");
    expect(shown()).toEqual([]);
    vi.advanceTimersByTime(60_000);
    markOwn(runToast("s2"));
    vi.advanceTimersByTime(100);
    saysStarted("s2", "Batch started");
    expect(shown()).toEqual([runToast("s2")]);
  });
});
