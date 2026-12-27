/** What was just heard from the engine, for the mascot in the top bar (engine-mood.ts): the step it takes, what has ended, a stream that is gone. */
import { useSyncExternalStore } from "react";
import type { BridgeOp, Deposit, Execution } from "@diversify/shared";
import type { Mood } from "@diversify/shared/mascot";
import { workMood } from "@/features/activity/batch-mood";
import { fateUnknown } from "@/features/wallets/send-model";
import { MOVE_MOODS, moveNews } from "./toast-model";

export interface EngineNews {
  step: Mood | null;
  reaction: { mood: Mood } | null;
  lost: boolean;
  /** The last deposit from outside, for the window that shows its address. Each is a new object. */
  deposit: { walletId: string } | null;
}

/** A step nobody has said anything about for this long is waited for, not worked on. */
export const STEP_FRESH_MS = 60_000;

let news: EngineNews = { step: null, reaction: null, lost: false, deposit: null };
/** The transactions under way by the step each is at, the last heard of at the end. */
const steps = new Map<string, Mood>();
let stale: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function set(next: Partial<EngineNews>) {
  news = { ...news, ...next };
  for (const listener of listeners) listener();
}

/** After a gap in the stream too: what ended meanwhile is never told. */
export function forgetSteps(): void {
  steps.clear();
  if (news.step) set({ step: null });
}

/** A batch was looked at after its last step (notify.tsx): what came of it is told, or it goes on later. */
export function stepsOver(): void {
  if (steps.size === 0) forgetSteps();
}

/** The engine took a step with a transaction, or is done with it. `told`: what came of it is on the screen already. */
export function heardStep(
  ex: Pick<Execution, "id" | "status" | "phase"> & Partial<Pick<Execution, "batchId" | "parentId" | "fundsStatus" | "error">>,
  told = false,
): void {
  const mood = workMood(ex);
  steps.delete(ex.id);
  if (mood) steps.set(ex.id, mood);
  // A buy of a batch, or the transfer after one, is told by its batch a moment after all of it is over: until then it is still at that step.
  const batch = ex.batchId ?? ex.parentId;
  const step = [...steps.values()].at(-1) ?? (batch && (ex.status === "confirmed" || ex.status === "failed") ? news.step : null);
  clearTimeout(stale);
  if (step) stale = setTimeout(forgetSteps, STEP_FRESH_MS);
  if (step !== news.step) set({ step });
  if (batch || told) return;
  if (ex.status === "confirmed") react("glad");
  // With its fate not settled the money may have arrived.
  if (ex.status === "failed" && !fateUnknown(ex)) react("sad");
}

export function heardDeposit(d: Pick<Deposit, "lane" | "status" | "walletId">): void {
  // The strategy's own money from its other chain is news of a move.
  if (d.lane || d.status !== "confirmed") return;
  set({ deposit: { walletId: d.walletId } });
  react("resume");
}

export function heardMove(op: BridgeOp): void {
  const news = moveNews(op);
  // What waits, for the owner or for its next try, is a state, read from the list (engine-mascot.tsx).
  if (news && news !== "waits" && news !== "needsYou" && news !== "retrying") react(MOVE_MOODS[news]);
}

const isBad = (mood: Mood): boolean => mood === "sad" || mood === "partial";

/** Something has just happened: shown once by whichever mark is on the screen, or the next one to be. Good news never paints over bad while that is shown. */
export function react(mood: Mood): void {
  if (news.reaction && isBad(news.reaction.mood) && !isBad(mood)) return;
  set({ reaction: { mood } });
}
export const reacted = (): void => set({ reaction: null });

export const setLost = (lost: boolean): void => {
  if (lost !== news.lost) set({ lost });
};

/** The stream is closed for good (signed out, locked): nothing more is known. */
export function forgetNews(): void {
  clearTimeout(stale);
  forgetSteps();
  setLost(false);
  // Hours may pass before the next screen: an old failure would greet the owner there.
  if (news.reaction && isBad(news.reaction.mood)) reacted();
}

export const engineNews = (): EngineNews => news;

export const useEngineNews = (): EngineNews =>
  useSyncExternalStore((cb) => {
    listeners.add(cb);
    return () => listeners.delete(cb);
  }, engineNews);
