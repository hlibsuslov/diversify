import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openingOver } from "../src/lib/opening.ts";
import { pageFile } from "../src/lib/page-file.ts";

const answerIn = <T>(ms: number, answer: () => T) => new Promise<T>((resolve) => setTimeout(resolve, ms)).then(answer);

/** The opening picture, from the start of the page (performance.now() is 0 there). */
describe("the opening picture", () => {
  let client: QueryClient;
  let left: number | null;
  const stops: (() => void)[] = [];
  /** A block of the page on screen that asks for its data. */
  const ask = (key: string, queryFn: () => Promise<unknown>, retry: number | false = false) =>
    stops.push(new QueryObserver(client, { queryKey: [key], queryFn, retry }).subscribe(() => undefined));
  const open = () => void openingOver(client).then(() => (left = performance.now()));

  beforeEach(() => {
    vi.useFakeTimers();
    client = new QueryClient();
    left = null;
  });
  afterEach(() => {
    for (const stop of stops.splice(0)) stop();
    client.clear();
    vi.useRealTimers();
  });

  it("stays its two seconds when the data are ready early", async () => {
    ask("overview", () => answerIn(300, () => 1));
    open();
    await vi.advanceTimersByTimeAsync(1_990);
    expect(left).toBeNull();
    await vi.advanceTimersByTimeAsync(20);
    expect(left).toBe(2_000);
  });

  it("waits for data that come late, also for those asked for by what came first", async () => {
    ask("session", () =>
      answerIn(2_500, () => {
        setTimeout(() => ask("portfolio", () => answerIn(1_000, () => 1)), 10);
        return 1;
      }),
    );
    open();
    await vi.advanceTimersByTimeAsync(3_400);
    expect(left).toBeNull();
    await vi.advanceTimersByTimeAsync(400);
    expect(left).toBeGreaterThanOrEqual(3_510);
    expect(left).toBeLessThanOrEqual(3_800);
  });

  it("waits for the page's file too", async () => {
    void pageFile(() => answerIn(3_000, () => 1));
    open();
    await vi.advanceTimersByTimeAsync(2_900);
    expect(left).toBeNull();
    await vi.advanceTimersByTimeAsync(400);
    expect(left).toBeGreaterThanOrEqual(3_000);
  });

  it("leaves after six seconds when the data never come", async () => {
    ask("overview", () => new Promise(() => undefined));
    open();
    await vi.advanceTimersByTimeAsync(5_950);
    expect(left).toBeNull();
    await vi.advanceTimersByTimeAsync(100);
    expect(left).toBe(6_000);
  });

  it("does not hide a server that fails: it leaves at the first error, before the next try", async () => {
    ask("overview", () => new Promise(() => undefined));
    ask("session", () => answerIn(2_500, () => Promise.reject(new Error("down"))), 3);
    open();
    await vi.advanceTimersByTimeAsync(2_450);
    expect(left).toBeNull();
    await vi.advanceTimersByTimeAsync(200);
    expect(left).toBeLessThanOrEqual(2_600);
  });

  it("does not wait for what is not asked, as on the sign-in screen, nor for data asked for again", async () => {
    ask("session", () => answerIn(100, () => 1));
    stops.push(new QueryObserver(client, { queryKey: ["later"], queryFn: () => 1, enabled: false }).subscribe(() => undefined));
    client.setQueryData(["prices"], 1);
    ask("prices", () => new Promise(() => undefined));
    open();
    await vi.advanceTimersByTimeAsync(2_050);
    expect(left).toBe(2_000);
  });
});
