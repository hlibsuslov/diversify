import type { Mood } from "@diversify/shared/mascot";
import type { MessageKey } from "@/lib/i18n";

export interface EngineView {
  /** The server doesn't answer: its stream is gone, or how things stand can't be read. */
  lost: boolean;
  /** The emergency stop is on. */
  stopped: boolean;
  /** The vault is there, and locked. */
  locked: boolean;
  /** What has just happened, while it is shown. */
  reaction: Mood | null;
  /** A move stopped for the owner, or asks for their approval. */
  needsYou: boolean;
  /** The step of a transaction under way. */
  step: Mood | null;
  /** A transaction is under way without news, or money is between chains. */
  waits: boolean;
}

/** What the mascot in the top bar shows, and the words for it (none: all is calm, or a pop-up says it). What matters most comes first. */
export function engineMood(view: EngineView): { mood: Mood; says: MessageKey | null; still?: true } {
  if (view.lost) return { mood: "away", says: "app.cannotReach" };
  if (view.stopped) return { mood: "alarm", says: "killSwitch.bannerTitle" };
  if (view.locked) return { mood: "sleep", says: "account.vaultLocked" };
  if (view.reaction) return { mood: view.reaction, says: null };
  // Its picture looks at you with an arm raised; its motion is a cheerful wave, which stopped money is not.
  if (view.needsYou) return { mood: "login", says: "live.moveNeedsYou", still: true };
  if (view.step) return { mood: view.step, says: "shell.works" };
  if (view.waits) return { mood: "wait", says: "shell.waits" };
  return { mood: "rest", says: null };
}
